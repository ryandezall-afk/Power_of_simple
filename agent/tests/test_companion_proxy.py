from __future__ import annotations

import sys
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
from fastapi.testclient import TestClient

AGENT_DIR = Path(__file__).resolve().parents[1]
if str(AGENT_DIR) not in sys.path:
    sys.path.insert(0, str(AGENT_DIR))

from app.core.config import Settings, get_settings  # noqa: E402
from app.main import app  # noqa: E402
from app.modules.companion_proxy import list_companion_services  # noqa: E402


def _make_settings(tmp_path: Path) -> Settings:
    return Settings(
        api_key="test-agent-secret-key",
        enable_legacy_auth=True,
        supabase_url=None,
        supabase_jwt_secret=None,
        readarr_url="http://readarr.local:8787",
        readarr_api_key="readarr-secret",
        prowlarr_url="http://prowlarr.local:9696",
        prowlarr_api_key="prowlarr-secret",
        audiobookshelf_url="http://abs.local:13378",
        audiobookshelf_api_key="abs-secret",
        komga_url="http://komga.local:25600",
        komga_api_key="komga-secret",
        qbittorrent_url="http://qbit.local:8080",
        db_path=str(tmp_path / "agent.db"),
        owner_state_path=str(tmp_path / "owner.json"),
    )


def test_prowlarr_in_companion_services_without_exposing_secrets(tmp_path: Path) -> None:
    cfg = _make_settings(tmp_path)
    services = list_companion_services(cfg)
    prowlarr = next((s for s in services if s["id"] == "prowlarr"), None)
    assert prowlarr is not None
    assert prowlarr["configured"] is True
    assert prowlarr["category"] == "indexers"
    serialized = str(services)
    assert "prowlarr-secret" not in serialized
    assert "abs-secret" not in serialized


def test_stream_token_and_range_streaming_proxy(tmp_path: Path) -> None:
    cfg = _make_settings(tmp_path)
    app.dependency_overrides[get_settings] = lambda: cfg
    try:
        client = TestClient(app)

        # 1. Mint stream token with header auth
        tok_resp = client.post(
            "/api/companion/stream-token",
            headers={"X-API-Key": "test-agent-secret-key"},
        )
        assert tok_resp.status_code == 200
        stream_token = tok_resp.json()["stream_token"]
        assert stream_token

        # 2. Mutating request with ONLY ?stream_token=... must be rejected (401)
        mut_resp = client.post(
            f"/api/companion/proxy/readarr/api/v1/indexer?stream_token={stream_token}",
            json={"name": "test"},
        )
        assert mut_resp.status_code == 401

        # 3. GET media stream with ?stream_token=... and Range header returns 206 + bytes
        captured: dict[str, object] = {}

        async def _aiter_bytes(chunk_size: int = 65536):
            yield b"ABCD"

        mock_upstream = MagicMock()
        mock_upstream.status_code = 206
        mock_upstream.headers = httpx.Headers(
            {
                "content-type": "audio/mp4",
                "content-length": "4",
                "content-range": "bytes 0-3/100",
                "accept-ranges": "bytes",
            }
        )
        mock_upstream.aiter_bytes = _aiter_bytes
        mock_upstream.aclose = AsyncMock()

        def _fake_build_request(method, url, **kwargs):
            captured["method"] = method
            captured["url"] = url
            captured["headers"] = kwargs.get("headers") or {}
            captured["params"] = kwargs.get("params")
            return httpx.Request(method, url, headers=kwargs.get("headers"))

        mock_http_client = MagicMock()
        mock_http_client.build_request = _fake_build_request
        mock_http_client.send = AsyncMock(return_value=mock_upstream)
        mock_http_client.aclose = AsyncMock()

        with patch("app.modules.companion_proxy.httpx.AsyncClient", return_value=mock_http_client):
            media_resp = client.get(
                f"/api/companion/proxy/audiobookshelf/api/items/1/file?stream_token={stream_token}",
                headers={"Range": "bytes=0-3"},
            )

        assert media_resp.status_code == 206
        assert media_resp.content == b"ABCD"
        assert media_resp.headers.get("content-range") == "bytes 0-3/100"
        assert media_resp.headers.get("accept-ranges") == "bytes"
        assert captured["url"] == "http://abs.local:13378/api/items/1/file"
        sent_headers = {k.lower(): v for k, v in captured["headers"].items()}  # type: ignore[union-attr]
        assert sent_headers.get("range") == "bytes=0-3"
        assert sent_headers.get("authorization") == "Bearer abs-secret"
        # stream_token must not be leaked upstream
        assert captured["params"] is None

        # 4. Invalid stream_token is rejected
        bad_resp = client.get("/api/companion/proxy/audiobookshelf/api/items/1/file?stream_token=bad.sig")
        assert bad_resp.status_code == 401
    finally:
        app.dependency_overrides.clear()


def test_deleted_container_with_leftover_config_not_reported_configured(tmp_path: Path) -> None:
    from app.modules.companion_proxy import _resolve_service_target

    cfg = Settings(
        api_key="test-agent-secret-key",
        enable_legacy_auth=True,
        supabase_url=None,
        supabase_jwt_secret=None,
        db_path=str(tmp_path / "agent.db"),
        owner_state_path=str(tmp_path / "owner.json"),
        custom_services_path=str(tmp_path / "custom_services.yaml"),
    )

    # Simulate Docker running kavita, suwayomi, and shelfmark (behind gluetun), while readarr was deleted
    fake_gluetun = MagicMock(id="gluetun-full-id", short_id="gluetun123")
    fake_shelfmark = MagicMock(attrs={"HostConfig": {"NetworkMode": "service:gluetun"}})
    fake_kavita = MagicMock(attrs={"HostConfig": {"NetworkMode": "bridge"}})
    fake_suwayomi = MagicMock(attrs={"HostConfig": {"NetworkMode": "bridge"}})
    running = {
        "gluetun": fake_gluetun,
        "shelfmark": fake_shelfmark,
        "kavita": fake_kavita,
        "suwayomi": fake_suwayomi,
    }

    stale_custom = [
        {"id": "readarr", "url": "http://192.168.1.236:8787", "internal_url": "http://readarr:8787", "api_key": "old-key"},
        {"id": "shelfmark", "url": "http://192.168.1.236:8084", "internal_url": "http://shelfmark:8084"},
    ]

    with (
        patch("app.modules.companion_proxy._get_running_containers_map", return_value=running),
        patch("app.modules.companion_proxy.load_custom_services", return_value=stale_custom),
        patch("app.modules.companion_proxy.read_service_api_key", return_value={"api_key": "stale-disk-key"}),
    ):
        services = {s["id"]: s["configured"] for s in list_companion_services(cfg)}
        assert services["readarr"] is False
        assert services["shelfmark"] is True
        assert services["kavita"] is True
        assert services["suwayomi"] is True

        # Shelfmark behind gluetun must resolve to http://gluetun:8084 even with stale http://shelfmark:8084 in custom_services.yaml
        sm_url, _, _ = _resolve_service_target("shelfmark", cfg)
        assert sm_url == "http://gluetun:8084"

