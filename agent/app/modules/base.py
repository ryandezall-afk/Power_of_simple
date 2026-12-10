from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Any

from app.core.config import Settings
from app.core.models import ActionResult, CapabilityItem


class AgentModule(ABC):
    id: str
    name: str
    description: str

    def __init__(self, settings: Settings) -> None:
        self.settings = settings

    @abstractmethod
    async def capability(self) -> CapabilityItem:
        """Return whether this module is available and configured."""

    @abstractmethod
    async def perform_action(self, action: str, payload: dict[str, Any]) -> ActionResult:
        """Execute an action on this module via the unified action bus."""
