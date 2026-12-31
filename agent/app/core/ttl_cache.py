from __future__ import annotations

import threading
import time
from typing import Any, Generic, TypeVar

T = TypeVar("T")


class TTLCache:
    """Thread-safe in-memory TTL cache supporting fresh and stale-while-revalidate reads."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._store: dict[str, tuple[float, Any]] = {}

    def get(self, key: str, ttl_seconds: float, max_stale_seconds: float | None = None) -> tuple[Any | None, bool]:
        """Return (value, is_fresh).

        - If entry is missing or older than `max_stale_seconds` (when set), returns (None, False).
        - If entry is within `ttl_seconds`, returns (value, True).
        - If entry is older than `ttl_seconds` but within `max_stale_seconds`, returns (value, False).
        """
        now = time.monotonic()
        with self._lock:
            entry = self._store.get(key)
        if entry is None:
            return None, False
        ts, value = entry
        age = now - ts
        if age <= ttl_seconds:
            return value, True
        if max_stale_seconds is not None and age > max_stale_seconds:
            return None, False
        return value, False

    def get_fresh(self, key: str, ttl_seconds: float) -> Any | None:
        value, is_fresh = self.get(key, ttl_seconds)
        return value if is_fresh else None

    def set(self, key: str, value: Any) -> None:
        with self._lock:
            self._store[key] = (time.monotonic(), value)

    def invalidate(self, key: str) -> None:
        with self._lock:
            self._store.pop(key, None)

    def invalidate_prefix(self, prefix: str) -> None:
        with self._lock:
            for k in [k for k in self._store if k.startswith(prefix)]:
                self._store.pop(k, None)

    def clear(self) -> None:
        with self._lock:
            self._store.clear()
