from __future__ import annotations

import asyncio
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

import httpx

AGENT_ROOT = Path(__file__).resolve().parent.parent
if str(AGENT_ROOT) not in sys.path:
    sys.path.insert(0, str(AGENT_ROOT))

from app.core.config import Settings, load_custom_services, save_custom_services  # noqa: E402
from app.modules import connections_mod, tool_suite  # noqa: E402
from app.modules.custom_mod import CustomServicesModule  # noqa: E402
from app.modules.diagnostics_mod import DiagnosticsModule  # noqa: E402
from app.modules.docker_mod import DockerModule  # noqa: E402

_REAL_ASYNC_CLIENT = httpx.AsyncClient


class _MockAsyncClient:
    def __init__(self, handler, *args, **kwargs):
        self._client = _REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler))

    async def __aenter__(self):
        return self._client

    async def __aexit__(self, exc_type, exc, tb):
        await self._client.aclose()


class TestZeroPhantomAndDeepChecks(unittest.TestCase):
    def test_diagnostics_rejects_401_403_404_and_html_masquerading_as_200(self) -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            host = request.url.host
            if host == "sonarr":
                return httpx.Response(401, text="Unauthorized")
            if host == "radarr":
                # Reverse proxy login HTML returning 200 OK — must be rejected as phantom!
                return httpx.Response(200, text="<html><body>Login</body></html>", headers={"content-type": "text/html"})
            if host == "jellyfin":
                return httpx.Response(200, json={"ServerName": "Home", "Version": "10.10.0"})
            return httpx.Response(404)

        cfg = Settings(
            diagnostic_targets=["Jellyfin=http://jellyfin:8096"],
            sonarr_url="http://sonarr:8989",
            radarr_url="http://radarr:7878",
        )
        diag = DiagnosticsModule(cfg)
        with patch("app.modules.connections_mod.httpx.AsyncClient", side_effect=lambda *a, **kw: _MockAsyncClient(handler)):
            checks = asyncio.run(diag.run_checks())

        by_name = {c.name: c for c in checks}
        self.assertTrue(by_name["Jellyfin"].ok)
        self.assertFalse(by_name["Sonarr"].ok)
        self.assertIn("401", by_name["Sonarr"].detail)
        self.assertFalse(by_name["Radarr"].ok)
        self.assertIn("Expected JSON", by_name["Radarr"].detail)

    def test_tautulli_and_sabnzbd_http_200_error_payloads_fail(self) -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.host == "tautulli":
                return httpx.Response(200, json={"response": {"result": "error", "message": "Invalid apikey"}})
            if request.url.host == "sabnzbd":
                return httpx.Response(200, json={"status": False, "error": "API Key Incorrect"})
            return httpx.Response(404)

        with patch("app.modules.connections_mod.httpx.AsyncClient", side_effect=lambda *a, **kw: _MockAsyncClient(handler)):
            tau = asyncio.run(connections_mod._test_endpoint("http://tautulli:8181", "bad", "tautulli"))
            sab = asyncio.run(connections_mod._test_endpoint("http://sabnzbd:8080", "bad", "sabnzbd"))

        self.assertFalse(tau["ok"])
        self.assertIn("Invalid apikey", tau["detail"])
        self.assertFalse(sab["ok"])
        self.assertIn("API Key Incorrect", sab["detail"])

    def test_autowire_surfaces_put_errors_and_is_idempotent(self) -> None:
        put_calls: list[str] = []

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == "/api/v3/downloadclient" and request.method == "GET":
                return httpx.Response(
                    200,
                    json=[
                        {
                            "id": 1,
                            "name": "qBittorrent",
                            "implementation": "QBittorrent",
                            "fields": [
                                {"name": "host", "value": "gluetun"},
                                {"name": "port", "value": 8080},
                                {"name": "useSsl", "value": False},
                            ],
                        }
                    ],
                )
            if request.method == "PUT":
                put_calls.append(str(request.url))
                return httpx.Response(400, text="Validation error")
            return httpx.Response(200, json=[])

        with (
            patch("app.modules.connections_mod.httpx.AsyncClient", side_effect=lambda *a, **kw: _MockAsyncClient(handler)),
            patch("app.modules.connections_mod.read_service_api_key", return_value={"api_key": "k"}),
            patch("app.modules.connections_mod._service_base_url", return_value="http://sonarr:8989"),
        ):
            res = asyncio.run(connections_mod.autowire_targets("sonarr", ["qbittorrent"], MagicMock()))

        self.assertTrue(res["ok"])
        self.assertIn("already configured", res["message"])
        # Idempotent: no PUT needed when already configured
        self.assertEqual(put_calls, [])


class TestSettingsPersistenceAndParity(unittest.TestCase):
    def test_custom_services_persists_to_configured_path(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            yaml_path = str(Path(td) / "custom_services.yaml")
            cfg = Settings(custom_services_path=yaml_path)
            mod = CustomServicesModule(cfg)
            res = asyncio.run(
                mod.perform_action(
                    "save_service",
                    {"service": {"id": "sonarr", "name": "Sonarr", "url": "http://192.168.1.10:8989"}},
                )
            )
            self.assertTrue(res.ok)
            self.assertTrue(Path(yaml_path).exists())
            loaded = load_custom_services(yaml_path)
            self.assertEqual(len(loaded), 1)
            self.assertEqual(loaded[0]["internal_url"], "http://sonarr:8989")

    def test_virtual_service_resolution_for_known_endpoints(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            cfg = Settings(custom_services_path=str(Path(td) / "empty.yaml"))
            mod = CustomServicesModule(cfg)
            svc = mod._find_service("bazarr")
            self.assertIsNotNone(svc)
            assert svc is not None
            self.assertEqual(svc["internal_url"], "http://bazarr:6767")

    def test_qbit_settings_partitioned_without_duplicates_and_tags_crud(self) -> None:
        calls: list[tuple[str, str]] = []

        def handler(request: httpx.Request) -> httpx.Response:
            calls.append((request.method, request.url.path))
            if request.url.path == "/api/v2/auth/login":
                return httpx.Response(200, text="Ok.")
            if request.url.path == "/api/v2/app/preferences":
                return httpx.Response(
                    200,
                    json={
                        "save_path": "/downloads",
                        "listen_port": 6881,
                        "dl_limit": 0,
                        "dht": True,
                        "web_ui_port": 8080,
                        "rss_auto_downloading_enabled": False,
                    },
                )
            if request.url.path == "/api/v2/torrents/categories":
                return httpx.Response(200, json={"sonarr": {"savePath": "/downloads/tv"}})
            if request.url.path == "/api/v2/torrents/tags":
                return httpx.Response(200, json=["4k", "anime"])
            return httpx.Response(200, text="")

        fake_settings = Settings(qbittorrent_username="u", qbittorrent_password="p")
        with (
            patch("app.modules.tool_suite.httpx.AsyncClient", side_effect=lambda *a, **kw: _MockAsyncClient(handler)),
            patch("app.modules.connections_mod.get_settings", return_value=fake_settings),
        ):
            suite = asyncio.run(tool_suite._qbit_settings("http://gluetun:8080"))
            tag_res = asyncio.run(tool_suite._qbit_mutate_item("http://gluetun:8080", "qbit_tags", "create", None, {"tags": "movies"}))

        by_id = {s["id"]: s for s in suite["sections"]}
        dl_keys = {f["key"] for f in by_id["qbit_downloads"]["fields"]}
        adv_keys = {f["key"] for f in by_id["qbit_advanced"]["fields"]}
        self.assertIn("save_path", dl_keys)
        self.assertNotIn("rss_auto_downloading_enabled", dl_keys)
        self.assertIn("rss_auto_downloading_enabled", adv_keys)
        self.assertIn("qbit_tags", by_id)
        self.assertTrue(tag_res["ok"])
        self.assertIn(("POST", "/api/v2/torrents/createTags"), calls)

    def test_bazarr_sabnzbd_syncthing_abs_tautulli_ha_portainer_writes(self) -> None:
        calls: list[tuple[str, str]] = []

        def handler(request: httpx.Request) -> httpx.Response:
            calls.append((request.method, request.url.path))
            if request.url.path == "/api/v2":
                return httpx.Response(200, json={"response": {"result": "success"}})
            if request.url.path == "/api":
                return httpx.Response(200, json={"status": True})
            return httpx.Response(200, json={})

        with patch("app.modules.tool_suite.httpx.AsyncClient", side_effect=lambda *a, **kw: _MockAsyncClient(handler)):
            r_baz = asyncio.run(tool_suite._bazarr_save_section("http://bazarr:6767", "k", "bazarr_general", {"use_sonarr": True}))
            r_sab = asyncio.run(tool_suite._sabnzbd_save_section("http://sabnzbd:8080", "k", "sab_misc", {"bandwidth_max": "50M"}))
            r_sync = asyncio.run(tool_suite._syncthing_save_section("http://syncthing:8384", "k", "syncthing_options", {"maxFolderConcurrency": 2}))
            r_abs = asyncio.run(tool_suite._audiobookshelf_save_section("http://audiobookshelf:80", "k", "abs_settings", {"scannerFindCovers": True}))
            r_tau = asyncio.run(tool_suite._tautulli_save_section("http://tautulli:8181", "k", "tautulli_General", {"http_port": 8181}))
            r_ha = asyncio.run(tool_suite._ha_save_section("http://ha:8123", "k", "ha_core", {"location_name": "Home"}))
            r_port = asyncio.run(tool_suite._portainer_save_section("http://portainer:9000", "k", "portainer_settings", {"EnableTelemetry": False}))

        for label, r in [
            ("bazarr", r_baz),
            ("sabnzbd", r_sab),
            ("syncthing", r_sync),
            ("abs", r_abs),
            ("tautulli", r_tau),
            ("ha", r_ha),
            ("portainer", r_port),
        ]:
            self.assertTrue(r["ok"], f"{label} save failed: {r}")

    def test_docker_runtime_save_calls_update_limits_and_container_action_exists(self) -> None:
        dm = DockerModule(Settings())
        self.assertTrue(hasattr(dm, "container_action"))

        fake_container = MagicMock()
        fake_container.id = "abc123"
        fake_dm = MagicMock()
        async def _fake_perform(action, payload):
            from app.core.models import ActionResult
            return ActionResult(ok=(action == "update_limits"), module="docker", action=action, message="ok")
        fake_dm.perform_action = _fake_perform

        with patch("app.modules.tool_suite._find_docker_container", return_value=(fake_dm, fake_container)):
            res = asyncio.run(tool_suite._docker_save_section("sonarr", "docker_runtime", {"restart_policy": "always", "cpu_limit": 2, "memory_cap_mb": 1024}))
        self.assertTrue(res["ok"])

    def test_docker_remove_container_removes_custom_service_without_arg_swap(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            yaml_path = str(Path(td) / "custom_services.yaml")
            save_custom_services([{"id": "bazarr", "name": "Bazarr"}, {"id": "sonarr", "name": "Sonarr"}], yaml_path)
            dm = DockerModule(Settings(custom_services_path=yaml_path))

            fake_client = MagicMock()
            fake_c = MagicMock()
            fake_c.name = "bazarr"
            fake_client.containers.get.return_value = fake_c

            with patch.object(dm, "_client", return_value=fake_client):
                res = asyncio.run(dm.perform_action("remove_container", {"container_id": "bazarr", "remove_service": True}))

            self.assertTrue(res.ok)
            remaining = load_custom_services(yaml_path)
            self.assertEqual([s["id"] for s in remaining], ["sonarr"])


if __name__ == "__main__":
    unittest.main()
