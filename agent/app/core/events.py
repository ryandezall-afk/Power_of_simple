from __future__ import annotations

import asyncio
from collections import deque
from datetime import datetime, timezone
from typing import Any
from uuid import uuid4

from fastapi import WebSocket

from app.core.db import AgentDB


class EventBus:
    def __init__(self, db: AgentDB | None = None) -> None:
        self._connections: set[WebSocket] = set()
        self._lock = asyncio.Lock()
        self._db = db
        self._history: deque[dict[str, Any]] = deque(maxlen=50)
        if self._db:
            for evt in self._db.load_activity_events(limit=50):
                self._history.append(evt)

    def record(self, event_type: str, data: dict[str, Any]) -> dict[str, Any]:
        payload = {
            "id": str(uuid4()),
            "type": event_type,
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "data": data,
        }
        if event_type != "telemetry.tick":
            self._history.appendleft(payload)
            if self._db:
                self._db.insert_activity_event(payload)
        return payload

    def recent_events(self, limit: int = 20) -> list[dict[str, Any]]:
        return list(self._history)[:limit]

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        await self.register(ws)

    async def register(self, ws: WebSocket) -> None:
        async with self._lock:
            self._connections.add(ws)

    async def disconnect(self, ws: WebSocket) -> None:
        async with self._lock:
            self._connections.discard(ws)

    async def broadcast(self, event_type: str, data: dict[str, Any]) -> None:
        payload = self.record(event_type, data)
        async with self._lock:
            targets = list(self._connections)
        stale: list[WebSocket] = []
        for ws in targets:
            try:
                await ws.send_json(payload)
            except Exception:
                stale.append(ws)
        if stale:
            async with self._lock:
                for ws in stale:
                    self._connections.discard(ws)

    @property
    def client_count(self) -> int:
        return len(self._connections)
