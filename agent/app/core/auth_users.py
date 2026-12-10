from __future__ import annotations

import base64
import hashlib
import hmac
import os
import secrets
import time
from collections import defaultdict, deque
from typing import Any
from uuid import uuid4

from app.core.db import AgentDB


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=32)
    return f"scrypt$16384$8$1${base64.b64encode(salt).decode()}${base64.b64encode(dk).decode()}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        scheme, n_s, r_s, p_s, salt_b64, dk_b64 = stored_hash.split("$")
        if scheme != "scrypt":
            return False
        salt = base64.b64decode(salt_b64)
        expected = base64.b64decode(dk_b64)
        derived = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt,
            n=int(n_s),
            r=int(r_s),
            p=int(p_s),
            dklen=len(expected),
        )
        return hmac.compare_digest(derived, expected)
    except Exception:
        return False


def hash_session_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


class LoginRateLimiter:
    def __init__(self, max_attempts: int = 5, window_seconds: int = 900) -> None:
        self.max_attempts = max_attempts
        self.window_seconds = window_seconds
        self._failures: dict[str, deque[float]] = defaultdict(deque)

    def _prune(self, key: str, now: float) -> deque[float]:
        q = self._failures[key]
        cutoff = now - self.window_seconds
        while q and q[0] < cutoff:
            q.popleft()
        return q

    def check_locked(self, key: str) -> int:
        now = time.time()
        q = self._prune(key, now)
        if len(q) >= self.max_attempts:
            return max(1, int(self.window_seconds - (now - q[0])))
        return 0

    def record_failure(self, key: str) -> None:
        now = time.time()
        q = self._prune(key, now)
        q.append(now)

    def reset(self, key: str) -> None:
        self._failures.pop(key, None)


class AuthManager:
    def __init__(self, db: AgentDB) -> None:
        self.db = db
        self.limiter = LoginRateLimiter(max_attempts=5, window_seconds=900)
        self._qr_tokens: dict[str, tuple[str, float]] = {}

    def is_initialized(self) -> bool:
        return self.db.count_users() > 0

    def setup_admin(self, username: str, password: str) -> dict[str, Any]:
        if self.is_initialized():
            raise ValueError("Admin account is already initialized.")
        uname = username.strip()
        if len(uname) < 3 or len(uname) > 32:
            raise ValueError("Username must be 3–32 characters.")
        if len(password) < 8:
            raise ValueError("Password must be at least 8 characters.")
        uid = str(uuid4())
        self.db.create_user(uid, uname, hash_password(password), "admin")
        raw_token = secrets.token_urlsafe(32)
        self.db.create_session(hash_session_token(raw_token), uid)
        return {
            "token": raw_token,
            "user": {"id": uid, "username": uname.lower(), "role": "admin"},
        }

    def login(self, username: str, password: str, client_ip: str) -> dict[str, Any]:
        key = f"{client_ip}:{username.strip().lower()}"
        wait_secs = self.limiter.check_locked(key)
        if wait_secs > 0:
            raise PermissionError(f"Too many failed attempts. Try again in {wait_secs}s.")

        user = self.db.get_user_by_username(username.strip())
        if not user or not verify_password(password, user["password_hash"]):
            self.limiter.record_failure(key)
            raise ValueError("Invalid username or password.")

        self.limiter.reset(key)
        raw_token = secrets.token_urlsafe(32)
        self.db.create_session(hash_session_token(raw_token), user["id"])
        return {
            "token": raw_token,
            "user": {"id": user["id"], "username": user["username"], "role": user["role"]},
        }

    def create_qr_login_token(self, user_id: str, ttl_seconds: int = 300) -> dict[str, Any]:
        now = time.time()
        self._qr_tokens = {k: v for k, v in self._qr_tokens.items() if v[1] > now}
        raw_qr = secrets.token_urlsafe(32)
        self._qr_tokens[hash_session_token(raw_qr)] = (user_id, now + ttl_seconds)
        return {"token": raw_qr, "expires_in": ttl_seconds}

    def consume_qr_login_token(self, raw_qr: str, client_ip: str) -> dict[str, Any]:
        key = f"qr:{client_ip}"
        wait_secs = self.limiter.check_locked(key)
        if wait_secs > 0:
            raise PermissionError(f"Too many failed attempts. Try again in {wait_secs}s.")

        now = time.time()
        entry = self._qr_tokens.pop(hash_session_token(raw_qr.strip()), None)
        if not entry or entry[1] < now:
            self.limiter.record_failure(key)
            raise ValueError("QR sign-in code is invalid or expired. Generate a new one.")

        user = next((u for u in self.db.list_users() if u["id"] == entry[0]), None)
        if not user:
            self.limiter.record_failure(key)
            raise ValueError("User account no longer exists.")

        self.limiter.reset(key)
        raw_token = secrets.token_urlsafe(32)
        self.db.create_session(hash_session_token(raw_token), user["id"])
        return {
            "token": raw_token,
            "user": {"id": user["id"], "username": user["username"], "role": user["role"]},
        }

    def validate_session(self, raw_token: str | None) -> dict[str, Any] | None:
        if not raw_token:
            return None
        return self.db.get_session_user(hash_session_token(raw_token))

    def logout(self, raw_token: str | None) -> None:
        if raw_token:
            self.db.delete_session(hash_session_token(raw_token))

    def create_user(self, username: str, password: str, role: str) -> dict[str, Any]:
        uname = username.strip()
        if len(uname) < 3 or len(uname) > 32:
            raise ValueError("Username must be 3–32 characters.")
        if len(password) < 8:
            raise ValueError("Password must be at least 8 characters.")
        if role not in ("admin", "user"):
            raise ValueError("Role must be 'admin' or 'user'.")
        if self.db.get_user_by_username(uname):
            raise ValueError(f"Username '{uname}' already exists.")
        uid = str(uuid4())
        self.db.create_user(uid, uname, hash_password(password), role)
        return {"id": uid, "username": uname.lower(), "role": role}

    def list_users(self) -> list[dict[str, Any]]:
        return self.db.list_users()

    def delete_user(self, user_id: str, acting_user_id: str) -> bool:
        if user_id == acting_user_id:
            raise ValueError("You cannot delete your own active account.")
        return self.db.delete_user(user_id)

    def change_password(
        self,
        user_id: str,
        current_password: str,
        new_password: str,
        current_token: str | None = None,
    ) -> dict[str, Any]:
        user = self.db.get_user_by_id(user_id)
        if not user:
            raise ValueError("User account not found.")
        if not verify_password(current_password, user["password_hash"]):
            raise ValueError("Current password is incorrect.")
        if len(new_password) < 8:
            raise ValueError("New password must be at least 8 characters.")
        self.db.update_user_password(user_id, hash_password(new_password))
        keep_hash = hash_session_token(current_token) if current_token else None
        self.db.delete_user_sessions(user_id, keep_token_hash=keep_hash)
        return {"id": user["id"], "username": user["username"], "role": user["role"]}

    def admin_reset_password(self, target_user_id: str, new_password: str) -> dict[str, Any]:
        user = self.db.get_user_by_id(target_user_id)
        if not user:
            raise ValueError("User account not found.")
        if len(new_password) < 8:
            raise ValueError("New password must be at least 8 characters.")
        self.db.update_user_password(target_user_id, hash_password(new_password))
        self.db.delete_user_sessions(target_user_id)
        return {"id": user["id"], "username": user["username"], "role": user["role"]}
