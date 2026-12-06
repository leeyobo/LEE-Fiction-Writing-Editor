"""服务器端“保管库”：只保存客户端加密后的不透明数据块，保留多个版本。

不依赖任何加密库；服务器永远看不到明文。
"""

from __future__ import annotations

import json
import os
import re
import shutil
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

TRASH_RETENTION_SECONDS = 30 * 24 * 3600
_ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,80}$")


class VaultError(Exception):
    def __init__(self, code: str, message: str, status: int = 400, params: dict | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status
        self.params = params or {}


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class Vault:
    def __init__(self, directory: Path):
        self.directory = Path(directory)
        self.versions_dir = self.directory / "versions"
        self.trash_dir = self.directory / "trash"
        self.staging_dir = self.directory / "staging"
        self.lock = threading.RLock()
        for folder in (self.versions_dir, self.trash_dir, self.staging_dir):
            folder.mkdir(parents=True, exist_ok=True)

    # -- helpers ---------------------------------------------------------
    @staticmethod
    def check_id(version_id: str) -> str:
        if not _ID_RE.match(version_id or ""):
            raise VaultError("VAULT_VERSION_NOT_FOUND", "版本不存在", 404)
        return version_id

    def _meta_path(self, version_id: str, base: Path | None = None) -> Path:
        return (base or self.versions_dir) / f"{version_id}.json"

    def _blob_path(self, version_id: str, base: Path | None = None) -> Path:
        return (base or self.versions_dir) / f"{version_id}.bin"

    def _read_meta(self, path: Path) -> dict[str, Any] | None:
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None

    def _write_json(self, path: Path, data: dict[str, Any]) -> None:
        temporary = path.with_suffix(path.suffix + ".tmp")
        temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(temporary, path)

    def new_staging_path(self) -> Path:
        return self.staging_dir / f"{uuid.uuid4().hex}.part"

    # -- head ------------------------------------------------------------
    def head(self) -> str | None:
        data = self._read_meta(self.directory / "head.json")
        value = data.get("version_id") if data else None
        if value and self._meta_path(value).exists() and self._blob_path(value).exists():
            return value
        return None

    def _set_head(self, version_id: str) -> None:
        self._write_json(self.directory / "head.json", {"version_id": version_id, "updated_at": now_iso()})

    # -- versions --------------------------------------------------------
    def list_versions(self) -> list[dict[str, Any]]:
        with self.lock:
            head = self.head()
            items = []
            for path in self.versions_dir.glob("*.json"):
                meta = self._read_meta(path)
                version_id = meta.get("id") if meta else None
                if not version_id or not _ID_RE.match(str(version_id)) or str(version_id) != path.stem:
                    continue
                if not self._blob_path(str(version_id)).exists():
                    continue
                meta = dict(meta)
                if meta["id"] == head:
                    meta["status"] = "head"
                elif meta.get("conflict"):
                    meta["status"] = "conflict"
                else:
                    meta["status"] = "history"
                items.append(meta)
            items.sort(key=lambda item: item.get("created_at", ""), reverse=True)
            return items

    def get_version(self, version_id: str) -> tuple[dict[str, Any], Path]:
        self.check_id(version_id)
        meta = self._read_meta(self._meta_path(version_id))
        blob = self._blob_path(version_id)
        if not meta or not blob.exists():
            raise VaultError("VAULT_VERSION_NOT_FOUND", "版本不存在", 404)
        return meta, blob

    def commit(
        self,
        staging_path: Path,
        *,
        size: int,
        sha256: str,
        parent: str | None,
        device_id: str,
        device_name: str,
        label: str,
        keep: int,
        force: bool,
        source_snapshot_id: str = "",
        source_created_at: str = "",
        source_reason: str = "",
        content_sha256: str = "",
        advance_head: bool = True,
    ) -> dict[str, Any]:
        with self.lock:
            head = self.head()
            version_id = uuid.uuid4().hex[:24]
            conflict = bool(head and advance_head and not force and (parent or "") != head)
            meta = {
                "id": version_id,
                "created_at": now_iso(),
                "size": size,
                "sha256": sha256,
                "parent": parent or None,
                "device_id": device_id[:80],
                "device_name": device_name[:80],
                "label": label[:120],
                "source_snapshot_id": source_snapshot_id[:120],
                "source_created_at": source_created_at[:80],
                "source_reason": source_reason[:80],
                "content_sha256": content_sha256.lower() if re.fullmatch(r"[0-9a-fA-F]{64}", content_sha256 or "") else "",
                "archived": bool(head and not advance_head),
                "conflict": conflict,
                "conflict_with": head if conflict else None,
                "overwrote": head if (force and head and (parent or "") != head) else None,
            }
            os.replace(staging_path, self._blob_path(version_id))
            self._write_json(self._meta_path(version_id), meta)
            if not conflict and (advance_head or not head):
                self._set_head(version_id)
            self._prune(keep)
            self._purge_trash()
            return {"version": meta, "conflict": conflict, "head": self.head()}

    def _prune(self, keep: int) -> None:
        keep = max(2, min(int(keep or 20), 500))
        head = self.head()
        regular = [item for item in self.list_versions() if not item.get("conflict")]
        for item in regular[keep:]:
            if item["id"] != head:
                self._to_trash(item["id"])

    def _to_trash(self, version_id: str) -> None:
        for source in (self._blob_path(version_id), self._meta_path(version_id)):
            if source.exists():
                os.replace(source, self.trash_dir / source.name)

    def _purge_trash(self) -> None:
        cutoff = time.time() - TRASH_RETENTION_SECONDS
        for path in self.trash_dir.iterdir():
            try:
                if path.stat().st_mtime < cutoff:
                    path.unlink()
            except OSError:
                pass

    def delete(self, version_id: str) -> None:
        with self.lock:
            self.get_version(version_id)
            if version_id == self.head():
                raise VaultError("VAULT_HEAD_PROTECTED", "不能删除当前最新的远程版本", 409)
            self._to_trash(version_id)

    def restore_from_trash(self, version_id: str) -> dict[str, Any]:
        with self.lock:
            self.check_id(version_id)
            blob = self._blob_path(version_id, self.trash_dir)
            meta_path = self._meta_path(version_id, self.trash_dir)
            if not blob.exists() or not meta_path.exists():
                raise VaultError("VAULT_VERSION_NOT_FOUND", "回收站中没有该版本", 404)
            os.replace(blob, self._blob_path(version_id))
            os.replace(meta_path, self._meta_path(version_id))
            return self._read_meta(self._meta_path(version_id)) or {}

    def list_trash(self) -> list[dict[str, Any]]:
        items = []
        for path in self.trash_dir.glob("*.json"):
            meta = self._read_meta(path)
            if meta:
                items.append(meta)
        items.sort(key=lambda item: item.get("created_at", ""), reverse=True)
        return items

    # -- passphrase check blob ----------------------------------------------
    def get_check(self) -> bytes | None:
        path = self.directory / "check.bin"
        return path.read_bytes() if path.exists() else None

    def set_check(self, data: bytes) -> None:
        with self.lock:
            path = self.directory / "check.bin"
            if path.exists():
                raise VaultError("VAULT_CHECK_EXISTS", "保管库口令校验已存在", 409)
            path.write_bytes(data)

    def disk_usage(self) -> int:
        total = 0
        for path in self.directory.rglob("*"):
            if path.is_file():
                total += path.stat().st_size
        return total

    def wipe_staging(self) -> None:
        shutil.rmtree(self.staging_dir, ignore_errors=True)
        self.staging_dir.mkdir(parents=True, exist_ok=True)


_VAULTS: dict[str, Vault] = {}
_VAULTS_LOCK = threading.Lock()


def get_vault(directory: Path) -> Vault:
    key = str(Path(directory).resolve())
    with _VAULTS_LOCK:
        vault = _VAULTS.get(key)
        if vault is None:
            vault = Vault(Path(key))
            _VAULTS[key] = vault
        return vault
