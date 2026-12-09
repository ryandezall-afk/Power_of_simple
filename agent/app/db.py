from __future__ import annotations

import json
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any


class AgentDB:
    def __init__(self, db_path: str) -> None:
        path = Path(db_path)
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            # Test writability
            with sqlite3.connect(path) as conn:
                conn.execute("SELECT 1")
            self.path = path
        except Exception:
            fallback = Path("agent.db")
            self.path = fallback

        self._lock = threading.Lock()
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path, check_same_thread=False)
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        return conn

    def _init_schema(self) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS metrics_samples (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    ts REAL NOT NULL,
                    cpu_percent REAL NOT NULL,
                    memory_percent REAL NOT NULL,
                    containers_json TEXT NOT NULL
                )
                """
            )
            conn.execute("CREATE INDEX IF NOT EXISTS idx_metrics_ts ON metrics_samples (ts)")
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS activity_events (
                    seq INTEGER PRIMARY KEY AUTOINCREMENT,
                    id TEXT NOT NULL,
                    type TEXT NOT NULL,
                    timestamp TEXT NOT NULL,
                    data_json TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id TEXT PRIMARY KEY,
                    username TEXT UNIQUE NOT NULL,
                    password_hash TEXT NOT NULL,
                    role TEXT NOT NULL DEFAULT 'user',
                    created_at REAL NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS user_sessions (
                    token_hash TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    created_at REAL NOT NULL,
                    expires_at REAL NOT NULL,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                )
                """
            )
            conn.execute("CREATE INDEX IF NOT EXISTS idx_sessions_exp ON user_sessions (expires_at)")
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS kv_store (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL,
                    updated_at REAL NOT NULL
                )
                """
            )

    def insert_metric_sample(
        self,
        ts: float,
        cpu_percent: float,
        memory_percent: float,
        containers: dict[str, Any],
        retention_seconds: int = 90000,
    ) -> None:
        cutoff = ts - retention_seconds
        payload = json.dumps(containers, separators=(",", ":"))
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO metrics_samples (ts, cpu_percent, memory_percent, containers_json) VALUES (?, ?, ?, ?)",
                (ts, cpu_percent, memory_percent, payload),
            )
            conn.execute("DELETE FROM metrics_samples WHERE ts < ?", (cutoff,))

    def load_metric_samples(self, since_ts: float) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT ts, cpu_percent, memory_percent, containers_json FROM metrics_samples WHERE ts >= ? ORDER BY ts ASC",
                (since_ts,),
            ).fetchall()
        samples: list[dict[str, Any]] = []
        for ts, cpu_pct, mem_pct, c_json in rows:
            try:
                containers = json.loads(c_json)
            except Exception:
                containers = {}
            samples.append(
                {
                    "ts": ts,
                    "cpu_percent": cpu_pct,
                    "memory_percent": mem_pct,
                    "containers": containers,
                }
            )
        return samples

    def insert_activity_event(self, event: dict[str, Any], keep_latest: int = 100) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO activity_events (id, type, timestamp, data_json) VALUES (?, ?, ?, ?)",
                (
                    event["id"],
                    event["type"],
                    event["timestamp"],
                    json.dumps(event.get("data", {}), separators=(",", ":")),
                ),
            )
            conn.execute(
                """
                DELETE FROM activity_events
                WHERE seq NOT IN (
                    SELECT seq FROM activity_events ORDER BY seq DESC LIMIT ?
                )
                """,
                (keep_latest,),
            )

    def load_activity_events(self, limit: int = 50) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT id, type, timestamp, data_json FROM activity_events ORDER BY seq DESC LIMIT ?",
                (limit,),
            ).fetchall()
        out: list[dict[str, Any]] = []
        for eid, etype, ts, d_json in rows:
            try:
                data = json.loads(d_json)
            except Exception:
                data = {}
            out.append({"id": eid, "type": etype, "timestamp": ts, "data": data})
        return out

    # ---------------- USERS & SESSIONS ----------------
    def count_users(self) -> int:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT COUNT(*) FROM users").fetchone()
            return int(row[0]) if row else 0

    def create_user(self, user_id: str, username: str, password_hash: str, role: str) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)",
                (user_id, username.lower(), password_hash, role, time.time()),
            )

    def get_user_by_username(self, username: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT id, username, password_hash, role, created_at FROM users WHERE username = ?",
                (username.lower(),),
            ).fetchone()
        if not row:
            return None
        return {
            "id": row[0],
            "username": row[1],
            "password_hash": row[2],
            "role": row[3],
            "created_at": row[4],
        }

    def list_users(self) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT id, username, role, created_at FROM users ORDER BY created_at ASC"
            ).fetchall()
        return [
            {"id": r[0], "username": r[1], "role": r[2], "created_at": r[3]}
            for r in rows
        ]

    def delete_user(self, user_id: str) -> bool:
        with self._lock, self._connect() as conn:
            conn.execute("DELETE FROM user_sessions WHERE user_id = ?", (user_id,))
            cur = conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
            return cur.rowcount > 0

    def create_session(self, token_hash: str, user_id: str, ttl_seconds: int = 7 * 86400) -> None:
        now = time.time()
        with self._lock, self._connect() as conn:
            conn.execute("DELETE FROM user_sessions WHERE expires_at < ?", (now,))
            conn.execute(
                "INSERT INTO user_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
                (token_hash, user_id, now, now + ttl_seconds),
            )

    def get_session_user(self, token_hash: str) -> dict[str, Any] | None:
        now = time.time()
        with self._lock, self._connect() as conn:
            row = conn.execute(
                """
                SELECT u.id, u.username, u.role
                FROM user_sessions s
                JOIN users u ON u.id = s.user_id
                WHERE s.token_hash = ? AND s.expires_at > ?
                """,
                (token_hash, now),
            ).fetchone()
        if not row:
            return None
        return {"id": row[0], "username": row[1], "role": row[2]}

    def get_user_by_id(self, user_id: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT id, username, password_hash, role, created_at FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
        if not row:
            return None
        return {
            "id": row[0],
            "username": row[1],
            "password_hash": row[2],
            "role": row[3],
            "created_at": row[4],
        }

    def update_user_password(self, user_id: str, password_hash: str) -> bool:
        with self._lock, self._connect() as conn:
            cur = conn.execute(
                "UPDATE users SET password_hash = ? WHERE id = ?",
                (password_hash, user_id),
            )
            return cur.rowcount > 0

    def delete_user_sessions(self, user_id: str, keep_token_hash: str | None = None) -> None:
        with self._lock, self._connect() as conn:
            if keep_token_hash:
                conn.execute(
                    "DELETE FROM user_sessions WHERE user_id = ? AND token_hash != ?",
                    (user_id, keep_token_hash),
                )
            else:
                conn.execute("DELETE FROM user_sessions WHERE user_id = ?", (user_id,))

    def delete_session(self, token_hash: str) -> None:
        with self._lock, self._connect() as conn:
            conn.execute("DELETE FROM user_sessions WHERE token_hash = ?", (token_hash,))

    def get_kv(self, key: str) -> str | None:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT value FROM kv_store WHERE key = ?", (key,)).fetchone()
        return str(row[0]) if row else None

    def set_kv(self, key: str, value: str) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO kv_store (key, value, updated_at) VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
                """,
                (key, value, time.time()),
            )

    def delete_kv(self, key: str) -> None:
        with self._lock, self._connect() as conn:
            conn.execute("DELETE FROM kv_store WHERE key = ?", (key,))
