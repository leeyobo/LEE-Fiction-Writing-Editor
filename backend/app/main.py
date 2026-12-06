import hashlib
import io
import json
import os
import re
import secrets
import sqlite3
import tempfile
import threading
import time
import zipfile
import zlib
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from math import ceil
from pathlib import Path
from typing import List, Literal, Optional
from uuid import uuid4

from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response, status
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool

from . import leeproj, remote_sync
from . import vault as vault_store
from .backups import (
    backup_directory,
    create_snapshot,
    delete_snapshot,
    ensure_startup_snapshot,
    get_backup_settings,
    import_package_as_snapshot,
    integrity_check,
    list_snapshots,
    preview_snapshot,
    prune_snapshots,
    quarantine_database,
    restore_snapshot,
    save_backup_settings,
    set_backup_directory,
    snapshot_file,
)


DATABASE_PATH = Path(os.getenv("LEE_DATABASE_PATH", "./data/lee.db"))
API_KEY = os.getenv("LEE_API_KEY", "").strip()
CORS_ORIGINS = [item.strip() for item in os.getenv("LEE_CORS_ORIGINS", "*").split(",") if item.strip()]

DATABASE_PATH.parent.mkdir(parents=True, exist_ok=True)
DB_LOCK = threading.RLock()
BACKUP_TRIGGER_LOCK = threading.Lock()
REMOTE_MIRROR_PROGRESS_LOCK = threading.Lock()
REMOTE_MIRROR_PROGRESS = {
    "running": False,
    "direction": "",
    "phase": "idle",
    "completed": 0,
    "total": 0,
    "current_label": "",
}
LAST_DESTRUCTIVE_SNAPSHOT_AT = 0.0
BACKUP_STARTUP_ERROR: Optional[str] = None
BACKUP_RUNTIME_ERROR: Optional[str] = None
AUTO_BACKUP_POLL_SECONDS = max(1.0, float(os.getenv("LEE_AUTO_BACKUP_POLL_SECONDS", "1")))
AUTO_BACKUP_IDLE_SECONDS = 2.0
AUTO_BACKUP_DIRTY = False
AUTO_BACKUP_DIRTY_SINCE = 0.0
AUTO_BACKUP_LAST_CHANGE_AT = 0.0
AUTO_BACKUP_LAST_CREATED_AT = 0.0
AUTO_BACKUP_NEXT_RUN_AT = 0.0
AUTO_BACKUP_RETRY_AT = 0.0
AUTO_BACKUP_STOP_EVENT = threading.Event()
AUTO_BACKUP_THREAD: Optional[threading.Thread] = None
MAX_BACKUP_PACKAGE_BYTES = 1024 * 1024 * 1024
# Set to not-ok at startup when the local database cannot be opened. While it is
# not ok only the health, backup and recovery APIs answer, so the user can be
# guided to a restore instead of seeing a crash.
DATABASE_STATE: dict = {"ok": True, "error": None}
RECOVERY_ALLOWED_PREFIXES = ("/api/health", "/api/backups", "/api/recovery")


@contextmanager
def db():
    with DB_LOCK:
        connection = sqlite3.connect(str(DATABASE_PATH), timeout=10)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        try:
            yield connection
            connection.commit()
        finally:
            connection.close()


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid4().hex}"


def desktop_backups_enabled() -> bool:
    return os.getenv("LEE_DESKTOP_MODE", "").strip() == "1"


def mark_automatic_backup_dirty() -> None:
    """Record a successful data mutation for the desktop autosave worker."""
    if not desktop_backups_enabled():
        return
    remote_sync.mark_dirty()
    global AUTO_BACKUP_DIRTY, AUTO_BACKUP_DIRTY_SINCE, AUTO_BACKUP_LAST_CHANGE_AT
    current = time.monotonic()
    with BACKUP_TRIGGER_LOCK:
        if not AUTO_BACKUP_DIRTY:
            AUTO_BACKUP_DIRTY_SINCE = current
        AUTO_BACKUP_DIRTY = True
        AUTO_BACKUP_LAST_CHANGE_AT = current


def automatic_backup_preferences() -> dict:
    if not desktop_backups_enabled():
        return {
            "automatic_enabled": False,
            "on_change_enabled": False,
            "automatic_interval_minutes": 5,
        }
    return get_backup_settings(DATABASE_PATH)


def reset_automatic_backup_timer(*, run_immediately: bool = False) -> None:
    global AUTO_BACKUP_NEXT_RUN_AT
    preferences = automatic_backup_preferences()
    interval_seconds = preferences["automatic_interval_minutes"] * 60
    with BACKUP_TRIGGER_LOCK:
        AUTO_BACKUP_NEXT_RUN_AT = (
            time.monotonic() + (0 if run_immediately else interval_seconds)
            if preferences["automatic_enabled"]
            else 0.0
        )


def automatic_backup_seconds_until_next(preferences: dict) -> Optional[int]:
    deadlines = []
    if preferences["automatic_enabled"] and AUTO_BACKUP_NEXT_RUN_AT > 0:
        deadlines.append(AUTO_BACKUP_NEXT_RUN_AT)
    if preferences["on_change_enabled"] and AUTO_BACKUP_DIRTY and AUTO_BACKUP_LAST_CHANGE_AT > 0:
        deadlines.append(AUTO_BACKUP_LAST_CHANGE_AT + AUTO_BACKUP_IDLE_SECONDS)
    if not deadlines:
        return None
    next_deadline = min(deadlines)
    if AUTO_BACKUP_RETRY_AT > 0:
        next_deadline = max(next_deadline, AUTO_BACKUP_RETRY_AT)
    return max(0, ceil(next_deadline - time.monotonic()))


def run_automatic_backup_cycle(*, force: bool = False) -> Optional[dict]:
    """Create a snapshot after an idle edit burst or on the periodic schedule."""
    global AUTO_BACKUP_DIRTY, AUTO_BACKUP_DIRTY_SINCE, AUTO_BACKUP_LAST_CREATED_AT, AUTO_BACKUP_NEXT_RUN_AT
    global AUTO_BACKUP_RETRY_AT, BACKUP_RUNTIME_ERROR
    if not desktop_backups_enabled():
        return None
    preferences = automatic_backup_preferences()
    if not preferences["automatic_enabled"] and not preferences["on_change_enabled"]:
        return None
    interval_seconds = preferences["automatic_interval_minutes"] * 60
    current = time.monotonic()
    with BACKUP_TRIGGER_LOCK:
        if preferences["automatic_enabled"] and AUTO_BACKUP_NEXT_RUN_AT <= 0:
            AUTO_BACKUP_NEXT_RUN_AT = current + interval_seconds
        if not force and current < AUTO_BACKUP_RETRY_AT:
            return None
        periodic_due = preferences["automatic_enabled"] and current >= AUTO_BACKUP_NEXT_RUN_AT
        edits_idle = (
            preferences["on_change_enabled"]
            and AUTO_BACKUP_DIRTY
            and AUTO_BACKUP_LAST_CHANGE_AT > 0
            and current - AUTO_BACKUP_LAST_CHANGE_AT >= AUTO_BACKUP_IDLE_SECONDS
        )
        if not force and not periodic_due and not edits_idle:
            return None
        captured_change_at = AUTO_BACKUP_LAST_CHANGE_AT
        try:
            snapshot = create_snapshot(DATABASE_PATH, DB_LOCK, reason="autosave")
            prune_snapshots(DATABASE_PATH)
            AUTO_BACKUP_LAST_CREATED_AT = time.monotonic()
            AUTO_BACKUP_NEXT_RUN_AT = (
                AUTO_BACKUP_LAST_CREATED_AT + interval_seconds
                if preferences["automatic_enabled"]
                else 0.0
            )
            AUTO_BACKUP_RETRY_AT = 0.0
            BACKUP_RUNTIME_ERROR = None
            # A request may have completed while SQLite was being copied. Keep
            # the dirty flag in that case so the newer state gets its own point.
            if AUTO_BACKUP_LAST_CHANGE_AT <= captured_change_at:
                AUTO_BACKUP_DIRTY = False
                AUTO_BACKUP_DIRTY_SINCE = 0.0
            else:
                AUTO_BACKUP_DIRTY_SINCE = AUTO_BACKUP_LAST_CHANGE_AT
            return snapshot
        except Exception as exception:
            BACKUP_RUNTIME_ERROR = str(exception)
            # Retry soon instead of waiting a complete interval after a
            # temporarily unavailable backup drive.
            AUTO_BACKUP_RETRY_AT = current + min(60, interval_seconds)
            AUTO_BACKUP_NEXT_RUN_AT = AUTO_BACKUP_RETRY_AT if preferences["automatic_enabled"] else 0.0
            return None


def automatic_backup_worker() -> None:
    while not AUTO_BACKUP_STOP_EVENT.wait(AUTO_BACKUP_POLL_SECONDS):
        run_automatic_backup_cycle()


def start_automatic_backup_worker() -> None:
    global AUTO_BACKUP_THREAD
    if not desktop_backups_enabled() or (AUTO_BACKUP_THREAD and AUTO_BACKUP_THREAD.is_alive()):
        return
    reset_automatic_backup_timer()
    AUTO_BACKUP_STOP_EVENT.clear()
    AUTO_BACKUP_THREAD = threading.Thread(
        target=automatic_backup_worker,
        name="leeroboer-auto-backup",
        daemon=True,
    )
    AUTO_BACKUP_THREAD.start()


REMOTE_SYNC_WORKER: Optional[remote_sync.SyncWorker] = None


def start_remote_sync_worker() -> None:
    global REMOTE_SYNC_WORKER
    if not desktop_backups_enabled():
        return
    if REMOTE_SYNC_WORKER is None:
        REMOTE_SYNC_WORKER = remote_sync.SyncWorker(lambda: DATABASE_PATH, DB_LOCK, "0.20.0")
    REMOTE_SYNC_WORKER.start()


def stop_automatic_backup_worker() -> None:
    global AUTO_BACKUP_THREAD
    AUTO_BACKUP_STOP_EVENT.set()
    if AUTO_BACKUP_THREAD and AUTO_BACKUP_THREAD.is_alive():
        AUTO_BACKUP_THREAD.join(timeout=max(2.0, AUTO_BACKUP_POLL_SECONDS + 1.0))
    AUTO_BACKUP_THREAD = None


def snapshot_before_destructive(label: str) -> None:
    """Make destructive desktop operations recoverable without extra prompts."""
    if not desktop_backups_enabled():
        return
    global LAST_DESTRUCTIVE_SNAPSHOT_AT
    with BACKUP_TRIGGER_LOCK:
        current = time.monotonic()
        # Region deletion calls multiple DELETE endpoints in quick succession.
        # One recovery point before that burst is sufficient and avoids copying a
        # potentially large novel database once per selected node.
        if current - LAST_DESTRUCTIVE_SNAPSHOT_AT < 5:
            return
        try:
            create_snapshot(DATABASE_PATH, DB_LOCK, reason="before_destructive", label=label)
            prune_snapshots(DATABASE_PATH)
            LAST_DESTRUCTIVE_SNAPSHOT_AT = current
        except Exception as exception:
            raise HTTPException(status_code=500, detail=f"无法创建操作前保护快照：{exception}") from exception


def snapshot_before_import(label: str) -> None:
    """Run the independently configured local and remote pre-import protections."""
    if not desktop_backups_enabled():
        return
    if get_backup_settings(DATABASE_PATH)["before_import_enabled"]:
        try:
            create_snapshot(DATABASE_PATH, DB_LOCK, reason="before_import", label=label)
            prune_snapshots(DATABASE_PATH)
        except Exception as exception:
            raise HTTPException(status_code=500, detail=f"无法创建导入前保护快照：{exception}") from exception
    try:
        remote_sync.upload_for_event(
            DATABASE_PATH,
            DB_LOCK,
            trigger="before_import",
            api_version="0.20.0",
            label=label,
        )
    except Exception:
        # A temporarily unavailable private server must not block local imports.
        pass


def snapshot_on_exit() -> Optional[dict]:
    """Capture unsaved-to-snapshot changes when the desktop application closes."""
    global AUTO_BACKUP_DIRTY, AUTO_BACKUP_DIRTY_SINCE
    if not desktop_backups_enabled() or not DATABASE_STATE["ok"]:
        return None
    if not get_backup_settings(DATABASE_PATH)["exit_enabled"]:
        return None
    with BACKUP_TRIGGER_LOCK:
        if not AUTO_BACKUP_DIRTY:
            return None
        captured_change_at = AUTO_BACKUP_LAST_CHANGE_AT
        snapshot = create_snapshot(DATABASE_PATH, DB_LOCK, reason="exit", label="应用退出")
        prune_snapshots(DATABASE_PATH)
        if AUTO_BACKUP_LAST_CHANGE_AT <= captured_change_at:
            AUTO_BACKUP_DIRTY = False
            AUTO_BACKUP_DIRTY_SINCE = 0.0
        return snapshot


def mark_database_damaged(error: str) -> None:
    DATABASE_STATE.update(ok=False, error=error)


def refresh_database_state() -> bool:
    """Check whether the local database can be opened; update DATABASE_STATE."""
    try:
        present = DATABASE_PATH.is_file() and DATABASE_PATH.stat().st_size > 0
    except OSError:
        present = False
    if present and not integrity_check(DATABASE_PATH):
        mark_database_damaged("SQLite 完整性检查未通过或文件无法打开")
        return False
    DATABASE_STATE.update(ok=True, error=None)
    return True


def serialize_node(row: sqlite3.Row) -> dict:
    data = dict(row)
    data.pop("scene_id", None)
    return data


def init_db() -> None:
    with db() as connection:
        connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS story_maps (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                title TEXT NOT NULL,
                position INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS volumes (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                title TEXT NOT NULL,
                position INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS chapters (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                volume_id TEXT REFERENCES volumes(id) ON DELETE SET NULL,
                title TEXT NOT NULL,
                content TEXT NOT NULL DEFAULT '',
                position INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS scenes (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
                title TEXT NOT NULL,
                content TEXT NOT NULL DEFAULT '',
                position INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS nodes (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                map_id TEXT NOT NULL REFERENCES story_maps(id) ON DELETE CASCADE,
                label TEXT NOT NULL,
                note TEXT NOT NULL DEFAULT '',
                node_type TEXT NOT NULL DEFAULT 'plot',
                shape TEXT NOT NULL DEFAULT 'rounded',
                color TEXT NOT NULL DEFAULT 'blue',
                x REAL NOT NULL DEFAULT 0,
                y REAL NOT NULL DEFAULT 0,
                chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
                scene_id TEXT REFERENCES scenes(id) ON DELETE SET NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS edges (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                map_id TEXT NOT NULL REFERENCES story_maps(id) ON DELETE CASCADE,
                source_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
                target_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
                label TEXT NOT NULL DEFAULT '',
                chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
                line_style TEXT NOT NULL DEFAULT 'solid',
                color TEXT NOT NULL DEFAULT 'blue',
                source_port TEXT NOT NULL DEFAULT 'right',
                target_port TEXT NOT NULL DEFAULT 'left',
                created_at TEXT NOT NULL,
                UNIQUE(project_id, source_id, target_id)
            );

            CREATE TABLE IF NOT EXISTS node_notes (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
                content TEXT NOT NULL,
                locked INTEGER NOT NULL DEFAULT 0,
                position INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_chapters_project ON chapters(project_id, position);
            CREATE INDEX IF NOT EXISTS idx_volumes_project ON volumes(project_id, position);
            CREATE INDEX IF NOT EXISTS idx_story_maps_project ON story_maps(project_id, position);
            CREATE INDEX IF NOT EXISTS idx_scenes_chapter ON scenes(chapter_id, position);
            CREATE INDEX IF NOT EXISTS idx_nodes_project ON nodes(project_id);
            CREATE INDEX IF NOT EXISTS idx_edges_project ON edges(project_id);
            CREATE INDEX IF NOT EXISTS idx_node_notes_node ON node_notes(node_id, position);
            """
        )
        chapter_columns = {row["name"] for row in connection.execute("PRAGMA table_info(chapters)").fetchall()}
        needs_volume_backfill = "volume_id" not in chapter_columns
        if needs_volume_backfill:
            connection.execute("ALTER TABLE chapters ADD COLUMN volume_id TEXT REFERENCES volumes(id) ON DELETE SET NULL")
        connection.execute("CREATE INDEX IF NOT EXISTS idx_chapters_volume ON chapters(volume_id, position)")
        node_columns = {row["name"] for row in connection.execute("PRAGMA table_info(nodes)").fetchall()}
        needs_node_map_backfill = "map_id" not in node_columns
        if needs_node_map_backfill:
            connection.execute("ALTER TABLE nodes ADD COLUMN map_id TEXT REFERENCES story_maps(id) ON DELETE CASCADE")
        if "scene_id" not in node_columns:
            connection.execute("ALTER TABLE nodes ADD COLUMN scene_id TEXT REFERENCES scenes(id) ON DELETE SET NULL")
        connection.execute("CREATE INDEX IF NOT EXISTS idx_nodes_scene ON nodes(scene_id)")
        edge_columns = {row["name"] for row in connection.execute("PRAGMA table_info(edges)").fetchall()}
        needs_edge_map_backfill = "map_id" not in edge_columns
        edge_migrations = {
            "map_id": "ALTER TABLE edges ADD COLUMN map_id TEXT REFERENCES story_maps(id) ON DELETE CASCADE",
            "chapter_id": "ALTER TABLE edges ADD COLUMN chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL",
            "line_style": "ALTER TABLE edges ADD COLUMN line_style TEXT NOT NULL DEFAULT 'solid'",
            "color": "ALTER TABLE edges ADD COLUMN color TEXT NOT NULL DEFAULT 'blue'",
            "source_port": "ALTER TABLE edges ADD COLUMN source_port TEXT NOT NULL DEFAULT 'right'",
            "target_port": "ALTER TABLE edges ADD COLUMN target_port TEXT NOT NULL DEFAULT 'left'",
        }
        for column, statement in edge_migrations.items():
            if column not in edge_columns:
                connection.execute(statement)
        if needs_node_map_backfill or needs_edge_map_backfill:
            project_rows = connection.execute("SELECT id, created_at, updated_at FROM projects").fetchall()
            for project in project_rows:
                story_map = connection.execute(
                    "SELECT id FROM story_maps WHERE project_id = ? ORDER BY position, created_at LIMIT 1",
                    (project["id"],),
                ).fetchone()
                if not story_map:
                    map_id = new_id("map")
                    connection.execute(
                        """INSERT INTO story_maps(id, project_id, title, position, created_at, updated_at)
                           VALUES (?, ?, '主故事线', 0, ?, ?)""",
                        (map_id, project["id"], project["created_at"], project["updated_at"]),
                    )
                else:
                    map_id = story_map["id"]
                connection.execute(
                    "UPDATE nodes SET map_id = ? WHERE project_id = ? AND map_id IS NULL",
                    (map_id, project["id"]),
                )
                connection.execute(
                    """UPDATE edges SET map_id = COALESCE(
                           (SELECT n.map_id FROM nodes n WHERE n.id = edges.source_id), ?
                       ) WHERE project_id = ? AND map_id IS NULL""",
                    (map_id, project["id"]),
                )
        connection.execute("CREATE INDEX IF NOT EXISTS idx_nodes_map ON nodes(map_id)")
        connection.execute("CREATE INDEX IF NOT EXISTS idx_edges_map ON edges(map_id)")
        scene_projects = connection.execute(
            "SELECT DISTINCT project_id FROM scenes ORDER BY project_id"
        ).fetchall()
        for project_row in scene_projects:
            project_id = project_row["project_id"]
            original_chapters = connection.execute(
                "SELECT * FROM chapters WHERE project_id = ? ORDER BY position, created_at", (project_id,)
            ).fetchall()
            next_position = 0
            for chapter in original_chapters:
                connection.execute(
                    "UPDATE chapters SET position = ? WHERE id = ?", (next_position, chapter["id"])
                )
                next_position += 1
                scenes = connection.execute(
                    "SELECT * FROM scenes WHERE chapter_id = ? ORDER BY position, created_at", (chapter["id"],)
                ).fetchall()
                for scene in scenes:
                    promoted_id = new_id("chapter")
                    connection.execute(
                        """INSERT INTO chapters(id, project_id, volume_id, title, content, position, created_at, updated_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                        (
                            promoted_id, project_id, chapter["volume_id"], scene["title"], scene["content"],
                            next_position, scene["created_at"], scene["updated_at"],
                        ),
                    )
                    connection.execute(
                        "UPDATE nodes SET chapter_id = ?, scene_id = NULL, updated_at = ? WHERE scene_id = ?",
                        (promoted_id, now(), scene["id"]),
                    )
                    next_position += 1
            connection.execute("DELETE FROM scenes WHERE project_id = ?", (project_id,))
            connection.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now(), project_id))
        if needs_volume_backfill:
            volume_projects = connection.execute("SELECT id, created_at, updated_at FROM projects").fetchall()
            for project in volume_projects:
                volume = connection.execute(
                    "SELECT id FROM volumes WHERE project_id = ? ORDER BY position, created_at LIMIT 1",
                    (project["id"],),
                ).fetchone()
                if not volume:
                    volume_id = new_id("volume")
                    connection.execute(
                        """INSERT INTO volumes(id, project_id, title, position, created_at, updated_at)
                           VALUES (?, ?, '第一卷', 0, ?, ?)""",
                        (volume_id, project["id"], project["created_at"], project["updated_at"]),
                    )
                else:
                    volume_id = volume["id"]
                connection.execute(
                    "UPDATE chapters SET volume_id = ? WHERE project_id = ? AND volume_id IS NULL",
                    (volume_id, project["id"]),
                )
        connection.execute(
            """INSERT INTO node_notes(id, project_id, node_id, content, locked, position, created_at, updated_at)
               SELECT 'note_' || lower(hex(randomblob(16))), n.project_id, n.id, n.note, 0, 0, n.updated_at, n.updated_at
               FROM nodes n
               WHERE trim(n.note) <> '' AND NOT EXISTS (SELECT 1 FROM node_notes nn WHERE nn.node_id = n.id)"""
        )
        connection.execute("UPDATE nodes SET note = '' WHERE trim(note) <> ''")


async def authorize(request: Request, authorization: Optional[str] = Header(default=None)) -> None:
    if API_KEY:
        expected = f"Bearer {API_KEY}"
        if not authorization or not secrets.compare_digest(authorization, expected):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="API Key 无效或缺失",
                headers={"WWW-Authenticate": "Bearer"},
            )
    if not DATABASE_STATE["ok"] and not request.url.path.startswith(RECOVERY_ALLOWED_PREFIXES):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "code": "DATABASE_UNAVAILABLE",
                "message": "本地数据库无法打开，请先从备份恢复",
                "params": {},
            },
        )
    return None


class ProjectCreate(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=1000)
    locale: Literal["zh-CN", "en-US"] = "zh-CN"


class StoryMapCreate(BaseModel):
    title: str = Field(default="新故事地图", min_length=1, max_length=120)


class StoryMapUpdate(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=120)
    position: Optional[int] = Field(default=None, ge=0)


class VolumeCreate(BaseModel):
    title: str = Field(default="新卷", min_length=1, max_length=120)


class ChapterCreate(BaseModel):
    title: str = Field(default="新章节", min_length=1, max_length=120)
    volume_id: Optional[str] = None


class TextChapterImportItem(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    content: str = Field(default="", max_length=2_000_000)


class TextChapterImport(BaseModel):
    volume_id: str = Field(min_length=1)
    files: List[TextChapterImportItem] = Field(min_length=1, max_length=50)


class MarkdownChapterImportItem(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    content: str = Field(default="", max_length=2_000_000)
    target_chapter_id: Optional[str] = None


class MarkdownChapterImport(BaseModel):
    volume_id: Optional[str] = None
    mode: Literal["new", "replace"] = "new"
    files: List[MarkdownChapterImportItem] = Field(min_length=1, max_length=50)


class MarkdownChapterExportItem(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    volume_title: str = Field(default="未分类", max_length=120)
    content: str = Field(default="", max_length=50_000_000)


class MarkdownChapterExport(BaseModel):
    files: List[MarkdownChapterExportItem] = Field(min_length=1, max_length=1000)


class StoryMapPackageExport(BaseModel):
    map_ids: List[str] = Field(min_length=1, max_length=100)


class ChapterUpdate(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=120)
    content: Optional[str] = None
    position: Optional[int] = Field(default=None, ge=0)
    volume_id: Optional[str] = None


class ChapterBulkDelete(BaseModel):
    chapter_ids: List[str] = Field(min_length=1)


class BackupCreate(BaseModel):
    label: str = Field(default="手动备份", max_length=120)


class BackupRestore(BaseModel):
    confirm: bool = False


class BackupDirectoryUpdate(BaseModel):
    directory: str = Field(min_length=1, max_length=4096)
    copy_existing: bool = True


class BackupAutomaticUpdate(BaseModel):
    enabled: bool = True
    on_change_enabled: Optional[bool] = None
    exit_enabled: Optional[bool] = None
    startup_enabled: Optional[bool] = None
    before_import_enabled: Optional[bool] = None
    interval_minutes: int = Field(default=5, ge=1, le=10080)


NodeType = Literal["plot", "character", "place", "conflict", "note"]
NodeShape = Literal[
    "rounded", "rectangle", "diamond", "circle", "pill", "note",
    "ellipse", "parallelogram", "hexagon", "document", "cylinder",
]


class NodeNoteCreate(BaseModel):
    content: str = Field(min_length=1, max_length=5000)
    locked: bool = False


class NodeNoteUpdate(BaseModel):
    content: Optional[str] = Field(default=None, min_length=1, max_length=5000)
    locked: Optional[bool] = None
    position: Optional[int] = Field(default=None, ge=0)


class NodeCreate(BaseModel):
    label: str = Field(default="新节点", min_length=1, max_length=120)
    note: str = Field(default="", max_length=5000)
    node_type: NodeType = "plot"
    shape: NodeShape = "rounded"
    color: str = Field(default="blue", pattern="^(blue|violet|amber|green|rose|slate)$")
    x: float = 0
    y: float = 0
    chapter_id: Optional[str] = None
    map_id: Optional[str] = None


class NodeUpdate(BaseModel):
    label: Optional[str] = Field(default=None, min_length=1, max_length=120)
    note: Optional[str] = Field(default=None, max_length=5000)
    node_type: Optional[NodeType] = None
    shape: Optional[NodeShape] = None
    color: Optional[str] = Field(default=None, pattern="^(blue|violet|amber|green|rose|slate)$")
    x: Optional[float] = None
    y: Optional[float] = None
    chapter_id: Optional[str] = None


class EdgeCreate(BaseModel):
    source_id: str
    target_id: str
    label: str = Field(default="", max_length=5000)
    chapter_id: Optional[str] = None
    line_style: Literal["solid", "dashed", "dotted"] = "solid"
    color: str = Field(default="blue", pattern="^(blue|violet|amber|green|rose|slate)$")
    source_port: Literal[
        "top", "right", "bottom", "left", "top_left", "top_right", "bottom_right", "bottom_left"
    ] = "right"
    target_port: Literal[
        "top", "right", "bottom", "left", "top_left", "top_right", "bottom_right", "bottom_left"
    ] = "left"


class EdgeUpdate(BaseModel):
    label: Optional[str] = Field(default=None, max_length=5000)
    chapter_id: Optional[str] = None
    line_style: Optional[Literal["solid", "dashed", "dotted"]] = None
    color: Optional[str] = Field(default=None, pattern="^(blue|violet|amber|green|rose|slate)$")


class MapChapterReference(BaseModel):
    id: Optional[str] = None
    title: str = Field(min_length=1, max_length=120)
    volume_title: Optional[str] = Field(default=None, max_length=120)


class StoryMapPackageNode(BaseModel):
    key: str = Field(min_length=1, max_length=120)
    label: str = Field(min_length=1, max_length=120)
    note: str = Field(default="", max_length=5000)
    node_type: NodeType = "plot"
    shape: NodeShape = "rounded"
    color: str = Field(default="blue", pattern="^(blue|violet|amber|green|rose|slate)$")
    x: float = Field(default=0, allow_inf_nan=False)
    y: float = Field(default=0, allow_inf_nan=False)
    chapter: Optional[MapChapterReference] = None
    notes: List[NodeNoteCreate] = Field(default_factory=list, max_length=100)


class StoryMapPackageEdge(BaseModel):
    source_key: str = Field(min_length=1, max_length=120)
    target_key: str = Field(min_length=1, max_length=120)
    label: str = Field(default="", max_length=5000)
    chapter: Optional[MapChapterReference] = None
    line_style: Literal["solid", "dashed", "dotted"] = "solid"
    color: str = Field(default="blue", pattern="^(blue|violet|amber|green|rose|slate)$")
    source_port: Literal[
        "top", "right", "bottom", "left", "top_left", "top_right", "bottom_right", "bottom_left"
    ] = "right"
    target_port: Literal[
        "top", "right", "bottom", "left", "top_left", "top_right", "bottom_right", "bottom_left"
    ] = "left"


class StoryMapPackage(BaseModel):
    format: Literal["lee-story-map"] = "lee-story-map"
    version: int = Field(default=1, ge=1, le=1)
    title: str = Field(min_length=1, max_length=120)
    nodes: List[StoryMapPackageNode] = Field(default_factory=list, max_length=5000)
    edges: List[StoryMapPackageEdge] = Field(default_factory=list, max_length=10000)


class ProjectPackageVolume(BaseModel):
    key: str = Field(min_length=1, max_length=120)
    title: str = Field(min_length=1, max_length=120)
    position: int = Field(ge=0)


class ProjectPackageChapter(BaseModel):
    key: str = Field(min_length=1, max_length=120)
    volume_key: Optional[str] = None
    title: str = Field(min_length=1, max_length=120)
    content: str = Field(default="", max_length=50_000_000)
    position: int = Field(ge=0)


class ProjectPackageMap(BaseModel):
    key: str = Field(min_length=1, max_length=120)
    title: str = Field(min_length=1, max_length=120)
    position: int = Field(ge=0)


class ProjectPackageNode(BaseModel):
    key: str = Field(min_length=1, max_length=120)
    map_key: str = Field(min_length=1, max_length=120)
    label: str = Field(min_length=1, max_length=120)
    note: str = Field(default="", max_length=5000)
    node_type: NodeType = "plot"
    shape: NodeShape = "rounded"
    color: str = Field(default="blue", pattern="^(blue|violet|amber|green|rose|slate)$")
    x: float = Field(default=0, allow_inf_nan=False)
    y: float = Field(default=0, allow_inf_nan=False)
    chapter_key: Optional[str] = None


class ProjectPackageEdge(BaseModel):
    key: str = Field(min_length=1, max_length=120)
    map_key: str = Field(min_length=1, max_length=120)
    source_key: str = Field(min_length=1, max_length=120)
    target_key: str = Field(min_length=1, max_length=120)
    label: str = Field(default="", max_length=5000)
    chapter_key: Optional[str] = None
    line_style: Literal["solid", "dashed", "dotted"] = "solid"
    color: str = Field(default="blue", pattern="^(blue|violet|amber|green|rose|slate)$")
    source_port: Literal[
        "top", "right", "bottom", "left", "top_left", "top_right", "bottom_right", "bottom_left"
    ] = "right"
    target_port: Literal[
        "top", "right", "bottom", "left", "top_left", "top_right", "bottom_right", "bottom_left"
    ] = "left"


class ProjectPackageNote(BaseModel):
    key: str = Field(min_length=1, max_length=120)
    node_key: str = Field(min_length=1, max_length=120)
    content: str = Field(min_length=1, max_length=5000)
    locked: bool = False
    position: int = Field(ge=0)


class ProjectPackage(BaseModel):
    format: Literal["lee-project"] = "lee-project"
    version: int = Field(default=1, ge=1, le=1)
    title: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=1000)
    volumes: List[ProjectPackageVolume] = Field(default_factory=list, max_length=500)
    chapters: List[ProjectPackageChapter] = Field(default_factory=list, max_length=10000)
    maps: List[ProjectPackageMap] = Field(default_factory=list, max_length=100)
    nodes: List[ProjectPackageNode] = Field(default_factory=list, max_length=50000)
    edges: List[ProjectPackageEdge] = Field(default_factory=list, max_length=100000)
    notes: List[ProjectPackageNote] = Field(default_factory=list, max_length=100000)


ERROR_CODE_BY_DETAIL = {
    "API Key 无效或缺失": "AUTH_INVALID",
    "作品不存在": "PROJECT_NOT_FOUND",
    "故事地图不存在": "MAP_NOT_FOUND",
    "故事地图不存在或不属于当前作品": "MAP_NOT_IN_PROJECT",
    "目标故事地图不存在或不属于当前作品": "MAP_NOT_IN_PROJECT",
    "故事卷不存在": "VOLUME_NOT_FOUND",
    "故事卷不存在或不属于当前作品": "VOLUME_NOT_IN_PROJECT",
    "章节不存在": "CHAPTER_NOT_FOUND",
    "目标章节不存在或不属于当前作品": "CHAPTER_NOT_FOUND",
    "节点不存在": "NODE_NOT_FOUND",
    "便签不存在": "NOTE_NOT_FOUND",
    "连线不存在": "EDGE_NOT_FOUND",
    "没有需要更新的字段": "NO_UPDATE_FIELDS",
    "不能连接节点自身": "SELF_EDGE",
    "这两个节点已经连接": "DUPLICATE_EDGE",
    "连线节点不属于当前作品": "EDGE_NODE_NOT_IN_PROJECT",
    "不能连接不同故事地图中的节点": "CROSS_MAP_EDGE",
    "链接的章节不属于当前作品": "CHAPTER_NOT_IN_PROJECT",
    "连线链接的章节不属于当前作品": "CHAPTER_NOT_IN_PROJECT",
    "部分章节不存在或不属于当前作品": "CHAPTER_NOT_IN_PROJECT",
}


def coded_http_detail(detail, status_code: int) -> dict:
    if isinstance(detail, dict) and detail.get("code"):
        return detail
    message = str(detail or "")
    params = {}
    code = ERROR_CODE_BY_DETAIL.get(message)
    duplicate_match = re.fullmatch(r"项目包中包含重复的(.+)标识", message)
    markdown_match = re.fullmatch(r"无法读取“(.+)”：请使用 UTF-8 编码且不要加密", message)
    if duplicate_match:
        code = "PACKAGE_DUPLICATE_IDENTIFIER"
        params["entity"] = duplicate_match.group(1)
    elif markdown_match:
        code = "MARKDOWN_READ_FAILED"
        params["name"] = markdown_match.group(1)
    return {
        "code": code or "REQUEST_FAILED",
        "message": message,
        "params": params or {"status": status_code},
    }


app = FastAPI(
    title="leeroboer Writing Studio API",
    description="章节、故事地图节点和关系的自托管 API",
    version="0.20.0",
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=CORS_ORIGINS != ["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def track_desktop_mutations(request: Request, call_next):
    response = await call_next(request)
    if (
        response.status_code < 400
        and request.method.upper() in {"POST", "PUT", "PATCH", "DELETE"}
        and request.url.path.startswith("/api/")
        and not request.url.path.startswith(("/api/backups", "/api/remote", "/api/vault"))
    ):
        mark_automatic_backup_dirty()
    return response


@app.exception_handler(HTTPException)
async def coded_http_exception_handler(_request: Request, exception: HTTPException):
    return JSONResponse(
        status_code=exception.status_code,
        content={"detail": coded_http_detail(exception.detail, exception.status_code)},
        headers=exception.headers,
    )


@app.exception_handler(RequestValidationError)
async def coded_validation_exception_handler(_request: Request, exception: RequestValidationError):
    fields = [
        {"location": list(error.get("loc", [])), "type": error.get("type", ""), "message": error.get("msg", "")}
        for error in exception.errors()
    ]
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        content={
            "detail": {
                "code": "VALIDATION_ERROR",
                "message": "请求参数无效",
                "params": {"fields": fields},
            }
        },
    )


@app.on_event("startup")
def startup() -> None:
    global BACKUP_STARTUP_ERROR
    if not refresh_database_state():
        # Recovery mode: leave the damaged file untouched and create no snapshots.
        return
    try:
        init_db()
    except sqlite3.DatabaseError as exception:
        mark_database_damaged(str(exception))
        return
    if desktop_backups_enabled():
        try:
            ensure_startup_snapshot(
                DATABASE_PATH,
                DB_LOCK,
                enabled=get_backup_settings(DATABASE_PATH)["startup_enabled"],
            )
            BACKUP_STARTUP_ERROR = None
        except Exception as exception:
            # A full or read-only backup disk must not make the editor itself
            # unusable; the backup center surfaces this warning to the user.
            BACKUP_STARTUP_ERROR = str(exception)
        finally:
            # Keep the scheduler alive even when the configured disk is
            # temporarily unavailable. It will retry after later edits, and a
            # user can still switch to another backup location.
            start_automatic_backup_worker()
            start_remote_sync_worker()


@app.on_event("shutdown")
def shutdown() -> None:
    stop_automatic_backup_worker()
    if REMOTE_SYNC_WORKER:
        REMOTE_SYNC_WORKER.stop()


@app.post("/api/desktop/shutdown")
def desktop_shutdown(request: Request):
    """Graceful stop requested by the desktop shell (token-protected).

    The per-launch token is shared only with the shell through the environment
    and a file in the user's data directory, so web pages cannot trigger it.
    """
    token = os.getenv("LEE_SHUTDOWN_TOKEN", "")
    supplied = request.headers.get("x-lee-shutdown-token", "")
    if (
        not desktop_backups_enabled()
        or not token
        or not secrets.compare_digest(token.encode("utf-8"), supplied.encode("utf-8"))
    ):
        raise HTTPException(status_code=403, detail="无权关闭后台服务")
    request_shutdown = getattr(app.state, "request_shutdown", None)
    if request_shutdown is None:
        raise HTTPException(status_code=503, detail="当前运行方式不支持关闭")
    try:
        snapshot_on_exit()
    except Exception:
        # A failing backup must not keep the service alive after the user quit.
        pass
    try:
        remote_sync.upload_for_event(
            DATABASE_PATH,
            DB_LOCK,
            trigger="exit",
            api_version="0.20.0",
            label="应用退出",
        )
    except Exception:
        # Shutdown must continue even if the private server is unavailable.
        pass
    request_shutdown()
    return {"ok": True}


@app.get("/api/health")
def health():
    return {
        "ok": True,
        "service": "lee-fiction-api",
        "version": "0.20.0",
        "database": {"ok": DATABASE_STATE["ok"], "error": DATABASE_STATE["error"]},
    }


@app.get("/api/backups", dependencies=[Depends(authorize)])
def get_backups():
    preferences = automatic_backup_preferences()
    directory = backup_directory(DATABASE_PATH)
    warning = BACKUP_RUNTIME_ERROR or BACKUP_STARTUP_ERROR
    try:
        directory.mkdir(parents=True, exist_ok=True)
        backups = list_snapshots(DATABASE_PATH)
    except Exception as exception:
        backups = []
        warning = str(exception)
    response = {
        "backups": backups,
        "automatic": bool(preferences["automatic_enabled"]),
        "on_change_backup": bool(preferences["on_change_enabled"]),
        "exit_backup": bool(preferences.get("exit_enabled", True)),
        "startup_backup": bool(preferences.get("startup_enabled", True)),
        "max_backups": int(preferences.get("max_backups", 0)),
        "before_import_backup": bool(preferences.get("before_import_enabled", True)),
        "desktop": desktop_backups_enabled(),
        "database": {"ok": DATABASE_STATE["ok"], "error": DATABASE_STATE["error"]},
        "warning": warning,
        "pending_changes": AUTO_BACKUP_DIRTY,
        "automatic_policy": {
            "mode": "independent",
            "interval_minutes": int(preferences["automatic_interval_minutes"]),
            "autosave_retention": 20,
            "idle_seconds": AUTO_BACKUP_IDLE_SECONDS,
            "seconds_until_next": automatic_backup_seconds_until_next(preferences),
        },
    }
    if desktop_backups_enabled():
        response.update({
            "database_path": str(DATABASE_PATH.resolve()),
            "backup_directory": str(directory.resolve()),
        })
    return response


class BackupLimitUpdate(BaseModel):
    max_backups: int = Field(ge=0, le=1000)


@app.put("/api/backups/limit", dependencies=[Depends(authorize)])
def update_backup_limit(payload: BackupLimitUpdate):
    if not desktop_backups_enabled():
        raise HTTPException(status_code=400, detail="只有桌面版可以设置备份数量上限")
    save_backup_settings(DATABASE_PATH, max_backups=payload.max_backups)
    try:
        deleted = prune_snapshots(DATABASE_PATH)
    except Exception as exception:
        raise HTTPException(status_code=500, detail=f"清理旧备份失败：{exception}") from exception
    return {"max_backups": payload.max_backups, "deleted": len(deleted)}


@app.put("/api/backups/automatic", dependencies=[Depends(authorize)])
def update_automatic_backup(payload: BackupAutomaticUpdate):
    if not desktop_backups_enabled():
        raise HTTPException(status_code=400, detail="只有桌面版可以设置自动备份")
    changes = {
        "automatic_enabled": payload.enabled,
        "automatic_interval_minutes": payload.interval_minutes,
    }
    if payload.on_change_enabled is not None:
        changes["on_change_enabled"] = payload.on_change_enabled
    if payload.exit_enabled is not None:
        changes["exit_enabled"] = payload.exit_enabled
    if payload.startup_enabled is not None:
        changes["startup_enabled"] = payload.startup_enabled
    if payload.before_import_enabled is not None:
        changes["before_import_enabled"] = payload.before_import_enabled
    settings = save_backup_settings(DATABASE_PATH, **changes)
    reset_automatic_backup_timer()
    return {
        "automatic": settings["automatic_enabled"],
        "on_change_backup": settings["on_change_enabled"],
        "exit_backup": settings["exit_enabled"],
        "startup_backup": settings["startup_enabled"],
        "before_import_backup": settings["before_import_enabled"],
        "automatic_policy": {
            "mode": "independent",
            "interval_minutes": settings["automatic_interval_minutes"],
            "autosave_retention": 20,
            "seconds_until_next": automatic_backup_seconds_until_next(settings),
        },
    }


@app.put("/api/backups/settings", dependencies=[Depends(authorize)])
def update_backup_settings(payload: BackupDirectoryUpdate):
    global BACKUP_RUNTIME_ERROR, BACKUP_STARTUP_ERROR
    if not desktop_backups_enabled():
        raise HTTPException(status_code=400, detail="只有桌面版可以修改本地备份位置")
    try:
        with DB_LOCK:
            result = set_backup_directory(
                DATABASE_PATH,
                Path(payload.directory),
                copy_existing=payload.copy_existing,
            )
            protection = create_snapshot(
                DATABASE_PATH,
                DB_LOCK,
                reason="autosave",
            )
            prune_snapshots(DATABASE_PATH)
            BACKUP_RUNTIME_ERROR = None
            BACKUP_STARTUP_ERROR = None
        return {**result, "snapshot": protection}
    except ValueError as exception:
        raise HTTPException(status_code=400, detail=str(exception)) from exception
    except Exception as exception:
        raise HTTPException(status_code=500, detail=f"修改备份位置失败：{exception}") from exception


@app.post("/api/backups", status_code=201, dependencies=[Depends(authorize)])
def make_backup(payload: BackupCreate):
    try:
        snapshot = create_snapshot(DATABASE_PATH, DB_LOCK, reason="manual", label=payload.label)
        prune_snapshots(DATABASE_PATH)
        return snapshot
    except Exception as exception:
        raise HTTPException(status_code=500, detail=f"创建备份失败：{exception}") from exception


@app.post("/api/backups/exit", dependencies=[Depends(authorize)])
def backup_on_exit():
    """Called by the desktop shell just before it closes the local service."""
    try:
        snapshot = snapshot_on_exit()
    except Exception as exception:
        raise HTTPException(status_code=500, detail=f"退出快照失败：{exception}") from exception
    return {"created": snapshot is not None, "snapshot": snapshot}


@app.post("/api/backups/import", status_code=201, dependencies=[Depends(authorize)])
async def import_backup_package(request: Request, name: str = ""):
    """Add a .leeproj package to the local backups; it never replaces live data."""
    too_large = {"code": "PACKAGE_TOO_LARGE", "message": "备份包过大", "params": {}}
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > MAX_BACKUP_PACKAGE_BYTES:
        raise HTTPException(status_code=413, detail=too_large)
    handle, temporary_name = tempfile.mkstemp(suffix=".leeproj")
    temporary_path = Path(temporary_name)
    try:
        total = 0
        with os.fdopen(handle, "wb") as target:
            async for chunk in request.stream():
                total += len(chunk)
                if total > MAX_BACKUP_PACKAGE_BYTES:
                    raise HTTPException(status_code=413, detail=too_large)
                target.write(chunk)
        label = f"导入：{Path(name).name}" if name.strip() else ""
        try:
            snapshot = await run_in_threadpool(
                import_package_as_snapshot, DATABASE_PATH, DB_LOCK, temporary_path, label=label
            )
        except leeproj.PackageError as error:
            raise HTTPException(status_code=400, detail={
                "code": error.code, "message": error.message, "params": error.params,
            }) from error
        prune_snapshots(DATABASE_PATH)
        return snapshot
    finally:
        temporary_path.unlink(missing_ok=True)


@app.get("/api/backups/{snapshot_id}/preview", dependencies=[Depends(authorize)])
def preview_backup(snapshot_id: str):
    try:
        return preview_snapshot(DATABASE_PATH, snapshot_id)
    except (FileNotFoundError, ValueError) as exception:
        raise HTTPException(status_code=404, detail=str(exception)) from exception


@app.get("/api/backups/{snapshot_id}/package", dependencies=[Depends(authorize)])
def download_backup_package(snapshot_id: str):
    try:
        path = snapshot_file(DATABASE_PATH, snapshot_id)
    except (FileNotFoundError, ValueError) as exception:
        raise HTTPException(status_code=404, detail=str(exception)) from exception
    metadata = next((item for item in list_snapshots(DATABASE_PATH) if item["id"] == snapshot_id), None)
    if not metadata or not metadata["integrity_ok"]:
        raise HTTPException(status_code=400, detail="所选备份已损坏，无法导出")
    handle, temporary_name = tempfile.mkstemp(suffix=".leeproj")
    os.close(handle)
    temporary_path = Path(temporary_name)
    try:
        leeproj.build_package(path, metadata, temporary_path, api_version="0.20.0")
    except Exception as exception:
        temporary_path.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail=f"导出备份包失败：{exception}") from exception
    return FileResponse(
        path=str(temporary_path),
        media_type="application/zip",
        filename=f"leeroboer-backup-{snapshot_id}.leeproj",
        background=BackgroundTask(lambda: temporary_path.unlink(missing_ok=True)),
    )


class BackupExport(BaseModel):
    path: str


@app.post("/api/backups/{snapshot_id}/export", dependencies=[Depends(authorize)])
def export_backup_package(snapshot_id: str, payload: BackupExport):
    if not desktop_backups_enabled():
        raise HTTPException(status_code=400, detail="只有桌面版可以直接导出到本地文件")
    target = Path(payload.path)
    if target.suffix.lower() != ".leeproj" or not target.is_absolute() or not target.parent.is_dir():
        raise HTTPException(status_code=400, detail="导出路径无效")
    try:
        path = snapshot_file(DATABASE_PATH, snapshot_id)
    except (FileNotFoundError, ValueError) as exception:
        raise HTTPException(status_code=404, detail=str(exception)) from exception
    metadata = next((item for item in list_snapshots(DATABASE_PATH) if item["id"] == snapshot_id), None)
    if not metadata or not metadata["integrity_ok"]:
        raise HTTPException(status_code=400, detail="所选备份已损坏，无法导出")
    partial = target.with_name(target.name + ".part")
    try:
        leeproj.build_package(path, metadata, partial, api_version="0.20.0")
        os.replace(partial, target)
    except Exception as exception:
        partial.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail=f"导出备份包失败：{exception}") from exception
    return {"path": str(target), "size_bytes": target.stat().st_size}


@app.get("/api/backups/{snapshot_id}/download", dependencies=[Depends(authorize)])
def download_backup(snapshot_id: str):
    try:
        path = snapshot_file(DATABASE_PATH, snapshot_id)
    except (FileNotFoundError, ValueError) as exception:
        raise HTTPException(status_code=404, detail=str(exception)) from exception
    return FileResponse(
        path=str(path),
        media_type="application/vnd.sqlite3",
        filename=f"leeroboer-backup-{snapshot_id}.db",
    )


@app.post("/api/backups/{snapshot_id}/restore", dependencies=[Depends(authorize)])
def recover_backup(snapshot_id: str, payload: BackupRestore):
    if not payload.confirm:
        raise HTTPException(status_code=400, detail="恢复操作需要明确确认")
    try:
        damaged = not DATABASE_STATE["ok"]
        restored, protection, quarantined = restore_snapshot(
            DATABASE_PATH,
            DB_LOCK,
            snapshot_id,
            initialize=init_db,
            current_is_damaged=damaged,
        )
        if damaged:
            DATABASE_STATE.update(ok=True, error=None)
            start_automatic_backup_worker()
            start_remote_sync_worker()
        if desktop_backups_enabled():
            if restored.get("remote_version_id"):
                remote_sync.adopt_version(DATABASE_PATH, DB_LOCK, restored["remote_version_id"])
            else:
                remote_sync.mark_dirty()
        return {"restored": restored, "protection_backup": protection, "quarantined_database": quarantined}
    except FileNotFoundError as exception:
        raise HTTPException(status_code=404, detail=str(exception)) from exception
    except ValueError as exception:
        raise HTTPException(status_code=400, detail=str(exception)) from exception
    except Exception as exception:
        raise HTTPException(status_code=500, detail=f"恢复备份失败：{exception}") from exception


def coded_error(status_code: int, code: str, message: str, params: Optional[dict] = None) -> HTTPException:
    return HTTPException(status_code=status_code, detail={"code": code, "message": message, "params": params or {}})


# ---------------------------------------------------------------------------
# Server side vault: stores client-side encrypted backup versions (opaque blobs).
# ---------------------------------------------------------------------------
MAX_VAULT_BYTES = int(os.getenv("LEE_VAULT_MAX_BYTES", str(2 * 1024 * 1024 * 1024)))


def server_vault() -> vault_store.Vault:
    if os.getenv("LEE_VAULT_ENABLED", "").strip() != "1":
        raise coded_error(403, "VAULT_DISABLED", "此服务器未启用远程备份保管库")
    if not API_KEY and os.getenv("LEE_VAULT_ALLOW_ANONYMOUS", "").strip() != "1":
        raise coded_error(403, "VAULT_NEEDS_API_KEY", "启用保管库必须设置 LEE_API_KEY")
    return vault_store.get_vault(Path(os.getenv("LEE_VAULT_DIR") or DATABASE_PATH.parent / "vault"))


async def authorize_vault(request: Request, authorization: Optional[str] = Header(default=None)) -> None:
    await authorize(request, authorization)
    server_vault()


def vault_http(error: vault_store.VaultError) -> HTTPException:
    return coded_error(error.status, error.code, error.message, error.params)


@app.get("/api/vault", dependencies=[Depends(authorize_vault)])
def vault_info():
    vault = server_vault()
    return {
        "ok": True,
        "head": vault.head(),
        "has_check": vault.get_check() is not None,
        "max_bytes": MAX_VAULT_BYTES,
        "capabilities": ["source_metadata_v1", "local_mirror_v1", "selective_sync_v1"],
    }


@app.get("/api/vault/versions", dependencies=[Depends(authorize_vault)])
def vault_versions():
    vault = server_vault()
    return {"versions": vault.list_versions(), "head": vault.head(), "trash": vault.list_trash()}


@app.post("/api/vault/versions", status_code=201, dependencies=[Depends(authorize_vault)])
async def vault_upload(
    request: Request,
    parent: str = "",
    device_id: str = "",
    device_name: str = "",
    label: str = "",
    source_snapshot_id: str = "",
    source_created_at: str = "",
    source_reason: str = "",
    content_sha256: str = "",
    preserve_head: int = 0,
    keep: int = 20,
    force: int = 0,
):
    vault = server_vault()
    expected = request.headers.get("x-content-sha256", "").strip().lower()
    if not re.fullmatch(r"[0-9a-f]{64}", expected):
        raise coded_error(400, "VAULT_CHECKSUM_REQUIRED", "缺少 X-Content-SHA256 校验值")
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > MAX_VAULT_BYTES:
        raise coded_error(413, "VAULT_TOO_LARGE", "备份超过服务器允许的大小")
    staging = vault.new_staging_path()
    try:
        digest = hashlib.sha256()
        total = 0
        with open(staging, "wb") as target:
            async for chunk in request.stream():
                total += len(chunk)
                if total > MAX_VAULT_BYTES:
                    raise coded_error(413, "VAULT_TOO_LARGE", "备份超过服务器允许的大小")
                digest.update(chunk)
                target.write(chunk)
        if total == 0 or digest.hexdigest() != expected:
            raise coded_error(400, "VAULT_CHECKSUM_MISMATCH", "上传数据校验失败，请重试")
        try:
            return await run_in_threadpool(
                lambda: vault.commit(
                    staging,
                    size=total,
                    sha256=expected,
                    parent=parent or None,
                    device_id=device_id,
                    device_name=device_name,
                    label=label,
                    source_snapshot_id=source_snapshot_id,
                    source_created_at=source_created_at,
                    source_reason=source_reason,
                    content_sha256=content_sha256,
                    advance_head=not bool(preserve_head),
                    keep=keep,
                    force=bool(force),
                )
            )
        except vault_store.VaultError as error:
            raise vault_http(error) from error
    finally:
        staging.unlink(missing_ok=True)


@app.get("/api/vault/versions/{version_id}/download", dependencies=[Depends(authorize_vault)])
def vault_download(version_id: str):
    try:
        meta, blob = server_vault().get_version(version_id)
    except vault_store.VaultError as error:
        raise vault_http(error) from error
    return FileResponse(str(blob), media_type="application/octet-stream", headers={"X-Content-SHA256": meta["sha256"]})


@app.delete("/api/vault/versions/{version_id}", status_code=204, dependencies=[Depends(authorize_vault)])
def vault_delete(version_id: str):
    try:
        server_vault().delete(version_id)
    except vault_store.VaultError as error:
        raise vault_http(error) from error


@app.post("/api/vault/trash/{version_id}/restore", dependencies=[Depends(authorize_vault)])
def vault_restore_trash(version_id: str):
    try:
        return server_vault().restore_from_trash(version_id)
    except vault_store.VaultError as error:
        raise vault_http(error) from error


@app.get("/api/vault/check", dependencies=[Depends(authorize_vault)])
def vault_get_check():
    data = server_vault().get_check()
    if data is None:
        raise coded_error(404, "VAULT_NO_CHECK", "保管库尚未设置口令校验")
    return Response(content=data, media_type="application/octet-stream")


@app.put("/api/vault/check", status_code=204, dependencies=[Depends(authorize_vault)])
async def vault_put_check(request: Request):
    data = await request.body()
    if not data or len(data) > 4096:
        raise coded_error(400, "VAULT_CHECK_INVALID", "口令校验数据无效")
    try:
        server_vault().set_check(data)
    except vault_store.VaultError as error:
        raise vault_http(error) from error


# ---------------------------------------------------------------------------
# Desktop client side of remote backup sync.
# ---------------------------------------------------------------------------
def set_remote_mirror_progress(**changes) -> dict:
    with REMOTE_MIRROR_PROGRESS_LOCK:
        REMOTE_MIRROR_PROGRESS.update(changes)
        return dict(REMOTE_MIRROR_PROGRESS)


def remote_mirror_progress() -> dict:
    with REMOTE_MIRROR_PROGRESS_LOCK:
        return dict(REMOTE_MIRROR_PROGRESS)


class RemoteConfigUpdate(BaseModel):
    server_url: Optional[str] = Field(default=None, max_length=300)
    api_key: Optional[str] = Field(default=None, max_length=500)
    device_name: Optional[str] = Field(default=None, max_length=60)
    auto_upload: Optional[bool] = None
    scheduled_upload_enabled: Optional[bool] = None
    on_change_upload_enabled: Optional[bool] = None
    exit_upload_enabled: Optional[bool] = None
    startup_upload_enabled: Optional[bool] = None
    before_import_upload_enabled: Optional[bool] = None
    interval_minutes: Optional[int] = Field(default=None, ge=1, le=100000)
    keep_versions: Optional[int] = Field(default=None, ge=1, le=100000)


class RemoteUpload(BaseModel):
    force: bool = False
    snapshot_id: Optional[str] = None


class RemoteLocalSelection(BaseModel):
    snapshot_ids: Optional[List[str]] = None


class RemoteServerSelection(BaseModel):
    version_ids: Optional[List[str]] = None


class RemoteResolve(BaseModel):
    mode: Literal["keep_both", "overwrite_remote"]


def remote_guard() -> None:
    if not desktop_backups_enabled():
        raise coded_error(400, "REMOTE_DESKTOP_ONLY", "远程备份同步仅在桌面版中可用")


def remote_http(error) -> HTTPException:
    if isinstance(error, remote_sync.RemoteError):
        return coded_error(error.status, error.code, error.message, error.params)
    if isinstance(error, leeproj.PackageError):
        return coded_error(400, error.code, error.message, error.params)
    return coded_error(500, "REMOTE_FAILED", str(error))


def remote_status_payload() -> dict:
    config = remote_sync.load_config(DATABASE_PATH)
    return {
        "desktop": desktop_backups_enabled(),
        "config": remote_sync.public_config(config),
        "last_upload_at": config["last_upload_at"],
        "last_synced_version": config["last_synced_version"],
        "last_error": config["last_error"],
        "conflict": config["conflict"],
        "pending_changes": bool(remote_sync._DIRTY["value"]),
    }


@app.get("/api/remote", dependencies=[Depends(authorize)])
def remote_status():
    remote_guard()
    return remote_status_payload()


@app.put("/api/remote/config", dependencies=[Depends(authorize)])
def remote_update_config(payload: RemoteConfigUpdate):
    remote_guard()
    try:
        remote_sync.update_config(DATABASE_PATH, payload.model_dump())
        if REMOTE_SYNC_WORKER:
            REMOTE_SYNC_WORKER.reset_schedule()
    except remote_sync.RemoteError as error:
        raise remote_http(error) from error
    return remote_status_payload()


@app.delete("/api/remote/config", dependencies=[Depends(authorize)])
def remote_clear_config():
    remote_guard()
    remote_sync.clear_config(DATABASE_PATH)
    return remote_status_payload()


@app.post("/api/remote/connect", dependencies=[Depends(authorize)])
def remote_connect():
    remote_guard()
    try:
        info = remote_sync.connect(DATABASE_PATH)
    except remote_sync.RemoteError as error:
        raise remote_http(error) from error
    return {**remote_status_payload(), "server": info}


@app.get("/api/remote/versions", dependencies=[Depends(authorize)])
def remote_versions():
    remote_guard()
    try:
        return {"versions": remote_sync.list_versions(DATABASE_PATH)}
    except remote_sync.RemoteError as error:
        raise remote_http(error) from error


@app.post("/api/remote/upload", dependencies=[Depends(authorize)])
def remote_upload(payload: RemoteUpload):
    remote_guard()
    try:
        source_path = None
        snapshot_meta = None
        if payload.snapshot_id:
            source_path = snapshot_file(DATABASE_PATH, payload.snapshot_id)
            if not integrity_check(source_path):
                raise coded_error(400, "BACKUP_CORRUPT", "所选本地备份已损坏，无法同步到服务器")
            snapshot_meta = next(
                (item for item in list_snapshots(DATABASE_PATH) if item["id"] == payload.snapshot_id),
                None,
            )
            if snapshot_meta is None:
                raise coded_error(404, "BACKUP_NOT_FOUND", "所选本地备份不存在")
        result = remote_sync.upload_now(
            DATABASE_PATH,
            DB_LOCK,
            force=payload.force,
            trigger="manual",
            api_version="0.20.0",
            source_database_path=source_path,
            snapshot_meta=snapshot_meta,
        )
    except (FileNotFoundError, ValueError) as error:
        raise coded_error(404, "BACKUP_NOT_FOUND", "所选本地备份不存在") from error
    except remote_sync.RemoteError as error:
        raise remote_http(error) from error
    return {**remote_status_payload(), "result": result}


@app.post("/api/remote/sync-local", dependencies=[Depends(authorize)])
def remote_sync_local_backups(payload: Optional[RemoteLocalSelection] = None):
    """Mirror every local recovery point to this device's remote version set."""
    remote_guard()
    all_snapshots = list_snapshots(DATABASE_PATH)
    selected_mode = payload is not None and payload.snapshot_ids is not None
    if selected_mode:
        requested_ids = list(dict.fromkeys(payload.snapshot_ids or []))
        known_ids = {item["id"] for item in all_snapshots}
        missing_ids = [snapshot_id for snapshot_id in requested_ids if snapshot_id not in known_ids]
        if missing_ids:
            raise coded_error(404, "BACKUP_NOT_FOUND", "选择的本地备份不存在或已被删除")
        selected_ids = set(requested_ids)
        snapshots = [item for item in all_snapshots if item["id"] in selected_ids]
    else:
        snapshots = all_snapshots
        if not snapshots:
            snapshots = [create_snapshot(DATABASE_PATH, DB_LOCK, reason="manual", label="同步到服务器")]
    config = remote_sync.load_config(DATABASE_PATH)
    if not selected_mode and len(snapshots) > int(config.get("keep_versions") or 20):
        raise coded_error(
            409,
            "REMOTE_KEEP_TOO_SMALL",
            "远程保留版本数小于本地备份数量，请先调大远程保留版本数",
            {"local_count": len(snapshots), "keep_versions": config.get("keep_versions") or 20},
        )

    succeeded = False
    set_remote_mirror_progress(
        running=True,
        direction="to_remote",
        phase="preparing",
        completed=0,
        total=len(snapshots),
        current_label="",
    )
    try:
        server_info = remote_sync.connect(DATABASE_PATH)
        if "source_metadata_v1" not in (server_info.get("capabilities") or []):
            raise remote_sync.RemoteError(
                "REMOTE_SERVER_UPDATE_REQUIRED",
                "私有服务器版本过旧，请更新服务器代码并重新构建容器后再同步",
                409,
            )
        if selected_mode and "selective_sync_v1" not in (server_info.get("capabilities") or []):
            raise remote_sync.RemoteError(
                "REMOTE_SERVER_UPDATE_REQUIRED",
                "私有服务器版本过旧，请更新服务器代码并重新构建容器后再使用选择同步",
                409,
            )
        versions = remote_sync.list_versions(DATABASE_PATH)
        remote_ids = {item.get("id") for item in versions}
        current_device = [
            item for item in versions
            if item.get("is_this_device") and item.get("status") != "conflict"
        ]
        by_source: dict[str, list[dict]] = {}
        for item in current_device:
            source_id = str(item.get("source_snapshot_id") or "")
            if source_id:
                by_source.setdefault(source_id, []).append(item)

        if selected_mode:
            existing_source_ids = set(by_source)
            remote_ids = {item.get("id") for item in versions}
            missing_count = sum(
                1 for snapshot in snapshots
                if snapshot["id"] not in existing_source_ids
                and snapshot.get("remote_version_id") not in remote_ids
            )
            regular_count = sum(1 for item in versions if item.get("status") != "conflict")
            required_count = regular_count + missing_count
            keep_versions = int(config.get("keep_versions") or 20)
            if required_count > keep_versions:
                raise coded_error(
                    409,
                    "REMOTE_KEEP_TOO_SMALL",
                    "远程保留版本数不足以保存所选备份，请先调大远程保留版本数",
                    {"local_count": required_count, "keep_versions": keep_versions},
                )

        uploaded: list[str] = []
        skipped: list[str] = []
        conflict = False
        digests: dict[str, str] = {}
        current_head = next((item for item in versions if item.get("status") == "head"), None)
        head_source_time = str((current_head or {}).get("source_created_at") or (current_head or {}).get("created_at") or "")
        for index, snapshot in enumerate(reversed(snapshots)):
            set_remote_mirror_progress(
                phase="uploading",
                completed=index,
                current_label=snapshot.get("label") or snapshot["id"],
            )
            source_path = snapshot_file(DATABASE_PATH, snapshot["id"])
            if not integrity_check(source_path):
                raise coded_error(
                    400,
                    "BACKUP_CORRUPT",
                    f"本地备份“{snapshot.get('label') or snapshot['id']}”已损坏，已停止同步",
                )
            digest = leeproj.sha256_file(source_path)
            digests[snapshot["id"]] = digest
            existing = by_source.get(snapshot["id"], [])
            imported_remote_id = snapshot.get("remote_version_id")
            if (imported_remote_id and imported_remote_id in remote_ids) or any(
                item.get("content_sha256") == digest for item in existing
            ):
                skipped.append(snapshot["id"])
                set_remote_mirror_progress(completed=index + 1)
                continue
            result = remote_sync.upload_now(
                DATABASE_PATH,
                DB_LOCK,
                force=False,
                trigger="manual",
                api_version="0.20.0",
                source_database_path=source_path,
                snapshot_meta=snapshot,
                advance_head=not selected_mode or not head_source_time or str(snapshot.get("created_at") or "") >= head_source_time,
            )
            uploaded.append(snapshot["id"])
            set_remote_mirror_progress(completed=index + 1)
            if result.get("conflict"):
                conflict = True
                break
            if result.get("version", {}).get("id") == result.get("head"):
                head_source_time = str(snapshot.get("created_at") or head_source_time)

        removed: list[str] = []
        if not conflict and not selected_mode:
            set_remote_mirror_progress(phase="finalizing", current_label="")
            versions = remote_sync.list_versions(DATABASE_PATH)
            latest = snapshots[0]
            head = next((item for item in versions if item.get("status") == "head"), None)
            if not (
                head
                and head.get("is_this_device")
                and head.get("source_snapshot_id") == latest["id"]
                and head.get("content_sha256") == digests.get(latest["id"])
            ):
                source_path = snapshot_file(DATABASE_PATH, latest["id"])
                result = remote_sync.upload_now(
                    DATABASE_PATH,
                    DB_LOCK,
                    force=False,
                    trigger="manual",
                    api_version="0.20.0",
                    source_database_path=source_path,
                    snapshot_meta=latest,
                )
                uploaded.append(latest["id"])
                conflict = bool(result.get("conflict"))

        if not conflict and not selected_mode:
            local_ids = {item["id"] for item in snapshots}
            versions = remote_sync.list_versions(DATABASE_PATH)
            canonical: dict[str, str] = {}
            for item in versions:
                if not item.get("is_this_device") or item.get("status") == "conflict":
                    continue
                source_id = str(item.get("source_snapshot_id") or "")
                if source_id and source_id in local_ids and source_id not in canonical:
                    canonical[source_id] = item["id"]
            for item in versions:
                if not item.get("is_this_device") or item.get("status") in {"head", "conflict"}:
                    continue
                source_id = str(item.get("source_snapshot_id") or "")
                obsolete = not source_id or source_id not in local_ids
                duplicate = bool(source_id and canonical.get(source_id) != item["id"])
                if obsolete or duplicate:
                    remote_sync.delete_version(DATABASE_PATH, item["id"])
                    removed.append(item["id"])

        succeeded = True
        return {
            **remote_status_payload(),
            "result": {
                "local_count": len(snapshots),
                "uploaded": len(uploaded),
                "skipped": len(skipped),
                "removed": len(removed),
                "conflict": conflict,
            },
        }
    except remote_sync.RemoteError as error:
        raise remote_http(error) from error
    finally:
        set_remote_mirror_progress(
            running=False,
            phase="done" if succeeded else "error",
            completed=len(snapshots) if succeeded else remote_mirror_progress()["completed"],
            current_label="",
        )


@app.get("/api/remote/sync-local/progress", dependencies=[Depends(authorize)])
def remote_sync_local_progress():
    remote_guard()
    return remote_mirror_progress()


def import_remote_version_as_snapshot(version_id: str) -> dict:
    handle, temporary_name = tempfile.mkstemp(suffix=".leeproj")
    os.close(handle)
    temporary_path = Path(temporary_name)
    try:
        meta = remote_sync.download_version_package(DATABASE_PATH, version_id, temporary_path)
        label = str(meta.get("label") or "").strip() or f"远程：{meta.get('device_name') or '未知设备'} · {str(meta.get('created_at', ''))[:16].replace('T', ' ')}"
        return import_package_as_snapshot(
            DATABASE_PATH,
            DB_LOCK,
            temporary_path,
            label=label,
            extra={
                "remote_version_id": version_id,
                "remote_source_snapshot_id": meta.get("source_snapshot_id") or "",
                "remote_content_sha256": meta.get("content_sha256") or "",
                "remote_device_name": meta.get("device_name") or "",
            },
        )
    finally:
        temporary_path.unlink(missing_ok=True)


@app.post("/api/remote/sync-remote", dependencies=[Depends(authorize)])
def remote_sync_all_to_local(payload: Optional[RemoteServerSelection] = None):
    """Download every remote version that is not already represented locally."""
    remote_guard()
    succeeded = False
    versions: list[dict] = []
    set_remote_mirror_progress(
        running=True,
        direction="to_local",
        phase="preparing",
        completed=0,
        total=0,
        current_label="",
    )
    try:
        all_versions = remote_sync.list_versions(DATABASE_PATH)
        selected_mode = payload is not None and payload.version_ids is not None
        if selected_mode:
            requested_ids = list(dict.fromkeys(payload.version_ids or []))
            known_ids = {item["id"] for item in all_versions}
            missing_ids = [version_id for version_id in requested_ids if version_id not in known_ids]
            if missing_ids:
                raise coded_error(404, "VAULT_VERSION_NOT_FOUND", "选择的服务器备份不存在或已被删除")
            selected_ids = set(requested_ids)
            versions = [item for item in all_versions if item["id"] in selected_ids]
        else:
            versions = all_versions
        set_remote_mirror_progress(total=len(versions))
        snapshots = list_snapshots(DATABASE_PATH)
        local_by_id = {item["id"]: item for item in snapshots}
        local_remote_ids = {
            str(item.get("remote_version_id") or "") for item in snapshots
            if item.get("remote_version_id")
        }
        represented: set[str] = set()
        for version in versions:
            version_id = str(version.get("id") or "")
            if version_id in local_remote_ids:
                represented.add(version_id)
                continue
            source_id = str(version.get("source_snapshot_id") or "")
            local = local_by_id.get(source_id)
            if not local:
                continue
            content_hash = str(version.get("content_sha256") or "")
            if not content_hash or leeproj.sha256_file(snapshot_file(DATABASE_PATH, source_id)) == content_hash:
                represented.add(version_id)

        missing_count = len(versions) - len(represented)
        max_backups = int(get_backup_settings(DATABASE_PATH).get("max_backups") or 0)
        required_count = len(snapshots) + missing_count
        if max_backups > 0 and required_count > max_backups:
            raise coded_error(
                409,
                "LOCAL_KEEP_TOO_SMALL",
                "本地备份上限不足以保存全部服务器版本，请先调大本地最大备份数量",
                {"required_count": required_count, "max_backups": max_backups},
            )

        downloaded: list[str] = []
        skipped: list[str] = []
        for index, version in enumerate(reversed(versions)):
            version_id = str(version.get("id") or "")
            set_remote_mirror_progress(
                phase="downloading",
                completed=index,
                current_label=version.get("label") or version.get("device_name") or version_id,
            )
            if version_id in represented:
                skipped.append(version_id)
                set_remote_mirror_progress(completed=index + 1)
                continue
            import_remote_version_as_snapshot(version_id)
            downloaded.append(version_id)
            set_remote_mirror_progress(completed=index + 1)

        set_remote_mirror_progress(phase="finalizing", current_label="")
        prune_snapshots(DATABASE_PATH)
        succeeded = True
        return {
            **remote_status_payload(),
            "result": {
                "remote_count": len(versions),
                "downloaded": len(downloaded),
                "skipped": len(skipped),
            },
        }
    except (remote_sync.RemoteError, leeproj.PackageError) as error:
        raise remote_http(error) from error
    finally:
        set_remote_mirror_progress(
            running=False,
            direction="to_local",
            phase="done" if succeeded else "error",
            completed=len(versions) if succeeded else remote_mirror_progress()["completed"],
            current_label="",
        )


@app.post("/api/remote/versions/{version_id}/download", status_code=201, dependencies=[Depends(authorize)])
def remote_download(version_id: str):
    """Fetch a remote version into the local backup list; restoring stays a separate, confirmed step."""
    remote_guard()
    try:
        snapshot = import_remote_version_as_snapshot(version_id)
        prune_snapshots(DATABASE_PATH)
        return snapshot
    except (remote_sync.RemoteError, leeproj.PackageError) as error:
        raise remote_http(error) from error


@app.delete("/api/remote/versions/{version_id}", status_code=204, dependencies=[Depends(authorize)])
def remote_delete_version(version_id: str):
    remote_guard()
    try:
        remote_sync.delete_version(DATABASE_PATH, version_id)
    except remote_sync.RemoteError as error:
        raise remote_http(error) from error


@app.post("/api/remote/resolve", dependencies=[Depends(authorize)])
def remote_resolve(payload: RemoteResolve):
    remote_guard()
    config = remote_sync.load_config(DATABASE_PATH)
    conflict = config["conflict"]
    if not conflict:
        raise coded_error(400, "REMOTE_NO_CONFLICT", "当前没有需要处理的同步冲突")
    try:
        if payload.mode == "overwrite_remote":
            result = remote_sync.upload_now(
                DATABASE_PATH, DB_LOCK, force=True, trigger="manual", api_version="0.20.0"
            )
            return {**remote_status_payload(), "result": result}
        head = conflict["head"]
        with tempfile.TemporaryDirectory(prefix="lee-merge-") as work_name:
            work = Path(work_name)
            package = work / "head.leeproj"
            remote_sync.download_version_package(DATABASE_PATH, head, package)
            remote_db = work / "remote.sqlite"
            leeproj.read_package(package, remote_db)
            if not integrity_check(remote_db):
                raise coded_error(400, "PACKAGE_DATABASE_CORRUPT", "远程备份未通过完整性检查")
            snapshot_before_import("合并远程冲突副本前")
            summary = remote_sync.merge_remote_copies(DATABASE_PATH, DB_LOCK, remote_db, device_name="远程")
        remote_sync.adopt_version(DATABASE_PATH, DB_LOCK, head)
        remote_sync.mark_dirty()
        return {**remote_status_payload(), "merge": summary}
    except (remote_sync.RemoteError, leeproj.PackageError) as error:
        raise remote_http(error) from error


@app.post("/api/recovery/reset", dependencies=[Depends(authorize)])
def reset_damaged_database(payload: BackupRestore):
    """Start with an empty database after setting the damaged one aside (never deleted)."""
    if DATABASE_STATE["ok"]:
        raise HTTPException(status_code=400, detail="当前数据库正常，无需重置")
    if not payload.confirm:
        raise HTTPException(status_code=400, detail="重置操作需要明确确认")
    try:
        with DB_LOCK:
            quarantined = quarantine_database(DATABASE_PATH) if DATABASE_PATH.exists() else None
            init_db()
            DATABASE_STATE.update(ok=True, error=None)
        start_automatic_backup_worker()
        start_remote_sync_worker()
        return {"quarantined_database": str(quarantined) if quarantined else None}
    except Exception as exception:
        raise HTTPException(status_code=500, detail=f"重置数据库失败：{exception}") from exception


@app.delete("/api/backups/{snapshot_id}", status_code=204, dependencies=[Depends(authorize)])
def remove_backup(snapshot_id: str):
    try:
        delete_snapshot(DATABASE_PATH, snapshot_id)
    except FileNotFoundError as exception:
        raise HTTPException(status_code=404, detail=str(exception)) from exception
    except ValueError as exception:
        raise HTTPException(status_code=400, detail=str(exception)) from exception
    return Response(status_code=204)


@app.get("/api/projects", dependencies=[Depends(authorize)])
def list_projects():
    with db() as connection:
        rows = connection.execute(
            "SELECT id, title, description, created_at, updated_at FROM projects ORDER BY updated_at DESC"
        ).fetchall()
    return [dict(row) for row in rows]


@app.post("/api/projects", status_code=201, dependencies=[Depends(authorize)])
def create_project(payload: ProjectCreate):
    project_id = new_id("project")
    chapter_id = new_id("chapter")
    map_id = new_id("map")
    volume_id = new_id("volume")
    timestamp = now()
    defaults = {
        "zh-CN": {"map": "主故事线", "volume": "第一卷", "chapter": "第一章"},
        "en-US": {"map": "Main Storyline", "volume": "Volume One", "chapter": "Chapter One"},
    }[payload.locale]
    with db() as connection:
        connection.execute(
            "INSERT INTO projects(id, title, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
            (project_id, payload.title, payload.description, timestamp, timestamp),
        )
        connection.execute(
            """INSERT INTO story_maps(id, project_id, title, position, created_at, updated_at)
               VALUES (?, ?, ?, 0, ?, ?)""",
            (map_id, project_id, defaults["map"], timestamp, timestamp),
        )
        connection.execute(
            """INSERT INTO volumes(id, project_id, title, position, created_at, updated_at)
               VALUES (?, ?, ?, 0, ?, ?)""",
            (volume_id, project_id, defaults["volume"], timestamp, timestamp),
        )
        connection.execute(
            "INSERT INTO chapters(id, project_id, volume_id, title, content, position, created_at, updated_at) VALUES (?, ?, ?, ?, '', 0, ?, ?)",
            (chapter_id, project_id, volume_id, defaults["chapter"], timestamp, timestamp),
        )
    return get_project(project_id)


@app.get("/api/projects/{project_id}", dependencies=[Depends(authorize)])
def get_project(project_id: str):
    with db() as connection:
        project = connection.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not project:
            raise HTTPException(status_code=404, detail="作品不存在")
        chapters = connection.execute(
            """SELECT chapters.* FROM chapters
               LEFT JOIN volumes ON volumes.id = chapters.volume_id
               WHERE chapters.project_id = ?
               ORDER BY volumes.position, chapters.position, chapters.created_at""",
            (project_id,),
        ).fetchall()
        volumes = connection.execute(
            "SELECT * FROM volumes WHERE project_id = ? ORDER BY position, created_at", (project_id,)
        ).fetchall()
        story_maps = connection.execute(
            "SELECT * FROM story_maps WHERE project_id = ? ORDER BY position, created_at", (project_id,)
        ).fetchall()
        nodes = connection.execute("SELECT * FROM nodes WHERE project_id = ?", (project_id,)).fetchall()
        edges = connection.execute("SELECT * FROM edges WHERE project_id = ?", (project_id,)).fetchall()
        notes = connection.execute(
            "SELECT * FROM node_notes WHERE project_id = ? ORDER BY node_id, position, created_at", (project_id,)
        ).fetchall()
    return {
        **dict(project),
        "maps": [dict(row) for row in story_maps],
        "volumes": [dict(row) for row in volumes],
        "chapters": [dict(row) for row in chapters],
        "nodes": [serialize_node(row) for row in nodes],
        "edges": [dict(row) for row in edges],
        "notes": [{**dict(row), "locked": bool(row["locked"])} for row in notes],
    }


@app.get("/api/projects/{project_id}/package", dependencies=[Depends(authorize)])
def export_project_package(project_id: str):
    with db() as connection:
        project = connection.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not project:
            raise HTTPException(status_code=404, detail="作品不存在")
        volumes = connection.execute(
            "SELECT id, title, position FROM volumes WHERE project_id = ? ORDER BY position, created_at",
            (project_id,),
        ).fetchall()
        chapters = connection.execute(
            "SELECT id, volume_id, title, content, position FROM chapters WHERE project_id = ? ORDER BY position, created_at",
            (project_id,),
        ).fetchall()
        maps = connection.execute(
            "SELECT id, title, position FROM story_maps WHERE project_id = ? ORDER BY position, created_at",
            (project_id,),
        ).fetchall()
        nodes = connection.execute(
            "SELECT * FROM nodes WHERE project_id = ? ORDER BY created_at, id", (project_id,)
        ).fetchall()
        edges = connection.execute(
            "SELECT * FROM edges WHERE project_id = ? ORDER BY created_at, id", (project_id,)
        ).fetchall()
        notes = connection.execute(
            "SELECT * FROM node_notes WHERE project_id = ? ORDER BY node_id, position, created_at", (project_id,)
        ).fetchall()
    package = {
        "format": "lee-project",
        "version": 1,
        "title": project["title"],
        "description": project["description"],
        "volumes": [{"key": row["id"], "title": row["title"], "position": row["position"]} for row in volumes],
        "chapters": [{
            "key": row["id"], "volume_key": row["volume_id"], "title": row["title"],
            "content": row["content"], "position": row["position"],
        } for row in chapters],
        "maps": [{"key": row["id"], "title": row["title"], "position": row["position"]} for row in maps],
        "nodes": [{
            "key": row["id"], "map_key": row["map_id"], "label": row["label"], "note": row["note"],
            "node_type": row["node_type"], "shape": row["shape"], "color": row["color"],
            "x": row["x"], "y": row["y"], "chapter_key": row["chapter_id"],
        } for row in nodes],
        "edges": [{
            "key": row["id"], "map_key": row["map_id"], "source_key": row["source_id"],
            "target_key": row["target_id"], "label": row["label"], "chapter_key": row["chapter_id"],
            "line_style": row["line_style"], "color": row["color"],
            "source_port": row["source_port"], "target_port": row["target_port"],
        } for row in edges],
        "notes": [{
            "key": row["id"], "node_key": row["node_id"], "content": row["content"],
            "locked": bool(row["locked"]), "position": row["position"],
        } for row in notes],
    }
    package_bytes = json.dumps(package, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(package_bytes) > 100 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="完整项目包不能超过 100 MB")
    return Response(content=package_bytes, media_type="application/json")


@app.post("/api/projects/import", status_code=201, dependencies=[Depends(authorize)])
def import_project_package(payload: ProjectPackage):
    total_text_size = sum(len(chapter.content) for chapter in payload.chapters)
    total_text_size += sum(len(note.content) for note in payload.notes)
    if total_text_size > 100_000_000:
        raise HTTPException(status_code=413, detail="完整项目包正文和便签总量不能超过 100 MB")

    def unique_keys(items, label):
        keys = [item.key for item in items]
        if len(set(keys)) != len(keys):
            raise HTTPException(status_code=400, detail=f"项目包中包含重复的{label}标识")
        return set(keys)

    volume_keys = unique_keys(payload.volumes, "故事卷")
    chapter_keys = unique_keys(payload.chapters, "章节")
    map_keys = unique_keys(payload.maps, "故事地图")
    node_keys = unique_keys(payload.nodes, "节点")
    unique_keys(payload.edges, "连线")
    unique_keys(payload.notes, "便签")

    for chapter in payload.chapters:
        if chapter.volume_key is not None and chapter.volume_key not in volume_keys:
            raise HTTPException(status_code=400, detail="项目包章节引用了不存在的故事卷")
    nodes_by_key = {node.key: node for node in payload.nodes}
    for node in payload.nodes:
        if node.map_key not in map_keys:
            raise HTTPException(status_code=400, detail="项目包节点引用了不存在的故事地图")
        if node.chapter_key is not None and node.chapter_key not in chapter_keys:
            raise HTTPException(status_code=400, detail="项目包节点引用了不存在的章节")
    edge_pairs = set()
    for edge in payload.edges:
        if edge.map_key not in map_keys:
            raise HTTPException(status_code=400, detail="项目包连线引用了不存在的故事地图")
        if edge.source_key not in node_keys or edge.target_key not in node_keys:
            raise HTTPException(status_code=400, detail="项目包连线引用了不存在的节点")
        source = nodes_by_key[edge.source_key]
        target = nodes_by_key[edge.target_key]
        if source.map_key != edge.map_key or target.map_key != edge.map_key:
            raise HTTPException(status_code=400, detail="项目包连线不能跨故事地图连接节点")
        if edge.source_key == edge.target_key:
            raise HTTPException(status_code=400, detail="项目包中不能包含连接自身的连线")
        pair = (edge.source_key, edge.target_key)
        if pair in edge_pairs:
            raise HTTPException(status_code=400, detail="项目包中包含重复连线")
        edge_pairs.add(pair)
        if edge.chapter_key is not None and edge.chapter_key not in chapter_keys:
            raise HTTPException(status_code=400, detail="项目包连线引用了不存在的章节")
    for note in payload.notes:
        if note.node_key not in node_keys:
            raise HTTPException(status_code=400, detail="项目包便签引用了不存在的节点")

    project_id = new_id("project")
    volume_ids = {item.key: new_id("volume") for item in payload.volumes}
    chapter_ids = {item.key: new_id("chapter") for item in payload.chapters}
    map_ids = {item.key: new_id("map") for item in payload.maps}
    node_ids = {item.key: new_id("node") for item in payload.nodes}
    edge_ids = {item.key: new_id("edge") for item in payload.edges}
    note_ids = {item.key: new_id("note") for item in payload.notes}
    snapshot_before_import("导入完整作品包前")
    timestamp = now()

    with db() as connection:
        connection.execute(
            "INSERT INTO projects(id, title, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
            (project_id, payload.title, payload.description, timestamp, timestamp),
        )
        for volume in payload.volumes:
            connection.execute(
                "INSERT INTO volumes(id, project_id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                (volume_ids[volume.key], project_id, volume.title, volume.position, timestamp, timestamp),
            )
        for story_map in payload.maps:
            connection.execute(
                "INSERT INTO story_maps(id, project_id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                (map_ids[story_map.key], project_id, story_map.title, story_map.position, timestamp, timestamp),
            )
        for chapter in payload.chapters:
            connection.execute(
                """INSERT INTO chapters(id, project_id, volume_id, title, content, position, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (chapter_ids[chapter.key], project_id,
                 volume_ids.get(chapter.volume_key) if chapter.volume_key else None,
                 chapter.title, chapter.content, chapter.position, timestamp, timestamp),
            )
        for node in payload.nodes:
            connection.execute(
                """INSERT INTO nodes(id, project_id, map_id, label, note, node_type, shape, color, x, y,
                   chapter_id, scene_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)""",
                (node_ids[node.key], project_id, map_ids[node.map_key], node.label, node.note, node.node_type,
                 node.shape, node.color, node.x, node.y,
                 chapter_ids.get(node.chapter_key) if node.chapter_key else None, timestamp, timestamp),
            )
        for edge in payload.edges:
            connection.execute(
                """INSERT INTO edges(id, project_id, map_id, source_id, target_id, label, chapter_id,
                   line_style, color, source_port, target_port, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (edge_ids[edge.key], project_id, map_ids[edge.map_key], node_ids[edge.source_key],
                 node_ids[edge.target_key], edge.label,
                 chapter_ids.get(edge.chapter_key) if edge.chapter_key else None,
                 edge.line_style, edge.color, edge.source_port, edge.target_port, timestamp),
            )
        for note in payload.notes:
            connection.execute(
                """INSERT INTO node_notes(id, project_id, node_id, content, locked, position, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (note_ids[note.key], project_id, node_ids[note.node_key], note.content,
                 int(note.locked), note.position, timestamp, timestamp),
            )

    return get_project(project_id)


@app.post("/api/projects/{project_id}/maps", status_code=201, dependencies=[Depends(authorize)])
def create_story_map(project_id: str, payload: StoryMapCreate):
    map_id = new_id("map")
    timestamp = now()
    with db() as connection:
        project = connection.execute("SELECT id FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not project:
            raise HTTPException(status_code=404, detail="作品不存在")
        position = connection.execute(
            "SELECT COALESCE(MAX(position), -1) + 1 AS position FROM story_maps WHERE project_id = ?",
            (project_id,),
        ).fetchone()["position"]
        connection.execute(
            """INSERT INTO story_maps(id, project_id, title, position, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (map_id, project_id, payload.title, position, timestamp, timestamp),
        )
        connection.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (timestamp, project_id))
        row = connection.execute("SELECT * FROM story_maps WHERE id = ?", (map_id,)).fetchone()
    return dict(row)


def chapter_reference(connection: sqlite3.Connection, project_id: str, chapter_id: Optional[str]):
    if not chapter_id:
        return None
    row = connection.execute(
        """SELECT chapters.id, chapters.title, volumes.title AS volume_title
           FROM chapters LEFT JOIN volumes ON volumes.id = chapters.volume_id
           WHERE chapters.id = ? AND chapters.project_id = ?""",
        (chapter_id, project_id),
    ).fetchone()
    return dict(row) if row else None


@app.get("/api/projects/{project_id}/maps/{map_id}/package", dependencies=[Depends(authorize)])
def export_story_map_package(project_id: str, map_id: str):
    with db() as connection:
        project = connection.execute("SELECT id FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not project:
            raise HTTPException(status_code=404, detail="作品不存在")
        return build_story_map_package(connection, project_id, map_id)


def build_story_map_package(connection: sqlite3.Connection, project_id: str, map_id: str):
    story_map = connection.execute(
        "SELECT id, title FROM story_maps WHERE id = ? AND project_id = ?", (map_id, project_id)
    ).fetchone()
    if not story_map:
        raise HTTPException(status_code=404, detail="故事地图不存在或不属于当前作品")
    node_rows = connection.execute(
        "SELECT * FROM nodes WHERE project_id = ? AND map_id = ? ORDER BY created_at, id",
        (project_id, map_id),
    ).fetchall()
    edge_rows = connection.execute(
        "SELECT * FROM edges WHERE project_id = ? AND map_id = ? ORDER BY created_at, id",
        (project_id, map_id),
    ).fetchall()
    note_rows = connection.execute(
        """SELECT node_notes.* FROM node_notes
           JOIN nodes ON nodes.id = node_notes.node_id
           WHERE nodes.project_id = ? AND nodes.map_id = ?
           ORDER BY node_notes.node_id, node_notes.position, node_notes.created_at""",
        (project_id, map_id),
    ).fetchall()
    notes_by_node = {}
    for row in note_rows:
        notes_by_node.setdefault(row["node_id"], []).append({
            "content": row["content"], "locked": bool(row["locked"]),
        })
    nodes = [{
        "key": row["id"], "label": row["label"], "note": row["note"],
        "node_type": row["node_type"], "shape": row["shape"], "color": row["color"],
        "x": row["x"], "y": row["y"],
        "chapter": chapter_reference(connection, project_id, row["chapter_id"]),
        "notes": notes_by_node.get(row["id"], []),
    } for row in node_rows]
    edges = [{
        "source_key": row["source_id"], "target_key": row["target_id"], "label": row["label"],
        "chapter": chapter_reference(connection, project_id, row["chapter_id"]),
        "line_style": row["line_style"], "color": row["color"],
        "source_port": row["source_port"], "target_port": row["target_port"],
    } for row in edge_rows]
    return {
        "format": "lee-story-map", "version": 1, "title": story_map["title"],
        "nodes": nodes, "edges": edges,
    }


@app.post("/api/projects/{project_id}/maps/export-zip", dependencies=[Depends(authorize)])
def export_story_maps_package_zip(project_id: str, payload: StoryMapPackageExport):
    if len(set(payload.map_ids)) != len(payload.map_ids):
        raise HTTPException(status_code=400, detail="导出列表中包含重复故事地图")
    with db() as connection:
        project = connection.execute("SELECT id FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not project:
            raise HTTPException(status_code=404, detail="作品不存在")
        archive_buffer = io.BytesIO()
        used_names = set()
        with zipfile.ZipFile(archive_buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for map_id in payload.map_ids:
                package = build_story_map_package(connection, project_id, map_id)
                base_name = safe_archive_component(package["title"])
                filename = f"{base_name}.leemap"
                suffix = 2
                while filename.casefold() in used_names:
                    filename = f"{base_name} ({suffix}).leemap"
                    suffix += 1
                used_names.add(filename.casefold())
                archive.writestr(
                    filename,
                    f"{json.dumps(package, ensure_ascii=False, indent=2)}\n",
                )
    return Response(content=archive_buffer.getvalue(), media_type="application/zip")


@app.post("/api/projects/{project_id}/maps/import", status_code=201, dependencies=[Depends(authorize)])
def import_story_map_package(project_id: str, payload: StoryMapPackage):
    if sum(len(node.notes) for node in payload.nodes) > 10_000:
        raise HTTPException(status_code=413, detail="故事地图数据包中的便签总数不能超过 10000 条")
    node_keys = [node.key for node in payload.nodes]
    if len(set(node_keys)) != len(node_keys):
        raise HTTPException(status_code=400, detail="地图数据包中包含重复节点标识")
    node_key_set = set(node_keys)
    edge_pairs = set()
    for edge in payload.edges:
        if edge.source_key not in node_key_set or edge.target_key not in node_key_set:
            raise HTTPException(status_code=400, detail="地图连线引用了不存在的节点")
        if edge.source_key == edge.target_key:
            raise HTTPException(status_code=400, detail="地图数据包中不能包含连接自身的连线")
        edge_pair = (edge.source_key, edge.target_key)
        if edge_pair in edge_pairs:
            raise HTTPException(status_code=400, detail="地图数据包中包含重复连线")
        edge_pairs.add(edge_pair)

    snapshot_before_import("导入故事地图前")
    timestamp = now()
    map_id = new_id("map")
    node_ids = {node.key: new_id("node") for node in payload.nodes}
    imported_nodes = []
    imported_edges = []
    imported_notes = []
    resolved_links = 0
    unresolved_links = 0

    with db() as connection:
        project = connection.execute("SELECT id FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not project:
            raise HTTPException(status_code=404, detail="作品不存在")
        map_position = connection.execute(
            "SELECT COALESCE(MAX(position), -1) + 1 AS position FROM story_maps WHERE project_id = ?",
            (project_id,),
        ).fetchone()["position"]
        connection.execute(
            "INSERT INTO story_maps(id, project_id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
            (map_id, project_id, payload.title, map_position, timestamp, timestamp),
        )

        def resolve_chapter(reference):
            nonlocal resolved_links, unresolved_links
            if not reference:
                return None
            chapter = None
            if reference.id:
                chapter = connection.execute(
                    "SELECT id FROM chapters WHERE id = ? AND project_id = ?", (reference.id, project_id)
                ).fetchone()
            if not chapter:
                query = """SELECT chapters.id FROM chapters
                           LEFT JOIN volumes ON volumes.id = chapters.volume_id
                           WHERE chapters.project_id = ? AND chapters.title = ?"""
                params = [project_id, reference.title]
                if reference.volume_title is not None:
                    query += " AND COALESCE(volumes.title, '') = ?"
                    params.append(reference.volume_title)
                query += " ORDER BY volumes.position, chapters.position, chapters.created_at LIMIT 1"
                chapter = connection.execute(query, params).fetchone()
            if chapter:
                resolved_links += 1
                return chapter["id"]
            unresolved_links += 1
            return None

        for position, node in enumerate(payload.nodes):
            node_id = node_ids[node.key]
            connection.execute(
                """INSERT INTO nodes(id, project_id, map_id, label, note, node_type, shape, color, x, y,
                   chapter_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (node_id, project_id, map_id, node.label, node.note, node.node_type, node.shape,
                 node.color, node.x, node.y, resolve_chapter(node.chapter), timestamp, timestamp),
            )
            row = connection.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
            imported_nodes.append(serialize_node(row))
            for note_position, note in enumerate(node.notes):
                note_id = new_id("note")
                connection.execute(
                    """INSERT INTO node_notes(id, project_id, node_id, content, locked, position, created_at, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                    (note_id, project_id, node_id, note.content, int(note.locked), note_position, timestamp, timestamp),
                )
                note_row = connection.execute("SELECT * FROM node_notes WHERE id = ?", (note_id,)).fetchone()
                imported_notes.append({**dict(note_row), "locked": bool(note_row["locked"])})

        for edge in payload.edges:
            edge_id = new_id("edge")
            connection.execute(
                """INSERT INTO edges(id, project_id, map_id, source_id, target_id, label, chapter_id,
                   line_style, color, source_port, target_port, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (edge_id, project_id, map_id, node_ids[edge.source_key], node_ids[edge.target_key],
                 edge.label, resolve_chapter(edge.chapter), edge.line_style, edge.color,
                 edge.source_port, edge.target_port, timestamp),
            )
            imported_edges.append(dict(connection.execute("SELECT * FROM edges WHERE id = ?", (edge_id,)).fetchone()))
        connection.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (timestamp, project_id))
        imported_map = dict(connection.execute("SELECT * FROM story_maps WHERE id = ?", (map_id,)).fetchone())

    return {
        "map": imported_map,
        "nodes": imported_nodes,
        "edges": imported_edges,
        "notes": imported_notes,
        "chapter_links": {"resolved": resolved_links, "unresolved": unresolved_links},
    }


@app.post("/api/projects/{project_id}/maps/{map_id}/import", dependencies=[Depends(authorize)])
def replace_story_map_with_package(project_id: str, map_id: str, payload: StoryMapPackage):
    if sum(len(node.notes) for node in payload.nodes) > 10_000:
        raise HTTPException(status_code=413, detail="故事地图数据包中的便签总数不能超过 10000 条")
    node_keys = [node.key for node in payload.nodes]
    if len(set(node_keys)) != len(node_keys):
        raise HTTPException(status_code=400, detail="地图数据包中包含重复节点标识")
    node_key_set = set(node_keys)
    edge_pairs = set()
    for edge in payload.edges:
        if edge.source_key not in node_key_set or edge.target_key not in node_key_set:
            raise HTTPException(status_code=400, detail="地图连线引用了不存在的节点")
        if edge.source_key == edge.target_key:
            raise HTTPException(status_code=400, detail="地图数据包中不能包含连接自身的连线")
        edge_pair = (edge.source_key, edge.target_key)
        if edge_pair in edge_pairs:
            raise HTTPException(status_code=400, detail="地图数据包中包含重复连线")
        edge_pairs.add(edge_pair)

    snapshot_before_import("替换故事地图前")
    with db() as connection:
        project = connection.execute("SELECT id FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not project:
            raise HTTPException(status_code=404, detail="作品不存在")
        target_map = connection.execute(
            "SELECT * FROM story_maps WHERE id = ? AND project_id = ?", (map_id, project_id)
        ).fetchone()
        if not target_map:
            raise HTTPException(status_code=404, detail="目标故事地图不存在或不属于当前作品")

        connection.execute("DELETE FROM nodes WHERE map_id = ?", (map_id,))
        node_ids = {node.key: new_id("node") for node in payload.nodes}
        timestamp = now()
        imported_nodes = []
        imported_edges = []
        imported_notes = []
        resolved_links = 0
        unresolved_links = 0

        def resolve_chapter(reference):
            nonlocal resolved_links, unresolved_links
            if not reference:
                return None
            chapter = None
            if reference.id:
                chapter = connection.execute(
                    "SELECT id FROM chapters WHERE id = ? AND project_id = ?", (reference.id, project_id)
                ).fetchone()
            if not chapter:
                query = """SELECT chapters.id FROM chapters
                           LEFT JOIN volumes ON volumes.id = chapters.volume_id
                           WHERE chapters.project_id = ? AND chapters.title = ?"""
                params = [project_id, reference.title]
                if reference.volume_title is not None:
                    query += " AND COALESCE(volumes.title, '') = ?"
                    params.append(reference.volume_title)
                query += " ORDER BY volumes.position, chapters.position, chapters.created_at LIMIT 1"
                chapter = connection.execute(query, params).fetchone()
            if chapter:
                resolved_links += 1
                return chapter["id"]
            unresolved_links += 1
            return None

        for position, node in enumerate(payload.nodes):
            node_id = node_ids[node.key]
            connection.execute(
                """INSERT INTO nodes(id, project_id, map_id, label, note, node_type, shape, color, x, y,
                   chapter_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (node_id, project_id, map_id, node.label, node.note, node.node_type, node.shape,
                 node.color, node.x, node.y, resolve_chapter(node.chapter), timestamp, timestamp),
            )
            row = connection.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
            imported_nodes.append(serialize_node(row))
            for note_position, note in enumerate(node.notes):
                note_id = new_id("note")
                connection.execute(
                    """INSERT INTO node_notes(id, project_id, node_id, content, locked, position, created_at, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                    (note_id, project_id, node_id, note.content, int(note.locked), note_position, timestamp, timestamp),
                )
                note_row = connection.execute("SELECT * FROM node_notes WHERE id = ?", (note_id,)).fetchone()
                imported_notes.append({**dict(note_row), "locked": bool(note_row["locked"])})

        for edge in payload.edges:
            edge_id = new_id("edge")
            connection.execute(
                """INSERT INTO edges(id, project_id, map_id, source_id, target_id, label, chapter_id,
                   line_style, color, source_port, target_port, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (edge_id, project_id, map_id, node_ids[edge.source_key], node_ids[edge.target_key],
                 edge.label, resolve_chapter(edge.chapter), edge.line_style, edge.color,
                 edge.source_port, edge.target_port, timestamp),
            )
            imported_edges.append(dict(connection.execute("SELECT * FROM edges WHERE id = ?", (edge_id,)).fetchone()))

        connection.execute("UPDATE story_maps SET updated_at = ? WHERE id = ?", (timestamp, map_id))
        connection.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (timestamp, project_id))
        updated_map = dict(connection.execute("SELECT * FROM story_maps WHERE id = ?", (map_id,)).fetchone())

    return {
        "map": updated_map,
        "nodes": imported_nodes,
        "edges": imported_edges,
        "notes": imported_notes,
        "chapter_links": {"resolved": resolved_links, "unresolved": unresolved_links},
    }


@app.patch("/api/maps/{map_id}", dependencies=[Depends(authorize)])
def update_story_map(map_id: str, payload: StoryMapUpdate):
    changes = payload.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(status_code=400, detail="没有需要更新的字段")
    changes["updated_at"] = now()
    with db() as connection:
        story_map = connection.execute("SELECT project_id FROM story_maps WHERE id = ?", (map_id,)).fetchone()
        if not story_map:
            raise HTTPException(status_code=404, detail="故事地图不存在")
        assignments = ", ".join(f"{column} = ?" for column in changes)
        connection.execute(f"UPDATE story_maps SET {assignments} WHERE id = ?", (*changes.values(), map_id))
        connection.execute(
            "UPDATE projects SET updated_at = ? WHERE id = ?",
            (changes["updated_at"], story_map["project_id"]),
        )
        row = connection.execute("SELECT * FROM story_maps WHERE id = ?", (map_id,)).fetchone()
    return dict(row)


@app.delete("/api/maps/{map_id}", status_code=204, dependencies=[Depends(authorize)])
def delete_story_map(map_id: str):
    snapshot_before_destructive("删除故事地图")
    with db() as connection:
        story_map = connection.execute("SELECT project_id FROM story_maps WHERE id = ?", (map_id,)).fetchone()
        if not story_map:
            raise HTTPException(status_code=404, detail="故事地图不存在")
        connection.execute("DELETE FROM story_maps WHERE id = ?", (map_id,))
        remaining = connection.execute(
            "SELECT id FROM story_maps WHERE project_id = ? ORDER BY position, created_at",
            (story_map["project_id"],),
        ).fetchall()
        for position, item in enumerate(remaining):
            connection.execute("UPDATE story_maps SET position = ? WHERE id = ?", (position, item["id"]))
        connection.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now(), story_map["project_id"]))
    return Response(status_code=204)


@app.delete("/api/maps/{map_id}/canvas", dependencies=[Depends(authorize)])
def clear_story_map_canvas(map_id: str):
    snapshot_before_destructive("清空故事地图画布")
    with db() as connection:
        story_map = connection.execute("SELECT project_id FROM story_maps WHERE id = ?", (map_id,)).fetchone()
        if not story_map:
            raise HTTPException(status_code=404, detail="故事地图不存在")
        node_count = connection.execute(
            "SELECT COUNT(*) AS count FROM nodes WHERE map_id = ?", (map_id,)
        ).fetchone()["count"]
        edge_count = connection.execute(
            "SELECT COUNT(*) AS count FROM edges WHERE map_id = ?", (map_id,)
        ).fetchone()["count"]
        note_count = connection.execute(
            """SELECT COUNT(*) AS count FROM node_notes
               WHERE node_id IN (SELECT id FROM nodes WHERE map_id = ?)""",
            (map_id,),
        ).fetchone()["count"]
        connection.execute("DELETE FROM nodes WHERE map_id = ?", (map_id,))
        connection.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now(), story_map["project_id"]))
    return {"nodes": node_count, "edges": edge_count, "notes": note_count}


@app.delete("/api/projects/{project_id}/canvas", dependencies=[Depends(authorize)])
def clear_project_canvas(project_id: str):
    snapshot_before_destructive("清空作品画布")
    with db() as connection:
        project = connection.execute("SELECT id FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not project:
            raise HTTPException(status_code=404, detail="作品不存在")
        node_count = connection.execute(
            "SELECT COUNT(*) AS count FROM nodes WHERE project_id = ?", (project_id,)
        ).fetchone()["count"]
        edge_count = connection.execute(
            "SELECT COUNT(*) AS count FROM edges WHERE project_id = ?", (project_id,)
        ).fetchone()["count"]
        note_count = connection.execute(
            "SELECT COUNT(*) AS count FROM node_notes WHERE project_id = ?", (project_id,)
        ).fetchone()["count"]
        connection.execute("DELETE FROM nodes WHERE project_id = ?", (project_id,))
        connection.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now(), project_id))
    return {"nodes": node_count, "edges": edge_count, "notes": note_count}


@app.post("/api/projects/{project_id}/volumes", status_code=201, dependencies=[Depends(authorize)])
def create_volume(project_id: str, payload: VolumeCreate):
    volume_id = new_id("volume")
    timestamp = now()
    with db() as connection:
        project = connection.execute("SELECT id FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not project:
            raise HTTPException(status_code=404, detail="作品不存在")
        position = connection.execute(
            "SELECT COALESCE(MAX(position), -1) + 1 AS position FROM volumes WHERE project_id = ?",
            (project_id,),
        ).fetchone()["position"]
        connection.execute(
            """INSERT INTO volumes(id, project_id, title, position, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (volume_id, project_id, payload.title, position, timestamp, timestamp),
        )
        connection.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (timestamp, project_id))
        row = connection.execute("SELECT * FROM volumes WHERE id = ?", (volume_id,)).fetchone()
    return dict(row)


@app.delete("/api/volumes/{volume_id}", dependencies=[Depends(authorize)])
def delete_volume(volume_id: str):
    snapshot_before_destructive("删除故事卷")
    timestamp = now()
    with db() as connection:
        volume = connection.execute(
            "SELECT id, project_id FROM volumes WHERE id = ?", (volume_id,)
        ).fetchone()
        if not volume:
            raise HTTPException(status_code=404, detail="故事卷不存在")
        volumes = connection.execute(
            "SELECT id FROM volumes WHERE project_id = ? ORDER BY position, created_at",
            (volume["project_id"],),
        ).fetchall()
        target_volume_id = next((item["id"] for item in volumes if item["id"] != volume_id), None)
        chapters = connection.execute(
            "SELECT id FROM chapters WHERE volume_id = ? ORDER BY position, created_at", (volume_id,)
        ).fetchall()
        if target_volume_id:
            next_position = connection.execute(
                "SELECT COALESCE(MAX(position), -1) + 1 AS position FROM chapters WHERE volume_id = ?",
                (target_volume_id,),
            ).fetchone()["position"]
            for offset, chapter in enumerate(chapters):
                connection.execute(
                    "UPDATE chapters SET volume_id = ?, position = ? WHERE id = ?",
                    (target_volume_id, next_position + offset, chapter["id"]),
                )
        else:
            next_position = connection.execute(
                "SELECT COALESCE(MAX(position), -1) + 1 AS position FROM chapters WHERE project_id = ? AND volume_id IS NULL",
                (volume["project_id"],),
            ).fetchone()["position"]
            for offset, chapter in enumerate(chapters):
                connection.execute(
                    "UPDATE chapters SET volume_id = NULL, position = ? WHERE id = ?",
                    (next_position + offset, chapter["id"]),
                )
        connection.execute("DELETE FROM volumes WHERE id = ?", (volume_id,))
        remaining_volumes = connection.execute(
            "SELECT id FROM volumes WHERE project_id = ? ORDER BY position, created_at",
            (volume["project_id"],),
        ).fetchall()
        for position, item in enumerate(remaining_volumes):
            connection.execute("UPDATE volumes SET position = ? WHERE id = ?", (position, item["id"]))
        connection.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (timestamp, volume["project_id"]))
    return {"deleted_volume_id": volume_id, "moved_chapters": len(chapters), "target_volume_id": target_volume_id}


@app.post("/api/projects/{project_id}/chapters", status_code=201, dependencies=[Depends(authorize)])
def create_chapter(project_id: str, payload: ChapterCreate):
    chapter_id = new_id("chapter")
    timestamp = now()
    with db() as connection:
        project = connection.execute("SELECT id FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not project:
            raise HTTPException(status_code=404, detail="作品不存在")
        if payload.volume_id:
            volume = connection.execute(
                "SELECT id FROM volumes WHERE id = ? AND project_id = ?", (payload.volume_id, project_id)
            ).fetchone()
        else:
            volume = connection.execute(
                "SELECT id FROM volumes WHERE project_id = ? ORDER BY position, created_at LIMIT 1", (project_id,)
            ).fetchone()
        if not volume:
            raise HTTPException(status_code=400, detail="故事卷不存在或不属于当前作品")
        position = connection.execute(
            "SELECT COALESCE(MAX(position), -1) + 1 AS position FROM chapters WHERE volume_id = ?",
            (volume["id"],),
        ).fetchone()["position"]
        connection.execute(
            "INSERT INTO chapters(id, project_id, volume_id, title, content, position, created_at, updated_at) VALUES (?, ?, ?, ?, '', ?, ?, ?)",
            (chapter_id, project_id, volume["id"], payload.title, position, timestamp, timestamp),
        )
        connection.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (timestamp, project_id))
        row = connection.execute("SELECT * FROM chapters WHERE id = ?", (chapter_id,)).fetchone()
    return dict(row)


@app.post("/api/projects/{project_id}/chapters/import-text", status_code=201, dependencies=[Depends(authorize)])
def import_text_chapters(project_id: str, payload: TextChapterImport):
    total_characters = sum(len(item.content) for item in payload.files)
    if total_characters > 10_000_000:
        raise HTTPException(status_code=413, detail="TXT 文件总内容过大，请分批导入（总计不超过 1000 万字）")
    snapshot_before_import("导入 TXT 章节前")
    timestamp = now()
    imported = []
    with db() as connection:
        project = connection.execute("SELECT id FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not project:
            raise HTTPException(status_code=404, detail="作品不存在")
        volume = connection.execute(
            "SELECT id FROM volumes WHERE id = ? AND project_id = ?",
            (payload.volume_id, project_id),
        ).fetchone()
        if not volume:
            raise HTTPException(status_code=400, detail="故事卷不存在或不属于当前作品")
        position = connection.execute(
            "SELECT COALESCE(MAX(position), -1) + 1 AS position FROM chapters WHERE volume_id = ?",
            (payload.volume_id,),
        ).fetchone()["position"]
        for offset, item in enumerate(payload.files):
            chapter_id = new_id("chapter")
            connection.execute(
                """INSERT INTO chapters(id, project_id, volume_id, title, content, position, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    chapter_id, project_id, payload.volume_id, item.title, item.content,
                    position + offset, timestamp, timestamp,
                ),
            )
            row = connection.execute("SELECT * FROM chapters WHERE id = ?", (chapter_id,)).fetchone()
            imported.append(dict(row))
        connection.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (timestamp, project_id))
    return {"chapters": imported}


def safe_archive_component(value: str) -> str:
    component = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", value).strip(" .")
    if not component:
        component = "未命名"
    if re.fullmatch(r"(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])", component, re.IGNORECASE):
        component = f"_{component}"
    return component[:120]


def read_markdown_archive(archive_bytes: bytes) -> List[dict]:
    if len(archive_bytes) > 12 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="ZIP 文件不能超过 12 MB")
    try:
        with zipfile.ZipFile(io.BytesIO(archive_bytes)) as archive:
            entries = sorted(
                (entry for entry in archive.infolist()
                if not entry.is_dir() and entry.filename.lower().endswith((".md", ".markdown"))),
                key=lambda entry: entry.filename.casefold(),
            )
            if not entries:
                raise HTTPException(status_code=400, detail="ZIP 压缩包中没有 .md 文件")
            if len(entries) > 50:
                raise HTTPException(status_code=413, detail="ZIP 中一次最多导入 50 个 Markdown 文件")
            if any(entry.file_size > 6 * 1024 * 1024 for entry in entries):
                raise HTTPException(status_code=413, detail="ZIP 中单个 Markdown 文件不能超过 6 MB")
            if sum(entry.file_size for entry in entries) > 12 * 1024 * 1024:
                raise HTTPException(status_code=413, detail="ZIP 中 Markdown 文件总大小不能超过 12 MB")
            files = []
            for entry in entries:
                if entry.flag_bits & 0x1:
                    raise HTTPException(status_code=400, detail="ZIP 中的 Markdown 文件不能加密")
                name = entry.filename.replace("\\", "/").rstrip("/").split("/")[-1]
                title = Path(name).stem.strip()[:120] or "未命名章节"
                try:
                    content = archive.read(entry).decode("utf-8-sig")
                except (UnicodeDecodeError, RuntimeError, NotImplementedError, OSError, zlib.error) as error:
                    raise HTTPException(status_code=400, detail=f"无法读取“{name}”：请使用 UTF-8 编码且不要加密") from error
                files.append({"title": title, "content": content, "name": name, "size": entry.file_size})
    except zipfile.BadZipFile as error:
        raise HTTPException(status_code=400, detail="无法读取 ZIP 文件，请确认压缩包有效") from error
    return files


@app.post("/api/projects/{project_id}/chapters/parse-markdown-zip", dependencies=[Depends(authorize)])
async def parse_markdown_zip(project_id: str, request: Request):
    with db() as connection:
        project = connection.execute("SELECT id FROM projects WHERE id = ?", (project_id,)).fetchone()
    if not project:
        raise HTTPException(status_code=404, detail="作品不存在")
    archive_bytes = bytearray()
    async for chunk in request.stream():
        archive_bytes.extend(chunk)
        if len(archive_bytes) > 12 * 1024 * 1024:
            raise HTTPException(status_code=413, detail="ZIP 文件不能超过 12 MB")
    return {"files": read_markdown_archive(bytes(archive_bytes))}


@app.post("/api/projects/{project_id}/chapters/import-markdown", status_code=201, dependencies=[Depends(authorize)])
def import_markdown_chapters(project_id: str, payload: MarkdownChapterImport):
    total_characters = sum(len(item.content) for item in payload.files)
    if total_characters > 10_000_000:
        raise HTTPException(status_code=413, detail="Markdown 文件总内容过大，请分批导入（总计不超过 1000 万字）")
    if payload.mode == "replace":
        target_ids = [item.target_chapter_id for item in payload.files]
        if any(not chapter_id for chapter_id in target_ids) or len(set(target_ids)) != len(target_ids):
            raise HTTPException(status_code=400, detail="替换模式下，每个 Markdown 文件必须指定不同的目标章节")
    snapshot_before_import("导入 Markdown 章节前")
    timestamp = now()
    imported = []
    with db() as connection:
        project = connection.execute("SELECT id FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not project:
            raise HTTPException(status_code=404, detail="作品不存在")
        volume = None
        if payload.mode == "new":
            if not payload.volume_id:
                raise HTTPException(status_code=400, detail="新建章节时必须选择故事卷")
            volume = connection.execute(
                "SELECT id FROM volumes WHERE id = ? AND project_id = ?", (payload.volume_id, project_id)
            ).fetchone()
            if not volume:
                raise HTTPException(status_code=400, detail="故事卷不存在或不属于当前作品")
        if payload.mode == "replace":
            targets = []
            for item in payload.files:
                target = connection.execute(
                    "SELECT * FROM chapters WHERE id = ? AND project_id = ?",
                    (item.target_chapter_id, project_id),
                ).fetchone()
                if not target:
                    raise HTTPException(status_code=400, detail="目标章节不存在或不属于当前作品")
                targets.append(target)
            for target, item in zip(targets, payload.files):
                connection.execute(
                    "UPDATE chapters SET content = ?, updated_at = ? WHERE id = ?",
                    (item.content, timestamp, target["id"]),
                )
                row = connection.execute("SELECT * FROM chapters WHERE id = ?", (target["id"],)).fetchone()
                imported.append(dict(row))
        else:
            position = connection.execute(
                "SELECT COALESCE(MAX(position), -1) + 1 AS position FROM chapters WHERE volume_id = ?",
                (payload.volume_id,),
            ).fetchone()["position"]
            for offset, item in enumerate(payload.files):
                chapter_id = new_id("chapter")
                connection.execute(
                    """INSERT INTO chapters(id, project_id, volume_id, title, content, position, created_at, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                    (chapter_id, project_id, payload.volume_id, item.title, item.content,
                     position + offset, timestamp, timestamp),
                )
                row = connection.execute("SELECT * FROM chapters WHERE id = ?", (chapter_id,)).fetchone()
                imported.append(dict(row))
        connection.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (timestamp, project_id))
    return {"chapters": imported, "mode": payload.mode}


@app.post("/api/projects/{project_id}/chapters/export-markdown-zip", dependencies=[Depends(authorize)])
def export_markdown_zip(project_id: str, payload: MarkdownChapterExport):
    total_characters = sum(len(item.content) for item in payload.files)
    if total_characters > 50_000_000:
        raise HTTPException(status_code=413, detail="Markdown ZIP 内容过大，请分批导出")
    with db() as connection:
        project = connection.execute("SELECT id FROM projects WHERE id = ?", (project_id,)).fetchone()
    if not project:
        raise HTTPException(status_code=404, detail="作品不存在")
    archive_buffer = io.BytesIO()
    used_paths = set()
    with zipfile.ZipFile(archive_buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for item in payload.files:
            volume = safe_archive_component(item.volume_title)
            title = safe_archive_component(item.title)
            base_path = f"{volume}/{title}"
            path = f"{base_path}.md"
            duplicate = 2
            while path.casefold() in used_paths:
                path = f"{base_path} ({duplicate}).md"
                duplicate += 1
            used_paths.add(path.casefold())
            body = item.content or ""
            archive.writestr(path, f"# {item.title}\n\n{body}" if body else f"# {item.title}\n")
    return Response(content=archive_buffer.getvalue(), media_type="application/zip")


@app.patch("/api/chapters/{chapter_id}", dependencies=[Depends(authorize)])
def update_chapter(chapter_id: str, payload: ChapterUpdate):
    changes = payload.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(status_code=400, detail="没有需要更新的字段")
    changes["updated_at"] = now()
    with db() as connection:
        chapter = connection.execute("SELECT project_id FROM chapters WHERE id = ?", (chapter_id,)).fetchone()
        if not chapter:
            raise HTTPException(status_code=404, detail="章节不存在")
        if "volume_id" in changes:
            volume = connection.execute(
                "SELECT id FROM volumes WHERE id = ? AND project_id = ?",
                (changes["volume_id"], chapter["project_id"]),
            ).fetchone()
            if not volume:
                raise HTTPException(status_code=400, detail="故事卷不存在或不属于当前作品")
        assignments = ", ".join(f"{column} = ?" for column in changes)
        connection.execute(f"UPDATE chapters SET {assignments} WHERE id = ?", (*changes.values(), chapter_id))
        connection.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (changes["updated_at"], chapter["project_id"]))
        row = connection.execute("SELECT * FROM chapters WHERE id = ?", (chapter_id,)).fetchone()
    return dict(row)


@app.delete("/api/chapters/{chapter_id}", status_code=204, dependencies=[Depends(authorize)])
def delete_chapter(chapter_id: str):
    snapshot_before_destructive("删除章节")
    with db() as connection:
        chapter = connection.execute(
            "SELECT project_id, volume_id FROM chapters WHERE id = ?", (chapter_id,)
        ).fetchone()
        if not chapter:
            raise HTTPException(status_code=404, detail="章节不存在")
        connection.execute("DELETE FROM chapters WHERE id = ?", (chapter_id,))
        if chapter["volume_id"]:
            remaining = connection.execute(
                "SELECT id FROM chapters WHERE volume_id = ? ORDER BY position, created_at",
                (chapter["volume_id"],),
            ).fetchall()
        else:
            remaining = connection.execute(
                "SELECT id FROM chapters WHERE project_id = ? AND volume_id IS NULL ORDER BY position, created_at",
                (chapter["project_id"],),
            ).fetchall()
        for position, item in enumerate(remaining):
            connection.execute("UPDATE chapters SET position = ? WHERE id = ?", (position, item["id"]))
        connection.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now(), chapter["project_id"]))
    return Response(status_code=204)


@app.post("/api/projects/{project_id}/chapters/bulk-delete", dependencies=[Depends(authorize)])
def bulk_delete_chapters(project_id: str, payload: ChapterBulkDelete):
    snapshot_before_destructive("批量删除章节")
    chapter_ids = list(dict.fromkeys(payload.chapter_ids))
    placeholders = ", ".join("?" for _ in chapter_ids)
    with db() as connection:
        project = connection.execute("SELECT id FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not project:
            raise HTTPException(status_code=404, detail="作品不存在")
        rows = connection.execute(
            f"SELECT id FROM chapters WHERE project_id = ? AND id IN ({placeholders})",
            (project_id, *chapter_ids),
        ).fetchall()
        if len(rows) != len(chapter_ids):
            raise HTTPException(status_code=400, detail="部分章节不存在或不属于当前作品")
        connection.execute(
            f"DELETE FROM chapters WHERE project_id = ? AND id IN ({placeholders})",
            (project_id, *chapter_ids),
        )
        volumes = connection.execute(
            "SELECT id FROM volumes WHERE project_id = ? ORDER BY position, created_at", (project_id,)
        ).fetchall()
        for volume in volumes:
            remaining = connection.execute(
                "SELECT id FROM chapters WHERE volume_id = ? ORDER BY position, created_at", (volume["id"],)
            ).fetchall()
            for position, chapter in enumerate(remaining):
                connection.execute("UPDATE chapters SET position = ? WHERE id = ?", (position, chapter["id"]))
        connection.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now(), project_id))
    return {"chapters": len(chapter_ids)}


@app.post("/api/projects/{project_id}/nodes", status_code=201, dependencies=[Depends(authorize)])
def create_node(project_id: str, payload: NodeCreate):
    node_id = new_id("node")
    timestamp = now()
    values = payload.model_dump()
    with db() as connection:
        project = connection.execute("SELECT id FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not project:
            raise HTTPException(status_code=404, detail="作品不存在")
        if values["map_id"]:
            story_map = connection.execute(
                "SELECT id FROM story_maps WHERE id = ? AND project_id = ?", (values["map_id"], project_id)
            ).fetchone()
        else:
            story_map = connection.execute(
                "SELECT id FROM story_maps WHERE project_id = ? ORDER BY position, created_at LIMIT 1", (project_id,)
            ).fetchone()
        if not story_map:
            raise HTTPException(status_code=400, detail="故事地图不存在或不属于当前作品")
        values["map_id"] = story_map["id"]
        if values["chapter_id"]:
            linked = connection.execute(
                "SELECT id FROM chapters WHERE id = ? AND project_id = ?", (values["chapter_id"], project_id)
            ).fetchone()
            if not linked:
                raise HTTPException(status_code=400, detail="链接的章节不属于当前作品")
        connection.execute(
            """INSERT INTO nodes(id, project_id, map_id, label, note, node_type, shape, color, x, y, chapter_id, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (node_id, project_id, values["map_id"], values["label"], values["note"], values["node_type"], values["shape"],
             values["color"], values["x"], values["y"], values["chapter_id"], timestamp, timestamp),
        )
        row = connection.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
    return serialize_node(row)


@app.patch("/api/nodes/{node_id}", dependencies=[Depends(authorize)])
def update_node(node_id: str, payload: NodeUpdate):
    changes = payload.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(status_code=400, detail="没有需要更新的字段")
    changes["updated_at"] = now()
    with db() as connection:
        node = connection.execute("SELECT project_id, chapter_id FROM nodes WHERE id = ?", (node_id,)).fetchone()
        if not node:
            raise HTTPException(status_code=404, detail="节点不存在")
        chapter_id = changes.get("chapter_id")
        if chapter_id:
            linked = connection.execute(
                "SELECT id FROM chapters WHERE id = ? AND project_id = ?", (chapter_id, node["project_id"])
            ).fetchone()
            if not linked:
                raise HTTPException(status_code=400, detail="链接的章节不属于当前作品")
        assignments = ", ".join(f"{column} = ?" for column in changes)
        connection.execute(f"UPDATE nodes SET {assignments} WHERE id = ?", (*changes.values(), node_id))
        row = connection.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
    return serialize_node(row)


@app.delete("/api/nodes/{node_id}", status_code=204, dependencies=[Depends(authorize)])
def delete_node(node_id: str):
    snapshot_before_destructive("删除流程图节点")
    with db() as connection:
        result = connection.execute("DELETE FROM nodes WHERE id = ?", (node_id,))
        if result.rowcount == 0:
            raise HTTPException(status_code=404, detail="节点不存在")
    return Response(status_code=204)


@app.post("/api/nodes/{node_id}/notes", status_code=201, dependencies=[Depends(authorize)])
def create_node_note(node_id: str, payload: NodeNoteCreate):
    note_id = new_id("note")
    timestamp = now()
    with db() as connection:
        node = connection.execute("SELECT project_id FROM nodes WHERE id = ?", (node_id,)).fetchone()
        if not node:
            raise HTTPException(status_code=404, detail="节点不存在")
        position = connection.execute(
            "SELECT COALESCE(MAX(position), -1) + 1 AS position FROM node_notes WHERE node_id = ?", (node_id,)
        ).fetchone()["position"]
        connection.execute(
            """INSERT INTO node_notes(id, project_id, node_id, content, locked, position, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (note_id, node["project_id"], node_id, payload.content, int(payload.locked), position, timestamp, timestamp),
        )
        row = connection.execute("SELECT * FROM node_notes WHERE id = ?", (note_id,)).fetchone()
    return {**dict(row), "locked": bool(row["locked"])}


@app.patch("/api/notes/{note_id}", dependencies=[Depends(authorize)])
def update_node_note(note_id: str, payload: NodeNoteUpdate):
    changes = payload.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(status_code=400, detail="没有需要更新的字段")
    if "locked" in changes:
        changes["locked"] = int(changes["locked"])
    changes["updated_at"] = now()
    with db() as connection:
        note = connection.execute("SELECT id FROM node_notes WHERE id = ?", (note_id,)).fetchone()
        if not note:
            raise HTTPException(status_code=404, detail="便签不存在")
        assignments = ", ".join(f"{column} = ?" for column in changes)
        connection.execute(f"UPDATE node_notes SET {assignments} WHERE id = ?", (*changes.values(), note_id))
        row = connection.execute("SELECT * FROM node_notes WHERE id = ?", (note_id,)).fetchone()
    return {**dict(row), "locked": bool(row["locked"])}


@app.delete("/api/notes/{note_id}", status_code=204, dependencies=[Depends(authorize)])
def delete_node_note(note_id: str):
    snapshot_before_destructive("删除节点便签")
    with db() as connection:
        result = connection.execute("DELETE FROM node_notes WHERE id = ?", (note_id,))
        if result.rowcount == 0:
            raise HTTPException(status_code=404, detail="便签不存在")
    return Response(status_code=204)


@app.post("/api/projects/{project_id}/edges", status_code=201, dependencies=[Depends(authorize)])
def create_edge(project_id: str, payload: EdgeCreate):
    if payload.source_id == payload.target_id:
        raise HTTPException(status_code=400, detail="不能连接节点自身")
    edge_id = new_id("edge")
    timestamp = now()
    with db() as connection:
        nodes = connection.execute(
            "SELECT id, map_id FROM nodes WHERE project_id = ? AND id IN (?, ?)",
            (project_id, payload.source_id, payload.target_id),
        ).fetchall()
        if len(nodes) != 2:
            raise HTTPException(status_code=400, detail="连线节点不属于当前作品")
        map_ids = {node["map_id"] for node in nodes}
        if len(map_ids) != 1:
            raise HTTPException(status_code=400, detail="不能连接不同故事地图中的节点")
        map_id = next(iter(map_ids))
        if payload.chapter_id:
            chapter = connection.execute(
                "SELECT id FROM chapters WHERE id = ? AND project_id = ?", (payload.chapter_id, project_id)
            ).fetchone()
            if not chapter:
                raise HTTPException(status_code=400, detail="连线链接的章节不属于当前作品")
        try:
            connection.execute(
                """INSERT INTO edges(
                       id, project_id, map_id, source_id, target_id, label, chapter_id,
                       line_style, color, source_port, target_port, created_at
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    edge_id, project_id, map_id, payload.source_id, payload.target_id, payload.label,
                    payload.chapter_id, payload.line_style, payload.color,
                    payload.source_port, payload.target_port, timestamp,
                ),
            )
        except sqlite3.IntegrityError:
            raise HTTPException(status_code=409, detail="这两个节点已经连接")
        row = connection.execute("SELECT * FROM edges WHERE id = ?", (edge_id,)).fetchone()
    return dict(row)


@app.patch("/api/edges/{edge_id}", dependencies=[Depends(authorize)])
def update_edge(edge_id: str, payload: EdgeUpdate):
    changes = payload.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(status_code=400, detail="没有需要更新的字段")
    with db() as connection:
        edge = connection.execute("SELECT project_id FROM edges WHERE id = ?", (edge_id,)).fetchone()
        if not edge:
            raise HTTPException(status_code=404, detail="连线不存在")
        chapter_id = changes.get("chapter_id")
        if chapter_id:
            chapter = connection.execute(
                "SELECT id FROM chapters WHERE id = ? AND project_id = ?", (chapter_id, edge["project_id"])
            ).fetchone()
            if not chapter:
                raise HTTPException(status_code=400, detail="连线链接的章节不属于当前作品")
        assignments = ", ".join(f"{column} = ?" for column in changes)
        connection.execute(f"UPDATE edges SET {assignments} WHERE id = ?", (*changes.values(), edge_id))
        row = connection.execute("SELECT * FROM edges WHERE id = ?", (edge_id,)).fetchone()
    return dict(row)


@app.delete("/api/edges/{edge_id}", status_code=204, dependencies=[Depends(authorize)])
def delete_edge(edge_id: str):
    snapshot_before_destructive("删除流程图连线")
    with db() as connection:
        result = connection.execute("DELETE FROM edges WHERE id = ?", (edge_id,))
        if result.rowcount == 0:
            raise HTTPException(status_code=404, detail="连线不存在")
    return Response(status_code=204)

