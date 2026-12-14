from __future__ import annotations

import json
import os
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


class ServerAlreadyClaimedError(Exception):
    """Raised when attempting to claim a server that already has an owner."""


class ServerOwnerStore:
    """
    Persistent, thread-safe local store for First-Run Server Claiming.
    Stores `owner_user_id` and optional `allowed_user_ids` in a local JSON file
    (e.g., `data/server_owner.json` or `/config/server_owner.json`).
    """

    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
        self._lock = threading.Lock()

    def _read_unlocked(self) -> dict[str, Any]:
        if not self.path.exists():
            return {
                "owner_user_id": None,
                "owner_email": None,
                "claimed_at": None,
                "allowed_user_ids": [],
            }
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            if not isinstance(raw, dict):
                raise ValueError("Invalid owner state JSON")
            owner_id = str(raw.get("owner_user_id") or "").strip() or None
            owner_email = str(raw.get("owner_email") or "").strip() or None
            claimed_at = str(raw.get("claimed_at") or "").strip() or None
            allowed = raw.get("allowed_user_ids")
            cleaned_allowed = (
                [str(u).strip() for u in allowed if str(u).strip()]
                if isinstance(allowed, list)
                else []
            )
            return {
                "owner_user_id": owner_id,
                "owner_email": owner_email,
                "claimed_at": claimed_at,
                "allowed_user_ids": cleaned_allowed,
            }
        except Exception:
            return {
                "owner_user_id": None,
                "owner_email": None,
                "claimed_at": None,
                "allowed_user_ids": [],
            }

    def _write_unlocked(self, data: dict[str, Any]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = self.path.with_suffix(self.path.suffix + ".tmp")
        tmp_path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp_path, self.path)

    def get_state(self) -> dict[str, Any]:
        with self._lock:
            return self._read_unlocked()

    def is_claimed(self, env_allowlist: list[str] | None = None) -> bool:
        if env_allowlist and any(uid.strip() for uid in env_allowlist):
            return True
        state = self.get_state()
        return bool(state.get("owner_user_id"))

    def claim(
        self,
        user_id: str,
        *,
        email: str | None = None,
        env_allowlist: list[str] | None = None,
    ) -> dict[str, Any]:
        clean_uid = user_id.strip()
        if not clean_uid:
            raise ValueError("Valid user_id is required to claim the server.")

        with self._lock:
            if env_allowlist and any(uid.strip() for uid in env_allowlist):
                raise ServerAlreadyClaimedError(
                    "Server ownership is already configured via ALLOWED_OWNER_USER_IDS."
                )
            current = self._read_unlocked()
            existing_owner = (current.get("owner_user_id") or "").strip()
            if existing_owner:
                if existing_owner.lower() == clean_uid.lower():
                    return current
                raise ServerAlreadyClaimedError("This Home Server has already been claimed.")

            next_state = {
                "owner_user_id": clean_uid,
                "owner_email": (email or "").strip() or None,
                "claimed_at": datetime.now(timezone.utc).isoformat(),
                "allowed_user_ids": [],
            }
            self._write_unlocked(next_state)
            return next_state

    def check_access(
        self,
        user_id: str,
        env_allowlist: list[str] | None = None,
    ) -> tuple[bool, bool, bool]:
        """
        Evaluate whether `user_id` is authorized.
        Returns `(claimed, allowed, is_owner)`.
        """
        clean_uid = user_id.strip().lower()
        env_ids = {uid.strip().lower() for uid in (env_allowlist or []) if uid.strip()}

        state = self.get_state()
        owner_id = (state.get("owner_user_id") or "").strip().lower()
        allowed_ids = {uid.strip().lower() for uid in state.get("allowed_user_ids", []) if uid.strip()}

        claimed = bool(owner_id or env_ids)
        if not claimed:
            return (False, False, False)

        is_owner = bool((owner_id and clean_uid == owner_id) or (clean_uid in env_ids))
        is_allowed = is_owner or (clean_uid in allowed_ids)
        return (True, is_allowed, is_owner)

    def list_allowed(self, env_allowlist: list[str] | None = None) -> dict[str, Any]:
        state = self.get_state()
        return {
            "owner_user_id": state.get("owner_user_id"),
            "owner_email": state.get("owner_email"),
            "claimed_at": state.get("claimed_at"),
            "allowed_user_ids": list(state.get("allowed_user_ids", [])),
            "env_override_user_ids": [u.strip() for u in (env_allowlist or []) if u.strip()],
        }

    def add_allowed_user(self, user_id: str) -> dict[str, Any]:
        clean_uid = user_id.strip()
        if not clean_uid:
            raise ValueError("user_id must not be empty.")
        with self._lock:
            state = self._read_unlocked()
            if state.get("owner_user_id") and state["owner_user_id"].lower() == clean_uid.lower():
                return state
            existing_lower = {u.lower() for u in state["allowed_user_ids"]}
            if clean_uid.lower() not in existing_lower:
                state["allowed_user_ids"].append(clean_uid)
                self._write_unlocked(state)
            return state

    def remove_allowed_user(self, user_id: str) -> dict[str, Any]:
        clean_uid = user_id.strip().lower()
        with self._lock:
            state = self._read_unlocked()
            next_list = [u for u in state["allowed_user_ids"] if u.lower() != clean_uid]
            if len(next_list) != len(state["allowed_user_ids"]):
                state["allowed_user_ids"] = next_list
                self._write_unlocked(state)
            return state
