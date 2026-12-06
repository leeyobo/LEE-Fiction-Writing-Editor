import hashlib
import io
import json
import os
import sqlite3
import tempfile
import time
import unittest
import zipfile
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from app import main


class ApiFlowTest(unittest.TestCase):
    def setUp(self):
        main.stop_automatic_backup_worker()
        self.temporary_directory = tempfile.TemporaryDirectory()
        main.DATABASE_PATH = Path(self.temporary_directory.name) / "test.db"
        main.API_KEY = ""
        main.BACKUP_STARTUP_ERROR = None
        main.BACKUP_RUNTIME_ERROR = None
        main.LAST_DESTRUCTIVE_SNAPSHOT_AT = 0.0
        main.AUTO_BACKUP_DIRTY = False
        main.AUTO_BACKUP_DIRTY_SINCE = 0.0
        main.AUTO_BACKUP_LAST_CHANGE_AT = 0.0
        main.AUTO_BACKUP_LAST_CREATED_AT = 0.0
        main.AUTO_BACKUP_NEXT_RUN_AT = 0.0
        main.AUTO_BACKUP_RETRY_AT = 0.0
        main.DATABASE_STATE.update(ok=True, error=None)
        main.init_db()
        self.client_context = TestClient(main.app)
        self.client = self.client_context.__enter__()

    def tearDown(self):
        self.client_context.__exit__(None, None, None)
        self.temporary_directory.cleanup()

    def test_project_chapter_and_map_roundtrip(self):
        project = self.client.post(
            "/api/projects", json={"title": "Test novel", "description": ""}
        ).json()
        chapter = project["chapters"][0]
        response = self.client.patch(
            f"/api/chapters/{chapter['id']}",
            json={"title": "Chapter one", "content": "The story begins in the rain."},
        )
        self.assertEqual(response.status_code, 200)

        first = self.client.post(
            f"/api/projects/{project['id']}/nodes",
            json={
                "label": "Storm", "node_type": "plot", "shape": "rounded",
                "color": "blue", "x": 80, "y": 90, "chapter_id": chapter["id"],
            },
        ).json()
        second = self.client.post(
            f"/api/projects/{project['id']}/nodes",
            json={
                "label": "Visitor", "node_type": "character", "shape": "hexagon",
                "color": "violet", "x": 320, "y": 90,
            },
        ).json()
        edge = self.client.post(
            f"/api/projects/{project['id']}/edges",
            json={
                "source_id": first["id"], "target_id": second["id"], "label": "introduces",
                "source_port": "bottom", "target_port": "top_left",
                "line_style": "dashed", "color": "green",
            },
        )
        self.assertEqual(edge.status_code, 201)

        edge_update = self.client.patch(
            f"/api/edges/{edge.json()['id']}",
            json={
                "label": "A conditional transition", "chapter_id": chapter["id"],
                "line_style": "dotted", "color": "rose",
            },
        )
        self.assertEqual(edge_update.status_code, 200)

        first_note = self.client.post(
            f"/api/nodes/{first['id']}/notes",
            json={"content": "Reveal the hidden motive.", "locked": False},
        )
        second_note = self.client.post(
            f"/api/nodes/{first['id']}/notes",
            json={"content": "Keep this clue visible.", "locked": True},
        )
        self.assertEqual(first_note.status_code, 201)
        self.assertEqual(second_note.status_code, 201)
        self.client.patch(f"/api/notes/{first_note.json()['id']}", json={"locked": True})

        final = self.client.get(f"/api/projects/{project['id']}").json()
        self.assertNotIn("scenes", final)
        self.assertEqual(len(final["nodes"]), 2)
        self.assertNotIn("scene_id", final["nodes"][0])
        self.assertEqual(final["nodes"][0]["chapter_id"], chapter["id"])
        self.assertEqual(final["edges"][0]["chapter_id"], chapter["id"])
        self.assertEqual(final["edges"][0]["line_style"], "dotted")
        self.assertEqual(final["edges"][0]["color"], "rose")
        self.assertTrue(all(note["locked"] for note in final["notes"]))
        cleared = self.client.delete(f"/api/projects/{project['id']}/canvas")
        self.assertEqual(cleared.json(), {"nodes": 2, "edges": 1, "notes": 2})
        after_clear = self.client.get(f"/api/projects/{project['id']}").json()
        self.assertEqual(after_clear["nodes"], [])
        self.assertEqual(after_clear["edges"], [])
        self.assertEqual(after_clear["notes"], [])
        self.assertEqual(after_clear["chapters"][0]["content"], "The story begins in the rain.")

    def test_manual_backup_restore_creates_protection_snapshot(self):
        project = self.client.post(
            "/api/projects", json={"title": "Backup novel", "description": ""}
        ).json()
        chapter = project["chapters"][0]
        self.client.patch(
            f"/api/chapters/{chapter['id']}",
            json={"title": "Saved chapter", "content": "This text belongs to the snapshot."},
        )
        created = self.client.post("/api/backups", json={"label": "Milestone"})
        self.assertEqual(created.status_code, 201)
        snapshot = created.json()
        self.assertEqual(snapshot["label"], "Milestone")
        self.assertTrue(snapshot["integrity_ok"])
        self.assertEqual(snapshot["project_count"], 1)
        self.assertEqual(snapshot["chapter_count"], 1)
        downloaded = self.client.get(f"/api/backups/{snapshot['id']}/download")
        self.assertEqual(downloaded.status_code, 200)
        self.assertTrue(downloaded.content.startswith(b"SQLite format 3"))

        self.client.patch(
            f"/api/chapters/{chapter['id']}",
            json={"title": "Changed chapter", "content": "Unsaved future."},
        )
        restored = self.client.post(
            f"/api/backups/{snapshot['id']}/restore", json={"confirm": True}
        )
        self.assertEqual(restored.status_code, 200)
        self.assertEqual(restored.json()["restored"]["id"], snapshot["id"])
        self.assertEqual(restored.json()["protection_backup"]["reason"], "before_restore")

        recovered_project = self.client.get(f"/api/projects/{project['id']}").json()
        recovered_chapter = next(item for item in recovered_project["chapters"] if item["id"] == chapter["id"])
        self.assertEqual(recovered_chapter["title"], "Saved chapter")
        self.assertEqual(recovered_chapter["content"], "This text belongs to the snapshot.")
        backup_items = self.client.get("/api/backups").json()["backups"]
        reasons = [item["reason"] for item in backup_items]
        self.assertIn("manual", reasons)
        self.assertIn("before_restore", reasons)
        protection = next(item for item in backup_items if item["reason"] == "before_restore")
        self.assertEqual(self.client.delete(f"/api/backups/{protection['id']}").status_code, 204)

    def test_corrupt_backup_is_rejected_without_replacing_database(self):
        project = self.client.post(
            "/api/projects", json={"title": "Safe novel", "description": ""}
        ).json()
        snapshot = self.client.post("/api/backups", json={"label": "Will corrupt"}).json()
        path = main.backup_directory(main.DATABASE_PATH) / f"{snapshot['id']}.db"
        path.write_bytes(b"not a sqlite database")

        response = self.client.post(
            f"/api/backups/{snapshot['id']}/restore", json={"confirm": True}
        )
        self.assertEqual(response.status_code, 400)
        current = self.client.get(f"/api/projects/{project['id']}")
        self.assertEqual(current.status_code, 200)
        listed = self.client.get("/api/backups").json()["backups"]
        self.assertFalse(next(item for item in listed if item["id"] == snapshot["id"])["integrity_ok"])

    def test_session_snapshot_only_creates_the_optional_startup_point(self):
        self.client.post("/api/projects", json={"title": "Scheduled novel", "description": ""})
        first = main.ensure_startup_snapshot(main.DATABASE_PATH, main.DB_LOCK)
        second = main.ensure_startup_snapshot(main.DATABASE_PATH, main.DB_LOCK)
        self.assertEqual([item["reason"] for item in first], ["startup"])
        self.assertEqual([item["reason"] for item in second], ["startup"])
        reasons = [item["reason"] for item in main.list_snapshots(main.DATABASE_PATH)]
        self.assertEqual(reasons.count("startup"), 2)
        self.assertNotIn("daily", reasons)
        self.assertNotIn("weekly", reasons)

    def test_runtime_automatic_backup_after_successful_mutation(self):
        with patch.dict(os.environ, {"LEE_DESKTOP_MODE": "1"}):
            project = self.client.post(
                "/api/projects", json={"title": "Autosaved novel", "description": ""}
            )
            self.assertEqual(project.status_code, 201)
            self.assertTrue(main.AUTO_BACKUP_DIRTY)

            snapshot = main.run_automatic_backup_cycle(force=True)
            self.assertIsNotNone(snapshot)
            self.assertEqual(snapshot["reason"], "autosave")
            self.assertFalse(main.AUTO_BACKUP_DIRTY)
            listed = self.client.get("/api/backups").json()
            self.assertEqual(listed["backups"][0]["reason"], "autosave")
            self.assertEqual(listed["automatic_policy"]["mode"], "independent")
            self.assertEqual(listed["automatic_policy"]["interval_minutes"], 5)

    def test_automatic_backup_worker_runs_without_reopening_manager(self):
        original_poll = main.AUTO_BACKUP_POLL_SECONDS
        try:
            main.AUTO_BACKUP_POLL_SECONDS = 0.02
            with patch.dict(os.environ, {"LEE_DESKTOP_MODE": "1"}):
                main.start_automatic_backup_worker()
                main.AUTO_BACKUP_NEXT_RUN_AT = time.monotonic() - 1
                deadline = time.monotonic() + 2
                while time.monotonic() < deadline:
                    if any(item["reason"] == "autosave" for item in main.list_snapshots(main.DATABASE_PATH)):
                        break
                    time.sleep(0.02)
                self.assertTrue(
                    any(item["reason"] == "autosave" for item in main.list_snapshots(main.DATABASE_PATH))
                )
                self.assertFalse(main.AUTO_BACKUP_DIRTY)
        finally:
            main.stop_automatic_backup_worker()
            main.AUTO_BACKUP_POLL_SECONDS = original_poll

    def test_change_event_backup_can_run_independently_of_periodic_backup(self):
        original_poll = main.AUTO_BACKUP_POLL_SECONDS
        original_idle = main.AUTO_BACKUP_IDLE_SECONDS
        try:
            main.AUTO_BACKUP_POLL_SECONDS = 0.02
            main.AUTO_BACKUP_IDLE_SECONDS = 0.05
            with patch.dict(os.environ, {"LEE_DESKTOP_MODE": "1"}):
                settings = self.client.put(
                    "/api/backups/automatic",
                    json={"enabled": False, "on_change_enabled": True, "interval_minutes": 17},
                )
                self.assertEqual(settings.status_code, 200)
                self.assertFalse(settings.json()["automatic"])
                self.assertTrue(settings.json()["on_change_backup"])

                project = self.client.post(
                    "/api/projects", json={"title": "Event backup", "description": ""}
                )
                self.assertEqual(project.status_code, 201)
                main.start_automatic_backup_worker()

                deadline = time.monotonic() + 2
                while time.monotonic() < deadline:
                    if any(item["reason"] == "autosave" for item in main.list_snapshots(main.DATABASE_PATH)):
                        break
                    time.sleep(0.02)

                autosaves = [
                    item for item in main.list_snapshots(main.DATABASE_PATH)
                    if item["reason"] == "autosave"
                ]
                self.assertEqual(len(autosaves), 1)
                self.assertFalse(main.AUTO_BACKUP_DIRTY)
        finally:
            main.stop_automatic_backup_worker()
            main.AUTO_BACKUP_POLL_SECONDS = original_poll
            main.AUTO_BACKUP_IDLE_SECONDS = original_idle

    def test_periodic_backup_schedule_is_user_configurable_and_persisted(self):
        with patch.dict(os.environ, {"LEE_DESKTOP_MODE": "1"}):
            enabled = self.client.put(
                "/api/backups/automatic",
                json={"enabled": True, "on_change_enabled": False, "interval_minutes": 17},
            )
            self.assertEqual(enabled.status_code, 200, enabled.text)
            self.assertTrue(enabled.json()["automatic"])
            self.assertFalse(enabled.json()["on_change_backup"])
            self.assertEqual(enabled.json()["automatic_policy"]["interval_minutes"], 17)

            listed = self.client.get("/api/backups").json()
            self.assertTrue(listed["automatic"])
            self.assertEqual(listed["automatic_policy"]["mode"], "independent")
            self.assertEqual(listed["automatic_policy"]["interval_minutes"], 17)
            self.assertGreater(listed["automatic_policy"]["seconds_until_next"], 0)

            # A due periodic run creates a recovery point without relying on
            # an editor mutation or an idle-input signal.
            main.AUTO_BACKUP_NEXT_RUN_AT = time.monotonic() - 1
            snapshot = main.run_automatic_backup_cycle()
            self.assertIsNotNone(snapshot)
            self.assertEqual(snapshot["reason"], "autosave")

            disabled = self.client.put(
                "/api/backups/automatic",
                json={"enabled": False, "on_change_enabled": True, "interval_minutes": 17},
            )
            self.assertEqual(disabled.status_code, 200)
            self.assertFalse(disabled.json()["automatic"])
            self.assertTrue(disabled.json()["on_change_backup"])
            self.assertEqual(main.AUTO_BACKUP_NEXT_RUN_AT, 0.0)

            project = self.client.post(
                "/api/projects", json={"title": "Event-only backup", "description": ""}
            ).json()
            chapter_id = project["chapters"][0]["id"]
            changed = self.client.patch(
                f"/api/chapters/{chapter_id}", json={"content": "Saved with only change backup on."}
            )
            self.assertEqual(changed.status_code, 200)
            main.AUTO_BACKUP_LAST_CHANGE_AT = time.monotonic() - main.AUTO_BACKUP_IDLE_SECONDS - 1
            snapshot = main.run_automatic_backup_cycle()
            self.assertIsNotNone(snapshot)
            self.assertFalse(main.AUTO_BACKUP_DIRTY)

            both_disabled = self.client.put(
                "/api/backups/automatic",
                json={"enabled": False, "on_change_enabled": False, "interval_minutes": 17},
            )
            self.assertEqual(both_disabled.status_code, 200)
            self.assertFalse(both_disabled.json()["automatic"])
            self.assertFalse(both_disabled.json()["on_change_backup"])
            autosaves_before = sum(
                item["reason"] == "autosave" for item in main.list_snapshots(main.DATABASE_PATH)
            )
            project = self.client.post(
                "/api/projects", json={"title": "No auto backup", "description": ""}
            ).json()
            changed = self.client.patch(
                f"/api/chapters/{project['chapters'][0]['id']}",
                json={"content": "Both writing backup switches are off."},
            )
            self.assertEqual(changed.status_code, 200)
            self.assertIsNone(main.run_automatic_backup_cycle())
            self.assertTrue(main.AUTO_BACKUP_DIRTY)
            self.assertEqual(
                sum(item["reason"] == "autosave" for item in main.list_snapshots(main.DATABASE_PATH)),
                autosaves_before,
            )

    def test_imports_keep_a_before_import_recovery_point(self):
        with patch.dict(os.environ, {"LEE_DESKTOP_MODE": "1"}):
            project = self.client.post(
                "/api/projects", json={"title": "Import safe", "description": ""}
            ).json()
            volume = project["volumes"][0]

            def import_snapshots():
                return [
                    item for item in main.list_snapshots(main.DATABASE_PATH)
                    if item["reason"] == "before_import"
                ]

            self.assertEqual(import_snapshots(), [])
            text = self.client.post(
                f"/api/projects/{project['id']}/chapters/import-text",
                json={"volume_id": volume["id"], "files": [{"title": "A", "content": "x"}]},
            )
            self.assertEqual(text.status_code, 201)
            self.assertEqual(len(import_snapshots()), 1)
            markdown = self.client.post(
                f"/api/projects/{project['id']}/chapters/import-markdown",
                json={"volume_id": volume["id"], "mode": "new", "files": [{"title": "B", "content": "# B"}]},
            )
            self.assertEqual(markdown.status_code, 201)
            package = self.client.get(f"/api/projects/{project['id']}/package").json()
            cloned = self.client.post("/api/projects/import", json=package)
            self.assertEqual(cloned.status_code, 201)
            snapshots = import_snapshots()
            self.assertEqual(len(snapshots), 3)
            self.assertTrue(all(item["integrity_ok"] for item in snapshots))
            # The oldest recovery point was taken before the first imported chapter existed.
            self.assertEqual(snapshots[-1]["chapter_count"], len(project["chapters"]))

    def test_exit_snapshot_is_created_only_when_changes_are_pending(self):
        with patch.dict(os.environ, {"LEE_DESKTOP_MODE": "1"}):
            self.client.put(
                "/api/backups/automatic",
                json={"enabled": False, "on_change_enabled": False, "interval_minutes": 5},
            )
            quiet = self.client.post("/api/backups/exit")
            self.assertEqual(quiet.status_code, 200)
            self.assertFalse(quiet.json()["created"])

            self.client.post("/api/projects", json={"title": "Exit snapshot", "description": ""})
            self.assertTrue(main.AUTO_BACKUP_DIRTY)
            closed = self.client.post("/api/backups/exit").json()
            self.assertTrue(closed["created"])
            self.assertEqual(closed["snapshot"]["reason"], "exit")
            self.assertFalse(main.AUTO_BACKUP_DIRTY)
            self.assertFalse(self.client.post("/api/backups/exit").json()["created"])

    def test_exit_and_import_snapshots_can_be_switched_off(self):
        with patch.dict(os.environ, {"LEE_DESKTOP_MODE": "1"}):
            info = self.client.get("/api/backups").json()
            self.assertTrue(info["exit_backup"])
            self.assertTrue(info["before_import_backup"])
            saved = self.client.put(
                "/api/backups/automatic",
                json={"enabled": False, "on_change_enabled": False,
                      "exit_enabled": False, "before_import_enabled": False},
            ).json()
            self.assertFalse(saved["exit_backup"])
            self.assertFalse(saved["before_import_backup"])

            project = self.client.post("/api/projects", json={"title": "Off", "description": ""}).json()
            self.assertFalse(self.client.post("/api/backups/exit").json()["created"])
            self.client.post(
                f"/api/projects/{project['id']}/chapters/import-text",
                json={"volume_id": project["volumes"][0]["id"], "files": [{"title": "A", "content": "x"}]},
            )
            reasons = [item["reason"] for item in main.list_snapshots(main.DATABASE_PATH)]
            self.assertNotIn("before_import", reasons)
            self.assertNotIn("exit", reasons)

    def test_startup_snapshot_can_be_switched_off(self):
        with patch.dict(os.environ, {"LEE_DESKTOP_MODE": "1"}):
            self.assertTrue(self.client.get("/api/backups").json()["startup_backup"])
            saved = self.client.put(
                "/api/backups/automatic",
                json={"enabled": False, "on_change_enabled": False, "startup_enabled": False},
            ).json()
            self.assertFalse(saved["startup_backup"])
            main.startup()
            reasons = [item["reason"] for item in main.list_snapshots(main.DATABASE_PATH)]
            self.assertNotIn("startup", reasons)
            self.assertNotIn("daily", reasons)
            self.assertNotIn("weekly", reasons)
            main.stop_automatic_backup_worker()

    def test_max_backup_count_keeps_only_the_newest_snapshots(self):
        with patch.dict(os.environ, {"LEE_DESKTOP_MODE": "1"}):
            self.client.put(
                "/api/backups/automatic",
                json={"enabled": False, "on_change_enabled": False},
            )
            ids = []
            for index in range(5):
                ids.append(self.client.post("/api/backups", json={"label": f"m{index}"}).json()["id"])
                time.sleep(0.01)
            self.assertEqual(self.client.get("/api/backups").json()["max_backups"], 0)
            self.assertEqual(self.client.put("/api/backups/limit", json={"max_backups": -1}).status_code, 422)

            result = self.client.put("/api/backups/limit", json={"max_backups": 3}).json()
            self.assertEqual(result["deleted"], 2)
            kept = [item["id"] for item in self.client.get("/api/backups").json()["backups"]]
            self.assertEqual(len(kept), 3)
            self.assertEqual(set(kept), set(ids[2:]))

            newest = self.client.post("/api/backups", json={"label": "newest"}).json()["id"]
            kept = [item["id"] for item in self.client.get("/api/backups").json()["backups"]]
            self.assertEqual(len(kept), 3)
            self.assertIn(newest, kept)
            self.assertNotIn(ids[2], kept)

            self.client.put("/api/backups/limit", json={"max_backups": 0})
            self.client.post("/api/backups", json={"label": "more"})
            self.assertEqual(len(self.client.get("/api/backups").json()["backups"]), 4)

    def test_desktop_shutdown_requires_the_launch_token(self):
        calls = []
        main.app.state.request_shutdown = lambda: calls.append("stop")
        try:
            headers = {"X-Lee-Shutdown-Token": "secret-token"}
            with patch.dict(os.environ, {"LEE_SHUTDOWN_TOKEN": "secret-token"}):
                # Not in desktop mode: refused even with the right token.
                self.assertEqual(self.client.post("/api/desktop/shutdown", headers=headers).status_code, 403)
            with patch.dict(os.environ, {"LEE_DESKTOP_MODE": "1", "LEE_SHUTDOWN_TOKEN": "secret-token"}):
                self.assertEqual(self.client.post("/api/desktop/shutdown").status_code, 403)
                self.assertEqual(
                    self.client.post("/api/desktop/shutdown", headers={"X-Lee-Shutdown-Token": "wrong"}).status_code,
                    403,
                )
                self.assertEqual(calls, [])
                self.client.post("/api/projects", json={"title": "Before quit", "description": ""})
                accepted = self.client.post("/api/desktop/shutdown", headers=headers)
                self.assertEqual(accepted.status_code, 200)
                self.assertEqual(calls, ["stop"])
                reasons = [item["reason"] for item in main.list_snapshots(main.DATABASE_PATH)]
                self.assertIn("exit", reasons)
            with patch.dict(os.environ, {"LEE_DESKTOP_MODE": "1", "LEE_SHUTDOWN_TOKEN": ""}):
                self.assertEqual(self.client.post("/api/desktop/shutdown", headers={"X-Lee-Shutdown-Token": ""}).status_code, 403)
        finally:
            del main.app.state.request_shutdown

    def test_restore_preview_lists_projects_and_reports_integrity(self):
        project = self.client.post(
            "/api/projects", json={"title": "预览作品", "description": ""}
        ).json()
        self.client.patch(
            f"/api/chapters/{project['chapters'][0]['id']}", json={"content": "你好世界"}
        )
        snapshot = self.client.post("/api/backups", json={"label": "preview"}).json()

        preview = self.client.get(f"/api/backups/{snapshot['id']}/preview")
        self.assertEqual(preview.status_code, 200)
        body = preview.json()
        self.assertTrue(body["integrity_ok"])
        self.assertTrue(body["restorable"])
        self.assertEqual(body["totals"]["project_count"], 1)
        self.assertEqual(body["totals"]["character_count"], 4)
        self.assertEqual(body["projects"][0]["title"], "预览作品")
        self.assertEqual(body["projects"][0]["chapter_count"], len(project["chapters"]))
        self.assertEqual(self.client.get("/api/backups/missing-id/preview").status_code, 404)

        path = main.backup_directory(main.DATABASE_PATH) / f"{snapshot['id']}.db"
        path.write_bytes(b"not a sqlite database")
        damaged = self.client.get(f"/api/backups/{snapshot['id']}/preview").json()
        self.assertFalse(damaged["integrity_ok"])
        self.assertFalse(damaged["restorable"])
        self.assertEqual(damaged["projects"], [])

    def test_leeproj_package_export_validation_and_import(self):
        project = self.client.post(
            "/api/projects", json={"title": "备份包作品", "description": ""}
        ).json()
        chapter_id = project["chapters"][0]["id"]
        self.client.patch(f"/api/chapters/{chapter_id}", json={"content": "备份包中的正文"})
        snapshot = self.client.post("/api/backups", json={"label": "package"}).json()

        exported = self.client.get(f"/api/backups/{snapshot['id']}/package")
        self.assertEqual(exported.status_code, 200)
        self.assertIn(".leeproj", exported.headers["content-disposition"])
        with zipfile.ZipFile(io.BytesIO(exported.content)) as archive:
            self.assertEqual(set(archive.namelist()), {"manifest.json", "database.sqlite"})
            manifest = json.loads(archive.read("manifest.json"))
            database_bytes = archive.read("database.sqlite")
        self.assertEqual(manifest["format"], "leeproj")
        self.assertEqual(manifest["format_version"], 1)
        self.assertEqual(manifest["database"]["sha256"], hashlib.sha256(database_bytes).hexdigest())
        self.assertEqual(manifest["database"]["size_bytes"], len(database_bytes))
        self.assertEqual(manifest["contents"]["projects"][0]["title"], "备份包作品")
        self.assertEqual(manifest["source"]["snapshot_id"], snapshot["id"])

        def upload(content: bytes):
            return self.client.post(
                "/api/backups/import?name=restore-me.leeproj",
                content=content,
                headers={"Content-Type": "application/octet-stream"},
            )

        def rebuilt(*, manifest_changes=None, database_edit=None):
            changed = json.loads(json.dumps(manifest))
            if manifest_changes:
                changed.update(manifest_changes)
            data = bytearray(database_bytes)
            if database_edit:
                database_edit(data)
            buffer = io.BytesIO()
            with zipfile.ZipFile(buffer, "w") as target:
                target.writestr("manifest.json", json.dumps(changed))
                target.writestr("database.sqlite", bytes(data))
            return buffer.getvalue()

        def flip_last_byte(data):
            data[-1] ^= 0xFF

        expected_failures = [
            (b"this is not a zip file", "PACKAGE_NOT_ARCHIVE"),
            (rebuilt(database_edit=flip_last_byte), "PACKAGE_CHECKSUM_MISMATCH"),
            (rebuilt(manifest_changes={"format": "other"}), "PACKAGE_FORMAT_UNSUPPORTED"),
            (rebuilt(manifest_changes={"format_version": 2}), "PACKAGE_VERSION_UNSUPPORTED"),
            (rebuilt(manifest_changes={"database": {"path": "../escape.sqlite", "size_bytes": 1, "sha256": "0"}}),
             "PACKAGE_MANIFEST_INVALID"),
        ]
        for content, code in expected_failures:
            response = upload(content)
            self.assertEqual(response.status_code, 400, code)
            self.assertEqual(response.json()["detail"]["code"], code)
        self.assertEqual(
            [item for item in main.list_snapshots(main.DATABASE_PATH) if item["reason"] == "imported"], []
        )

        imported = upload(exported.content)
        self.assertEqual(imported.status_code, 201, imported.text)
        imported_snapshot = imported.json()
        self.assertEqual(imported_snapshot["reason"], "imported")
        self.assertIn("restore-me.leeproj", imported_snapshot["label"])
        self.assertTrue(imported_snapshot["integrity_ok"])
        self.assertEqual(imported_snapshot["project_count"], 1)
        self.assertEqual(
            [item["id"] for item in self.client.get("/api/backups").json()["backups"]].count(imported_snapshot["id"]), 1
        )

        self.client.patch(f"/api/chapters/{chapter_id}", json={"content": "后来被改坏的正文"})
        restored = self.client.post(
            f"/api/backups/{imported_snapshot['id']}/restore", json={"confirm": True}
        )
        self.assertEqual(restored.status_code, 200)
        recovered = self.client.get(f"/api/projects/{project['id']}").json()
        self.assertEqual(recovered["chapters"][0]["content"], "备份包中的正文")

    def test_damaged_database_enters_recovery_mode_and_restores_from_backup(self):
        project = self.client.post(
            "/api/projects", json={"title": "Recovered novel", "description": ""}
        ).json()
        chapter_id = project["chapters"][0]["id"]
        self.client.patch(f"/api/chapters/{chapter_id}", json={"content": "important text"})
        snapshot = self.client.post("/api/backups", json={"label": "good"}).json()

        damaged_bytes = b"this is not a sqlite database" * 100
        main.DATABASE_PATH.write_bytes(damaged_bytes)
        main.startup()  # must not raise even though the database cannot be opened
        self.assertFalse(main.DATABASE_STATE["ok"])

        health = self.client.get("/api/health").json()
        self.assertTrue(health["ok"])
        self.assertFalse(health["database"]["ok"])
        blocked = self.client.get("/api/projects")
        self.assertEqual(blocked.status_code, 503)
        self.assertEqual(blocked.json()["detail"]["code"], "DATABASE_UNAVAILABLE")
        listed = self.client.get("/api/backups").json()
        self.assertFalse(listed["database"]["ok"])
        self.assertIn(snapshot["id"], [item["id"] for item in listed["backups"]])
        self.assertTrue(self.client.get(f"/api/backups/{snapshot['id']}/preview").json()["integrity_ok"])

        restored = self.client.post(f"/api/backups/{snapshot['id']}/restore", json={"confirm": True})
        self.assertEqual(restored.status_code, 200, restored.text)
        self.assertIsNone(restored.json()["protection_backup"])
        quarantined = Path(restored.json()["quarantined_database"])
        self.assertIn(".corrupt-", quarantined.name)
        self.assertEqual(quarantined.read_bytes(), damaged_bytes)
        self.assertTrue(main.DATABASE_STATE["ok"])
        recovered = self.client.get(f"/api/projects/{project['id']}")
        self.assertEqual(recovered.status_code, 200)
        self.assertEqual(recovered.json()["chapters"][0]["content"], "important text")

    def test_damaged_database_can_be_reset_without_deleting_the_damaged_file(self):
        healthy_reset = self.client.post("/api/recovery/reset", json={"confirm": True})
        self.assertEqual(healthy_reset.status_code, 400)

        damaged_bytes = b"garbage" * 512
        main.DATABASE_PATH.write_bytes(damaged_bytes)
        self.assertFalse(main.refresh_database_state())
        self.assertEqual(self.client.post("/api/recovery/reset", json={"confirm": False}).status_code, 400)
        reset = self.client.post("/api/recovery/reset", json={"confirm": True})
        self.assertEqual(reset.status_code, 200, reset.text)
        self.assertEqual(Path(reset.json()["quarantined_database"]).read_bytes(), damaged_bytes)
        self.assertTrue(main.DATABASE_STATE["ok"])
        self.assertEqual(self.client.get("/api/projects").json(), [])

    def test_desktop_backup_location_can_change_and_existing_files_are_migrated(self):
        with patch.dict(os.environ, {"LEE_DESKTOP_MODE": "1"}):
            self.client.post("/api/projects", json={"title": "Portable backups", "description": ""})
            manual = self.client.post("/api/backups", json={"label": "Before moving"}).json()
            previous = main.backup_directory(main.DATABASE_PATH)
            destination = Path(self.temporary_directory.name) / "external-backups"

            changed = self.client.put(
                "/api/backups/settings",
                json={"directory": str(destination), "copy_existing": True},
            )
            self.assertEqual(changed.status_code, 200, changed.text)
            payload = changed.json()
            self.assertEqual(Path(payload["backup_directory"]), destination.resolve())
            self.assertGreaterEqual(payload["copied_files"], 2)
            self.assertTrue((destination / f"{manual['id']}.db").is_file())
            self.assertEqual(payload["snapshot"]["reason"], "autosave")
            self.assertEqual(main.backup_directory(main.DATABASE_PATH), destination.resolve())
            self.assertNotEqual(previous.resolve(), destination.resolve())

            listed = self.client.get("/api/backups").json()
            self.assertEqual(Path(listed["backup_directory"]), destination.resolve())

    def test_complete_project_package_export_and_import_as_new_project(self):
        project = self.client.post(
            "/api/projects", json={"title": "完整项目包", "description": "项目包说明"}
        ).json()
        second_volume = self.client.post(
            f"/api/projects/{project['id']}/volumes", json={"title": "第二卷"}
        ).json()
        chapter = self.client.patch(
            f"/api/chapters/{project['chapters'][0]['id']}",
            json={"title": "雨夜", "content": "第一章正文\n\n保留 Markdown **格式**。"},
        ).json()
        second_chapter = self.client.post(
            f"/api/projects/{project['id']}/chapters",
            json={"title": "第二章", "volume_id": second_volume["id"]},
        ).json()
        second_chapter = self.client.patch(
            f"/api/chapters/{second_chapter['id']}", json={"content": "第二卷章节正文"}
        ).json()
        story_map = project["maps"][0]
        extra_map = self.client.post(
            f"/api/projects/{project['id']}/maps", json={"title": "人物关系"}
        ).json()
        source = self.client.post(
            f"/api/projects/{project['id']}/nodes",
            json={
                "label": "主角登场", "note": "节点说明", "node_type": "character", "shape": "diamond",
                "color": "violet", "x": 125, "y": 245, "chapter_id": chapter["id"], "map_id": story_map["id"],
            },
        ).json()
        target = self.client.post(
            f"/api/projects/{project['id']}/nodes",
            json={
                "label": "关键人物", "node_type": "character", "shape": "hexagon", "color": "green",
                "x": 420, "y": 260, "chapter_id": second_chapter["id"], "map_id": story_map["id"],
            },
        ).json()
        self.client.post(
            f"/api/projects/{project['id']}/nodes",
            json={"label": "另一地图节点", "map_id": extra_map["id"]},
        )
        self.client.post(
            f"/api/nodes/{source['id']}/notes", json={"content": "不可忽视的线索", "locked": True}
        )
        edge = self.client.post(
            f"/api/projects/{project['id']}/edges",
            json={
                "source_id": source["id"], "target_id": target["id"], "label": "相遇",
                "chapter_id": chapter["id"], "line_style": "dashed", "color": "rose",
                "source_port": "bottom", "target_port": "top_left",
            },
        ).json()

        exported = self.client.get(f"/api/projects/{project['id']}/package")
        self.assertEqual(exported.status_code, 200)
        package = exported.json()
        self.assertEqual(package["format"], "lee-project")
        self.assertEqual(package["version"], 1)
        self.assertEqual(package["title"], "完整项目包")
        self.assertEqual(len(package["volumes"]), 2)
        self.assertEqual(len(package["chapters"]), 2)
        self.assertEqual(len(package["maps"]), 2)
        self.assertEqual(len(package["nodes"]), 3)
        self.assertEqual(len(package["edges"]), 1)
        self.assertEqual(package["notes"][0]["content"], "不可忽视的线索")

        imported = self.client.post(
            "/api/projects/import", json={**package, "title": "完整项目包副本"}
        )
        self.assertEqual(imported.status_code, 201)
        clone = imported.json()
        self.assertEqual(clone["title"], "完整项目包副本")
        self.assertEqual(clone["description"], "项目包说明")
        self.assertNotEqual(clone["id"], project["id"])
        self.assertEqual(len(clone["volumes"]), 2)
        self.assertEqual(len(clone["chapters"]), 2)
        self.assertEqual(len(clone["maps"]), 2)
        self.assertEqual(len(clone["nodes"]), 3)
        self.assertEqual(len(clone["edges"]), 1)
        self.assertEqual(len(clone["notes"]), 1)
        cloned_chapter = next(item for item in clone["chapters"] if item["title"] == "雨夜")
        self.assertNotEqual(cloned_chapter["id"], chapter["id"])
        self.assertEqual(cloned_chapter["content"], chapter["content"])
        self.assertEqual(
            next(volume for volume in clone["volumes"] if volume["title"] == "第二卷")["id"],
            next(item for item in clone["chapters"] if item["title"] == "第二章")["volume_id"],
        )
        cloned_source = next(item for item in clone["nodes"] if item["label"] == "主角登场")
        cloned_target = next(item for item in clone["nodes"] if item["label"] == "关键人物")
        self.assertNotEqual(cloned_source["id"], source["id"])
        self.assertNotEqual(cloned_source["map_id"], story_map["id"])
        self.assertEqual(cloned_source["chapter_id"], cloned_chapter["id"])
        self.assertEqual(cloned_source["x"], 125)
        self.assertEqual(clone["edges"][0]["source_id"], cloned_source["id"])
        self.assertEqual(clone["edges"][0]["target_id"], cloned_target["id"])
        self.assertEqual(clone["edges"][0]["source_port"], "bottom")
        self.assertTrue(clone["notes"][0]["locked"])
        self.assertNotEqual(clone["notes"][0]["id"], package["notes"][0]["key"])

        before_count = len(self.client.get("/api/projects").json())
        invalid_package = {**package, "title": "不应被创建", "chapters": [
            {**package["chapters"][0], "volume_key": "missing-volume"},
            *package["chapters"][1:],
        ]}
        invalid = self.client.post("/api/projects/import", json=invalid_package)
        self.assertEqual(invalid.status_code, 400)
        self.assertEqual(len(self.client.get("/api/projects").json()), before_count)

    def test_legacy_scenes_are_promoted_to_chapters_and_links_follow(self):
        project = self.client.post(
            "/api/projects", json={"title": "Legacy novel", "description": ""}
        ).json()
        original = project["chapters"][0]
        node = self.client.post(
            f"/api/projects/{project['id']}/nodes",
            json={"label": "Old scene node", "chapter_id": original["id"]},
        ).json()
        timestamp = main.now()
        legacy_scene_id = "scene_legacy"
        with closing(sqlite3.connect(str(main.DATABASE_PATH))) as connection, connection:
            connection.execute("PRAGMA foreign_keys = ON")
            connection.execute(
                """INSERT INTO scenes(id, project_id, chapter_id, title, content, position, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    legacy_scene_id, project["id"], original["id"], "Promoted scene",
                    "Preserved scene content.", 0, timestamp, timestamp,
                ),
            )
            connection.execute(
                "UPDATE nodes SET scene_id = ? WHERE id = ?", (legacy_scene_id, node["id"])
            )

        main.init_db()
        loaded = self.client.get(f"/api/projects/{project['id']}").json()
        self.assertNotIn("scenes", loaded)
        self.assertEqual([item["title"] for item in loaded["chapters"]], ["第一章", "Promoted scene"])
        promoted = loaded["chapters"][1]
        self.assertEqual(promoted["content"], "Preserved scene content.")
        linked_node = next(item for item in loaded["nodes"] if item["id"] == node["id"])
        self.assertEqual(linked_node["chapter_id"], promoted["id"])
        self.assertNotIn("scene_id", linked_node)
        with closing(sqlite3.connect(str(main.DATABASE_PATH))) as connection, connection:
            remaining_scenes = connection.execute("SELECT COUNT(*) FROM scenes").fetchone()[0]
        self.assertEqual(remaining_scenes, 0)

    def test_bulk_delete_chapters_allows_empty_project_and_detaches_map_links(self):
        project = self.client.post(
            "/api/projects", json={"title": "Delete chapters", "description": ""}
        ).json()
        first = project["chapters"][0]
        second = self.client.post(
            f"/api/projects/{project['id']}/chapters", json={"title": "Second"}
        ).json()
        third = self.client.post(
            f"/api/projects/{project['id']}/chapters", json={"title": "Third"}
        ).json()
        source = self.client.post(
            f"/api/projects/{project['id']}/nodes",
            json={"label": "Source", "chapter_id": second["id"]},
        ).json()
        target = self.client.post(
            f"/api/projects/{project['id']}/nodes", json={"label": "Target"}
        ).json()
        edge = self.client.post(
            f"/api/projects/{project['id']}/edges",
            json={"source_id": source["id"], "target_id": target["id"], "chapter_id": second["id"]},
        )
        self.assertEqual(edge.status_code, 201)

        deleted = self.client.post(
            f"/api/projects/{project['id']}/chapters/bulk-delete",
            json={"chapter_ids": [second["id"], third["id"]]},
        )
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(deleted.json(), {"chapters": 2})
        remaining = self.client.get(f"/api/projects/{project['id']}").json()
        self.assertEqual([chapter["id"] for chapter in remaining["chapters"]], [first["id"]])
        self.assertIsNone(next(node for node in remaining["nodes"] if node["id"] == source["id"])["chapter_id"])
        self.assertIsNone(remaining["edges"][0]["chapter_id"])

        deleted_last = self.client.post(
            f"/api/projects/{project['id']}/chapters/bulk-delete",
            json={"chapter_ids": [first["id"]]},
        )
        self.assertEqual(deleted_last.status_code, 200)
        self.assertEqual(deleted_last.json(), {"chapters": 1})
        self.assertEqual(self.client.get(f"/api/projects/{project['id']}").json()["chapters"], [])

    def test_story_maps_are_independent_and_delete_cascades_only_one_map(self):
        project = self.client.post(
            "/api/projects", json={"title": "Multiple maps", "description": ""}
        ).json()
        first_map = project["maps"][0]
        second_map = self.client.post(
            f"/api/projects/{project['id']}/maps", json={"title": "人物关系"}
        ).json()
        chapter = project["chapters"][0]
        first_node = self.client.post(
            f"/api/projects/{project['id']}/nodes",
            json={"label": "主线节点", "map_id": first_map["id"], "chapter_id": chapter["id"]},
        ).json()
        second_node = self.client.post(
            f"/api/projects/{project['id']}/nodes",
            json={"label": "人物节点", "map_id": second_map["id"], "chapter_id": chapter["id"]},
        ).json()
        second_target = self.client.post(
            f"/api/projects/{project['id']}/nodes",
            json={"label": "人物节点二", "map_id": second_map["id"]},
        ).json()
        self.client.post(
            f"/api/nodes/{second_node['id']}/notes",
            json={"content": "只属于人物关系图", "locked": True},
        )
        edge = self.client.post(
            f"/api/projects/{project['id']}/edges",
            json={"source_id": second_node["id"], "target_id": second_target["id"]},
        )
        self.assertEqual(edge.status_code, 201)
        self.assertEqual(edge.json()["map_id"], second_map["id"])
        cross_map = self.client.post(
            f"/api/projects/{project['id']}/edges",
            json={"source_id": first_node["id"], "target_id": second_node["id"]},
        )
        self.assertEqual(cross_map.status_code, 400)

        cleared = self.client.delete(f"/api/maps/{second_map['id']}/canvas")
        self.assertEqual(cleared.json(), {"nodes": 2, "edges": 1, "notes": 1})
        after_clear = self.client.get(f"/api/projects/{project['id']}").json()
        self.assertEqual([node["id"] for node in after_clear["nodes"]], [first_node["id"]])
        self.assertEqual(after_clear["nodes"][0]["chapter_id"], chapter["id"])
        self.assertEqual(after_clear["notes"], [])
        self.assertEqual(len(after_clear["maps"]), 2)

        deleted = self.client.delete(f"/api/maps/{second_map['id']}")
        self.assertEqual(deleted.status_code, 204)
        after_delete = self.client.get(f"/api/projects/{project['id']}").json()
        self.assertEqual([item["id"] for item in after_delete["maps"]], [first_map["id"]])
        deleted_last = self.client.delete(f"/api/maps/{first_map['id']}")
        self.assertEqual(deleted_last.status_code, 204)
        self.assertEqual(self.client.get(f"/api/projects/{project['id']}").json()["maps"], [])
        main.init_db()
        self.assertEqual(self.client.get(f"/api/projects/{project['id']}").json()["maps"], [])

    def test_story_map_package_export_and_import_as_new_map(self):
        project = self.client.post(
            "/api/projects", json={"title": "Map package", "description": ""}
        ).json()
        story_map = project["maps"][0]
        chapter = project["chapters"][0]
        source = self.client.post(
            f"/api/projects/{project['id']}/nodes",
            json={
                "label": "起点", "note": "节点备注", "node_type": "plot", "shape": "diamond",
                "color": "violet", "x": 120, "y": 230, "chapter_id": chapter["id"],
                "map_id": story_map["id"],
            },
        ).json()
        target = self.client.post(
            f"/api/projects/{project['id']}/nodes",
            json={
                "label": "终点", "node_type": "character", "shape": "hexagon",
                "color": "green", "x": 510, "y": 280, "map_id": story_map["id"],
            },
        ).json()
        self.client.post(
            f"/api/nodes/{source['id']}/notes",
            json={"content": "锁定的线索", "locked": True},
        )
        edge = self.client.post(
            f"/api/projects/{project['id']}/edges",
            json={
                "source_id": source["id"], "target_id": target["id"], "label": "推动情节",
                "chapter_id": chapter["id"], "line_style": "dashed", "color": "rose",
                "source_port": "bottom", "target_port": "top_left",
            },
        ).json()
        self.assertEqual(edge["map_id"], story_map["id"])

        exported = self.client.get(f"/api/projects/{project['id']}/maps/{story_map['id']}/package")
        self.assertEqual(exported.status_code, 200)
        package = exported.json()
        self.assertEqual(package["format"], "lee-story-map")
        self.assertEqual(package["version"], 1)
        self.assertEqual(package["title"], story_map["title"])
        self.assertEqual(len(package["nodes"]), 2)
        self.assertEqual(len(package["edges"]), 1)
        source_package_node = next(node for node in package["nodes"] if node["key"] == source["id"])
        self.assertEqual(source_package_node["chapter"]["title"], chapter["title"])
        self.assertEqual(source_package_node["notes"], [{"content": "锁定的线索", "locked": True}])
        self.assertEqual(package["edges"][0]["source_key"], source["id"])

        imported = self.client.post(
            f"/api/projects/{project['id']}/maps/import",
            json={**package, "title": "导入后的地图"},
        )
        self.assertEqual(imported.status_code, 201)
        result = imported.json()
        self.assertEqual(result["map"]["title"], "导入后的地图")
        self.assertNotEqual(result["map"]["id"], story_map["id"])
        self.assertEqual(len(result["nodes"]), 2)
        self.assertEqual(len(result["edges"]), 1)
        self.assertEqual(len(result["notes"]), 1)
        imported_source = next(node for node in result["nodes"] if node["label"] == "起点")
        self.assertNotEqual(imported_source["id"], source["id"])
        self.assertEqual(imported_source["map_id"], result["map"]["id"])
        self.assertEqual(imported_source["chapter_id"], chapter["id"])
        self.assertEqual(imported_source["x"], 120)
        self.assertEqual(result["edges"][0]["map_id"], result["map"]["id"])
        self.assertEqual(result["edges"][0]["source_id"], imported_source["id"])
        self.assertEqual(result["edges"][0]["source_port"], "bottom")
        self.assertTrue(result["notes"][0]["locked"])
        self.assertEqual(result["chapter_links"], {"resolved": 2, "unresolved": 0})

        other_project = self.client.post(
            "/api/projects", json={"title": "Map package destination", "description": ""}
        ).json()
        cross_project = self.client.post(
            f"/api/projects/{other_project['id']}/maps/import",
            json={**package, "title": "跨作品导入"},
        )
        self.assertEqual(cross_project.status_code, 201)
        self.assertEqual(cross_project.json()["chapter_links"], {"resolved": 2, "unresolved": 0})
        destination_chapter_id = other_project["chapters"][0]["id"]
        cross_linked = next(node for node in cross_project.json()["nodes"] if node["label"] == "起点")
        self.assertEqual(cross_linked["chapter_id"], destination_chapter_id)

        before_count = len(self.client.get(f"/api/projects/{project['id']}").json()["maps"])
        invalid = self.client.post(
            f"/api/projects/{project['id']}/maps/import",
            json={
                "format": "lee-story-map", "version": 1, "title": "不应创建",
                "nodes": [{"key": "only", "label": "唯一节点"}],
                "edges": [{"source_key": "only", "target_key": "missing"}],
            },
        )
        self.assertEqual(invalid.status_code, 400)
        after_count = len(self.client.get(f"/api/projects/{project['id']}").json()["maps"])
        self.assertEqual(after_count, before_count)

    def test_story_map_package_can_replace_an_existing_map(self):
        project = self.client.post(
            "/api/projects", json={"title": "Replace map", "description": ""}
        ).json()
        target_map = project["maps"][0]
        source_map = self.client.post(
            f"/api/projects/{project['id']}/maps", json={"title": "导入来源"}
        ).json()
        old_node = self.client.post(
            f"/api/projects/{project['id']}/nodes",
            json={"label": "将被替换的节点", "map_id": target_map["id"]},
        ).json()
        source_node = self.client.post(
            f"/api/projects/{project['id']}/nodes",
            json={"label": "替换后的节点", "note": "新地图注释", "shape": "diamond", "map_id": source_map["id"]},
        ).json()
        self.client.post(
            f"/api/nodes/{source_node['id']}/notes", json={"content": "替换后的便签", "locked": True}
        )
        package = self.client.get(
            f"/api/projects/{project['id']}/maps/{source_map['id']}/package"
        ).json()

        invalid = self.client.post(
            f"/api/projects/{project['id']}/maps/{target_map['id']}/import",
            json={
                "format": "lee-story-map", "version": 1, "title": "无效包",
                "nodes": [{"key": "only", "label": "节点"}],
                "edges": [{"source_key": "only", "target_key": "missing"}],
            },
        )
        self.assertEqual(invalid.status_code, 400)
        after_invalid = self.client.get(f"/api/projects/{project['id']}").json()
        self.assertEqual([node["id"] for node in after_invalid["nodes"] if node["map_id"] == target_map["id"]], [old_node["id"]])

        replaced = self.client.post(
            f"/api/projects/{project['id']}/maps/{target_map['id']}/import", json=package
        )
        self.assertEqual(replaced.status_code, 200)
        result = replaced.json()
        self.assertEqual(result["map"]["id"], target_map["id"])
        self.assertEqual(result["map"]["title"], target_map["title"])
        self.assertEqual([node["label"] for node in result["nodes"]], ["替换后的节点"])
        self.assertNotEqual(result["nodes"][0]["id"], source_node["id"])
        self.assertEqual(len(result["notes"]), 1)
        self.assertTrue(result["notes"][0]["locked"])

        updated_project = self.client.get(f"/api/projects/{project['id']}").json()
        self.assertEqual(len(updated_project["maps"]), 2)
        self.assertEqual(
            {node["map_id"] for node in updated_project["nodes"]},
            {target_map["id"], source_map["id"]},
        )
        self.assertEqual(
            len([node for node in updated_project["nodes"] if node["map_id"] == target_map["id"]]), 1
        )

        other_project = self.client.post(
            "/api/projects", json={"title": "Other project", "description": ""}
        ).json()
        wrong_project = self.client.post(
            f"/api/projects/{other_project['id']}/maps/{target_map['id']}/import", json=package
        )
        self.assertEqual(wrong_project.status_code, 404)

    def test_multiple_story_map_packages_export_as_zip(self):
        project = self.client.post(
            "/api/projects", json={"title": "Multi-map export", "description": ""}
        ).json()
        first_map = project["maps"][0]
        second_map = self.client.post(
            f"/api/projects/{project['id']}/maps", json={"title": "支线故事"}
        ).json()
        self.client.post(
            f"/api/projects/{project['id']}/nodes",
            json={"label": "主线节点", "map_id": first_map["id"]},
        )
        self.client.post(
            f"/api/projects/{project['id']}/nodes",
            json={"label": "支线节点", "map_id": second_map["id"]},
        )

        response = self.client.post(
            f"/api/projects/{project['id']}/maps/export-zip",
            json={"map_ids": [first_map["id"], second_map["id"]]},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["content-type"], "application/zip")
        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
            self.assertEqual(set(archive.namelist()), {"主故事线.leemap", "支线故事.leemap"})
            first_package = json.loads(archive.read("主故事线.leemap"))
            second_package = json.loads(archive.read("支线故事.leemap"))
        self.assertEqual(first_package["nodes"][0]["label"], "主线节点")
        self.assertEqual(second_package["nodes"][0]["label"], "支线节点")

        duplicate_ids = self.client.post(
            f"/api/projects/{project['id']}/maps/export-zip",
            json={"map_ids": [first_map["id"], first_map["id"]]},
        )
        self.assertEqual(duplicate_ids.status_code, 400)
        missing_map = self.client.post(
            f"/api/projects/{project['id']}/maps/export-zip",
            json={"map_ids": ["not-a-map"]},
        )
        self.assertEqual(missing_map.status_code, 404)

    def test_existing_single_canvas_database_is_migrated_to_default_story_map(self):
        legacy_path = Path(self.temporary_directory.name) / "legacy-map.db"
        timestamp = main.now()
        with closing(sqlite3.connect(str(legacy_path))) as connection, connection:
            connection.executescript(
                """
                CREATE TABLE projects (id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
                CREATE TABLE nodes (
                    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, label TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
                    node_type TEXT NOT NULL DEFAULT 'plot', shape TEXT NOT NULL DEFAULT 'rounded', color TEXT NOT NULL DEFAULT 'blue',
                    x REAL NOT NULL DEFAULT 0, y REAL NOT NULL DEFAULT 0, chapter_id TEXT, scene_id TEXT,
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
                );
                CREATE TABLE edges (
                    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, source_id TEXT NOT NULL, target_id TEXT NOT NULL,
                    label TEXT NOT NULL DEFAULT '', chapter_id TEXT, line_style TEXT NOT NULL DEFAULT 'solid',
                    color TEXT NOT NULL DEFAULT 'blue', source_port TEXT NOT NULL DEFAULT 'right', target_port TEXT NOT NULL DEFAULT 'left',
                    created_at TEXT NOT NULL, UNIQUE(project_id, source_id, target_id)
                );
                """
            )
            connection.execute(
                "INSERT INTO projects VALUES (?, ?, ?, ?, ?)",
                ("project_old", "Old project", "", timestamp, timestamp),
            )
            for node_id in ("node_a", "node_b"):
                connection.execute(
                    """INSERT INTO nodes(id, project_id, label, created_at, updated_at)
                       VALUES (?, 'project_old', ?, ?, ?)""",
                    (node_id, node_id, timestamp, timestamp),
                )
            connection.execute(
                """INSERT INTO edges(id, project_id, source_id, target_id, created_at)
                   VALUES ('edge_old', 'project_old', 'node_a', 'node_b', ?)""",
                (timestamp,),
            )

        current_path = main.DATABASE_PATH
        try:
            main.DATABASE_PATH = legacy_path
            main.init_db()
            with closing(sqlite3.connect(str(legacy_path))) as connection, connection:
                connection.row_factory = sqlite3.Row
                story_maps = connection.execute("SELECT * FROM story_maps").fetchall()
                node_map_ids = {row["map_id"] for row in connection.execute("SELECT map_id FROM nodes")}
                edge_map_id = connection.execute("SELECT map_id FROM edges").fetchone()["map_id"]
            self.assertEqual(len(story_maps), 1)
            self.assertEqual(story_maps[0]["title"], "主故事线")
            self.assertEqual(node_map_ids, {story_maps[0]["id"]})
            self.assertEqual(edge_map_id, story_maps[0]["id"])
        finally:
            main.DATABASE_PATH = current_path

    def test_volumes_create_chapters_and_delete_preserving_chapter_content(self):
        project = self.client.post(
            "/api/projects", json={"title": "Volume workflow", "description": ""}
        ).json()
        first_volume = project["volumes"][0]
        first_chapter = project["chapters"][0]
        self.assertEqual(first_volume["title"], "第一卷")
        self.assertEqual(first_chapter["volume_id"], first_volume["id"])

        second_volume_response = self.client.post(
            f"/api/projects/{project['id']}/volumes", json={"title": "第二卷"}
        )
        self.assertEqual(second_volume_response.status_code, 201)
        second_volume = second_volume_response.json()
        moved_chapter = self.client.post(
            f"/api/projects/{project['id']}/chapters",
            json={"title": "第二卷第一章", "volume_id": second_volume["id"]},
        ).json()
        self.client.patch(
            f"/api/chapters/{moved_chapter['id']}",
            json={"content": "正文需要在删除卷后保留。"},
        )

        deleted = self.client.delete(f"/api/volumes/{second_volume['id']}")
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(deleted.json()["moved_chapters"], 1)
        self.assertEqual(deleted.json()["target_volume_id"], first_volume["id"])

        updated = self.client.get(f"/api/projects/{project['id']}").json()
        self.assertEqual([volume["id"] for volume in updated["volumes"]], [first_volume["id"]])
        preserved = next(chapter for chapter in updated["chapters"] if chapter["id"] == moved_chapter["id"])
        self.assertEqual(preserved["volume_id"], first_volume["id"])
        self.assertEqual(preserved["content"], "正文需要在删除卷后保留。")

        deleted_last = self.client.delete(f"/api/volumes/{first_volume['id']}")
        self.assertEqual(deleted_last.status_code, 200)
        self.assertIsNone(deleted_last.json()["target_volume_id"])
        self.assertEqual(deleted_last.json()["moved_chapters"], 2)
        without_volumes = self.client.get(f"/api/projects/{project['id']}").json()
        self.assertEqual(without_volumes["volumes"], [])
        self.assertTrue(all(chapter["volume_id"] is None for chapter in without_volumes["chapters"]))
        preserved = next(chapter for chapter in without_volumes["chapters"] if chapter["id"] == moved_chapter["id"])
        self.assertEqual(preserved["content"], "正文需要在删除卷后保留。")
        main.init_db()
        after_restart = self.client.get(f"/api/projects/{project['id']}").json()
        self.assertEqual(after_restart["volumes"], [])
        self.assertTrue(all(chapter["volume_id"] is None for chapter in after_restart["chapters"]))

    def test_import_txt_files_as_new_chapters_in_selected_volume(self):
        project = self.client.post(
            "/api/projects", json={"title": "TXT import", "description": ""}
        ).json()
        second_volume = self.client.post(
            f"/api/projects/{project['id']}/volumes", json={"title": "第二卷"}
        ).json()
        response = self.client.post(
            f"/api/projects/{project['id']}/chapters/import-text",
            json={
                "volume_id": second_volume["id"],
                "files": [
                    {"title": "新章节 A", "content": "第一段\n第二段"},
                    {"title": "新章节 B", "content": "正文 B"},
                ],
            },
        )
        self.assertEqual(response.status_code, 201)
        imported = response.json()["chapters"]
        self.assertEqual([chapter["title"] for chapter in imported], ["新章节 A", "新章节 B"])
        self.assertEqual([chapter["content"] for chapter in imported], ["第一段\n第二段", "正文 B"])
        self.assertEqual([chapter["position"] for chapter in imported], [0, 1])
        self.assertTrue(all(chapter["volume_id"] == second_volume["id"] for chapter in imported))

        invalid_volume = self.client.post(
            f"/api/projects/{project['id']}/chapters/import-text",
            json={"volume_id": "volume_other_project", "files": [{"title": "不应写入", "content": "正文"}]},
        )
        self.assertEqual(invalid_volume.status_code, 400)
        final_project = self.client.get(f"/api/projects/{project['id']}").json()
        self.assertEqual(len(final_project["chapters"]), 3)

    def test_markdown_import_new_and_replace_existing_chapters(self):
        project = self.client.post(
            "/api/projects", json={"title": "Markdown import", "description": ""}
        ).json()
        volume = project["volumes"][0]
        second_volume = self.client.post(
            f"/api/projects/{project['id']}/volumes", json={"title": "第二卷"}
        ).json()
        first = project["chapters"][0]
        second = self.client.post(
            f"/api/projects/{project['id']}/chapters",
            json={"title": "第二卷第一章", "volume_id": second_volume["id"]},
        ).json()
        linked_node = self.client.post(
            f"/api/projects/{project['id']}/nodes",
            json={"label": "保留关联", "chapter_id": first["id"]},
        ).json()

        created = self.client.post(
            f"/api/projects/{project['id']}/chapters/import-markdown",
            json={
                "volume_id": volume["id"],
                "files": [
                    {"title": "导入章节 A", "content": "# A\n\n**正文 A**"},
                    {"title": "导入章节 B", "content": "正文 B"},
                ],
            },
        )
        self.assertEqual(created.status_code, 201)
        created_chapters = created.json()["chapters"]
        self.assertEqual([chapter["title"] for chapter in created_chapters], ["导入章节 A", "导入章节 B"])
        self.assertEqual(created_chapters[0]["content"], "# A\n\n**正文 A**")
        self.assertEqual([chapter["position"] for chapter in created_chapters], [1, 2])

        replaced = self.client.post(
            f"/api/projects/{project['id']}/chapters/import-markdown",
            json={
                "volume_id": None,
                "mode": "replace",
                "files": [
                    {"title": "不改章节标题", "target_chapter_id": first["id"], "content": "替换第一章正文"},
                    {"title": "不改第二章标题", "target_chapter_id": second["id"], "content": "替换第二章正文"},
                ],
            },
        )
        self.assertEqual(replaced.status_code, 201)
        self.assertEqual([chapter["title"] for chapter in replaced.json()["chapters"]], ["第一章", "第二卷第一章"])
        self.assertEqual([chapter["content"] for chapter in replaced.json()["chapters"]], ["替换第一章正文", "替换第二章正文"])
        invalid_replace = self.client.post(
            f"/api/projects/{project['id']}/chapters/import-markdown",
            json={
                "volume_id": volume["id"],
                "mode": "replace",
                "files": [
                    {"title": "A", "target_chapter_id": first["id"], "content": "不应部分写入"},
                    {"title": "B", "target_chapter_id": "missing", "content": "无效目标"},
                ],
            },
        )
        self.assertEqual(invalid_replace.status_code, 400)
        final_project = self.client.get(f"/api/projects/{project['id']}").json()
        final_first = next(chapter for chapter in final_project["chapters"] if chapter["id"] == first["id"])
        self.assertEqual(final_first["content"], "替换第一章正文")
        self.assertEqual(next(node for node in final_project["nodes"] if node["id"] == linked_node["id"])["chapter_id"], first["id"])

    def test_markdown_zip_export_and_import_parser_roundtrip(self):
        project = self.client.post(
            "/api/projects", json={"title": "Markdown ZIP", "description": ""}
        ).json()
        volume = project["volumes"][0]
        export = self.client.post(
            f"/api/projects/{project['id']}/chapters/export-markdown-zip",
            json={
                "files": [
                    {"title": "第一章", "volume_title": "第一卷", "content": "**正文一**"},
                    {"title": "第二章", "volume_title": "第一卷", "content": "正文二"},
                    {"title": "第一章", "volume_title": "第二卷", "content": "同名章节"},
                ],
            },
        )
        self.assertEqual(export.status_code, 200)
        self.assertEqual(export.headers["content-type"], "application/zip")
        with zipfile.ZipFile(io.BytesIO(export.content)) as archive:
            self.assertEqual(archive.namelist(), ["第一卷/第一章.md", "第一卷/第二章.md", "第二卷/第一章.md"])
            self.assertEqual(archive.read("第一卷/第一章.md").decode("utf-8"), "# 第一章\n\n**正文一**")
        parsed = self.client.post(
            f"/api/projects/{project['id']}/chapters/parse-markdown-zip",
            content=export.content,
            headers={"Content-Type": "application/zip"},
        )
        self.assertEqual(parsed.status_code, 200)
        self.assertEqual([item["title"] for item in parsed.json()["files"]], ["第一章", "第二章", "第一章"])
        imported = self.client.post(
            f"/api/projects/{project['id']}/chapters/import-markdown",
            json={"volume_id": volume["id"], "files": [
                {"title": item["title"], "content": item["content"]}
                for item in parsed.json()["files"]
            ]},
        )
        self.assertEqual(imported.status_code, 201)
        self.assertEqual(len(imported.json()["chapters"]), 3)

        invalid_zip = self.client.post(
            f"/api/projects/{project['id']}/chapters/parse-markdown-zip",
            content=b"not a zip",
            headers={"Content-Type": "application/zip"},
        )
        self.assertEqual(invalid_zip.status_code, 400)

    def test_existing_chapters_migrate_to_a_default_volume(self):
        legacy_path = Path(self.temporary_directory.name) / "legacy-volume.db"
        timestamp = main.now()
        with closing(sqlite3.connect(str(legacy_path))) as connection, connection:
            connection.executescript(
                """
                CREATE TABLE projects (
                    id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
                );
                CREATE TABLE chapters (
                    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
                    content TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
                );
                """
            )
            connection.execute(
                "INSERT INTO projects VALUES (?, ?, '', ?, ?)",
                ("legacy_project", "Legacy", timestamp, timestamp),
            )
            connection.execute(
                "INSERT INTO chapters VALUES (?, ?, ?, ?, ?, ?, ?)",
                ("legacy_chapter", "legacy_project", "Saved chapter", "Saved content", 0, timestamp, timestamp),
            )

        current_path = main.DATABASE_PATH
        try:
            main.DATABASE_PATH = legacy_path
            main.init_db()
            project = self.client.get("/api/projects/legacy_project").json()
            self.assertEqual(len(project["volumes"]), 1)
            self.assertEqual(project["volumes"][0]["title"], "第一卷")
            self.assertEqual(project["chapters"][0]["id"], "legacy_chapter")
            self.assertEqual(project["chapters"][0]["volume_id"], project["volumes"][0]["id"])
            self.assertEqual(project["chapters"][0]["content"], "Saved content")
        finally:
            main.DATABASE_PATH = current_path

    def test_api_key_protects_writing_data(self):
        main.API_KEY = "test-secret"
        denied = self.client.get("/api/projects")
        allowed = self.client.get(
            "/api/projects", headers={"Authorization": "Bearer test-secret"}
        )
        self.assertEqual(denied.status_code, 401)
        self.assertEqual(denied.json()["detail"]["code"], "AUTH_INVALID")
        self.assertEqual(allowed.status_code, 200)

    def test_english_project_defaults_and_structured_errors(self):
        project = self.client.post(
            "/api/projects",
            json={"title": "My novel", "description": "", "locale": "en-US"},
        )
        self.assertEqual(project.status_code, 201)
        payload = project.json()
        self.assertEqual(payload["maps"][0]["title"], "Main Storyline")
        self.assertEqual(payload["volumes"][0]["title"], "Volume One")
        self.assertEqual(payload["chapters"][0]["title"], "Chapter One")

        missing = self.client.get("/api/projects/not-found")
        self.assertEqual(missing.status_code, 404)
        self.assertEqual(missing.json()["detail"]["code"], "PROJECT_NOT_FOUND")

        invalid = self.client.post("/api/projects", json={"title": "", "locale": "en-US"})
        self.assertEqual(invalid.status_code, 422)
        self.assertEqual(invalid.json()["detail"]["code"], "VALIDATION_ERROR")


if __name__ == "__main__":
    unittest.main()
