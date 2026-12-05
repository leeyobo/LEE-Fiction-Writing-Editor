"""SQLite snapshot, retention and recovery helpers.

The desktop app keeps the live database in the Tauri application-data folder.
Snapshots are normal, integrity-checked SQLite databases plus a small JSON
sidecar.  Keeping the implementation independent from FastAPI makes recovery
usable from tests and future command-line maintenance tools as well.
"""

from __future__ import annotations

import json
import os
import shutil
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from threading import RLock
from typing import Callable
from uuid import uuid4


RETENTION_LIMITS = {
    "operational": 10,
    "exit": 5,
    "autosave": 20,
    "daily": 7,
    "weekly": 4,
}
OPERATIONAL_REASONS = {"startup", "before_destructive", "before_import"}
BACKUP_SETTINGS_FILE = "backup-settings.json"


def backup_settings_path(database_path: Path) -> Path:
    return Path(database_path).parent / BACKUP_SETTINGS_FILE


def get_backup_settings(database_path: Path) -> dict:
    """Return persisted desktop backup preferences with safe defaults."""
    settings_path = backup_settings_path(database_path)
    payload: dict = {}
    if settings_path.is_file():
        try:
            loaded = json.loads(settings_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                payload = loaded
        except (OSError, json.JSONDecodeError, TypeError):
            pass
    interval = payload.get("automatic_interval_minutes", 5)
    try:
        interval = int(interval)
    except (TypeError, ValueError):
        interval = 5
    automatic_enabled = bool(payload.get("automatic_enabled", True))
    return {
        "backup_directory": str(payload.get("backup_directory", "")).strip(),
        "automatic_enabled": automatic_enabled,
        "on_change_enabled": bool(payload.get("on_change_enabled", automatic_enabled)),
        "exit_enabled": bool(payload.get("exit_enabled", True)),
        "startup_enabled": bool(payload.get("startup_enabled", True)),
        "max_backups": _normalize_max_backups(payload.get("max_backups", 0)),
        "before_import_enabled": bool(payload.get("before_import_enabled", True)),
        "automatic_interval_minutes": min(10080, max(1, interval)),
    }


def _normalize_max_backups(value) -> int:
    try:
        return min(1000, max(0, int(value)))
    except (TypeError, ValueError):
        return 0


def save_backup_settings(database_path: Path, **changes) -> dict:
    """Merge and atomically persist backup preferences."""
    settings = get_backup_settings(database_path)
    settings.update(changes)
    settings_path = backup_settings_path(database_path)
    settings_path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path = settings_path.with_suffix(".json.tmp")
    temporary_path.write_text(
        json.dumps(settings, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    os.replace(temporary_path, settings_path)
    return get_backup_settings(database_path)


def _saved_backup_directory(database_path: Path) -> Path | None:
    configured = get_backup_settings(database_path)["backup_directory"]
    return Path(configured) if configured else None


def backup_directory(database_path: Path) -> Path:
    saved = _saved_backup_directory(database_path)
    if saved:
        return saved
    configured = os.getenv("LEE_BACKUP_DIR", "").strip()
    return Path(configured) if configured else database_path.parent / "backups"


def set_backup_directory(database_path: Path, directory: Path, *, copy_existing: bool = True) -> dict:
    database_path = Path(database_path)
    requested = Path(directory).expanduser()
    if not requested.is_absolute():
        raise ValueError("备份位置必须是绝对路径")
    destination = requested.resolve()
    if destination == database_path.resolve() or destination == database_path.parent.resolve():
        raise ValueError("备份位置不能是数据库文件或数据库所在目录")
    destination.mkdir(parents=True, exist_ok=True)

    probe = destination / f".leeroboer-write-test-{uuid4().hex}.tmp"
    try:
        probe.write_bytes(b"leeroboer backup location test")
    finally:
        probe.unlink(missing_ok=True)

    source = backup_directory(database_path).resolve()
    copied = 0
    if copy_existing and source != destination and source.is_dir():
        for source_file in source.iterdir():
            if source_file.suffix.lower() not in {".db", ".json"} or not source_file.is_file():
                continue
            target_file = destination / source_file.name
            if target_file.exists():
                continue
            shutil.copy2(source_file, target_file)
            copied += 1

    save_backup_settings(database_path, backup_directory=str(destination))
    return {
        "backup_directory": str(destination),
        "previous_directory": str(source),
        "copied_files": copied,
    }


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _paths(directory: Path, snapshot_id: str) -> tuple[Path, Path]:
    return directory / f"{snapshot_id}.db", directory / f"{snapshot_id}.json"


def _safe_snapshot_id(snapshot_id: str) -> str:
    value = str(snapshot_id or "")
    if not value or any(character not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_" for character in value):
        raise ValueError("无效的备份标识")
    return value


def integrity_check(path: Path) -> bool:
    if not path.is_file():
        return False
    try:
        connection = sqlite3.connect(str(path), timeout=10)
        try:
            result = connection.execute("PRAGMA integrity_check").fetchone()
            return bool(result and str(result[0]).lower() == "ok")
        finally:
            connection.close()
    except sqlite3.DatabaseError:
        return False


def _database_counts(path: Path) -> dict[str, int]:
    counts = {"project_count": 0, "volume_count": 0, "chapter_count": 0, "map_count": 0}
    table_keys = {
        "projects": "project_count",
        "volumes": "volume_count",
        "chapters": "chapter_count",
        "story_maps": "map_count",
    }
    connection = sqlite3.connect(str(path), timeout=10)
    try:
        existing = {
            row[0]
            for row in connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
        }
        for table, key in table_keys.items():
            if table in existing:
                counts[key] = int(connection.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0])
    finally:
        connection.close()
    return counts


def _write_metadata(path: Path, metadata: dict) -> None:
    temporary_path = path.with_suffix(".json.tmp")
    temporary_path.write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(temporary_path, path)


def create_snapshot(
    database_path: Path,
    lock: RLock,
    *,
    reason: str,
    label: str = "",
) -> dict:
    database_path = Path(database_path)
    if not database_path.is_file():
        raise FileNotFoundError("本地数据库尚未创建")
    created = _utc_now()
    snapshot_id = f"{created.strftime('%Y%m%dT%H%M%S%fZ')}-{uuid4().hex[:8]}"

    with lock:
        # Resolve the configured directory while holding the same lock used by
        # directory changes. This prevents an automatic snapshot from being
        # split across the old and new locations.
        directory = backup_directory(database_path)
        directory.mkdir(parents=True, exist_ok=True)
        snapshot_path, metadata_path = _paths(directory, snapshot_id)
        temporary_path = snapshot_path.with_suffix(".db.tmp")
        source = sqlite3.connect(str(database_path), timeout=30)
        target = sqlite3.connect(str(temporary_path), timeout=30)
        try:
            source.backup(target)
        finally:
            target.close()
            source.close()
        if not integrity_check(temporary_path):
            temporary_path.unlink(missing_ok=True)
            raise RuntimeError("快照完整性检查失败")
        os.replace(temporary_path, snapshot_path)

    metadata = {
        "id": snapshot_id,
        "created_at": created.isoformat(),
        "reason": reason,
        "label": label.strip(),
        "size_bytes": snapshot_path.stat().st_size,
        "verified_size": snapshot_path.stat().st_size,
        "verified_mtime_ns": snapshot_path.stat().st_mtime_ns,
        "integrity_ok": True,
        **_database_counts(snapshot_path),
    }
    _write_metadata(metadata_path, metadata)
    return metadata


def _metadata_for(database_file: Path) -> dict | None:
    snapshot_id = database_file.stem
    metadata_path = database_file.with_suffix(".json")
    try:
        metadata = json.loads(metadata_path.read_text(encoding="utf-8")) if metadata_path.is_file() else {}
    except (OSError, json.JSONDecodeError):
        metadata = {}
    try:
        file_stat = database_file.stat()
        created_fallback = datetime.fromtimestamp(file_stat.st_mtime, timezone.utc).isoformat()
        cached_integrity_is_current = (
            metadata.get("verified_size") == file_stat.st_size
            and metadata.get("verified_mtime_ns") == file_stat.st_mtime_ns
            and isinstance(metadata.get("integrity_ok"), bool)
        )
        integrity_ok = metadata.get("integrity_ok") if cached_integrity_is_current else integrity_check(database_file)
        metadata.update({
            "id": snapshot_id,
            "created_at": metadata.get("created_at") or created_fallback,
            "reason": metadata.get("reason") or "manual",
            "label": metadata.get("label") or "",
            "size_bytes": file_stat.st_size,
            "verified_size": file_stat.st_size,
            "verified_mtime_ns": file_stat.st_mtime_ns,
            "integrity_ok": integrity_ok,
        })
        for key in ("project_count", "volume_count", "chapter_count", "map_count"):
            metadata[key] = int(metadata.get(key, 0) or 0)
        if not cached_integrity_is_current:
            _write_metadata(metadata_path, metadata)
        return metadata
    except OSError:
        return None


def list_snapshots(database_path: Path) -> list[dict]:
    directory = backup_directory(Path(database_path))
    if not directory.is_dir():
        return []
    snapshots = [item for path in directory.glob("*.db") if (item := _metadata_for(path))]
    return sorted(snapshots, key=lambda item: item.get("created_at", ""), reverse=True)


def delete_snapshot(database_path: Path, snapshot_id: str) -> None:
    snapshot_id = _safe_snapshot_id(snapshot_id)
    snapshot_path, metadata_path = _paths(backup_directory(Path(database_path)), snapshot_id)
    if not snapshot_path.is_file():
        raise FileNotFoundError("备份不存在")
    snapshot_path.unlink()
    metadata_path.unlink(missing_ok=True)


def snapshot_file(database_path: Path, snapshot_id: str) -> Path:
    snapshot_id = _safe_snapshot_id(snapshot_id)
    path, _ = _paths(backup_directory(Path(database_path)), snapshot_id)
    if not path.is_file():
        raise FileNotFoundError("备份不存在")
    return path


def prune_snapshots(database_path: Path) -> list[str]:
    snapshots = list_snapshots(database_path)
    groups = {
        "operational": [item for item in snapshots if item["reason"] in OPERATIONAL_REASONS],
        "exit": [item for item in snapshots if item["reason"] == "exit"],
        "autosave": [item for item in snapshots if item["reason"] == "autosave"],
        "daily": [item for item in snapshots if item["reason"] == "daily"],
        "weekly": [item for item in snapshots if item["reason"] == "weekly"],
    }
    deleted: list[str] = []
    for group, items in groups.items():
        for item in items[RETENTION_LIMITS[group]:]:
            delete_snapshot(database_path, item["id"])
            deleted.append(item["id"])
    # Optional global cap chosen by the user: keep only the newest N snapshots
    # of any kind. 0 means no global cap.
    max_backups = get_backup_settings(database_path)["max_backups"]
    if max_backups > 0:
        removed = set(deleted)
        remaining = [item for item in snapshots if item["id"] not in removed]
        for item in remaining[max_backups:]:
            delete_snapshot(database_path, item["id"])
            deleted.append(item["id"])
    return deleted


def ensure_automatic_snapshots(database_path: Path, lock: RLock, *, startup: bool = True) -> list[dict]:
    """Create startup, daily and weekly recovery points for desktop sessions."""
    existing = list_snapshots(database_path)
    current = _utc_now()
    created = []
    if startup:
        created.append(create_snapshot(database_path, lock, reason="startup", label="应用启动"))
    today = current.date().isoformat()
    if not any(item["reason"] == "daily" and item["created_at"][:10] == today for item in existing):
        created.append(create_snapshot(database_path, lock, reason="daily", label="每日自动备份"))
    iso_year, iso_week, _ = current.isocalendar()
    weekly_prefix = f"{iso_year}-W{iso_week:02d}"
    has_weekly = False
    for item in existing:
        if item["reason"] != "weekly":
            continue
        try:
            item_date = datetime.fromisoformat(item["created_at"]).date()
            item_year, item_week, _ = item_date.isocalendar()
            has_weekly = f"{item_year}-W{item_week:02d}" == weekly_prefix
        except (TypeError, ValueError):
            pass
        if has_weekly:
            break
    if not has_weekly:
        created.append(create_snapshot(database_path, lock, reason="weekly", label="每周自动备份"))
    prune_snapshots(database_path)
    return created


def describe_database(path: Path, *, project_limit: int = 200) -> dict:
    """Summarise projects and totals in a SQLite database without modifying it."""
    connection = sqlite3.connect(str(path), timeout=10)
    try:
        connection.execute("PRAGMA query_only = ON")
        existing = {
            row[0]
            for row in connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
        }
        totals = {
            "project_count": 0, "volume_count": 0, "chapter_count": 0,
            "map_count": 0, "character_count": 0,
        }
        for table, key in (("projects", "project_count"), ("volumes", "volume_count"),
                           ("chapters", "chapter_count"), ("story_maps", "map_count")):
            if table in existing:
                totals[key] = int(connection.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0])
        if "chapters" in existing:
            totals["character_count"] = int(
                connection.execute("SELECT COALESCE(SUM(LENGTH(content)), 0) FROM chapters").fetchone()[0]
            )
        projects: list[dict] = []
        if "projects" in existing:
            rows = connection.execute(
                "SELECT id, title, updated_at FROM projects ORDER BY updated_at DESC, title LIMIT ?",
                (project_limit,),
            ).fetchall()
            for project_id, title, updated_at in rows:
                entry = {"title": title, "updated_at": updated_at}
                for table, key in (("volumes", "volume_count"), ("chapters", "chapter_count"),
                                   ("story_maps", "map_count")):
                    entry[key] = int(connection.execute(
                        f"SELECT COUNT(*) FROM {table} WHERE project_id = ?", (project_id,)
                    ).fetchone()[0]) if table in existing else 0
                entry["character_count"] = int(connection.execute(
                    "SELECT COALESCE(SUM(LENGTH(content)), 0) FROM chapters WHERE project_id = ?", (project_id,)
                ).fetchone()[0]) if "chapters" in existing else 0
                projects.append(entry)
        return {"projects": projects, "totals": totals, "tables": sorted(existing)}
    finally:
        connection.close()


def preview_snapshot(database_path: Path, snapshot_id: str) -> dict:
    """Describe a snapshot (projects, chapter counts, integrity) before restoring it."""
    path = snapshot_file(database_path, snapshot_id)
    metadata = _metadata_for(path)
    if not metadata:
        raise FileNotFoundError("备份不存在")
    result = {
        "snapshot": metadata,
        "integrity_ok": bool(metadata["integrity_ok"]),
        "restorable": False,
        "projects": [],
        "totals": {
            "project_count": 0, "volume_count": 0, "chapter_count": 0,
            "map_count": 0, "character_count": 0,
        },
    }
    if not result["integrity_ok"]:
        return result
    try:
        description = describe_database(path)
    except sqlite3.DatabaseError:
        result["integrity_ok"] = False
        return result
    result.update(projects=description["projects"], totals=description["totals"])
    result["restorable"] = "projects" in description["tables"] and "chapters" in description["tables"]
    return result


def quarantine_database(database_path: Path) -> Path:
    """Move a damaged database (and SQLite side files) aside without deleting it."""
    database_path = Path(database_path)
    stamp = _utc_now().strftime("%Y%m%dT%H%M%SZ")
    target = database_path.with_name(f"{database_path.stem}.corrupt-{stamp}{database_path.suffix}")
    counter = 1
    while target.exists():
        counter += 1
        target = database_path.with_name(f"{database_path.stem}.corrupt-{stamp}-{counter}{database_path.suffix}")
    os.replace(database_path, target)
    for suffix in ("-wal", "-shm", "-journal"):
        side_file = Path(f"{database_path}{suffix}")
        if side_file.exists():
            os.replace(side_file, Path(f"{target}{suffix}"))
    return target


def import_package_as_snapshot(
    database_path: Path,
    lock: RLock,
    package_path: Path,
    *,
    label: str = "",
    extra: dict | None = None,
) -> dict:
    """Validate a .leeproj package and store its database as an importable snapshot.

    The live database is never touched; the user restores the imported snapshot
    through the normal preview-and-confirm flow.
    """
    from . import leeproj

    database_path = Path(database_path)
    created = _utc_now()
    snapshot_id = f"{created.strftime('%Y%m%dT%H%M%S%fZ')}-{uuid4().hex[:8]}"
    with lock:
        directory = backup_directory(database_path)
        directory.mkdir(parents=True, exist_ok=True)
        snapshot_path, metadata_path = _paths(directory, snapshot_id)
        temporary_path = snapshot_path.with_suffix(".db.tmp")
        try:
            manifest = leeproj.read_package(Path(package_path), temporary_path)
            if not integrity_check(temporary_path):
                raise leeproj.PackageError("PACKAGE_DATABASE_CORRUPT", "备份包中的数据库未通过完整性检查")
            try:
                description = describe_database(temporary_path, project_limit=0)
            except sqlite3.DatabaseError as error:
                raise leeproj.PackageError("PACKAGE_DATABASE_CORRUPT", "备份包中的数据库无法读取") from error
            if "projects" not in description["tables"] or "chapters" not in description["tables"]:
                raise leeproj.PackageError("PACKAGE_NOT_LEEROBOER", "备份包不包含 leeroboer 作品数据")
            os.replace(temporary_path, snapshot_path)
        finally:
            temporary_path.unlink(missing_ok=True)

    source = manifest.get("source") if isinstance(manifest.get("source"), dict) else {}
    stat = snapshot_path.stat()
    metadata = {
        "id": snapshot_id,
        "created_at": created.isoformat(),
        "reason": "imported",
        "label": (label.strip() or "导入的备份包")[:120],
        "source_created_at": str(source.get("created_at") or manifest.get("created_at") or ""),
        "size_bytes": stat.st_size,
        "verified_size": stat.st_size,
        "verified_mtime_ns": stat.st_mtime_ns,
        "integrity_ok": True,
        **_database_counts(snapshot_path),
        **(extra or {}),
    }
    _write_metadata(metadata_path, metadata)
    return metadata


def restore_snapshot(
    database_path: Path,
    lock: RLock,
    snapshot_id: str,
    *,
    initialize: Callable[[], None],
    current_is_damaged: bool = False,
) -> tuple[dict, dict | None, str | None]:
    """Replace the live database with a verified snapshot.

    Returns (restored snapshot, protection snapshot, quarantined database path).
    A healthy database is protected with a snapshot first; a damaged one cannot be
    snapshotted, so it is moved aside (never deleted) instead.
    """
    database_path = Path(database_path)
    selected_path = snapshot_file(database_path, snapshot_id)
    selected_metadata = _metadata_for(selected_path)
    if not selected_metadata or not selected_metadata["integrity_ok"]:
        raise ValueError("所选备份已损坏，无法恢复")

    protection = None
    if not current_is_damaged:
        protection = create_snapshot(
            database_path,
            lock,
            reason="before_restore",
            label=f"恢复 {selected_metadata['created_at']} 前的保护快照",
        )
    temporary_path = database_path.with_suffix(".restore.tmp")
    quarantined: Path | None = None
    with lock:
        shutil.copy2(selected_path, temporary_path)
        if not integrity_check(temporary_path):
            temporary_path.unlink(missing_ok=True)
            raise ValueError("所选备份已损坏，无法恢复")
        if current_is_damaged and database_path.exists():
            quarantined = quarantine_database(database_path)
        for suffix in ("-wal", "-shm", "-journal"):
            Path(f"{database_path}{suffix}").unlink(missing_ok=True)
        os.replace(temporary_path, database_path)
        initialize()
    return selected_metadata, protection, str(quarantined) if quarantined else None
