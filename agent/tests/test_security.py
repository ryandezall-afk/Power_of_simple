from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

AGENT_ROOT = Path(__file__).resolve().parent.parent
if str(AGENT_ROOT) not in sys.path:
    sys.path.insert(0, str(AGENT_ROOT))

from fastapi.testclient import TestClient  # noqa: E402
from starlette.websockets import WebSocketDisconnect  # noqa: E402
from app import main as agent_main  # noqa: E402
from app.core import auth as auth_core  # noqa: E402
from app.core.bootstrap import bootstrap_config  # noqa: E402
from app.core.config import Settings, create_docker_client  # noqa: E402


class TestSecurityAudit(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.allowed_root = self.root / "allowed"
        self.media_dir = self.allowed_root / "media"
        self.downloads_dir = self.allowed_root / "downloads"
        self.outside_dir = self.root / "outside"
        self.media_dir.mkdir(parents=True)
        self.downloads_dir.mkdir(parents=True)
        self.outside_dir.mkdir(parents=True)
        (self.outside_dir / "secret.txt").write_text("top-secret", encoding="utf-8")

        self.orig_roots = list(agent_main.settings.storage_roots)
        self.orig_media = list(agent_main.settings.media_dirs)
        self.orig_dl = agent_main.settings.downloads_dir
        self.orig_key = agent_main.settings.api_key
        self.orig_legacy = agent_main.settings.enable_legacy_auth

        agent_main.settings.storage_roots = [str(self.media_dir), str(self.downloads_dir)]
        agent_main.settings.media_dirs = [str(self.media_dir)]
        agent_main.settings.downloads_dir = str(self.downloads_dir)
        agent_main.settings.api_key = "test-strong-api-key"
        agent_main.settings.enable_legacy_auth = True
        auth_core._auth_limiter._failures.clear()

        self.client = TestClient(agent_main.app)
        self.headers = {"Authorization": "Bearer test-strong-api-key"}

    def tearDown(self) -> None:
        agent_main.settings.storage_roots = self.orig_roots
        agent_main.settings.media_dirs = self.orig_media
        agent_main.settings.downloads_dir = self.orig_dl
        agent_main.settings.api_key = self.orig_key
        agent_main.settings.enable_legacy_auth = self.orig_legacy
        auth_core._auth_limiter._failures.clear()
        self.tmp.cleanup()

    def test_public_health_and_version_endpoints(self) -> None:
        for route in ("/health", "/api/health", "/version", "/api/version"):
            resp = self.client.get(route)
            self.assertEqual(resp.status_code, 200, f"Expected 200 for {route}")

    def test_protected_endpoints_require_auth(self) -> None:
        for route in (
            "/api/overview",
            "/api/capabilities",
            "/api/storage/files",
            "/api/downloads",
            "/api/diagnostics",
        ):
            resp = self.client.get(route)
            self.assertEqual(resp.status_code, 401, f"Expected 401 for {route}")

    def test_auth_rate_limiting_blocks_brute_force(self) -> None:
        for _ in range(15):
            resp = self.client.get("/api/capabilities", headers={"X-API-Key": "wrong-key"})
            self.assertEqual(resp.status_code, 401)
        resp = self.client.get("/api/capabilities", headers={"X-API-Key": "wrong-key"})
        self.assertEqual(resp.status_code, 429)

    def test_websocket_requires_valid_token(self) -> None:
        with self.assertRaises(WebSocketDisconnect):
            with self.client.websocket_connect("/api/events") as ws:
                ws.send_json({"type": "auth", "token": "invalid-token"})
                ws.receive_json()

        with self.client.websocket_connect("/api/events") as ws:
            ws.send_json({"type": "auth", "token": "test-strong-api-key"})
            msg = ws.receive_json()
            self.assertEqual(msg["type"], "connected")

    def test_path_traversal_blocked_in_storage_and_downloads(self) -> None:
        escape_path = str(self.media_dir / ".." / ".." / "outside" / "secret.txt")
        for route, params in (
            ("/api/storage/files", {"path": str(self.outside_dir)}),
            ("/api/storage/file", {"path": escape_path}),
            ("/api/storage/raw", {"path": escape_path}),
            ("/api/storage/duplicates-preview", {"path": str(self.outside_dir)}),
            ("/api/storage/downloads-cleanup-preview", {"path": str(self.outside_dir)}),
            ("/api/downloads/scan", {"path": str(self.outside_dir)}),
        ):
            resp = self.client.get(route, params=params, headers=self.headers)
            self.assertEqual(resp.status_code, 403, f"Expected 403 for {route} with {params}")

    def test_symlink_escape_blocked(self) -> None:
        link_path = self.media_dir / "escape_link.txt"
        try:
            os.symlink(self.outside_dir / "secret.txt", link_path)
        except OSError:
            self.skipTest("Symlink creation requires elevated privileges on this OS")

        resp = self.client.get("/api/storage/file", params={"path": str(link_path)}, headers=self.headers)
        self.assertEqual(resp.status_code, 403)

    def test_docker_host_env_supported(self) -> None:
        cfg = Settings()
        with patch.dict(os.environ, {"DOCKER_HOST": "tcp://docker-socket-proxy:2375"}):
            with patch("docker.DockerClient") as mock_dc:
                mock_dc.return_value = MagicMock()
                client = create_docker_client(cfg, timeout=5)
                self.assertIsNotNone(client)
                mock_dc.assert_called_once_with(base_url="tcp://docker-socket-proxy:2375", timeout=5)

    def test_second_boot_does_not_mark_first_boot(self) -> None:
        cfg_file = self.root / "config.json"
        cfg_file.write_text(json.dumps({"api_key": "persisted-secret"}), encoding="utf-8")
        loaded, is_first_boot = bootstrap_config(cfg_file, server_name="Test", auto_pair=False)
        self.assertFalse(is_first_boot)
        self.assertEqual(loaded["api_key"], "persisted-secret")

    def test_auto_pair_disabled_by_default_and_gated(self) -> None:
        cfg = Settings()
        self.assertFalse(cfg.auto_pair)

        orig_ap = agent_main.settings.auto_pair
        try:
            agent_main.settings.auto_pair = False
            resp = self.client.get("/api/pair")
            self.assertEqual(resp.status_code, 403)

            agent_main.settings.auto_pair = True
            resp_ok = self.client.get("/api/pair")
            self.assertEqual(resp_ok.status_code, 200)
            self.assertEqual(resp_ok.json()["api_key"], "test-strong-api-key")
        finally:
            agent_main.settings.auto_pair = orig_ap

    def test_cors_never_combines_wildcard_and_credentials(self) -> None:
        cfg = Settings()
        self.assertNotIn("*", cfg.cors_origins)
        self.assertFalse(agent_main._cors_wildcard_only and "*" in agent_main._explicit_cors_origins)

        allowed = self.client.get("/health", headers={"Origin": "http://localhost:8420"})
        self.assertEqual(allowed.headers.get("access-control-allow-origin"), "http://localhost:8420")

        for origin in (
            "tauri://localhost",
            "http://tauri.localhost",
            "https://tauri.localhost",
            "capacitor://localhost",
            "https://my-home-server.tail1234.ts.net",
            "http://my-home-server.tail1234.ts.net:8420",
            "http://192.168.1.50:8420",
            "http://10.0.0.5:8420",
            "http://172.16.0.10:8420",
            "http://100.80.12.34:8420",
            "http://thinkpad.local:8420",
        ):
            ok_resp = self.client.get("/health", headers={"Origin": origin})
            self.assertEqual(ok_resp.headers.get("access-control-allow-origin"), origin, f"Expected CORS allow for {origin}")

        disallowed = self.client.get("/health", headers={"Origin": "https://evil.example.com"})
        self.assertIsNone(disallowed.headers.get("access-control-allow-origin"))

        pna_allowed = self.client.options(
            "/api/health",
            headers={
                "Origin": "http://tauri.localhost",
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Private-Network": "true",
            },
        )
        self.assertEqual(pna_allowed.headers.get("access-control-allow-origin"), "http://tauri.localhost")
        self.assertEqual(pna_allowed.headers.get("access-control-allow-private-network"), "true")

        pna_disallowed = self.client.options(
            "/api/health",
            headers={
                "Origin": "https://evil.example.com",
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Private-Network": "true",
            },
        )
        self.assertIsNone(pna_disallowed.headers.get("access-control-allow-origin"))
        self.assertIsNone(pna_disallowed.headers.get("access-control-allow-private-network"))

    def test_move_download_without_destination_does_not_crash(self) -> None:
        sample = self.downloads_dir / "unmatched-sample.bin"
        sample.write_bytes(b"data")
        resp = self.client.post(
            "/api/modules/downloads/actions/move_download",
            json={"payload": {"path": str(sample)}},
            headers=self.headers,
        )
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertFalse(body["ok"])
        self.assertIn("destination", body["message"].lower())

    def test_session_cookie_secure_flag_on_https_proxy(self) -> None:
        from starlette.requests import Request
        from starlette.responses import Response

        http_req = Request({"type": "http", "scheme": "http", "path": "/", "headers": []})
        http_resp = Response()
        agent_main._set_session_cookie(http_resp, http_req, "tok-http")
        http_cookie = http_resp.headers.get("set-cookie", "").lower()
        self.assertIn("httponly", http_cookie)
        self.assertNotIn("; secure", http_cookie)

        https_req = Request(
            {
                "type": "http",
                "scheme": "http",
                "path": "/",
                "headers": [(b"x-forwarded-proto", b"https")],
            }
        )
        https_resp = Response()
        agent_main._set_session_cookie(https_resp, https_req, "tok-https")
        https_cookie = https_resp.headers.get("set-cookie", "").lower()
        self.assertIn("httponly", https_cookie)
        self.assertIn("; secure", https_cookie)


if __name__ == "__main__":
    unittest.main()
