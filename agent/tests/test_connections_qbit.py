from __future__ import annotations

import asyncio
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

AGENT_ROOT = Path(__file__).resolve().parent.parent
if str(AGENT_ROOT) not in sys.path:
    sys.path.insert(0, str(AGENT_ROOT))

from app.core.config import Settings  # noqa: E402
from app.modules import connections_mod, tool_adapters, tool_suite  # noqa: E402


_REAL_ASYNC_CLIENT = httpx.AsyncClient


class _MockAsyncClient:
    """Minimal httpx.AsyncClient drop-in backed by a MockTransport handler."""

    def __init__(self, handler, *args, **kwargs):
        self._client = _REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler))

    async def __aenter__(self):
        return self._client

    async def __aexit__(self, exc_type, exc, tb):
        await self._client.aclose()


class TestQbitConnectionsAndAuth(unittest.TestCase):
    def test_arr_download_client_uses_arr_test_endpoint(self) -> None:
        calls: list[tuple[str, str]] = []

        def handler(request: httpx.Request) -> httpx.Response:
            calls.append((request.method, str(request.url)))
            if request.url.path == "/api/v3/downloadclient" and request.method == "GET":
                return httpx.Response(
                    200,
                    json=[
                        {
                            "id": 1,
                            "name": "qBittorrent",
                            "implementation": "QBittorrent",
                            "enable": True,
                            "fields": [
                                {"name": "host", "value": "gluetun"},
                                {"name": "port", "value": 8080},
                                {"name": "useSsl", "value": False},
                                {"name": "username", "value": "user"},
                                {"name": "password", "value": "********"},
                            ],
                        }
                    ],
                )
            if request.url.path == "/api/v3/downloadclient/test" and request.method == "POST":
                return httpx.Response(200, json={})
            if request.url.path in ("/api/v3/indexer", "/api/v3/notification"):
                return httpx.Response(200, json=[])
            return httpx.Response(403, text="Forbidden")

        with (
            patch("app.modules.connections_mod.httpx.AsyncClient", side_effect=lambda *a, **kw: _MockAsyncClient(handler)),
            patch("app.modules.connections_mod._service_base_url", return_value="http://sonarr:8989"),
        ):
            conns, src, err = asyncio.run(connections_mod._collect_arr_connections("sonarr", "fake-key"))

        self.assertIsNone(err)
        self.assertEqual(src, "Sonarr API")
        self.assertEqual(len(conns), 1)
        self.assertTrue(conns[0]["ok"])
        self.assertEqual(conns[0]["target_id"], "qbittorrent")
        self.assertIn(("POST", "http://sonarr:8989/api/v3/downloadclient/test"), calls)
        # Should NOT fall back to unauthenticated /api/v2/app/version when Arr test succeeded
        self.assertFalse(any("/api/v2/app/version" in url for _, url in calls))

    def test_arr_download_client_surfaces_arr_validation_error(self) -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == "/api/v3/downloadclient" and request.method == "GET":
                return httpx.Response(
                    200,
                    json=[
                        {
                            "id": 2,
                            "name": "qBittorrent",
                            "implementation": "QBittorrent",
                            "enable": True,
                            "fields": [
                                {"name": "host", "value": "gluetun"},
                                {"name": "port", "value": 8080},
                                {"name": "useSsl", "value": False},
                            ],
                        }
                    ],
                )
            if request.url.path == "/api/v3/downloadclient/test" and request.method == "POST":
                return httpx.Response(400, json=[{"errorMessage": "Unable to connect to qBittorrent"}])
            return httpx.Response(200, json=[])

        with (
            patch("app.modules.connections_mod.httpx.AsyncClient", side_effect=lambda *a, **kw: _MockAsyncClient(handler)),
            patch("app.modules.connections_mod._service_base_url", return_value="http://radarr:7878"),
        ):
            conns, _, _ = asyncio.run(connections_mod._collect_arr_connections("radarr", "fake-key"))

        self.assertEqual(len(conns), 1)
        self.assertFalse(conns[0]["ok"])
        self.assertEqual(conns[0]["detail"], "Unable to connect to qBittorrent")

    def test_direct_qbit_probe_logs_in_with_configured_credentials(self) -> None:
        logged_in = {"ok": False}

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == "/api/v2/auth/login" and request.method == "POST":
                body = request.content.decode("utf-8")
                if "username=testuser" in body and "password=testpass" in body:
                    logged_in["ok"] = True
                    return httpx.Response(200, text="Ok.")
                return httpx.Response(200, text="Fails.")
            if request.url.path == "/api/v2/app/version":
                return httpx.Response(200, text="v5.0.0") if logged_in["ok"] else httpx.Response(403, text="Forbidden")
            return httpx.Response(404)

        fake_settings = Settings(qbittorrent_username="testuser", qbittorrent_password="testpass")
        with (
            patch("app.modules.connections_mod.httpx.AsyncClient", side_effect=lambda *a, **kw: _MockAsyncClient(handler)),
            patch("app.modules.connections_mod.get_settings", return_value=fake_settings),
        ):
            res = asyncio.run(connections_mod._test_endpoint("http://gluetun:8080", None, "qbittorrent"))

        self.assertTrue(res["ok"])
        self.assertEqual(res["status_code"], 200)

    def test_direct_qbit_probe_403_message_does_not_mention_api_key(self) -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(403, text="Forbidden")

        fake_settings = Settings(qbittorrent_username=None, qbittorrent_password=None)
        with (
            patch("app.modules.connections_mod.httpx.AsyncClient", side_effect=lambda *a, **kw: _MockAsyncClient(handler)),
            patch("app.modules.connections_mod.get_settings", return_value=fake_settings),
        ):
            res = asyncio.run(connections_mod._test_endpoint("http://gluetun:8080", None, "qbittorrent"))

        self.assertFalse(res["ok"])
        self.assertEqual(res["status_code"], 403)
        self.assertNotIn("API key", res["detail"])
        self.assertIn("POS_QBITTORRENT_USERNAME", res["detail"])

    def test_qbit_adapter_and_suite_authenticate_before_querying(self) -> None:
        logged_in = {"ok": False}

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == "/api/v2/auth/login" and request.method == "POST":
                logged_in["ok"] = True
                return httpx.Response(200, text="Ok.")
            if not logged_in["ok"]:
                return httpx.Response(403, text="Forbidden")
            if request.url.path == "/api/v2/torrents/info":
                return httpx.Response(200, json=[{"hash": "abc", "name": "Demo", "progress": 0.5, "state": "downloading", "dlspeed": 100}])
            if request.url.path == "/api/v2/app/preferences":
                return httpx.Response(200, json={"save_path": "/downloads", "dl_limit": 0, "up_limit": 0})
            if request.url.path == "/api/v2/torrents/categories":
                return httpx.Response(200, json={})
            return httpx.Response(200, json={})

        fake_settings = Settings(qbittorrent_username="testuser", qbittorrent_password="testpass")
        with (
            patch("app.modules.tool_adapters.httpx.AsyncClient", side_effect=lambda *a, **kw: _MockAsyncClient(handler)),
            patch("app.modules.tool_suite.httpx.AsyncClient", side_effect=lambda *a, **kw: _MockAsyncClient(handler)),
            patch("app.modules.connections_mod.get_settings", return_value=fake_settings),
        ):
            dash = asyncio.run(tool_adapters._qbit_dashboard({"id": "qbittorrent", "name": "qBittorrent"}, "http://gluetun:8080"))
            logged_in["ok"] = False
            suite = asyncio.run(tool_suite._qbit_settings("http://gluetun:8080"))

        self.assertEqual(len(dash["items"]), 1)
        self.assertTrue(len(dash["settings"]) > 0)
        self.assertTrue(len(suite["sections"][0]["fields"]) > 0)

    def test_prowlarr_indexer_strips_path_suffix_and_plex_tautulli_probe_properly(self) -> None:
        seen_urls: list[str] = []

        def handler(request: httpx.Request) -> httpx.Response:
            seen_urls.append(str(request.url))
            if request.url.host == "prowlarr":
                return httpx.Response(200, json={"appName": "Prowlarr", "version": "1.25.0"})
            if request.url.host == "plex":
                return httpx.Response(200, text='<MediaContainer size="0" machineIdentifier="abc123" version="1.40"/>')
            if request.url.host == "tautulli":
                return httpx.Response(200, json={"response": {"result": "success", "data": {}}})
            return httpx.Response(200, json={})

        with (
            patch("app.modules.connections_mod.httpx.AsyncClient", side_effect=lambda *a, **kw: _MockAsyncClient(handler)),
            patch("app.modules.connections_mod.read_service_api_key", return_value={"api_key": "abc123"}),
        ):
            prowlarr_res = asyncio.run(connections_mod._test_endpoint("http://prowlarr:9696/1/", "abc123", "prowlarr"))
            plex_res = asyncio.run(connections_mod._test_endpoint("http://plex:32400", None, "plex"))
            tau_res = asyncio.run(connections_mod._test_endpoint("http://tautulli:8181", "taukey", "tautulli"))

        self.assertTrue(prowlarr_res["ok"])
        self.assertTrue(plex_res["ok"])
        self.assertTrue(tau_res["ok"])
        self.assertIn("http://prowlarr:9696/api/v1/system/status", seen_urls)
        self.assertIn("http://plex:32400/identity", seen_urls)
        self.assertTrue(any(u.startswith("http://tautulli:8181/api/v2?cmd=status") and "apikey=taukey" in u for u in seen_urls))

    def test_prowlarr_sync_app_uses_applications_test_endpoint(self) -> None:
        calls: list[tuple[str, str]] = []

        def handler(request: httpx.Request) -> httpx.Response:
            calls.append((request.method, str(request.url)))
            if request.url.path == "/api/v1/applications" and request.method == "GET":
                return httpx.Response(
                    200,
                    json=[
                        {
                            "id": 1,
                            "name": "Sonarr",
                            "implementation": "Sonarr",
                            "enable": True,
                            "fields": [
                                {"name": "baseUrl", "value": "http://sonarr:8989"},
                                {"name": "prowlarrUrl", "value": "http://prowlarr:9696"},
                                {"name": "apiKey", "value": "********"},
                            ],
                        }
                    ],
                )
            if request.url.path == "/api/v1/applications/test" and request.method == "POST":
                return httpx.Response(200, json={})
            return httpx.Response(200, json=[])

        with (
            patch("app.modules.connections_mod.httpx.AsyncClient", side_effect=lambda *a, **kw: _MockAsyncClient(handler)),
            patch("app.modules.connections_mod._service_base_url", return_value="http://prowlarr:9696"),
        ):
            conns, src, err = asyncio.run(connections_mod._collect_prowlarr_connections("prow-key"))

        self.assertIsNone(err)
        self.assertEqual(src, "Prowlarr API")
        self.assertEqual(len(conns), 1)
        self.assertTrue(conns[0]["ok"])
        self.assertIn(("POST", "http://prowlarr:9696/api/v1/applications/test"), calls)


if __name__ == "__main__":
    unittest.main()
