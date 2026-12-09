from __future__ import annotations

import hmac
from typing import Any

from fastapi import Depends, HTTPException, Query, Request, Security, status
from fastapi.security import APIKeyHeader, HTTPAuthorizationCredentials, HTTPBearer

from app.auth_users import AuthManager
from app.config import Settings, get_settings

_bearer = HTTPBearer(auto_error=False)
_api_key_header = APIKeyHeader(name="X-API-Key", auto_error=False)

_auth_manager: AuthManager | None = None


def set_auth_manager(manager: AuthManager) -> None:
    global _auth_manager
    _auth_manager = manager


def verify_token(token: str | None, settings: Settings) -> bool:
    if not token:
        return False
    if hmac.compare_digest(token, settings.api_key):
        return True
    if _auth_manager and _auth_manager.validate_session(token):
        return True
    return False


def get_session_user_from_request(request: Request) -> dict[str, Any] | None:
    if not _auth_manager:
        return None
    raw = request.cookies.get("pos_session") or request.headers.get("X-Session-Token")
    return _auth_manager.validate_session(raw)


async def require_auth(
    request: Request,
    bearer: HTTPAuthorizationCredentials | None = Security(_bearer),
    x_api_key: str | None = Security(_api_key_header),
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    # 1. Check HttpOnly session cookie or X-Session-Token first
    session_user = get_session_user_from_request(request)
    if session_user:
        return session_user

    # 2. Check Bearer / X-API-Key headers (no URL query tokens to prevent log/history leaks)
    candidate = None
    if bearer and bearer.credentials:
        candidate = bearer.credentials
    elif x_api_key:
        candidate = x_api_key

    if candidate and _auth_manager:
        user = _auth_manager.validate_session(candidate)
        if user:
            return user

    if candidate and hmac.compare_digest(candidate, settings.api_key):
        return {"id": "api-key", "username": "api-key", "role": "admin"}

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
