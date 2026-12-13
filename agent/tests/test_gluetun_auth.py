from __future__ import annotations

import asyncio
import os
import unittest
from unittest.mock import patch

import httpx

from app.core.config import Settings
from app.modules import tool_suite
from app.modules.diagnostics_mod import DiagnosticsModule


class _FakeResponse:
    def __init__(self, status_code: int, payload: dict | None = None) -> None:
        self.status_code = status_code
        self._payload = payload or {}

    def json(self) -> dict:
        return self._payload


def _make_fake_client(routes: dict[tuple[str, str], _FakeResponse], seen_headers: list[dict[str, str]]):
    class _FakeAsyncClient:
        def __init__(self, *args, **kwargs) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb) -> None:
            return None

        async def get(self, url: str, headers: dict[str, str] | None = None, **kwargs):
            seen_headers.append(dict(headers or {}))
            resp = routes[("GET", url)]
            return httpx.Response(resp.status_code, json=resp._payload, request=httpx.Request("GET", url))

        async def put(self, url: str, json: dict | None = None, headers: dict[str, str] | None = None, **kwargs):
            seen_headers.append(dict(headers or {}))
            resp = routes[("PUT", url)]
            return httpx.Response(resp.status_code, json=resp._payload, request=httpx.Request("PUT", url))

    return _FakeAsyncClient


class GluetunAuthTests(unittest.TestCase):
    def test_tool_suite_sends_x_api_key_when_env_set(self) -> None:
        base = "http://gluetun:8050"
        seen: list[dict[str, str]] = []
        routes = {
            ("GET", f"{base}/v1/vpn/status"): _FakeResponse(200, {"status": "running"}),
            ("GET", f"{base}/v1/publicip/ip"): _FakeResponse(200, {"public_ip": "159.26.103.95", "city": "Seattle", "country": "US"}),
            ("GET", f"{base}/v1/openvpn/portforwarded"): _FakeResponse(200, {"port": 32816}),
            ("PUT", f"{base}/v1/vpn/status"): _FakeResponse(200, {"status": "running"}),
        }
        fake_cls = _make_fake_client(routes, seen)

        with patch.dict(os.environ, {"POS_GLUETUN_URL": base, "POS_GLUETUN_API_KEY": "secret-key-123"}, clear=False), \
             patch.object(tool_suite.httpx, "AsyncClient", fake_cls), \
             patch.object(tool_suite, "_docker_container_system", return_value={"adapter": "gluetun", "service_id": "gluetun", "status": {}, "health": [], "actions": []}):
            settings_res = asyncio.run(tool_suite._gluetun_settings({}, base))
            save_res = asyncio.run(tool_suite._gluetun_save_section({}, base, "gluetun_vpn", {"status": "running"}))
            sys_res = asyncio.run(tool_suite._gluetun_system({}, base))
            act_res = asyncio.run(tool_suite._gluetun_system_action({}, base, "gluetun_restart_vpn"))

        self.assertEqual(len(settings_res["sections"]), 2)
        self.assertTrue(save_res["ok"])
        self.assertEqual(sys_res["status"]["publicIp"], "159.26.103.95")
        self.assertEqual(sys_res["status"]["forwardedPort"], 32816)
        self.assertEqual(sys_res["health"], [])
        self.assertTrue(act_res["ok"])
        self.assertTrue(len(seen) >= 9)
        for h in seen:
            self.assertEqual(h.get("X-API-Key"), "secret-key-123")

    def test_tool_suite_401_returns_actionable_message(self) -> None:
        base = "http://gluetun:8050"
        seen: list[dict[str, str]] = []
        routes = {
            ("GET", f"{base}/v1/vpn/status"): _FakeResponse(401, {}),
            ("GET", f"{base}/v1/publicip/ip"): _FakeResponse(401, {}),
            ("GET", f"{base}/v1/openvpn/portforwarded"): _FakeResponse(401, {}),
            ("PUT", f"{base}/v1/vpn/status"): _FakeResponse(401, {}),
        }
        fake_cls = _make_fake_client(routes, seen)

        env_clean = {k: v for k, v in os.environ.items() if k != "POS_GLUETUN_API_KEY"}
        env_clean["POS_GLUETUN_URL"] = base
        with patch.dict(os.environ, env_clean, clear=True), \
             patch.object(tool_suite.httpx, "AsyncClient", fake_cls), \
             patch.object(tool_suite, "_docker_container_system", return_value={"adapter": "gluetun", "service_id": "gluetun", "status": {}, "health": [], "actions": []}):
            settings_res = asyncio.run(tool_suite._gluetun_settings({}, base))
            save_res = asyncio.run(tool_suite._gluetun_save_section({}, base, "gluetun_vpn", {"status": "running"}))
            sys_res = asyncio.run(tool_suite._gluetun_system({}, base))
            act_res = asyncio.run(tool_suite._gluetun_system_action({}, base, "gluetun_restart_vpn"))

        for h in seen:
            self.assertNotIn("X-API-Key", h)

        for msg in (
            settings_res.get("message", ""),
            save_res.get("message", ""),
            sys_res["health"][0]["message"],
            act_res.get("message", ""),
        ):
            self.assertIn("POS_GLUETUN_API_KEY", msg)
            self.assertIn('HTTP_CONTROL_SERVER_AUTH_DEFAULT_ROLE={"auth":"none"}', msg)
        self.assertFalse(save_res["ok"])
        self.assertFalse(act_res["ok"])

    def test_diagnostics_sends_x_api_key_and_handles_401(self) -> None:
        base = "http://gluetun:8050"
        seen: list[dict[str, str]] = []
        routes_ok = {
            ("GET", f"{base}/v1/publicip/ip"): _FakeResponse(200, {"public_ip": "159.26.103.95", "city": "Seattle", "country": "US"}),
        }
        settings_ok = Settings(gluetun_url=base, gluetun_api_key="diag-key-999", diagnostic_targets=[])
        mod_ok = DiagnosticsModule(settings_ok)

        with patch("app.modules.diagnostics_mod.httpx.AsyncClient", _make_fake_client(routes_ok, seen)), \
             patch.object(mod_ok, "_collect_targets", return_value=[]):
            checks = asyncio.run(mod_ok.run_checks())

        self.assertEqual(len(checks), 1)
        self.assertTrue(checks[0].ok)
        self.assertIn("159.26.103.95", checks[0].detail)
        self.assertEqual(seen[0].get("X-API-Key"), "diag-key-999")

        seen_401: list[dict[str, str]] = []
        routes_401 = {("GET", f"{base}/v1/publicip/ip"): _FakeResponse(401, {})}
        settings_no_key = Settings(gluetun_url=base, gluetun_api_key=None, diagnostic_targets=[])
        mod_401 = DiagnosticsModule(settings_no_key)

        with patch("app.modules.diagnostics_mod.httpx.AsyncClient", _make_fake_client(routes_401, seen_401)), \
             patch.object(mod_401, "_collect_targets", return_value=[]), \
             patch.object(mod_401, "_gluetun_ip_via_docker", return_value=None):
            checks_401 = asyncio.run(mod_401.run_checks())

        self.assertEqual(len(checks_401), 1)
        self.assertFalse(checks_401[0].ok)
        self.assertIn("POS_GLUETUN_API_KEY", checks_401[0].detail)
        self.assertIn('HTTP_CONTROL_SERVER_AUTH_DEFAULT_ROLE={"auth":"none"}', checks_401[0].detail)
        self.assertNotIn("X-API-Key", seen_401[0])


if __name__ == "__main__":
    unittest.main()
