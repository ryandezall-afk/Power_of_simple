from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from pathlib import Path
from typing import Any

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from fastapi.testclient import TestClient
from jwt.algorithms import ECAlgorithm, RSAAlgorithm

from app.core.config import Settings, is_legacy_auth_enabled
from app.core.supabase_jwt import (
    SupabaseJwtError,
    SupabaseOwnerForbiddenError,
    clear_jwks_cache,
    verify_supabase_jwt,
    verify_supabase_token,
)


def _make_hs256_jwt(payload: dict[str, Any], secret: str) -> str:
    header = {"alg": "HS256", "typ": "JWT"}
    h_b64 = base64.urlsafe_b64encode(json.dumps(header).encode()).rstrip(b"=").decode()
    p_b64 = base64.urlsafe_b64encode(json.dumps(payload).encode()).rstrip(b"=").decode()
    signing_input = f"{h_b64}.{p_b64}".encode("ascii")
    sig = hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest()
    s_b64 = base64.urlsafe_b64encode(sig).rstrip(b"=").decode()
    return f"{h_b64}.{p_b64}.{s_b64}"


def _make_ec_keypair(kid: str = "ec-key-1") -> tuple[Any, dict[str, Any]]:
    private_key = ec.generate_private_key(ec.SECP256R1())
    pub_jwk = json.loads(ECAlgorithm.to_jwk(private_key.public_key()))
    pub_jwk["kid"] = kid
    pub_jwk["alg"] = "ES256"
    pub_jwk["use"] = "sig"
    return private_key, pub_jwk


def _make_rsa_keypair(kid: str = "rsa-key-1") -> tuple[Any, dict[str, Any]]:
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pub_jwk = json.loads(RSAAlgorithm.to_jwk(private_key.public_key()))
    pub_jwk["kid"] = kid
    pub_jwk["alg"] = "RS256"
    pub_jwk["use"] = "sig"
    return private_key, pub_jwk


class _FakeHttpxResponse:
    def __init__(self, payload: dict[str, Any]) -> None:
        self._payload = payload

    def raise_for_status(self) -> None:
        return None

    def json(self) -> dict[str, Any]:
        return self._payload


def test_jwks_es256_verification_and_in_memory_cache(monkeypatch: pytest.MonkeyPatch) -> None:
    clear_jwks_cache()
    priv, pub_jwk = _make_ec_keypair("sb-es256-1")
    fetch_count = 0

    def fake_get(url: str, **_kwargs: Any) -> _FakeHttpxResponse:
        nonlocal fetch_count
        fetch_count += 1
        assert url == "https://demo.supabase.co/auth/v1/.well-known/jwks.json"
        return _FakeHttpxResponse({"keys": [pub_jwk]})

    monkeypatch.setattr("app.core.supabase_jwt.httpx.get", fake_get)

    owner_id = "11111111-2222-3333-4444-555555555555"
    token = jwt.encode(
        {
            "sub": owner_id,
            "email": "owner@example.com",
            "aud": "authenticated",
            "iss": "https://demo.supabase.co/auth/v1",
            "exp": int(time.time()) + 3600,
        },
        priv,
        algorithm="ES256",
        headers={"kid": "sb-es256-1"},
    )

    first = verify_supabase_token(token, supabase_url="https://demo.supabase.co")
    second = verify_supabase_token(token, supabase_url="https://demo.supabase.co")
    assert first["id"] == owner_id
    assert second["email"] == "owner@example.com"
    assert fetch_count == 1  # Verified JWKS key was served from in-memory cache


def test_jwks_rs256_verification(monkeypatch: pytest.MonkeyPatch) -> None:
    clear_jwks_cache()
    priv, pub_jwk = _make_rsa_keypair("sb-rs256-1")

    monkeypatch.setattr(
        "app.core.supabase_jwt.httpx.get",
        lambda *_args, **_kwargs: _FakeHttpxResponse({"keys": [pub_jwk]}),
    )

    uid = "22222222-3333-4444-5555-666666666666"
    token = jwt.encode(
        {
            "sub": uid,
            "email": "rsa@example.com",
            "aud": "authenticated",
            "iss": "https://rsa.supabase.co/auth/v1",
            "exp": int(time.time()) + 3600,
        },
        priv,
        algorithm="RS256",
        headers={"kid": "sb-rs256-1"},
    )
    identity = verify_supabase_token(token, supabase_url="https://rsa.supabase.co")
    assert identity["id"] == uid
    assert identity["auth_provider"] == "supabase"


def test_verify_supabase_jwt_hs256_fallback_valid_owner() -> None:
    secret = "super-secret-jwt-key"
    owner_id = "11111111-2222-3333-4444-555555555555"
    token = _make_hs256_jwt(
        {
            "sub": owner_id,
            "email": "owner@example.com",
            "aud": "authenticated",
            "exp": int(time.time()) + 3600,
        },
        secret,
    )
    user = verify_supabase_jwt(token, secret, [owner_id])
    assert user["id"] == owner_id
    assert user["role"] == "admin"
    assert user["auth_provider"] == "supabase"


def test_verify_supabase_jwt_rejects_non_owner_and_empty_allowlist() -> None:
    secret = "super-secret-jwt-key"
    token = _make_hs256_jwt(
        {"sub": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", "exp": int(time.time()) + 3600},
        secret,
    )
    with pytest.raises(SupabaseOwnerForbiddenError):
        verify_supabase_jwt(token, secret, ["11111111-2222-3333-4444-555555555555"])
    with pytest.raises(SupabaseOwnerForbiddenError):
        verify_supabase_jwt(token, secret, [])


def test_verify_supabase_jwt_rejects_expired_and_bad_signature() -> None:
    secret = "super-secret-jwt-key"
    owner_id = "11111111-2222-3333-4444-555555555555"

    expired = _make_hs256_jwt({"sub": owner_id, "exp": int(time.time()) - 120}, secret)
    with pytest.raises(SupabaseJwtError):
        verify_supabase_jwt(expired, secret, [owner_id])

    bad_sig = _make_hs256_jwt({"sub": owner_id, "exp": int(time.time()) + 3600}, "wrong-secret")
    with pytest.raises(SupabaseJwtError):
        verify_supabase_jwt(bad_sig, secret, [owner_id])


def test_legacy_auth_gating() -> None:
    no_supabase = Settings(supabase_url=None, supabase_jwt_secret=None, enable_legacy_auth=None)
    assert is_legacy_auth_enabled(no_supabase) is True

    with_url_default = Settings(supabase_url="https://demo.supabase.co", enable_legacy_auth=None)
    assert is_legacy_auth_enabled(with_url_default) is False

    with_url_explicit = Settings(supabase_url="https://demo.supabase.co", enable_legacy_auth=True)
    assert is_legacy_auth_enabled(with_url_explicit) is True


def test_companion_services_never_expose_secrets(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.modules.companion_proxy import list_companion_services

    monkeypatch.setattr("app.modules.companion_proxy._get_running_containers_map", lambda: None)
    cfg = Settings(readarr_url="http://readarr:8787", readarr_api_key="top-secret-key")
    services = list_companion_services(cfg)
    readarr = next(s for s in services if s["id"] == "readarr")
    assert readarr["configured"] is True
    assert "api_key" not in readarr
    assert "top-secret-key" not in json.dumps(services)


def test_first_run_server_claim_and_allowed_users_flow(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.core.config import get_settings
    from app.main import app

    clear_jwks_cache()
    priv, pub_jwk = _make_ec_keypair("claim-flow-key")
    monkeypatch.setattr(
        "app.core.supabase_jwt.httpx.get",
        lambda *_args, **_kwargs: _FakeHttpxResponse({"keys": [pub_jwk]}),
    )

    owner_file = tmp_path / "server_owner.json"
    cfg = Settings(
        supabase_url="https://claim.supabase.co",
        supabase_jwt_secret=None,
        allowed_owner_user_ids=[],
        owner_state_path=str(owner_file),
        enable_legacy_auth=False,
    )
    app.dependency_overrides[get_settings] = lambda: cfg

    owner_id = "11111111-2222-3333-4444-555555555555"
    friend_id = "77777777-8888-9999-aaaa-bbbbbbbbbbbb"
    stranger_id = "99999999-9999-9999-9999-999999999999"

    def make_tok(uid: str, email: str) -> str:
        return jwt.encode(
            {
                "sub": uid,
                "email": email,
                "aud": "authenticated",
                "iss": "https://claim.supabase.co/auth/v1",
                "exp": int(time.time()) + 3600,
            },
            priv,
            algorithm="ES256",
            headers={"kid": "claim-flow-key"},
        )

    owner_tok = make_tok(owner_id, "owner@home.local")
    friend_tok = make_tok(friend_id, "friend@home.local")
    stranger_tok = make_tok(stranger_id, "stranger@home.local")

    try:
        client = TestClient(app)

        # 1. Initially unclaimed
        st = client.get("/api/auth/claim-status")
        assert st.status_code == 200
        assert st.json()["claimed"] is False
        assert st.json()["supabase_auth_enabled"] is True

        # 2. Protected endpoints fail closed with clear 403 before claim
        pre_claim = client.get(
            "/api/companion/services",
            headers={"Authorization": f"Bearer {owner_tok}"},
        )
        assert pre_claim.status_code == 403
        assert "not claimed" in pre_claim.json()["detail"].lower()

        # 3. First-run claim succeeds and persists server_owner.json
        claim_resp = client.post(
            "/api/auth/claim",
            headers={"Authorization": f"Bearer {owner_tok}"},
        )
        assert claim_resp.status_code == 200
        assert claim_resp.json()["claimed"] is True
        assert claim_resp.json()["owner_user_id"] == owner_id
        assert owner_file.exists()

        # 4. Subsequent claim attempts fail with 409 Conflict
        second_claim = client.post(
            "/api/auth/claim",
            headers={"Authorization": f"Bearer {stranger_tok}"},
        )
        assert second_claim.status_code == 409

        # 5. Claim status now reports claimed=True
        assert client.get("/api/auth/claim-status").json()["claimed"] is True

        # 6. Owner has access; stranger is forbidden; legacy API key is rejected
        assert (
            client.get(
                "/api/companion/services",
                headers={"Authorization": f"Bearer {owner_tok}"},
            ).status_code
            == 200
        )
        assert (
            client.get(
                "/api/companion/services",
                headers={"Authorization": f"Bearer {stranger_tok}"},
            ).status_code
            == 403
        )
        assert (
            client.get(
                "/api/companion/services",
                headers={"X-API-Key": cfg.api_key},
            ).status_code
            == 401
        )

        # 7. Owner grants access to friend via /api/auth/allowed-users
        add_resp = client.post(
            "/api/auth/allowed-users",
            headers={"Authorization": f"Bearer {owner_tok}"},
            json={"user_id": friend_id},
        )
        assert add_resp.status_code == 200
        assert friend_id in add_resp.json()["allowed_user_ids"]

        # Friend can now access protected endpoints, but cannot manage allowed-users
        assert (
            client.get(
                "/api/companion/services",
                headers={"Authorization": f"Bearer {friend_tok}"},
            ).status_code
            == 200
        )
        assert (
            client.get(
                "/api/auth/allowed-users",
                headers={"Authorization": f"Bearer {friend_tok}"},
            ).status_code
            == 403
        )

        # 8. Owner revokes friend's access -> friend immediately gets 403
        del_resp = client.delete(
            f"/api/auth/allowed-users/{friend_id}",
            headers={"Authorization": f"Bearer {owner_tok}"},
        )
        assert del_resp.status_code == 200
        assert (
            client.get(
                "/api/companion/services",
                headers={"Authorization": f"Bearer {friend_tok}"},
            ).status_code
            == 403
        )

        # 9. /api/auth/status distinguishes unauthorized Supabase account with access_denied=True
        stranger_status = client.get(
            "/api/auth/status",
            headers={"Authorization": f"Bearer {stranger_tok}"},
        )
        assert stranger_status.status_code == 200
        status_body = stranger_status.json()
        assert status_body["authenticated"] is False
        assert status_body["claimed"] is True
        assert status_body["access_denied"] is True
        assert "not authorized" in str(status_body.get("detail") or "").lower()

        # 10. /api/storage/raw rejects raw ?token=<supabase_jwt> and accepts short-lived stream_token
        media_dir = tmp_path / "media"
        media_dir.mkdir(exist_ok=True)
        sample = media_dir / "cover.txt"
        sample.write_text("hello-media", encoding="utf-8")
        from app import main as agent_main

        orig_roots = list(agent_main.settings.storage_roots)
        try:
            agent_main.settings.storage_roots = [str(media_dir)]
            raw_rejected = client.get(
                "/api/storage/raw",
                params={"path": str(sample), "token": owner_tok},
            )
            assert raw_rejected.status_code == 401

            st_resp = client.post(
                "/api/companion/stream-token",
                headers={"Authorization": f"Bearer {owner_tok}"},
            )
            assert st_resp.status_code == 200
            stream_token = st_resp.json()["stream_token"]

            raw_ok = client.get(
                "/api/storage/raw",
                params={"path": str(sample), "stream_token": stream_token},
            )
            assert raw_ok.status_code == 200
            assert raw_ok.text == "hello-media"

            raw_denied = client.get(
                "/api/storage/raw",
                params={"path": str(sample), "token": stranger_tok},
            )
            assert raw_denied.status_code == 401
        finally:
            agent_main.settings.storage_roots = orig_roots
    finally:
        app.dependency_overrides.pop(get_settings, None)


def test_jwks_key_rotation_forces_refresh_on_unknown_kid(monkeypatch: pytest.MonkeyPatch) -> None:
    clear_jwks_cache()
    priv1, jwk1 = _make_ec_keypair("rot-key-1")
    priv2, jwk2 = _make_ec_keypair("rot-key-2")
    fetch_count = 0

    def fake_get(_url: str, **_kwargs: Any) -> _FakeHttpxResponse:
        nonlocal fetch_count
        fetch_count += 1
        if fetch_count == 1:
            return _FakeHttpxResponse({"keys": [jwk1]})
        return _FakeHttpxResponse({"keys": [jwk1, jwk2]})

    monkeypatch.setattr("app.core.supabase_jwt.httpx.get", fake_get)

    tok1 = jwt.encode(
        {
            "sub": "user-rot",
            "aud": "authenticated",
            "iss": "https://rot.supabase.co/auth/v1",
            "exp": int(time.time()) + 3600,
        },
        priv1,
        algorithm="ES256",
        headers={"kid": "rot-key-1"},
    )
    tok2 = jwt.encode(
        {
            "sub": "user-rot",
            "aud": "authenticated",
            "iss": "https://rot.supabase.co/auth/v1",
            "exp": int(time.time()) + 3600,
        },
        priv2,
        algorithm="ES256",
        headers={"kid": "rot-key-2"},
    )

    assert verify_supabase_token(tok1, supabase_url="https://rot.supabase.co")["id"] == "user-rot"
    assert fetch_count == 1
    assert verify_supabase_token(tok2, supabase_url="https://rot.supabase.co")["id"] == "user-rot"
    assert fetch_count == 2


def test_jwks_rejects_wrong_audience_or_issuer(monkeypatch: pytest.MonkeyPatch) -> None:
    clear_jwks_cache()
    priv, pub_jwk = _make_ec_keypair("sb-aud-iss")
    monkeypatch.setattr(
        "app.core.supabase_jwt.httpx.get",
        lambda *_args, **_kwargs: _FakeHttpxResponse({"keys": [pub_jwk]}),
    )

    bad_aud = jwt.encode(
        {
            "sub": "user-1",
            "aud": "anon",
            "iss": "https://demo.supabase.co/auth/v1",
            "exp": int(time.time()) + 3600,
        },
        priv,
        algorithm="ES256",
        headers={"kid": "sb-aud-iss"},
    )
    with pytest.raises(SupabaseJwtError):
        verify_supabase_token(bad_aud, supabase_url="https://demo.supabase.co")

    bad_iss = jwt.encode(
        {
            "sub": "user-1",
            "aud": "authenticated",
            "iss": "https://evil.supabase.co/auth/v1",
            "exp": int(time.time()) + 3600,
        },
        priv,
        algorithm="ES256",
        headers={"kid": "sb-aud-iss"},
    )
    with pytest.raises(SupabaseJwtError):
        verify_supabase_token(bad_iss, supabase_url="https://demo.supabase.co")


def test_unprefixed_supabase_url_overrides_default(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    from app.core.config import get_settings

    monkeypatch.delenv("POS_SUPABASE_URL", raising=False)
    monkeypatch.setenv("SUPABASE_URL", "https://custom-project.supabase.co")
    monkeypatch.setenv("POS_CONFIG_PATH", str(tmp_path / "cfg.json"))
    get_settings.cache_clear()
    try:
        cfg = get_settings()
        assert cfg.supabase_url == "https://custom-project.supabase.co"
    finally:
        get_settings.cache_clear()
