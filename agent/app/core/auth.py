from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from typing import Any

from fastapi import Depends, HTTPException, Request, Security, status
from fastapi.security import APIKeyHeader, HTTPAuthorizationCredentials, HTTPBearer

from app.core.auth_users import AuthManager, LoginRateLimiter
from app.core.config import (
    Settings,
    get_settings,
    is_legacy_auth_enabled,
    is_supabase_auth_configured,
)
from app.core.server_owner import ServerOwnerStore
from app.core.supabase_jwt import (
    SupabaseJwtError,
    verify_supabase_token,
)

_bearer = HTTPBearer(auto_error=False)
_api_key_header = APIKeyHeader(name="X-API-Key", auto_error=False)

_auth_manager: AuthManager | None = None
_owner_stores: dict[str, ServerOwnerStore] = {}
_auth_limiter = LoginRateLimiter(max_attempts=15, window_seconds=300)


def set_auth_manager(manager: AuthManager) -> None:
    global _auth_manager
    _auth_manager = manager


def get_owner_store(settings: Settings) -> ServerOwnerStore:
    key = str(settings.owner_state_path)
    store = _owner_stores.get(key)
    if store is None:
        store = ServerOwnerStore(key)
        _owner_stores[key] = store
    return store


def _try_verify_supabase_token(
    token: str | None, settings: Settings
) -> tuple[dict[str, Any] | None, str | None, int | None]:
    """
    Verify Supabase JWT (via JWKS or HS256 fallback) and evaluate First-Run Server Claiming / allowlist.
    Returns `(user_dict, error_detail, error_status)`.
    """
    if not token or not is_supabase_auth_configured(settings):
        return None, None, None
    try:
        identity = verify_supabase_token(
            token,
            supabase_url=settings.supabase_url,
            jwt_secret=settings.supabase_jwt_secret,
        )
    except SupabaseJwtError as exc:
        return None, f"Supabase token verification failed: {exc}", status.HTTP_401_UNAUTHORIZED

    owner_store = get_owner_store(settings)
    claimed, allowed, is_owner = owner_store.check_access(
        identity["id"], settings.allowed_owner_user_ids
    )
    if not claimed:
        return None, "Server not claimed yet", status.HTTP_403_FORBIDDEN
    if not allowed:
        return (
            None,
            "This account is not authorized to access this Home Server.",
            status.HTTP_403_FORBIDDEN,
        )

    return (
        {
            **identity,
            "role": "admin" if is_owner else "user",
            "is_owner": is_owner,
        },
        None,
        None,
    )


def verify_token(token: str | None, settings: Settings) -> bool:
    if not token:
        return False
    sb_user, _err, _code = _try_verify_supabase_token(token, settings)
    if sb_user:
        return True
    if not is_legacy_auth_enabled(settings):
        return False
    if hmac.compare_digest(token, settings.api_key):
        return True
    if _auth_manager and _auth_manager.validate_session(token):
        return True
    return False


def authenticate_websocket(client_ip: str, candidates: list[str | None], settings: Settings) -> bool:
    """Authenticate a WebSocket connection with rate limiting and constant-time comparison."""
    rate_key = f"ws:{client_ip}"
    if _auth_limiter.check_locked(rate_key) > 0:
        return False
    for candidate in candidates:
        if verify_token(candidate, settings):
            _auth_limiter.reset(rate_key)
            return True
    _auth_limiter.record_failure(rate_key)
    return False


def inspect_session_user_from_request(
    request: Request, settings: Settings | None = None
) -> tuple[dict[str, Any] | None, bool, str | None]:
    """
    Inspect the incoming request for a verified user.
    Returns `(user, access_denied, detail)` so `/api/auth/status` can distinguish
    between an unauthenticated request and a valid Supabase account that is not
    authorized on a claimed Home Server.
    """
    cfg = settings or get_settings()

    # 1. Prefer verified Supabase Bearer JWT if present
    auth_header = request.headers.get("authorization") or ""
    if auth_header.lower().startswith("bearer "):
        bearer_token = auth_header[7:].strip()
        sb_user, err_detail, err_code = _try_verify_supabase_token(bearer_token, cfg)
        if sb_user:
            return sb_user, False, None
        if err_code == status.HTTP_403_FORBIDDEN and err_detail and err_detail != "Server not claimed yet":
            return None, True, err_detail
        if err_code == status.HTTP_401_UNAUTHORIZED and err_detail and not is_legacy_auth_enabled(cfg):
            return None, False, err_detail

    # 2. Legacy local session cookie or X-Session-Token (only if legacy auth is enabled)
    if not is_legacy_auth_enabled(cfg) or not _auth_manager:
        return None, False, None
    raw = request.cookies.get("pos_session") or request.headers.get("X-Session-Token")
    return _auth_manager.validate_session(raw), False, None


def get_session_user_from_request(
    request: Request, settings: Settings | None = None
) -> dict[str, Any] | None:
    user, _access_denied, _detail = inspect_session_user_from_request(request, settings)
    return user


async def require_supabase_identity(
    bearer: HTTPAuthorizationCredentials | None = Security(_bearer),
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """
    Validates a Supabase JWT signature & expiry WITHOUT requiring the server to be claimed yet.
    Used exclusively by `POST /api/auth/claim`.
    """
    if not is_supabase_auth_configured(settings):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Supabase authentication is not configured on this server.",
        )
    token = bearer.credentials if (bearer and bearer.credentials) else None
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing Supabase Bearer token.",
        )
    try:
        return verify_supabase_token(
            token,
            supabase_url=settings.supabase_url,
            jwt_secret=settings.supabase_jwt_secret,
        )
    except SupabaseJwtError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=f"Invalid Supabase token: {exc}",
        ) from exc


async def require_auth(
    request: Request,
    bearer: HTTPAuthorizationCredentials | None = Security(_bearer),
    x_api_key: str | None = Security(_api_key_header),
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    client_ip = request.client.host if request.client else "unknown"
    rate_key = f"http:{client_ip}"
    wait_secs = _auth_limiter.check_locked(rate_key)
    if wait_secs > 0:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Too many failed authentication attempts. Try again in {wait_secs}s.",
        )

    # 1. Check Supabase Bearer JWT (JWKS or optional HS256 fallback)
    bearer_token = bearer.credentials if (bearer and bearer.credentials) else None
    if bearer_token and is_supabase_auth_configured(settings):
        sb_user, err_detail, err_code = _try_verify_supabase_token(bearer_token, settings)
        if sb_user:
            _auth_limiter.reset(rate_key)
            return sb_user
        if err_detail and err_code:
            # When legacy auth is enabled, a non-Supabase Bearer token (API key / local session)
            # returns 401 from JWT verification — fall through to legacy auth below.
            if not (err_code == status.HTTP_401_UNAUTHORIZED and is_legacy_auth_enabled(settings)):
                # Do not burn rate limit on unclaimed server handshake
                if err_detail != "Server not claimed yet":
                    _auth_limiter.record_failure(rate_key)
                raise HTTPException(status_code=err_code, detail=err_detail)

    # 2. Legacy auth fallback (only if explicitly enabled or Supabase auth not configured)
    if is_legacy_auth_enabled(settings):
        session_user = get_session_user_from_request(request, settings)
        if session_user:
            _auth_limiter.reset(rate_key)
            return session_user

        candidate = bearer_token or x_api_key
        if candidate and _auth_manager:
            user = _auth_manager.validate_session(candidate)
            if user:
                _auth_limiter.reset(rate_key)
                return user

        if candidate and hmac.compare_digest(candidate, settings.api_key):
            _auth_limiter.reset(rate_key)
            return {"id": "api-key", "username": "api-key", "role": "admin", "is_owner": True}

    _auth_limiter.record_failure(rate_key)
    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid or missing credentials",
    )


async def require_admin(user: dict[str, Any] = Depends(require_auth)) -> dict[str, Any]:
    if user.get("role") != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin privileges required for this action.",
        )
    return user


async def require_owner(user: dict[str, Any] = Depends(require_auth)) -> dict[str, Any]:
    if not user.get("is_owner"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Server owner privileges required for this action.",
        )
    return user


def _stream_signing_key(settings: Settings) -> bytes:
    secret = (settings.supabase_jwt_secret or settings.api_key or "nocturne-stream").encode("utf-8")
    return hashlib.sha256(b"companion-stream:" + secret).digest()


def create_companion_stream_token(
    user: dict[str, Any], settings: Settings, ttl_seconds: int = 14400
) -> tuple[str, int]:
    """Issue a short-lived HMAC-signed token for <audio>/<img> companion media GET requests."""
    expires_at = int(time.time()) + max(60, min(ttl_seconds, 86400))
    payload = {
        "uid": str(user.get("id") or "user"),
        "exp": expires_at,
        "scope": "companion_stream",
    }
    raw = base64.urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode("utf-8")).rstrip(b"=")
    sig = hmac.new(_stream_signing_key(settings), raw, hashlib.sha256).digest()
    sig_b64 = base64.urlsafe_b64encode(sig).rstrip(b"=")
    return f"{raw.decode('ascii')}.{sig_b64.decode('ascii')}", expires_at


def verify_companion_stream_token(token: str | None, settings: Settings) -> dict[str, Any] | None:
    if not token or "." not in token:
        return None
    try:
        raw_part, sig_part = token.split(".", 1)
        expected_sig = hmac.new(
            _stream_signing_key(settings), raw_part.encode("ascii"), hashlib.sha256
        ).digest()
        padded_sig = sig_part + "=" * (-len(sig_part) % 4)
        provided_sig = base64.urlsafe_b64decode(padded_sig.encode("ascii"))
        if not hmac.compare_digest(expected_sig, provided_sig):
            return None
        padded_raw = raw_part + "=" * (-len(raw_part) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded_raw.encode("ascii")).decode("utf-8"))
        if payload.get("scope") != "companion_stream":
            return None
        if int(payload.get("exp", 0)) <= int(time.time()):
            return None
        return {"id": str(payload.get("uid") or "user"), "scope": "companion_stream", "role": "user"}
    except Exception:
        return None


async def require_companion_media_auth(
    request: Request,
    bearer: HTTPAuthorizationCredentials | None = Security(_bearer),
    x_api_key: str | None = Security(_api_key_header),
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """
    Authenticate companion proxy requests.
    For GET requests (e.g. <audio src>, <img src>, hls.js), also accepts a short-lived
    `stream_token` or `token` query parameter when headers cannot be attached.
    All mutating methods strictly require header authentication.
    """
    if request.method.upper() == "GET" and not (bearer and bearer.credentials) and not x_api_key:
        q_stream = request.query_params.get("stream_token")
        if q_stream:
            stream_user = verify_companion_stream_token(q_stream, settings)
            if stream_user:
                return stream_user
        q_token = request.query_params.get("token")
        if q_token:
            # Only accept short-lived HMAC stream_tokens (or legacy API key if enabled);
            # raw Supabase JWTs are no longer accepted in query strings to prevent log leakage.
            stream_user = verify_companion_stream_token(q_token, settings)
            if stream_user:
                return stream_user
            if is_legacy_auth_enabled(settings) and hmac.compare_digest(q_token, settings.api_key):
                return {"id": "query-token", "role": "user", "is_owner": False}

    return await require_auth(request, bearer=bearer, x_api_key=x_api_key, settings=settings)
