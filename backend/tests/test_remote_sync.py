import json
import os
import socket
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import uvicorn
from fastapi.testclient import TestClient

from app import main, remote_sync, vault as vault_store, vaultcrypto


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


class VaultUnitTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.vault = vault_store.Vault(Path(self.temp.name))

    def tearDown(self):
        self.temp.cleanup()

    def commit(self, parent=None, force=False, keep=20):
        staging = self.vault.new_staging_path()
        staging.write_bytes(b"x" * 10)
        return self.vault.commit(
            staging, size=10, sha256="0" * 64, parent=parent, device_id="d", device_name="dev",
            label="t", keep=keep, force=force,
        )

    def test_sequential_commits_advance_head_and_prune(self):
        parent = None
        for _ in range(5):
            result = self.commit(parent, keep=3)
            self.assertFalse(result["conflict"])
            parent = result["version"]["id"]
        self.assertEqual(self.vault.head(), parent)
        self.assertEqual(len(self.vault.list_versions()), 3)
        self.assertEqual(len(self.vault.list_trash()), 2)

    def test_stale_parent_creates_conflict_copy_without_moving_head(self):
        first = self.commit()["version"]["id"]
        second = self.commit(first)["version"]["id"]
        stale = self.commit(first)
        self.assertTrue(stale["conflict"])
        self.assertEqual(self.vault.head(), second)
        statuses = {item["id"]: item["status"] for item in self.vault.list_versions()}
        self.assertEqual(statuses[stale["version"]["id"]], "conflict")

    def test_force_overwrites_head_but_keeps_previous_version(self):
        first = self.commit()["version"]["id"]
        second = self.commit(first)["version"]["id"]
        forced = self.commit(first, force=True)
        self.assertFalse(forced["conflict"])
        self.assertEqual(self.vault.head(), forced["version"]["id"])
        self.assertIn(second, {item["id"] for item in self.vault.list_versions()})

    def test_head_cannot_be_deleted_and_deleted_versions_are_recoverable(self):
        first = self.commit()["version"]["id"]
        second = self.commit(first)["version"]["id"]
        with self.assertRaises(vault_store.VaultError) as raised:
            self.vault.delete(second)
        self.assertEqual(raised.exception.code, "VAULT_HEAD_PROTECTED")
        self.vault.delete(first)
        self.assertNotIn(first, {item["id"] for item in self.vault.list_versions()})
        self.vault.restore_from_trash(first)
        self.assertIn(first, {item["id"] for item in self.vault.list_versions()})

    def test_rejects_path_like_ids(self):
        with self.assertRaises(vault_store.VaultError):
            self.vault.get_version("../head")

    def test_check_blob_is_write_once(self):
        self.vault.set_check(b"abc")
        with self.assertRaises(vault_store.VaultError):
            self.vault.set_check(b"def")


class CryptoTest(unittest.TestCase):
    def test_roundtrip_wrong_passphrase_and_tamper(self):
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            source = folder / "a.bin"
            source.write_bytes(os.urandom(2_500_000))
            encrypted, decrypted = folder / "a.enc", folder / "a.out"
            vaultcrypto.encrypt_file("correct horse", source, encrypted)
            vaultcrypto.decrypt_file("correct horse", encrypted, decrypted)
            self.assertEqual(source.read_bytes(), decrypted.read_bytes())
            with self.assertRaises(vaultcrypto.CryptoError):
                vaultcrypto.decrypt_file("wrong passphrase", encrypted, folder / "x")
            data = bytearray(encrypted.read_bytes())
            data[len(data) // 2] ^= 1
            tampered = folder / "t.enc"
            tampered.write_bytes(bytes(data))
            with self.assertRaises(vaultcrypto.CryptoError):
                vaultcrypto.decrypt_file("correct horse", tampered, folder / "y")
            truncated = folder / "c.enc"
            truncated.write_bytes(encrypted.read_bytes()[: vaultcrypto.HEADER_LEN + vaultcrypto.CHUNK + vaultcrypto.TAG])
            with self.assertRaises(vaultcrypto.CryptoError):
                vaultcrypto.decrypt_file("correct horse", truncated, folder / "z")

    def test_empty_file_and_bytes(self):
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            (folder / "e").write_bytes(b"")
            vaultcrypto.encrypt_file("passphrase1", folder / "e", folder / "e.enc")
            vaultcrypto.decrypt_file("passphrase1", folder / "e.enc", folder / "e.out")
            self.assertEqual((folder / "e.out").read_bytes(), b"")
        blob = vaultcrypto.encrypt_bytes("passphrase1", b"hello")
        self.assertEqual(vaultcrypto.decrypt_bytes("passphrase1", blob), b"hello")


class RemoteSyncFlowTest(unittest.TestCase):
    API_KEY = "test-api-key-123"

    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        root = Path(cls.temp.name)
        cls.vault_dir = root / "vault"
        cls.env = patch.dict(os.environ, {
            "LEE_VAULT_ENABLED": "1",
            "LEE_VAULT_DIR": str(cls.vault_dir),
            "LEE_DESKTOP_MODE": "1",
        })
        cls.env.start()
        cls.original = (main.DATABASE_PATH, main.API_KEY)
        main.API_KEY = cls.API_KEY
        cls.port = free_port()
        cls.server = uvicorn.Server(uvicorn.Config(main.app, host="127.0.0.1", port=cls.port, log_level="warning", lifespan="off"))
        cls.thread = threading.Thread(target=cls.server.run, daemon=True)
        cls.thread.start()
        deadline = time.time() + 10
        while not cls.server.started and time.time() < deadline:
            time.sleep(0.05)
        cls.url = f"http://127.0.0.1:{cls.port}"
        cls.root = root

    def setUp(self):
        base = Path(tempfile.mkdtemp(dir=self.root))
        self.vault_dir = base / "vault"
        os.environ["LEE_VAULT_DIR"] = str(self.vault_dir)
        self.devices = {}
        for name in ("A", "B"):
            folder = base / name
            folder.mkdir()
            self.devices[name] = folder / "lee.db"

    @classmethod
    def tearDownClass(cls):
        cls.server.should_exit = True
        cls.thread.join(timeout=10)
        main.DATABASE_PATH, main.API_KEY = cls.original
        cls.env.stop()
        cls.temp.cleanup()

    def use(self, name):
        main.DATABASE_PATH = self.devices[name]
        main.DATABASE_STATE.update(ok=True, error=None)
        main.init_db()
        return TestClient(main.app, headers={"Authorization": f"Bearer {self.API_KEY}"})

    def configure(self, client, name, api_key=None):
        response = client.put("/api/remote/config", json={
            "server_url": self.url, "api_key": api_key or self.API_KEY,
            "device_name": f"device-{name}",
        })
        self.assertEqual(response.status_code, 200, response.text)
        return client.post("/api/remote/connect")

    def test_legacy_auto_upload_setting_migrates_to_scheduled_trigger(self):
        path = self.devices["A"]
        remote_sync.config_path(path).write_text(
            json.dumps({"auto_upload": False}),
            encoding="utf-8",
        )
        config = remote_sync.load_config(path)
        self.assertFalse(config["scheduled_upload_enabled"])
        self.assertFalse(remote_sync.public_config(config)["auto_upload"])

    def test_full_flow(self):
        a = self.use("A")
        self.assertEqual(self.configure(a, "A").status_code, 200)
        project = a.post("/api/projects", json={"title": "第一部"}).json()
        chapters = a.get(f"/api/projects/{project['id']}").json()
        self.assertTrue(chapters)

        uploaded = a.post("/api/remote/upload", json={"force": False})
        self.assertEqual(uploaded.status_code, 200, uploaded.text)
        self.assertFalse(uploaded.json()["result"]["conflict"])
        status = a.get("/api/remote").json()
        self.assertTrue(status["last_upload_at"])
        self.assertNotIn("passphrase", status["config"])
        self.assertTrue(status["config"]["has_api_key"])

        # server only holds ciphertext
        blobs = list((self.vault_dir / "versions").glob("*.bin"))
        self.assertTrue(blobs)
        self.assertTrue(blobs[0].read_bytes().startswith(vaultcrypto.MAGIC))
        self.assertNotIn(b"SQLite format 3", blobs[0].read_bytes()[:64])

        # New computer: wrong API key is rejected; the shared key downloads and decrypts.
        b = self.use("B")
        wrong = self.configure(b, "B", api_key="wrong-api-key")
        self.assertEqual(wrong.status_code, 502)
        self.assertEqual(wrong.json()["detail"]["code"], "AUTH_INVALID")
        self.assertEqual(self.configure(b, "B").status_code, 200)
        versions = b.get("/api/remote/versions").json()["versions"]
        self.assertEqual(len(versions), 1)
        self.assertEqual(versions[0]["status"], "head")
        downloaded = b.post(f"/api/remote/versions/{versions[0]['id']}/download")
        self.assertEqual(downloaded.status_code, 201, downloaded.text)
        snapshot = downloaded.json()
        self.assertEqual(snapshot["remote_version_id"], versions[0]["id"])
        restored = b.post(f"/api/backups/{snapshot['id']}/restore", json={"confirm": True})
        self.assertEqual(restored.status_code, 200, restored.text)
        titles = [item["title"] for item in b.get("/api/projects").json()]
        self.assertIn("第一部", titles)
        self.assertEqual(b.get("/api/remote").json()["last_synced_version"], versions[0]["id"])

        # Both devices edit from the same base -> conflict copy, head untouched.
        b.post("/api/projects", json={"title": "B 设备新作"})
        up_b = b.post("/api/remote/upload", json={"force": False})
        self.assertFalse(up_b.json()["result"]["conflict"])
        head_after_b = up_b.json()["result"]["version"]["id"]

        a = self.use("A")
        a.post("/api/projects", json={"title": "A 设备新作"})
        up_a = a.post("/api/remote/upload", json={"force": False})
        self.assertEqual(up_a.status_code, 200, up_a.text)
        self.assertTrue(up_a.json()["result"]["conflict"])
        status = a.get("/api/remote").json()
        self.assertEqual(status["conflict"]["head"], head_after_b)
        blocked = a.post("/api/remote/upload", json={"force": False})
        self.assertEqual(blocked.status_code, 409)
        self.assertEqual(blocked.json()["detail"]["code"], "REMOTE_CONFLICT_PENDING")
        listing = a.get("/api/remote/versions").json()["versions"]
        self.assertEqual({item["status"] for item in listing}, {"head", "history", "conflict"})

        # Keep both: remote-only project is restored, local data kept, then sync resumes.
        resolved = a.post("/api/remote/resolve", json={"mode": "keep_both"})
        self.assertEqual(resolved.status_code, 200, resolved.text)
        titles = [item["title"] for item in a.get("/api/projects").json()]
        self.assertIn("A 设备新作", titles)
        self.assertIn("B 设备新作", titles)
        self.assertIsNone(a.get("/api/remote").json()["conflict"])
        final = a.post("/api/remote/upload", json={"force": False})
        self.assertFalse(final.json()["result"]["conflict"])

        # Deleting a version moves it to the server trash; head is protected.
        versions = a.get("/api/remote/versions").json()["versions"]
        head = next(item for item in versions if item["status"] == "head")
        self.assertEqual(a.delete(f"/api/remote/versions/{head['id']}").status_code, 502)
        history = next(item for item in versions if item["status"] == "history")
        self.assertEqual(a.delete(f"/api/remote/versions/{history['id']}").status_code, 204)
        self.assertTrue(list((self.vault_dir / "trash").glob(f"{history['id']}.*")))

    def test_uploads_selected_local_snapshot_instead_of_live_database(self):
        a = self.use("A")
        self.assertEqual(self.configure(a, "A").status_code, 200)
        a.post("/api/projects", json={"title": "快照内作品"})
        snapshot = a.post("/api/backups", json={"label": "用于服务器同步"}).json()
        a.post("/api/projects", json={"title": "快照后作品"})

        uploaded = a.post("/api/remote/upload", json={"force": False, "snapshot_id": snapshot["id"]})
        self.assertEqual(uploaded.status_code, 200, uploaded.text)
        self.assertTrue(a.get("/api/remote").json()["pending_changes"])

        b = self.use("B")
        self.assertEqual(self.configure(b, "B").status_code, 200)
        head = b.get("/api/remote/versions").json()["versions"][0]["id"]
        downloaded = b.post(f"/api/remote/versions/{head}/download").json()
        restored = b.post(f"/api/backups/{downloaded['id']}/restore", json={"confirm": True})
        self.assertEqual(restored.status_code, 200, restored.text)
        titles = {item["title"] for item in b.get("/api/projects").json()}
        self.assertIn("快照内作品", titles)
        self.assertNotIn("快照后作品", titles)

    def test_independent_remote_backup_triggers_upload_expected_versions(self):
        a = self.use("A")
        self.assertEqual(self.configure(a, "A").status_code, 200)
        configured = a.put("/api/remote/config", json={
            "scheduled_upload_enabled": True,
            "on_change_upload_enabled": True,
            "exit_upload_enabled": True,
            "startup_upload_enabled": True,
            "before_import_upload_enabled": True,
            "interval_minutes": 30,
        })
        self.assertEqual(configured.status_code, 200, configured.text)
        public = configured.json()["config"]
        for field in (
            "scheduled_upload_enabled", "on_change_upload_enabled", "exit_upload_enabled",
            "startup_upload_enabled", "before_import_upload_enabled",
        ):
            self.assertTrue(public[field])

        def edit(title):
            response = a.post("/api/projects", json={"title": title})
            self.assertEqual(response.status_code, 201, response.text)

        edit("启动触发")
        self.assertIsNotNone(remote_sync.upload_for_event(
            main.DATABASE_PATH, main.DB_LOCK, trigger="startup", api_version="0.20.0",
        ))
        edit("退出触发")
        self.assertIsNotNone(remote_sync.upload_for_event(
            main.DATABASE_PATH, main.DB_LOCK, trigger="exit", api_version="0.20.0",
        ))
        edit("导入前触发")
        self.assertIsNotNone(remote_sync.upload_for_event(
            main.DATABASE_PATH, main.DB_LOCK, trigger="before_import", api_version="0.20.0",
        ))

        a.put("/api/remote/config", json={
            "scheduled_upload_enabled": False,
            "on_change_upload_enabled": True,
            "startup_upload_enabled": False,
        })
        edit("修改触发")
        remote_sync._DIRTY["changed_at"] = time.monotonic() - 3
        worker = remote_sync.SyncWorker(lambda: main.DATABASE_PATH, main.DB_LOCK, "0.20.0")
        worker.startup_pending = False
        worker.run_cycle()

        a.put("/api/remote/config", json={
            "scheduled_upload_enabled": True,
            "on_change_upload_enabled": False,
        })
        edit("定时触发")
        worker.next_scheduled_at = 0
        worker.run_cycle()

        reasons = {item["source_reason"] for item in a.get("/api/remote/versions").json()["versions"]}
        self.assertTrue({"startup", "exit", "before_import", "change", "scheduled"}.issubset(reasons))

    def test_syncs_every_local_backup_with_metadata_and_reconciles_deletions(self):
        a = self.use("A")
        self.assertEqual(self.configure(a, "A").status_code, 200)
        a.post("/api/projects", json={"title": "第一版"})
        first = a.post("/api/backups", json={"label": "开篇完成"}).json()
        a.post("/api/projects", json={"title": "第二版"})
        second = a.post("/api/backups", json={"label": "第二章完成"}).json()

        synced = a.post("/api/remote/sync-local")
        self.assertEqual(synced.status_code, 200, synced.text)
        self.assertEqual(synced.json()["result"]["local_count"], 2)
        self.assertEqual(synced.json()["result"]["uploaded"], 2)
        progress = a.get("/api/remote/sync-local/progress").json()
        self.assertFalse(progress["running"])
        self.assertEqual(progress["phase"], "done")
        self.assertEqual(progress["completed"], 2)
        self.assertEqual(progress["total"], 2)
        versions = a.get("/api/remote/versions").json()["versions"]
        self.assertEqual(len(versions), 2)
        by_source = {item["source_snapshot_id"]: item for item in versions}
        self.assertEqual(set(by_source), {first["id"], second["id"]})
        self.assertEqual(by_source[first["id"]]["label"], "开篇完成")
        self.assertEqual(by_source[first["id"]]["source_created_at"], first["created_at"])
        self.assertEqual(by_source[first["id"]]["source_reason"], "manual")
        self.assertEqual(by_source[first["id"]]["device_name"], "device-A")
        self.assertRegex(by_source[first["id"]]["content_sha256"], r"^[0-9a-f]{64}$")

        repeated = a.post("/api/remote/sync-local")
        self.assertEqual(repeated.status_code, 200, repeated.text)
        self.assertEqual(repeated.json()["result"]["uploaded"], 0)
        self.assertEqual(len(a.get("/api/remote/versions").json()["versions"]), 2)
        reverse = a.post("/api/remote/sync-remote")
        self.assertEqual(reverse.status_code, 200, reverse.text)
        self.assertEqual(reverse.json()["result"]["downloaded"], 0)
        self.assertEqual(len(a.get("/api/backups").json()["backups"]), 2)

        self.assertEqual(a.delete(f"/api/backups/{first['id']}").status_code, 204)
        reconciled = a.post("/api/remote/sync-local")
        self.assertEqual(reconciled.status_code, 200, reconciled.text)
        self.assertEqual(reconciled.json()["result"]["removed"], 1)
        remaining = a.get("/api/remote/versions").json()["versions"]
        self.assertEqual([item["source_snapshot_id"] for item in remaining], [second["id"]])

    def test_syncs_every_remote_backup_to_a_new_device_with_progress(self):
        a = self.use("A")
        self.assertEqual(self.configure(a, "A").status_code, 200)
        a.post("/api/projects", json={"title": "服务器同步第一版"})
        a.post("/api/backups", json={"label": "远程开篇"})
        a.post("/api/projects", json={"title": "服务器同步第二版"})
        a.post("/api/backups", json={"label": "远程第二章"})
        self.assertEqual(a.post("/api/remote/sync-local").status_code, 200)

        b = self.use("B")
        self.assertEqual(self.configure(b, "B").status_code, 200)
        synced = b.post("/api/remote/sync-remote")
        self.assertEqual(synced.status_code, 200, synced.text)
        self.assertEqual(synced.json()["result"]["remote_count"], 2)
        self.assertEqual(synced.json()["result"]["downloaded"], 2)
        backups = b.get("/api/backups").json()["backups"]
        self.assertEqual({item["label"] for item in backups}, {"远程开篇", "远程第二章"})
        self.assertEqual(len({item["remote_version_id"] for item in backups}), 2)
        progress = b.get("/api/remote/sync-local/progress").json()
        self.assertEqual(progress["direction"], "to_local")
        self.assertEqual(progress["phase"], "done")
        self.assertEqual(progress["completed"], 2)
        self.assertEqual(progress["total"], 2)

        repeated = b.post("/api/remote/sync-remote")
        self.assertEqual(repeated.status_code, 200, repeated.text)
        self.assertEqual(repeated.json()["result"]["downloaded"], 0)
        self.assertEqual(len(b.get("/api/backups").json()["backups"]), 2)

    def test_selective_sync_preserves_remote_head_and_downloads_only_selected_versions(self):
        a = self.use("A")
        self.assertEqual(self.configure(a, "A").status_code, 200)
        a.post("/api/projects", json={"title": "选择同步旧版"})
        old = a.post("/api/backups", json={"label": "只同步旧版"}).json()
        a.post("/api/projects", json={"title": "选择同步新版"})
        new = a.post("/api/backups", json={"label": "先同步新版"}).json()

        newest_first = a.post("/api/remote/sync-local", json={"snapshot_ids": [new["id"]]})
        self.assertEqual(newest_first.status_code, 200, newest_first.text)
        upload_progress = a.get("/api/remote/sync-local/progress").json()
        self.assertEqual(upload_progress["total"], 1)
        self.assertEqual(upload_progress["completed"], 1)
        older_afterward = a.post("/api/remote/sync-local", json={"snapshot_ids": [old["id"]]})
        self.assertEqual(older_afterward.status_code, 200, older_afterward.text)
        versions = a.get("/api/remote/versions").json()["versions"]
        head = next(item for item in versions if item["status"] == "head")
        archived = next(item for item in versions if item["source_snapshot_id"] == old["id"])
        self.assertEqual(head["source_snapshot_id"], new["id"])
        self.assertTrue(archived["archived"])

        b = self.use("B")
        self.assertEqual(self.configure(b, "B").status_code, 200)
        selected_version = next(item for item in versions if item["source_snapshot_id"] == old["id"])
        downloaded = b.post("/api/remote/sync-remote", json={"version_ids": [selected_version["id"]]})
        self.assertEqual(downloaded.status_code, 200, downloaded.text)
        self.assertEqual(downloaded.json()["result"]["remote_count"], 1)
        self.assertEqual(downloaded.json()["result"]["downloaded"], 1)
        download_progress = b.get("/api/remote/sync-local/progress").json()
        self.assertEqual(download_progress["total"], 1)
        self.assertEqual(download_progress["completed"], 1)
        backups = b.get("/api/backups").json()["backups"]
        self.assertEqual([item["label"] for item in backups], ["只同步旧版"])

    def test_legacy_passphrase_check_no_longer_blocks_api_key_setup(self):
        import urllib.request

        legacy_check = vaultcrypto.encrypt_bytes("legacy passphrase", b"leeroboer-vault-check-v1")
        request = urllib.request.Request(
            f"{self.url}/api/vault/check",
            data=legacy_check,
            method="PUT",
            headers={
                "Authorization": f"Bearer {self.API_KEY}",
                "Content-Type": "application/octet-stream",
            },
        )
        with urllib.request.urlopen(request) as response:
            self.assertEqual(response.status, 204)

        client = self.use("A")
        connected = self.configure(client, "A")
        self.assertEqual(connected.status_code, 200, connected.text)

    def test_conflict_copy_of_same_project_edited_on_both_devices(self):
        db_a, db_b = self.devices["A"], self.devices["B"]
        a = self.use("A")
        self.configure(a, "A")
        project = a.post("/api/projects", json={"title": "共同作品"}).json()
        a.post("/api/remote/upload", json={"force": True})
        b = self.use("B")
        self.configure(b, "B")
        # B pulls A's head via restore, then both edit the same project differently.
        head = b.get("/api/remote/versions").json()["versions"][0]["id"]
        snap = b.post(f"/api/remote/versions/{head}/download").json()
        b.post(f"/api/backups/{snap['id']}/restore", json={"confirm": True})
        chapter_id = b.get(f"/api/projects/{project['id']}").json()["chapters"][0]["id"]
        b.patch(f"/api/chapters/{chapter_id}", json={"content": "B 设备正文"})
        self.assertFalse(b.post("/api/remote/upload", json={"force": False}).json()["result"]["conflict"])
        a = self.use("A")
        a.patch(f"/api/chapters/{chapter_id}", json={"content": "A 设备正文"})
        self.assertTrue(a.post("/api/remote/upload", json={"force": False}).json()["result"]["conflict"])
        self.assertEqual(a.post("/api/remote/resolve", json={"mode": "keep_both"}).status_code, 200)
        titles = [item["title"] for item in a.get("/api/projects").json()]
        self.assertIn("共同作品", titles)
        self.assertTrue(any("共同作品" in title and "冲突副本" in title for title in titles), titles)
        contents = [
            item["content"]
            for listed in a.get("/api/projects").json()
            for item in a.get(f"/api/projects/{listed['id']}").json()["chapters"]
        ]
        self.assertIn("A 设备正文", contents)
        self.assertIn("B 设备正文", contents)
        del db_a

    def test_force_overwrite_resolution(self):
        a = self.use("A")
        self.configure(a, "A")
        a.post("/api/remote/upload", json={"force": True})
        b = self.use("B")
        self.configure(b, "B")
        b.post("/api/projects", json={"title": "覆盖测试"})
        self.assertTrue(b.post("/api/remote/upload", json={"force": False}).json()["result"]["conflict"])
        resolved = b.post("/api/remote/resolve", json={"mode": "overwrite_remote"})
        self.assertEqual(resolved.status_code, 200, resolved.text)
        self.assertIsNone(b.get("/api/remote").json()["conflict"])
        head = next(item for item in b.get("/api/remote/versions").json()["versions"] if item["status"] == "head")
        self.assertIsNotNone(head["overwrote"])
        # the overwritten version is still available as history
        self.assertIn(head["overwrote"], {item["id"] for item in b.get("/api/remote/versions").json()["versions"]})

    def test_vault_requires_auth_and_remote_is_desktop_only(self):
        import urllib.error
        import urllib.request

        with self.assertRaises(urllib.error.HTTPError) as raised:
            urllib.request.urlopen(f"{self.url}/api/vault/versions")
        self.assertEqual(raised.exception.code, 401)
        with patch.dict(os.environ, {"LEE_DESKTOP_MODE": ""}):
            client = self.use("A")
            self.assertEqual(client.get("/api/remote").status_code, 400)

    def test_rejects_bad_server_url_and_requires_api_key(self):
        client = self.use("A")
        bad = client.put("/api/remote/config", json={"server_url": "ftp://x"})
        self.assertEqual(bad.json()["detail"]["code"], "REMOTE_URL_INVALID")
        client.put("/api/remote/config", json={"server_url": self.url, "api_key": ""})
        missing = client.post("/api/remote/connect")
        self.assertEqual(missing.json()["detail"]["code"], "REMOTE_NOT_CONFIGURED")


if __name__ == "__main__":
    unittest.main()
