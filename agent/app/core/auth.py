from __future__ import annotations

import hmac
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
    except SupabaseJwtError:
        return None, None, None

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


def get_session_user_from_request(
    request: Request, settings: Settings | None = None
) -> dict[str, Any] | None:
    cfg = settings or get_settings()

    # 1. Prefer verified Supabase Bearer JWT if present
    auth_header = request.headers.get("authorization") or ""
    if auth_header.lower().startswith("bearer "):
        bearer_token = auth_header[7:].strip()
        sb_user, _err, _code = _try_verify_supabase_token(bearer_token, cfg)
        if sb_user:
            return sb_user

    # 2. Legacy local session cookie or X-Session-Token (only if legacy auth is enabled)
    if not is_legacy_auth_enabled(cfg) or not _auth_manager:
        return None
    raw = request.cookies.get("pos_session") or request.headers.get("X-Session-Token")
    return _auth_manager.validate_session(raw)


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
            # Do not burn rate limit on unclaimed server handshake
            if err_detail != "Server not claimed yet":
                _auth_limiter.record_failure(rate_key)
            raise HTTPException(status_code=err_code, detail=err_detail)

    # 2. If Supabase auth is configured, legacy is disabled, and server is unclaimed,
    # return clear 403 so the frontend triggers the First-Run Claim flow.
    if is_supabase_auth_configured(settings) and not is_legacy_auth_enabled(settings):
        owner_store = get_owner_store(settings)
        if not owner_store.is_claimed(settings.allowed_owner_user_ids):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Server not claimed yet",
            )

    # 3. Legacy auth fallback (only if explicitly enabled or Supabase auth not configured)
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
