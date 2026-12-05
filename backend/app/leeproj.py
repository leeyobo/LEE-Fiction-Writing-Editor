"""The .leeproj standard backup package.

A .leeproj file is a ZIP archive that contains exactly two members:

    manifest.json     format description, contents summary and SHA-256 checksums
    database.sqlite   an integrity-checked SQLite snapshot of the writing data

Keeping the format small and self-describing lets local backup, manual export and
future encrypted server backup all share the same package.  Readers must reject
anything that does not match the manifest, so a truncated or tampered package is
never restored.
"""

from __future__ import annotations

import hashlib
import json
import zipfile
from datetime import datetime, timezone
from pathlib import Path

from .backups import describe_database

FORMAT = "leeproj"
FORMAT_VERSION = 1
MANIFEST_MEMBER = "manifest.json"
DATABASE_MEMBER = "database.sqlite"
MAX_MANIFEST_BYTES = 5 * 1024 * 1024
MAX_DATABASE_BYTES = 2 * 1024 * 1024 * 1024
CHUNK_SIZE = 1024 * 1024


class PackageError(ValueError):
    """A package problem with a stable code the frontend can translate."""

    def __init__(self, code: str, message: str, params: dict | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.params = params or {}


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(CHUNK_SIZE), b""):
            digest.update(chunk)
    return digest.hexdigest()


def build_package(database_file: Path, snapshot: dict, destination: Path, *, api_version: str) -> dict:
    """Write a .leeproj archive for an already verified database snapshot."""
    database_file = Path(database_file)
    description = describe_database(database_file)
    manifest = {
        "format": FORMAT,
        "format_version": FORMAT_VERSION,
        "application": {"name": "leeroboer", "api_version": api_version},
        "created_at": datetime.now(timezone.utc).isoformat(),
        "source": {
            "snapshot_id": snapshot.get("id", ""),
            "created_at": snapshot.get("created_at", ""),
            "reason": snapshot.get("reason", ""),
            "label": snapshot.get("label", ""),
        },
        "database": {
            "path": DATABASE_MEMBER,
            "engine": "sqlite3",
            "size_bytes": database_file.stat().st_size,
            "sha256": sha256_file(database_file),
        },
        "contents": {**description["totals"], "projects": description["projects"]},
    }
    with zipfile.ZipFile(destination, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
        archive.writestr(MANIFEST_MEMBER, json.dumps(manifest, ensure_ascii=False, indent=2))
        archive.write(database_file, DATABASE_MEMBER)
    return manifest


def _read_manifest(archive: zipfile.ZipFile) -> dict:
    try:
        info = archive.getinfo(MANIFEST_MEMBER)
    except KeyError as error:
        raise PackageError("PACKAGE_MANIFEST_INVALID", "备份包缺少 manifest.json") from error
    if info.file_size > MAX_MANIFEST_BYTES:
        raise PackageError("PACKAGE_MANIFEST_INVALID", "备份包清单过大")
    try:
        manifest = json.loads(archive.read(info).decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError, zipfile.BadZipFile) as error:
        raise PackageError("PACKAGE_MANIFEST_INVALID", "备份包清单无法读取") from error
    if not isinstance(manifest, dict):
        raise PackageError("PACKAGE_MANIFEST_INVALID", "备份包清单格式无效")
    return manifest


def read_package(source: Path, database_destination: Path) -> dict:
    """Validate a package and extract its database to ``database_destination``.

    Raises PackageError for anything malformed.  The extracted file is only a
    candidate: callers must still run SQLite's own integrity check.
    """
    try:
        archive = zipfile.ZipFile(source)
    except (zipfile.BadZipFile, OSError) as error:
        raise PackageError("PACKAGE_NOT_ARCHIVE", "所选文件不是有效的 .leeproj 备份包") from error
    with archive:
        manifest = _read_manifest(archive)
        if manifest.get("format") != FORMAT:
            raise PackageError("PACKAGE_FORMAT_UNSUPPORTED", "所选文件不是 leeroboer 备份包")
        version = manifest.get("format_version")
        if not isinstance(version, int) or isinstance(version, bool) or version < 1 or version > FORMAT_VERSION:
            raise PackageError(
                "PACKAGE_VERSION_UNSUPPORTED",
                "备份包由更新版本的 leeroboer 创建，请升级应用后再导入",
                {"version": version if isinstance(version, int) else None, "supported": FORMAT_VERSION},
            )
        database = manifest.get("database")
        expected_hash = database.get("sha256") if isinstance(database, dict) else None
        expected_size = database.get("size_bytes") if isinstance(database, dict) else None
        if (
            not isinstance(database, dict)
            or database.get("path") != DATABASE_MEMBER
            or not isinstance(expected_hash, str)
            or not isinstance(expected_size, int)
            or isinstance(expected_size, bool)
            or expected_size < 0
            or expected_size > MAX_DATABASE_BYTES
        ):
            raise PackageError("PACKAGE_MANIFEST_INVALID", "备份包清单中的数据库信息无效")
        try:
            info = archive.getinfo(DATABASE_MEMBER)
        except KeyError as error:
            raise PackageError("PACKAGE_DATABASE_INVALID", "备份包缺少数据库文件") from error
        if info.file_size != expected_size:
            raise PackageError("PACKAGE_DATABASE_INVALID", "备份包中的数据库大小与清单不一致")

        digest = hashlib.sha256()
        written = 0
        try:
            with archive.open(info) as source_stream, open(database_destination, "wb") as target:
                for chunk in iter(lambda: source_stream.read(CHUNK_SIZE), b""):
                    written += len(chunk)
                    if written > expected_size:
                        raise PackageError("PACKAGE_DATABASE_INVALID", "备份包中的数据库大小与清单不一致")
                    digest.update(chunk)
                    target.write(chunk)
        except zipfile.BadZipFile as error:
            Path(database_destination).unlink(missing_ok=True)
            raise PackageError("PACKAGE_CHECKSUM_MISMATCH", "备份包已损坏或被修改") from error
        except PackageError:
            Path(database_destination).unlink(missing_ok=True)
            raise
        if written != expected_size or digest.hexdigest().lower() != expected_hash.lower():
            Path(database_destination).unlink(missing_ok=True)
            raise PackageError("PACKAGE_CHECKSUM_MISMATCH", "备份包校验失败，文件可能已损坏或被修改")
    return manifest
