from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

# Ensure agent/ is on sys.path when invoked from repo root or agent/
AGENT_ROOT = Path(__file__).resolve().parent.parent
if str(AGENT_ROOT) not in sys.path:
    sys.path.insert(0, str(AGENT_ROOT))

from fastapi.testclient import TestClient  # noqa: E402
from app import main as agent_main  # noqa: E402


class TestScannerEndpoints(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.downloads_dir = self.root / "downloads"
        self.media_dir = self.root / "media"
        self.downloads_dir.mkdir()
        self.media_dir.mkdir()

        # Configure storage roots and API key for isolated test runs
        self.orig_roots = list(agent_main.settings.storage_roots)
        self.orig_media = list(agent_main.settings.media_dirs)
        self.orig_dl = agent_main.settings.downloads_dir
        self.orig_key = agent_main.settings.api_key
        self.orig_legacy = agent_main.settings.enable_legacy_auth

        agent_main.settings.storage_roots = [str(self.root)]
        agent_main.settings.media_dirs = [str(self.media_dir)]
        agent_main.settings.downloads_dir = str(self.downloads_dir)
        agent_main.settings.api_key = "test-agent-api-key"
        agent_main.settings.enable_legacy_auth = True

        self.client = TestClient(agent_main.app)
        self.headers = {"Authorization": "Bearer test-agent-api-key"}

    def tearDown(self) -> None:
        agent_main.settings.storage_roots = self.orig_roots
        agent_main.settings.media_dirs = self.orig_media
        agent_main.settings.downloads_dir = self.orig_dl
        agent_main.settings.enable_legacy_auth = self.orig_legacy
        agent_main.settings.api_key = self.orig_key
        self.tmp.cleanup()

    def test_scanner_endpoints_require_auth(self) -> None:
        for route in (
            "/api/storage/downloads-cleanup-preview",
            "/api/storage/duplicates-preview",
            "/api/downloads/scan",
        ):
            resp = self.client.get(route)
            self.assertEqual(resp.status_code, 401, f"Expected 401 for unauthenticated {route}")

    def test_storage_duplicates_preview_detects_identical_files(self) -> None:
        # Duplicate scanner intentionally ignores files smaller than 1 MiB
        payload = b"power-of-simple-duplicate-content" * 35000
        (self.media_dir / "movie_a.mkv").write_bytes(payload)
        (self.media_dir / "movie_b.mkv").write_bytes(payload)
        (self.media_dir / "unique.mkv").write_bytes(b"unique-content-only")

        resp = self.client.get(
            "/api/storage/duplicates-preview",
            params={"path": str(self.media_dir)},
            headers=self.headers,
        )
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertIn("groups", data)
        self.assertGreaterEqual(len(data["groups"]), 1)
        self.assertGreater(data.get("total_reclaimable_bytes", 0), 0)

    def test_storage_downloads_cleanup_preview_returns_valid_structure(self) -> None:
        (self.downloads_dir / "sample.bin").write_bytes(b"0" * 1024)

        resp = self.client.get(
            "/api/storage/downloads-cleanup-preview",
            params={"path": str(self.downloads_dir)},
            headers=self.headers,
        )
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(Path(data["downloads_path"]).resolve(), self.downloads_dir.resolve())
        self.assertIsInstance(data["safe_items"], list)
        self.assertIsInstance(data["close_matches"], list)

    def test_downloads_queue_scan_endpoint(self) -> None:
        mocked_result = {
            "downloads_path": str(self.downloads_dir),
            "queue_items": [],
            "safe_to_delete": [],
            "needs_attention": [],
            "total_reclaimable_bytes": 0,
        }
        with patch.object(
            agent_main.downloads_mod,
            "scan_queue_and_downloads",
            new=AsyncMock(return_value=mocked_result),
        ) as mocked_scan:
            resp = self.client.get(
                "/api/downloads/scan",
                params={"path": str(self.downloads_dir)},
                headers=self.headers,
            )
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(resp.json(), mocked_result)
            mocked_scan.assert_awaited_once_with(str(self.downloads_dir))


if __name__ == "__main__":
    unittest.main()
