from __future__ import annotations

import base64
import hashlib
import hmac
import json
import threading
import time
from typing import Any

import httpx
import jwt
from jwt.algorithms import ECAlgorithm, RSAAlgorithm


class SupabaseJwtError(Exception):
    """Raised when a Supabase JWT is malformed, invalid, or expired."""


class SupabaseServerUnclaimedError(Exception):
    """Raised when a valid Supabase JWT is presented to a server that has not been claimed yet."""


class SupabaseOwnerForbiddenError(Exception):
    """Raised when a valid Supabase JWT belongs to a user not authorized on this Home Server."""


_SUPPORTED_JWKS_ALGS = {"ES256", "ES384", "ES512", "RS256", "RS384", "RS512"}
_JWKS_TTL_SECONDS = 600.0  # 10 minutes in-memory cache


class _JwksCache:
    def __init__(self, ttl_seconds: float = _JWKS_TTL_SECONDS) -> None:
        self._ttl = ttl_seconds
        self._lock = threading.Lock()
        self._entries: dict[str, tuple[float, list[dict[str, Any]]]] = {}

    def get(self, jwks_url: str, *, force_refresh: bool = False) -> list[dict[str, Any]]:
        now = time.monotonic()
        if not force_refresh:
            with self._lock:
                cached = self._entries.get(jwks_url)
                if cached and (now - cached[0]) < self._ttl:
                    return cached[1]

        try:
            resp = httpx.get(jwks_url, timeout=8.0, headers={"Accept": "application/json"})
            resp.raise_for_status()
            payload = resp.json()
        except Exception as exc:
            # If refresh failed but we have a stale cache, use stale keys rather than hard-failing
            with self._lock:
                cached = self._entries.get(jwks_url)
                if cached and not force_refresh:
                    return cached[1]
            raise SupabaseJwtError(f"Failed to fetch Supabase JWKS from {jwks_url}: {exc}") from exc

        keys = payload.get("keys") if isinstance(payload, dict) else None
        if not isinstance(keys, list):
            raise SupabaseJwtError("Invalid JWKS response: missing 'keys' list.")

        with self._lock:
            self._entries[jwks_url] = (time.monotonic(), keys)
        return keys

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()


_jwks_cache = _JwksCache()


def clear_jwks_cache() -> None:
    _jwks_cache.clear()


def _b64url_decode(segment: str) -> bytes:
    padding = "=" * ((4 - len(segment) % 4) % 4)
    return base64.urlsafe_b64decode(segment + padding)


def _select_jwk(keys: list[dict[str, Any]], kid: str | None, alg: str) -> dict[str, Any] | None:
    if kid:
        for k in keys:
            if str(k.get("kid") or "") == kid:
                return k
        return None
    for k in keys:
        k_alg = str(k.get("alg") or "")
        if not k_alg or k_alg == alg:
            return k
    return keys[0] if keys else None


def _public_key_from_jwk(jwk_dict: dict[str, Any], alg: str) -> Any:
    kty = str(jwk_dict.get("kty") or "").upper()
    jwk_json = json.dumps(jwk_dict)
    if kty == "EC" or alg.startswith("ES"):
        return ECAlgorithm.from_jwk(jwk_json)
    if kty == "RSA" or alg.startswith("RS"):
        return RSAAlgorithm.from_jwk(jwk_json)
    raise SupabaseJwtError(f"Unsupported JWK key type: {kty or alg}")


def _verify_via_jwks(
    token: str,
    supabase_url: str,
    alg: str,
    kid: str | None,
    *,
    leeway_seconds: int = 30,
) -> dict[str, Any]:
    jwks_url = f"{supabase_url.rstrip('/')}/auth/v1/.well-known/jwks.json"
    keys = _jwks_cache.get(jwks_url, force_refresh=False)
    jwk_dict = _select_jwk(keys, kid, alg)

    # Support key rotation: if kid isn't in cached JWKS, force a single refresh
    if jwk_dict is None:
        keys = _jwks_cache.get(jwks_url, force_refresh=True)
        jwk_dict = _select_jwk(keys, kid, alg)

    if jwk_dict is None:
        raise SupabaseJwtError(f"No matching public key found in JWKS for kid={kid!r}.")

    expected_issuer = f"{supabase_url.rstrip('/')}/auth/v1"
    try:
        public_key = _public_key_from_jwk(jwk_dict, alg)
        payload = jwt.decode(
            token,
            key=public_key,
            algorithms=[alg],
            audience="authenticated",
            issuer=expected_issuer,
            leeway=leeway_seconds,
            options={"verify_aud": True, "verify_iss": True},
        )
    except jwt.ExpiredSignatureError as exc:
        raise SupabaseJwtError("JWT has expired.") from exc
    except jwt.ImmatureSignatureError as exc:
        raise SupabaseJwtError("JWT is not yet valid.") from exc
    except jwt.InvalidTokenError as exc:
        raise SupabaseJwtError(f"Invalid JWT: {exc}") from exc

    if not isinstance(payload, dict):
        raise SupabaseJwtError("Invalid JWT payload.")
    return payload


def _verify_via_hs256(
    token: str,
    jwt_secret: str,
    *,
    leeway_seconds: int = 30,
) -> dict[str, Any]:
    parts = token.split(".")
    if len(parts) != 3:
        raise SupabaseJwtError("Malformed JWT.")
    header_b64, payload_b64, sig_b64 = parts
    try:
        payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
        actual_sig = _b64url_decode(sig_b64)
    except Exception as exc:
        raise SupabaseJwtError("Unable to decode JWT segments.") from exc

    if not isinstance(payload, dict):
        raise SupabaseJwtError("Invalid JWT JSON structure.")

    signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
    expected_sig = hmac.new(jwt_secret.encode("utf-8"), signing_input, hashlib.sha256).digest()
    if not hmac.compare_digest(expected_sig, actual_sig):
        raise SupabaseJwtError("Invalid JWT signature.")

    now = time.time()
    exp = payload.get("exp")
    if exp is not None:
        try:
            if float(exp) < now - leeway_seconds:
                raise SupabaseJwtError("JWT has expired.")
        except (TypeError, ValueError) as exc:
            raise SupabaseJwtError("Invalid JWT exp claim.") from exc

    nbf = payload.get("nbf")
    if nbf is not None:
        try:
            if float(nbf) > now + leeway_seconds:
                raise SupabaseJwtError("JWT is not yet valid.")
        except (TypeError, ValueError) as exc:
            raise SupabaseJwtError("Invalid JWT nbf claim.") from exc

    return payload


def verify_supabase_token(
    token: str,
    *,
    supabase_url: str | None = None,
    jwt_secret: str | None = None,
    leeway_seconds: int = 30,
) -> dict[str, Any]:
    """
    Verify a Supabase JWT signature and expiration ONLY (no owner allowlist check).
    Prefers JWKS ({SUPABASE_URL}/auth/v1/.well-known/jwks.json) for ES256/RS256 tokens,
    and falls back to HS256 with SUPABASE_JWT_SECRET when configured.
    """
    if not token:
        raise SupabaseJwtError("Missing JWT.")
    if not supabase_url and not jwt_secret:
        raise SupabaseJwtError("Neither SUPABASE_URL nor SUPABASE_JWT_SECRET is configured.")

    parts = token.split(".")
    if len(parts) != 3:
        raise SupabaseJwtError("Malformed JWT.")

    try:
        header = json.loads(_b64url_decode(parts[0]).decode("utf-8"))
    except Exception as exc:
        raise SupabaseJwtError("Unable to decode JWT header.") from exc

    if not isinstance(header, dict):
        raise SupabaseJwtError("Invalid JWT header.")

    alg = str(header.get("alg") or "").upper()
    kid = str(header.get("kid") or "").strip() or None

    if alg in _SUPPORTED_JWKS_ALGS:
        if not supabase_url:
            raise SupabaseJwtError(f"Token uses {alg} but SUPABASE_URL is not configured for JWKS.")
        payload = _verify_via_jwks(token, supabase_url, alg, kid, leeway_seconds=leeway_seconds)
    elif alg == "HS256":
        if not jwt_secret:
            raise SupabaseJwtError("Token uses HS256 but SUPABASE_JWT_SECRET is not configured.")
        payload = _verify_via_hs256(token, jwt_secret, leeway_seconds=leeway_seconds)
    else:
        raise SupabaseJwtError(f"Unsupported JWT algorithm: {alg}")

    sub = str(payload.get("sub") or "").strip()
    if not sub:
        raise SupabaseJwtError("JWT missing sub claim.")

    email = str(payload.get("email") or "").strip()
    user_meta = payload.get("user_metadata") if isinstance(payload.get("user_metadata"), dict) else {}
    username = str(user_meta.get("username") or email or sub)

    return {
        "id": sub,
        "username": username,
        "email": email or None,
        "auth_provider": "supabase",
    }


def verify_supabase_jwt(
    token: str,
    jwt_secret: str | None = None,
    allowed_owner_ids: list[str] | None = None,
    *,
    supabase_url: str | None = None,
    leeway_seconds: int = 30,
) -> dict[str, Any]:
    """
    Backwards-compatible helper: verifies a Supabase JWT (via JWKS or HS256)
    and enforces an explicit allowlist of authorized user IDs.
    """
    identity = verify_supabase_token(
        token,
        supabase_url=supabase_url,
        jwt_secret=jwt_secret,
        leeway_seconds=leeway_seconds,
    )
    normalized_allowlist = {uid.strip().lower() for uid in (allowed_owner_ids or []) if uid.strip()}
    if not normalized_allowlist or identity["id"].lower() not in normalized_allowlist:
        raise SupabaseOwnerForbiddenError(
            "This account is not authorized to access this Home Server (not in ALLOWED_OWNER_USER_IDS)."
        )
    return {
        **identity,
        "role": "admin",
        "is_owner": True,
    }
