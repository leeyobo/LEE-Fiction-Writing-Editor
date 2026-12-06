"""客户端远程备份同步：加密后上传到用户自己的服务器，并可下载恢复。

本地数据库始终是主要数据源；服务器只保存加密后的 .leeproj 备份版本。
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import socket
import sqlite3
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path
from threading import RLock
from typing import Any

from . import leeproj, vaultcrypto
from .backups import integrity_check

CONFIG_FILE = "remote-sync.json"
CHUNK = 1024 * 1024
AUTOMATIC_TRIGGERS = {"auto", "scheduled", "change", "startup", "exit", "before_import"}


class RemoteError(Exception):
    def __init__(self, code: str, message: str, status: int = 400, params: dict | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status
        self.params = params or {}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


# -- config ---------------------------------------------------------------
def config_path(database_path: Path) -> Path:
    return Path(database_path).parent / CONFIG_FILE


def _defaults() -> dict[str, Any]:
    return {
        "server_url": "",
        "api_key": "",
        "device_id": uuid.uuid4().hex,
        "device_name": socket.gethostname()[:60] or "device",
        "auto_upload": True,
        "scheduled_upload_enabled": True,
        "on_change_upload_enabled": False,
        "exit_upload_enabled": False,
        "startup_upload_enabled": False,
        "before_import_upload_enabled": False,
        "interval_minutes": 30,
        "keep_versions": 20,
        "last_synced_version": "",
        "last_upload_at": "",
        "last_error": "",
        "last_uploaded_digest": "",
        "conflict": None,
    }


def load_config(database_path: Path) -> dict[str, Any]:
    config = _defaults()
    path = config_path(database_path)
    if path.is_file():
        try:
            loaded = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                config.update({key: loaded[key] for key in config if key in loaded})
                if "scheduled_upload_enabled" not in loaded and "auto_upload" in loaded:
                    config["scheduled_upload_enabled"] = bool(loaded["auto_upload"])
        except (OSError, ValueError):
            pass
    config["auto_upload"] = bool(config["scheduled_upload_enabled"])
    return config


def save_config(database_path: Path, config: dict[str, Any]) -> None:
    path = config_path(database_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(config, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(temporary, path)
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def is_configured(config: dict[str, Any]) -> bool:
    return bool(config["server_url"] and config["api_key"])


def public_config(config: dict[str, Any]) -> dict[str, Any]:
    return {
        "server_url": config["server_url"],
        "has_api_key": bool(config["api_key"]),
        "device_id": config["device_id"],
        "device_name": config["device_name"],
        "auto_upload": bool(config["scheduled_upload_enabled"]),
        "scheduled_upload_enabled": bool(config["scheduled_upload_enabled"]),
        "on_change_upload_enabled": bool(config["on_change_upload_enabled"]),
        "exit_upload_enabled": bool(config["exit_upload_enabled"]),
        "startup_upload_enabled": bool(config["startup_upload_enabled"]),
        "before_import_upload_enabled": bool(config["before_import_upload_enabled"]),
        "interval_minutes": config["interval_minutes"],
        "keep_versions": config["keep_versions"],
        "configured": is_configured(config),
    }


def normalize_url(value: str) -> str:
    value = (value or "").strip().rstrip("/")
    parsed = urllib.parse.urlparse(value)
    if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or parsed.password:
        raise RemoteError("REMOTE_URL_INVALID", "服务器地址必须是 http:// 或 https:// 开头，且不能包含账号密码")
    if parsed.query or parsed.fragment:
        raise RemoteError("REMOTE_URL_INVALID", "服务器地址不能包含查询参数")
    return value


def update_config(database_path: Path, payload: dict[str, Any]) -> dict[str, Any]:
    config = load_config(database_path)
    before = (config["server_url"], config["api_key"])
    if payload.get("server_url") is not None:
        config["server_url"] = normalize_url(payload["server_url"])
    if payload.get("api_key") is not None:
        config["api_key"] = str(payload["api_key"]).strip()
    if payload.get("device_name") is not None:
        config["device_name"] = str(payload["device_name"]).strip()[:60] or config["device_name"]
    if payload.get("auto_upload") is not None:
        config["scheduled_upload_enabled"] = bool(payload["auto_upload"])
    for key in (
        "scheduled_upload_enabled",
        "on_change_upload_enabled",
        "exit_upload_enabled",
        "startup_upload_enabled",
        "before_import_upload_enabled",
    ):
        if payload.get(key) is not None:
            config[key] = bool(payload[key])
    config["auto_upload"] = bool(config["scheduled_upload_enabled"])
    if payload.get("interval_minutes") is not None:
        config["interval_minutes"] = max(5, min(int(payload["interval_minutes"]), 1440))
    if payload.get("keep_versions") is not None:
        config["keep_versions"] = max(2, min(int(payload["keep_versions"]), 200))
    if (config["server_url"], config["api_key"]) != before:
        config.update(last_synced_version="", last_uploaded_digest="", conflict=None, last_error="")
    save_config(database_path, config)
    mark_dirty()
    return config


def clear_config(database_path: Path) -> None:
    config = load_config(database_path)
    fresh = _defaults()
    fresh["device_id"] = config["device_id"]
    fresh["device_name"] = config["device_name"]
    save_config(database_path, fresh)


# -- HTTP -----------------------------------------------------------------
class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):  # noqa: D401
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


def _http(config, method, path, *, query=None, data=None, headers=None, timeout=60):
    url = config["server_url"] + path
    if query:
        url += "?" + urllib.parse.urlencode(query)
    request = urllib.request.Request(url, data=data, method=method)
    request.add_header("User-Agent", "leeroboer-sync")
    if config["api_key"]:
        request.add_header("Authorization", f"Bearer {config['api_key']}")
    for key, value in (headers or {}).items():
        request.add_header(key, value)
    try:
        return _OPENER.open(request, timeout=timeout)
    except urllib.error.HTTPError as error:
        raise _translate_http_error(error) from error
    except (urllib.error.URLError, OSError, TimeoutError) as error:
        raise RemoteError("REMOTE_UNREACHABLE", f"无法连接服务器：{getattr(error, 'reason', error)}", 502) from error


def _translate_http_error(error: urllib.error.HTTPError) -> RemoteError:
    code, message, params = "", "", {}
    try:
        detail = json.loads(error.read(65536).decode("utf-8", "replace")).get("detail")
        if isinstance(detail, dict):
            code, message, params = detail.get("code", ""), detail.get("message", ""), detail.get("params") or {}
        elif isinstance(detail, str):
            message = detail
    except (ValueError, AttributeError):
        pass
    if error.code in (401, 403) and not code:
        return RemoteError("REMOTE_AUTH_FAILED", "服务器拒绝了访问，请检查 API Key", 502)
    if 300 <= error.code < 400:
        return RemoteError("REMOTE_URL_INVALID", "服务器返回了重定向，请直接填写最终地址", 502)
    if error.code == 404 and not code:
        return RemoteError("REMOTE_SERVER_NOT_VAULT", "该地址不是 leeroboer 备份服务器", 502)
    return RemoteError(code or "REMOTE_SERVER_ERROR", message or f"服务器返回错误 {error.code}", 502, params)


def _json(config, method, path, **kwargs) -> Any:
    with _http(config, method, path, **kwargs) as response:
        raw = response.read(8 * 1024 * 1024)
    try:
        return json.loads(raw.decode("utf-8"))
    except ValueError as error:
        raise RemoteError("REMOTE_SERVER_NOT_VAULT", "该地址不是 leeroboer 备份服务器", 502) from error


def _require(config: dict[str, Any]) -> None:
    if not is_configured(config):
        raise RemoteError("REMOTE_NOT_CONFIGURED", "尚未配置远程服务器与 API Key")


def connect(database_path: Path) -> dict[str, Any]:
    config = load_config(database_path)
    _require(config)
    info = _json(config, "GET", "/api/vault")
    return info


def list_versions(database_path: Path) -> list[dict[str, Any]]:
    config = load_config(database_path)
    _require(config)
    data = _json(config, "GET", "/api/vault/versions")
    items = data.get("versions", [])
    for item in items:
        item["is_last_synced"] = item["id"] == config["last_synced_version"]
        item["is_this_device"] = item.get("device_id") == config["device_id"]
    return items


def delete_version(database_path: Path, version_id: str) -> None:
    config = load_config(database_path)
    _require(config)
    _http(config, "DELETE", f"/api/vault/versions/{urllib.parse.quote(version_id, safe='')}").close()


# -- upload ---------------------------------------------------------------
_UPLOAD_LOCK = threading.Lock()
_DIRTY = {"value": True, "serial": 0, "changed_at": 0.0}


def mark_dirty() -> None:
    _DIRTY["value"] = True
    _DIRTY["serial"] += 1
    _DIRTY["changed_at"] = time.monotonic()


def _set_error(database_path: Path, message: str) -> None:
    config = load_config(database_path)
    config["last_error"] = message
    save_config(database_path, config)


def upload_now(
    database_path: Path,
    lock: RLock,
    *,
    force: bool = False,
    trigger: str = "manual",
    api_version: str = "",
    source_database_path: Path | None = None,
    snapshot_meta: dict[str, Any] | None = None,
    advance_head: bool = True,
) -> dict[str, Any]:
    database_path = Path(database_path)
    source_database_path = Path(source_database_path) if source_database_path else database_path
    snapshot_meta = dict(snapshot_meta or {})
    source_is_live = source_database_path.resolve() == database_path.resolve()
    config = load_config(database_path)
    _require(config)
    if config["conflict"] and not force:
        raise RemoteError("REMOTE_CONFLICT_PENDING", "存在尚未处理的同步冲突，请先处理冲突", 409)
    if not _UPLOAD_LOCK.acquire(blocking=False):
        raise RemoteError("REMOTE_BUSY", "正在上传，请稍后再试", 409)
    serial = _DIRTY["serial"]
    try:
        with tempfile.TemporaryDirectory(prefix="lee-sync-") as work_name:
            work = Path(work_name)
            copy = work / "database.sqlite"
            with lock:
                source = sqlite3.connect(source_database_path)
                target = sqlite3.connect(copy)
                try:
                    source.backup(target)
                finally:
                    target.close()
                    source.close()
            if not integrity_check(copy):
                raise RemoteError("REMOTE_LOCAL_DAMAGED", "本地数据库未通过完整性检查，已取消上传", 409)
            digest = leeproj.sha256_file(copy)
            content_digest = leeproj.sha256_file(source_database_path) if not source_is_live else digest
            if trigger in {"auto", "scheduled", "change", "exit"} and not force and digest == config["last_uploaded_digest"]:
                _DIRTY["value"] = _DIRTY["serial"] != serial
                return {"skipped": True}
            if trigger in AUTOMATIC_TRIGGERS and not config["last_synced_version"] and _json(config, "GET", "/api/vault").get("head"):
                raise RemoteError(
                    "REMOTE_NEEDS_DECISION",
                    "服务器上已有备份：请先下载并恢复，或手动上传一次以保留冲突副本",
                    409,
                )
            package = work / "package.leeproj"
            source_label = str(snapshot_meta.get("label") or "").strip()
            source_reason = str(snapshot_meta.get("reason") or (trigger if source_is_live else "manual"))[:80]
            source_created_at = str(snapshot_meta.get("created_at") or _now())[:80]
            source_snapshot_id = str(snapshot_meta.get("id") or "")[:120]
            leeproj.build_package(
                copy,
                {
                    "id": source_snapshot_id,
                    "created_at": source_created_at,
                    "reason": source_reason,
                    "label": source_label or "远程同步",
                },
                package,
                api_version=api_version,
            )
            encrypted = work / "package.enc"
            vaultcrypto.encrypt_file(config["api_key"], package, encrypted)
            size = encrypted.stat().st_size
            sha = leeproj.sha256_file(encrypted)
            query = {
                "parent": config["last_synced_version"],
                "device_id": config["device_id"],
                "device_name": config["device_name"],
                "label": source_label or {
                    "auto": "自动同步",
                    "scheduled": "远程定时备份",
                    "change": "远程修改后备份",
                    "startup": "远程启动备份",
                    "exit": "远程退出备份",
                    "before_import": "远程导入前备份",
                }.get(trigger, "手动上传"),
                "source_snapshot_id": source_snapshot_id,
                "source_created_at": source_created_at,
                "source_reason": source_reason,
                "content_sha256": content_digest,
                "preserve_head": "0" if advance_head else "1",
                "keep": config["keep_versions"],
                "force": "1" if force else "0",
            }
            with open(encrypted, "rb") as handle:
                with _http(
                    config,
                    "POST",
                    "/api/vault/versions",
                    query=query,
                    data=handle,
                    headers={
                        "Content-Type": "application/octet-stream",
                        "Content-Length": str(size),
                        "X-Content-SHA256": sha,
                    },
                    timeout=600,
                ) as response:
                    result = json.loads(response.read(1024 * 1024).decode("utf-8"))
        config = load_config(database_path)
        version = result["version"]
        config["last_error"] = ""
        config["last_upload_at"] = version["created_at"]
        config["last_uploaded_digest"] = digest
        if result["conflict"]:
            config["conflict"] = {"version_id": version["id"], "head": result["head"], "at": _now()}
        else:
            config["last_synced_version"] = result.get("head") or version["id"]
            config["conflict"] = None
        save_config(database_path, config)
        _DIRTY["value"] = (_DIRTY["serial"] != serial) if source_is_live else True
        return {"skipped": False, "conflict": result["conflict"], "version": version}
    except RemoteError as error:
        _set_error(database_path, error.message)
        raise
    except vaultcrypto.CryptoError as error:
        _set_error(database_path, error.message)
        raise RemoteError(error.code, error.message) from error
    finally:
        _UPLOAD_LOCK.release()


# -- download -------------------------------------------------------------
def download_version_package(database_path: Path, version_id: str, destination: Path) -> dict[str, Any]:
    """Download + verify + decrypt a version into a .leeproj file at ``destination``."""
    config = load_config(database_path)
    _require(config)
    quoted = urllib.parse.quote(version_id, safe="")
    versions = {item["id"]: item for item in _json(config, "GET", "/api/vault/versions").get("versions", [])}
    meta = versions.get(version_id)
    if not meta:
        raise RemoteError("VAULT_VERSION_NOT_FOUND", "远程版本不存在", 404)
    with tempfile.TemporaryDirectory(prefix="lee-dl-") as work_name:
        encrypted = Path(work_name) / "download.enc"
        digest = hashlib.sha256()
        with _http(config, "GET", f"/api/vault/versions/{quoted}/download", timeout=600) as response:
            with open(encrypted, "wb") as handle:
                while True:
                    chunk = response.read(CHUNK)
                    if not chunk:
                        break
                    digest.update(chunk)
                    handle.write(chunk)
        if digest.hexdigest() != meta.get("sha256"):
            raise RemoteError("REMOTE_DOWNLOAD_CORRUPT", "下载的数据校验失败，请重试", 502)
        try:
            vaultcrypto.decrypt_file(config["api_key"], encrypted, destination)
        except vaultcrypto.CryptoError as error:
            raise RemoteError(
                "REMOTE_API_KEY_DECRYPT_FAILED",
                "无法使用当前 API Key 解密此版本；它可能是旧加密口令创建的历史备份",
            ) from error
    return meta


def adopt_version(database_path: Path, lock: RLock, version_id: str) -> None:
    """Record that the local database now equals the given remote version."""
    config = load_config(database_path)
    if not is_configured(config):
        return
    config["last_synced_version"] = version_id
    config["conflict"] = None
    config["last_uploaded_digest"] = ""
    save_config(database_path, config)
    _DIRTY["value"] = False


# -- conflict resolution ---------------------------------------------------
_TABLES = (
    ("projects", "project"),
    ("volumes", "volume"),
    ("story_maps", "map"),
    ("chapters", "chapter"),
    ("nodes", "node"),
    ("edges", "edge"),
    ("node_notes", "note"),
)
_REFERENCES = {
    "project_id": "projects",
    "volume_id": "volumes",
    "map_id": "story_maps",
    "chapter_id": "chapters",
    "node_id": "nodes",
    "source_id": "nodes",
    "target_id": "nodes",
}


def _fingerprint(connection: sqlite3.Connection, schema: str, project_id: str) -> str:
    """Hash every persisted field belonging to a project.

    Conflict detection must include map names, node appearance, connector style,
    pinned-note state, and future columns—not only manuscript text.  Reading the
    complete rows also keeps this check aligned with schema migrations without a
    second hand-maintained column list.
    """
    digest = hashlib.sha256()
    for table, _prefix in _TABLES:
        where = "id = ?" if table == "projects" else "project_id = ?"
        digest.update(table.encode("ascii"))
        for row in connection.execute(
            f"SELECT * FROM {schema}.{table} WHERE {where} ORDER BY id", (project_id,)
        ):
            digest.update(json.dumps(list(row), ensure_ascii=False, default=str).encode("utf-8"))
    return digest.hexdigest()


def merge_remote_copies(database_path: Path, lock: RLock, remote_database: Path, *, device_name: str) -> dict[str, int]:
    """Add the remote library's differing projects to the live database as copies.

    Projects that only exist remotely are restored under their own ids; projects whose
    content differs from the local one of the same id become new "conflict copy"
    projects. Nothing local is modified or deleted.
    """
    added, copies = 0, 0
    stamp = datetime.now().strftime("%Y-%m-%d %H:%M")
    suffix = f"（冲突副本 · {device_name[:20]} · {stamp}）"
    with lock:
        connection = sqlite3.connect(database_path, timeout=10)
        connection.row_factory = sqlite3.Row
        try:
            connection.execute("PRAGMA foreign_keys = ON")
            connection.execute("ATTACH DATABASE ? AS remote", (str(remote_database),))
            local_ids = {row[0] for row in connection.execute("SELECT id FROM main.projects")}
            remote_ids = [row[0] for row in connection.execute("SELECT id FROM remote.projects")]
            plans: dict[str, bool] = {}  # project id -> True when it must become a renamed copy
            for project_id in remote_ids:
                if project_id not in local_ids:
                    plans[project_id] = False
                elif _fingerprint(connection, "remote", project_id) != _fingerprint(connection, "main", project_id):
                    plans[project_id] = True
            columns = {
                table: [row["name"] for row in connection.execute(f"PRAGMA main.table_info({table})")]
                for table, _ in _TABLES
            }
            remote_columns = {
                table: {row["name"] for row in connection.execute(f"PRAGMA remote.table_info({table})")}
                for table, _ in _TABLES
            }
            connection.execute("BEGIN")
            try:
                for project_id, as_copy in plans.items():
                    mapping: dict[tuple[str, str], str] = {}
                    for table, prefix in _TABLES:
                        names = [name for name in columns[table] if name in remote_columns[table]]
                        where = "id = ?" if table == "projects" else "project_id = ?"
                        rows = connection.execute(
                            f"SELECT {', '.join(names)} FROM remote.{table} WHERE {where}", (project_id,)
                        ).fetchall()
                        for row in rows:
                            values = dict(row)
                            for column, value in list(values.items()):
                                if column == "id" and as_copy:
                                    new_value = f"{prefix}_{uuid.uuid4().hex}"
                                    mapping[(table, value)] = new_value
                                    values[column] = new_value
                                elif column in _REFERENCES and value is not None and as_copy:
                                    values[column] = mapping.get((_REFERENCES[column], value))
                                if column == "scene_id":
                                    values[column] = None
                            if table == "projects" and as_copy:
                                values["title"] = (str(values["title"])[: max(1, 120 - len(suffix))] + suffix)[:120]
                            connection.execute(
                                f"INSERT INTO main.{table}({', '.join(values)}) VALUES ({', '.join('?' * len(values))})",
                                list(values.values()),
                            )
                    if as_copy:
                        copies += 1
                    else:
                        added += 1
                connection.execute("COMMIT")
            except BaseException:
                connection.execute("ROLLBACK")
                raise
        finally:
            connection.close()
    return {"restored_projects": added, "conflict_copies": copies}


# -- background worker ----------------------------------------------------
_EVENT_SETTING = {
    "startup": "startup_upload_enabled",
    "exit": "exit_upload_enabled",
    "before_import": "before_import_upload_enabled",
}


def upload_for_event(
    database_path: Path,
    lock: RLock,
    *,
    trigger: str,
    api_version: str,
    label: str = "",
) -> dict[str, Any] | None:
    """Upload the live database when the selected lifecycle trigger is enabled."""
    setting = _EVENT_SETTING.get(trigger)
    if not setting:
        raise ValueError(f"unsupported remote upload trigger: {trigger}")
    config = load_config(database_path)
    if not is_configured(config) or not config[setting] or config["conflict"]:
        return None
    if trigger == "exit" and not _DIRTY["value"]:
        return None
    return upload_now(
        database_path,
        lock,
        trigger=trigger,
        api_version=api_version,
        snapshot_meta={"reason": trigger, "label": label},
    )


class SyncWorker:
    def __init__(self, get_database_path, lock: RLock, api_version: str):
        self.get_database_path = get_database_path
        self.lock = lock
        self.api_version = api_version
        self.stop_event = threading.Event()
        self.thread: threading.Thread | None = None
        self.next_scheduled_at = 0.0
        self.retry_at = 0.0
        self.startup_pending = True
        self.failures = 0

    def start(self) -> None:
        if self.thread and self.thread.is_alive():
            return
        self.stop_event.clear()
        self.thread = threading.Thread(target=self._run, name="lee-remote-sync", daemon=True)
        self.thread.start()

    def stop(self) -> None:
        self.stop_event.set()
        if self.thread:
            self.thread.join(timeout=5)

    def reset_schedule(self) -> None:
        self.next_scheduled_at = 0.0
        self.retry_at = 0.0

    def run_cycle(self) -> None:
        path = Path(self.get_database_path())
        config = load_config(path)
        startup_requested = self.startup_pending
        self.startup_pending = False
        if not is_configured(config) or config["conflict"]:
            return
        current = time.monotonic()
        if current < self.retry_at:
            return
        if startup_requested and config["startup_upload_enabled"]:
            self._upload(path, config, trigger="startup", label="应用启动")
            return
        if not _DIRTY["value"]:
            return
        scheduled_due = config["scheduled_upload_enabled"] and (
            self.next_scheduled_at <= 0 or current >= self.next_scheduled_at
        )
        change_due = (
            config["on_change_upload_enabled"]
            and _DIRTY["changed_at"] > 0
            and current - _DIRTY["changed_at"] >= 2
        )
        if not scheduled_due and not change_due:
            return
        self._upload(path, config, trigger="change" if change_due else "scheduled")

    def _upload(self, path: Path, config: dict[str, Any], *, trigger: str, label: str = "") -> None:
        try:
            upload_now(
                path,
                self.lock,
                trigger=trigger,
                api_version=self.api_version,
                snapshot_meta={"reason": trigger, "label": label},
            )
            self.failures = 0
            self.retry_at = 0.0
            self.next_scheduled_at = time.monotonic() + config["interval_minutes"] * 60
        except RemoteError:
            self.failures += 1
            self.retry_at = time.monotonic() + min(config["interval_minutes"] * 60, 60 * 2**self.failures)
        except Exception as error:  # noqa: BLE001 - never kill the worker
            self.failures += 1
            self.retry_at = time.monotonic() + 600
            try:
                _set_error(path, f"{type(error).__name__}: {error}")
            except OSError:
                pass

    def _run(self) -> None:
        while not self.stop_event.wait(1):
            self.run_cycle()
