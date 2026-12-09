from __future__ import annotations

from typing import Any

import httpx

from app.models import ActionResult, CapabilityItem, DownloadItem
from app.modules.base import AgentModule


class DownloadsModule(AgentModule):
    id = "downloads"
    name = "Active Downloads"
    description = "Live speeds, progress, ETA, and pause/resume for qBittorrent, Sonarr, and Radarr."

    def _is_configured(self) -> bool:
        return bool(
            self.settings.qbittorrent_url
            or (self.settings.sonarr_url and self.settings.sonarr_api_key)
            or (self.settings.radarr_url and self.settings.radarr_api_key)
        )

    async def capability(self) -> CapabilityItem:
        sources = []
        if self.settings.qbittorrent_url:
            sources.append("qbittorrent")
        if self.settings.sonarr_url and self.settings.sonarr_api_key:
            sources.append("sonarr")
        if self.settings.radarr_url and self.settings.radarr_api_key:
            sources.append("radarr")
        return CapabilityItem(
            id=self.id,
            name=self.name,
            description=self.description,
            enabled=len(sources) > 0,
            configured=len(sources) > 0,
            details={"sources": sources},
        )

    async def _qbit_client(self, client: httpx.AsyncClient) -> bool:
        if not self.settings.qbittorrent_url:
            return False
        base = self.settings.qbittorrent_url.rstrip("/")
        if self.settings.qbittorrent_username and self.settings.qbittorrent_password:
            resp = await client.post(
                f"{base}/api/v2/auth/login",
                data={
                    "username": self.settings.qbittorrent_username,
                    "password": self.settings.qbittorrent_password,
                },
            )
            return resp.status_code == 200 and resp.text.strip() == "Ok."
        return True

    async def list_downloads(self) -> list[DownloadItem]:
        items: list[DownloadItem] = []
        async with httpx.AsyncClient(timeout=5.0) as client:
            if self.settings.qbittorrent_url:
                try:
                    await self._qbit_client(client)
                    base = self.settings.qbittorrent_url.rstrip("/")
                    resp = await client.get(f"{base}/api/v2/torrents/info")
                    if resp.status_code == 200:
                        for t in resp.json():
                            eta = t.get("eta")
                            items.append(
                                DownloadItem(
                                    id=t.get("hash", ""),
                                    source="qbittorrent",
                                    title=t.get("name", "Unknown"),
                                    status=t.get("state", "unknown"),
                                    progress=round(float(t.get("progress", 0.0)) * 100.0, 1),
                                    size_bytes=int(t.get("size", 0)),
                                    downloaded_bytes=int(t.get("downloaded", 0)),
                                    download_speed_bps=int(t.get("dlspeed", 0)),
                                    upload_speed_bps=int(t.get("upspeed", 0)),
                                    eta_seconds=None if eta is None or eta >= 8640000 else int(eta),
                                )
                            )
                except Exception:
                    pass

            for source, url, api_key in [
                ("sonarr", self.settings.sonarr_url, self.settings.sonarr_api_key),
                ("radarr", self.settings.radarr_url, self.settings.radarr_api_key),
            ]:
                if not url or not api_key:
                    continue
                try:
                    base = url.rstrip("/")
                    resp = await client.get(
                        f"{base}/api/v3/queue",
                        headers={"X-Api-Key": api_key},
                        params={"pageSize": 50},
                    )
                    if resp.status_code == 200:
                        for r in resp.json().get("records", []):
                            size = int(r.get("size", 0) or 0)
                            left = int(r.get("sizeleft", 0) or 0)
                            done = max(0, size - left)
                            pct = round((done / size) * 100.0, 1) if size > 0 else 0.0
                            items.append(
                                DownloadItem(
                                    id=str(r.get("id", "")),
                                    source=source,  # type: ignore[arg-type]
                                    title=r.get("title", "Unknown"),
                                    status=r.get("status", "queued"),
                                    progress=pct,
                                    size_bytes=size,
                                    downloaded_bytes=done,
                                    download_speed_bps=0,
                                    eta_seconds=None,
                                )
                            )
                except Exception:
                    pass
        return items

    async def perform_action(self, action: str, payload: dict[str, Any]) -> ActionResult:
        if not self.settings.qbittorrent_url:
            return ActionResult(
                ok=False,
                module=self.id,
                action=action,
                message="qBittorrent is not configured.",
            )
        hashes = payload.get("hashes") or payload.get("id") or "all"
        endpoint_map = {
            "pause": "/api/v2/torrents/pause",
            "resume": "/api/v2/torrents/resume",
        }
        if action not in endpoint_map:
            return ActionResult(
                ok=False,
                module=self.id,
                action=action,
                message=f"Unsupported downloads action: {action}",
            )
        async with httpx.AsyncClient(timeout=5.0) as client:
            await self._qbit_client(client)
            base = self.settings.qbittorrent_url.rstrip("/")
            resp = await client.post(
                f"{base}{endpoint_map[action]}",
                data={"hashes": hashes},
            )
            ok = resp.status_code == 200
            return ActionResult(
                ok=ok,
                module=self.id,
                action=action,
                message=f"Torrent(s) {action}d." if ok else f"Failed to {action} torrent(s): {resp.status_code}",
            )
