from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.auth import require_admin, require_auth
from app.core.config import Settings
from app.core.db import AgentDB
from app.modules.technitium_mod import TechnitiumService
from app.modules.technitium_router import create_technitium_router


def _build_test_app(tmp_path: Path, *, url: str = "http://127.0.0.1:59999", token: str | None = None, node: str | None = None):
    cfg = Settings(
        db_path=str(tmp_path / "agent.db"),
        config_path=str(tmp_path / "config.json"),
        technitium_url=url,
        technitium_api_token=token,
        technitium_default_node=node,
    )
    db = AgentDB(cfg.db_path)
    svc = TechnitiumService(cfg, db=db)
    app = FastAPI()
    app.dependency_overrides[require_auth] = lambda: {"id": "test-admin", "role": "admin"}
    app.dependency_overrides[require_admin] = lambda: {"id": "test-admin", "role": "admin"}
    app.include_router(create_technitium_router(svc))
    return app, svc


def test_unconfigured_endpoints_fail_gracefully_without_500(tmp_path: Path) -> None:
    app, _svc = _build_test_app(tmp_path, token=None)
    client = TestClient(app)

    # Config & status & preflight always succeed with structured JSON
    r_cfg = client.get("/api/technitium/config")
    assert r_cfg.status_code == 200
    assert r_cfg.json()["token_configured"] is False

    r_status = client.get("/api/technitium/status")
    assert r_status.status_code == 200
    body = r_status.json()
    assert body["ok"] is True
    assert body["api"]["status"] == "unconfigured"

    r_pre = client.get("/api/technitium/preflight")
    assert r_pre.status_code == 200
    assert r_pre.json()["ok"] is True

    # Representative endpoints across all 10 functional groups return structured unconfigured JSON, never 500
    get_endpoints = [
        "/api/technitium/dashboard/stats",
        "/api/technitium/dashboard/top",
        "/api/technitium/dashboard/metrics",
        "/api/technitium/allowed",
        "/api/technitium/blocked",
        "/api/technitium/zones",
        "/api/technitium/zones/home.arpa/records",
        "/api/technitium/zones/home.arpa/dnssec/properties",
        "/api/technitium/cache",
        "/api/technitium/logs/files",
        "/api/technitium/logs/query",
        "/api/technitium/settings",
        "/api/technitium/settings/backup",
        "/api/technitium/apps",
        "/api/technitium/apps/store",
        "/api/technitium/apps/loggers",
        "/api/technitium/dhcp/scopes",
        "/api/technitium/dhcp/leases",
        "/api/technitium/admin/users",
        "/api/technitium/admin/groups",
        "/api/technitium/admin/sessions",
        "/api/technitium/user/check-update",
        "/api/technitium/admin/cluster",
    ]
    for path in get_endpoints:
        resp = client.get(path)
        assert resp.status_code == 200, f"{path} returned {resp.status_code}"
        data = resp.json()
        assert data["ok"] is False
        assert data["status"] == "unconfigured"
        assert data["configured"] is False

    post_endpoints: list[tuple[str, dict[str, Any]]] = [
        ("/api/technitium/blocking/toggle", {"enable": True}),
        ("/api/technitium/blocking/pause", {"minutes": 15}),
        ("/api/technitium/blocking/force-update", {}),
        ("/api/technitium/allowed/add", {"domain": "example.com"}),
        ("/api/technitium/blocked/add", {"domain": "ads.example.com"}),
        ("/api/technitium/zones", {"zone": "home.arpa", "type": "Primary"}),
        ("/api/technitium/cache/flush", {}),
        ("/api/technitium/dns-client/resolve", {"domain": "example.com", "type": "A"}),
        ("/api/technitium/admin/tokens/create", {"user": "admin", "tokenName": "test"}),
    ]
    for path, payload in post_endpoints:
        resp = client.post(path, json=payload)
        assert resp.status_code == 200, f"{path} returned {resp.status_code}"
        data = resp.json()
        assert data["ok"] is False
        assert data["status"] == "unconfigured"


def test_offline_container_returns_structured_offline_error(tmp_path: Path) -> None:
    app, _svc = _build_test_app(tmp_path, url="http://127.0.0.1:59999", token="fake-token")
    client = TestClient(app)

    resp = client.get("/api/technitium/dashboard/stats")
    assert resp.status_code == 200
    data = resp.json()
    assert data["ok"] is False
    assert data["status"] in {"offline", "timeout"}
    assert data["online"] is False
    assert data["configured"] is True


def test_envelope_parsing_handles_ok_error_invalid_token_and_2fa(tmp_path: Path) -> None:
    _app, svc = _build_test_app(tmp_path, token="tok")

    ok_env = svc._parse_json_envelope({"status": "ok", "response": {"zones": []}}, http_status=200)
    assert ok_env["ok"] is True
    assert ok_env["response"] == {"zones": []}

    inv_env = svc._parse_json_envelope({"status": "invalid-token", "errorMessage": "Invalid token"}, http_status=200)
    assert inv_env["ok"] is False
    assert inv_env["status"] == "invalid-token"

    tfa_env = svc._parse_json_envelope({"status": "2fa-required", "errorMessage": "2FA required"}, http_status=200)
    assert tfa_env["ok"] is False
    assert tfa_env["status"] == "2fa-required"

    err_env = svc._parse_json_envelope({"status": "error", "errorMessage": "Zone exists"}, http_status=200)
    assert err_env["ok"] is False
    assert err_env["status"] == "error"
    assert "Zone exists" in (err_env["error"] or "")


def test_node_param_injection(tmp_path: Path) -> None:
    _app, svc = _build_test_app(tmp_path, token="tok", node="nighthawk-primary")
    params = svc._clean_params({"type": "LastHour", "utc": True})
    assert params["node"] == "nighthawk-primary"
    assert params["utc"] == "true"

    override = svc._clean_params({"type": "LastHour"}, node="secondary-node")
    assert override["node"] == "secondary-node"


def test_config_update_persists_in_kv(tmp_path: Path) -> None:
    app, svc = _build_test_app(tmp_path, token=None)
    client = TestClient(app)

    res = client.put(
        "/api/technitium/config",
        json={"url": "http://127.0.0.1:5380/", "api_token": "secret1234", "default_node": "node1"},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["url"] == "http://127.0.0.1:5380"
    assert body["token_configured"] is True
    assert body["token_preview"] == "••••1234"
    assert body["default_node"] == "node1"
    assert svc.get_token() == "secret1234"


def test_dashboard_metrics_unwraps_realistic_payload_and_falls_back_from_empty_last_day(
    tmp_path: Path, monkeypatch
) -> None:
    app, svc = _build_test_app(tmp_path, url="http://technitium:5380", token="test-token")
    client = TestClient(app)

    realistic_last_hour = {
        "response": {
            "stats": {
                "totalQueries": 1221,
                "totalNoError": 495,
                "totalServerFailure": 0,
                "totalNxDomain": 726,
                "totalRefused": 0,
                "totalAuthoritative": 5,
                "totalRecursive": 390,
                "totalCached": 100,
                "totalBlocked": 726,
                "totalDropped": 0,
                "totalClients": 2,
                "zones": 1,
                "cachedEntries": 1112,
                "allowedZones": 0,
                "blockedZones": 0,
                "allowListZones": 0,
                "blockListZones": 323813,
            },
            "mainChartData": {
                "labelFormat": "HH:mm",
                "labels": ["2027-01-01T02:00:00Z", "2027-01-01T02:01:00Z"],
                "datasets": [{"label": "Total", "data": [600, 621]}],
            },
            "queryTypeChartData": {"labels": ["A", "AAAA"], "datasets": [{"data": [900, 321]}]},
            "protocolTypeChartData": {"labels": ["Udp"], "datasets": [{"data": [1221]}]},
            "topClients": [{"name": "172.18.0.1", "hits": 1214, "rateLimited": False}],
            "topDomains": [{"name": "www.google.com", "hits": 26}],
            "topBlockedDomains": [{"name": "beacons.gvt2.com", "hits": 76}],
        },
        "status": "ok",
    }

    empty_last_day = {
        "response": {
            "stats": {
                "totalQueries": 0,
                "totalBlocked": 0,
                "totalCached": 0,
                "totalRecursive": 0,
                "totalAuthoritative": 0,
                "totalClients": 0,
                "zones": 1,
                "cachedEntries": 1112,
                "blockListZones": 323813,
            },
            "mainChartData": {"labelFormat": "MM/DD HH:00", "labels": [], "datasets": []},
            "topClients": [],
            "topDomains": [],
            "topBlockedDomains": [],
        },
        "status": "ok",
    }

    calls: list[dict[str, Any]] = []

    async def fake_api_call(endpoint: str, *, params: dict[str, Any] | None = None, node: str | None = None, **kwargs: Any):
        calls.append({"endpoint": endpoint, "params": params, "node": node})
        req_type = (params or {}).get("type")
        payload = realistic_last_hour if req_type == "LastHour" else empty_last_day
        return svc._parse_json_envelope(payload, http_status=200)

    monkeypatch.setattr(svc, "api_call", fake_api_call)

    # 1. Default request uses LastHour and returns unwrapped live stats
    resp_default = client.get("/api/technitium/dashboard/metrics")
    assert resp_default.status_code == 200
    body_default = resp_default.json()
    assert body_default["ok"] is True
    assert body_default["response"]["type"] == "LastHour"
    assert body_default["response"]["fallback"] is False
    assert body_default["response"]["stats"]["totalQueries"] == 1221
    assert body_default["response"]["stats"]["totalBlocked"] == 726
    assert body_default["response"]["stats"]["totalClients"] == 2
    assert body_default["response"]["stats"]["blockListZones"] == 323813
    assert body_default["response"]["top_domains"] == [{"name": "www.google.com", "hits": 26}]
    assert body_default["response"]["top_blocked_domains"] == [{"name": "beacons.gvt2.com", "hits": 76}]
    assert calls[-1]["params"]["type"] == "LastHour"

    # 2. Requesting LastDay when hourly rollups are still 0 falls back to LastHour
    calls.clear()
    resp_day = client.get("/api/technitium/dashboard/metrics?type=LastDay")
    assert resp_day.status_code == 200
    body_day = resp_day.json()
    assert body_day["ok"] is True
    assert body_day["response"]["type"] == "LastHour"
    assert body_day["response"]["requested_type"] == "LastDay"
    assert body_day["response"]["fallback"] is True
    assert body_day["response"]["stats"]["totalQueries"] == 1221
    assert body_day["response"]["stats"]["totalBlocked"] == 726
    assert [c["params"]["type"] for c in calls] == ["LastDay", "LastHour"]

    # 3. Envelope parser also unwraps {"response": {"stats": ...}} without a top-level "status" key
    unwrapped = svc._parse_json_envelope({"response": realistic_last_hour["response"]}, http_status=200)
    assert unwrapped["ok"] is True
    assert unwrapped["response"]["stats"]["totalQueries"] == 1221
