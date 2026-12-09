from __future__ import annotations

import os
import re
import time
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx

from app.models import ActionResult, CapabilityItem, DownloadItem
from app.modules.base import AgentModule

_LIBRARY_DIRS = (
    "/mnt/media/Media/Movies",
    "/mnt/media/Media/TV",
    "/mnt/media/Media/Anime",
    "/mnt/media/Media/Music",
)

_NORM_RE = re.compile(r"[^a-z0-9]+")


def _normalize_name(text: str) -> str:
    return _NORM_RE.sub(" ", text.lower()).strip()


def _parse_iso_to_epoch(raw: str | None) -> int | None:
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        return int(dt.timestamp())
    except Exception:
        return None


def _build_library_index() -> set[str]:
    """Build a lightweight normalized set of top-level & second-level library folder/file names."""
    names: set[str] = set()
    for root in _LIBRARY_DIRS:
        p = Path(root)
        if not p.exists():
            continue
        try:
            for entry in os.scandir(p):
                norm = _normalize_name(Path(entry.name).stem)
                if len(norm) >= 4:
                    names.add(norm)
                if entry.is_dir(follow_symlinks=False):
                    try:
                        for sub in os.scandir(entry.path):
                            sn = _normalize_name(Path(sub.name).stem)
                            if len(sn) >= 4:
                                names.add(sn)
                    except OSError:
                        pass
        except OSError:
            pass
    return names


def _matches_library(title: str, library_index: set[str]) -> bool:
    if not library_index:
        return False
    norm = _normalize_name(title)
    if not norm:
        return False
    if norm in library_index:
        return True
    # Match release titles like "Dune.Part.Two.2024.2160p..." against "dune part two 2024" or "dune part two"
    tokens = norm.split()
    if len(tokens) >= 2:
        for cut in range(min(len(tokens), 6), 1, -1):
            prefix = " ".join(tokens[:cut])
            if len(prefix) >= 6 and prefix in library_index:
                return True
    return False


class DownloadsModule(AgentModule):
    id = "downloads"
    name = "Active Downloads"
    description = "Live speeds, progress, ETA, request details, and cleanup for qBittorrent, Sonarr, and Radarr."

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
        library_index = _build_library_index()
        now_ts = int(time.time())

        async with httpx.AsyncClient(timeout=6.0) as client:
            if self.settings.qbittorrent_url:
                try:
                    await self._qbit_client(client)
                    base = self.settings.qbittorrent_url.rstrip("/")
                    resp = await client.get(f"{base}/api/v2/torrents/info")
                    if resp.status_code == 200:
                        for t in resp.json():
                            eta = t.get("eta")
                            title = t.get("name", "Unknown")
                            state = str(t.get("state", "unknown"))
                            state_l = state.lower()
                            progress = round(float(t.get("progress", 0.0)) * 100.0, 1)
                            dlspeed = int(t.get("dlspeed", 0) or 0)
                            added_on = int(t.get("added_on", 0) or 0) or None
                            category = (t.get("category") or "").strip() or None
                            tags = (t.get("tags") or "").strip()
                            seeds = int(t.get("num_seeds", 0) or 0)
                            ratio = round(float(t.get("ratio", 0.0) or 0.0), 2)

                            in_lib = _matches_library(title, library_index)
                            age_sec = (now_ts - added_on) if added_on else 0
                            is_phantom = (
                                state_l in ("missingfiles", "error", "unknown")
                                or (state_l in ("stalleddl", "metadl") and dlspeed == 0 and age_sec > 1800)
                                or (progress >= 99.9 and in_lib)
                            )

                            # Build human-readable "Why" explanation
                            reasons: list[str] = []
                            if category:
                                reasons.append(f"Category: {category}")
                            elif tags:
                                reasons.append(f"Tags: {tags}")
                            else:
                                reasons.append("Manual qBittorrent download")

                            if state_l == "missingfiles":
                                reasons.append("Files missing on disk (phantom)")
                            elif state_l == "error":
                                reasons.append("Torrent error")
                            elif state_l in ("stalleddl", "metadl") and dlspeed == 0:
                                reasons.append("Stalled — waiting for metadata/seeds")
                            elif progress >= 99.9 and in_lib:
                                reasons.append("Completed & already copied into library")
                            elif in_lib:
                                reasons.append("Matching title already in library")

                            items.append(
                                DownloadItem(
                                    id=t.get("hash", ""),
                                    source="qbittorrent",
                                    title=title,
                                    status=state,
                                    progress=progress,
                                    size_bytes=int(t.get("size", 0) or 0),
                                    downloaded_bytes=int(t.get("downloaded", 0) or 0),
                                    download_speed_bps=dlspeed,
                                    upload_speed_bps=int(t.get("upspeed", 0) or 0),
                                    eta_seconds=None if eta is None or eta >= 8640000 else int(eta),
                                    category=category,
                                    media_label=None,
                                    reason=" · ".join(reasons),
                                    added_at=added_on,
                                    in_library=in_lib,
                                    is_phantom=is_phantom,
                                    seeds=seeds,
                                    ratio=ratio,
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
                    params: dict[str, Any] = {"pageSize": 50}
                    if source == "sonarr":
                        params["includeSeries"] = "true"
                        params["includeEpisode"] = "true"
                    else:
                        params["includeMovie"] = "true"

                    resp = await client.get(
                        f"{base}/api/v3/queue",
                        headers={"X-Api-Key": api_key},
                        params=params,
                    )
                    if resp.status_code == 200:
                        for r in resp.json().get("records", []):
                            size = int(r.get("size", 0) or 0)
                            left = int(r.get("sizeleft", 0) or 0)
                            done = max(0, size - left)
                            pct = round((done / size) * 100.0, 1) if size > 0 else 0.0
                            title = r.get("title", "Unknown")
                            added_ts = _parse_iso_to_epoch(r.get("added"))

                            media_label = None
                            if source == "sonarr":
                                series = r.get("series") or {}
                                ep = r.get("episode") or {}
                                s_title = series.get("title")
                                if s_title:
                                    sn = ep.get("seasonNumber")
                                    en = ep.get("episodeNumber")
                                    ep_code = f" S{int(sn):02d}E{int(en):02d}" if sn is not None and en is not None else ""
                                    media_label = f"{s_title}{ep_code}"
                            else:
                                movie = r.get("movie") or {}
                                m_title = movie.get("title")
                                if m_title:
                                    yr = movie.get("year")
                                    media_label = f"{m_title} ({yr})" if yr else m_title

                            tracked_status = str(r.get("trackedDownloadStatus") or "").lower()
                            tracked_state = str(r.get("trackedDownloadState") or "").lower()
                            error_msg = (r.get("errorMessage") or "").strip()
                            msg_parts: list[str] = []
                            for sm in r.get("statusMessages") or []:
                                if isinstance(sm, dict):
                                    t_msg = sm.get("title")
                                    if t_msg:
                                        msg_parts.append(str(t_msg))
                                    for m in sm.get("messages") or []:
                                        if m:
                                            msg_parts.append(str(m))

                            reason_parts = [f"Auto-requested by {source.capitalize()}"]
                            if error_msg:
                                reason_parts.append(error_msg)
                            elif msg_parts:
                                reason_parts.append(msg_parts[0])
                            elif tracked_state:
                                reason_parts.append(tracked_state)

                            in_lib = _matches_library(media_label or title, library_index)
                            is_phantom = (
                                tracked_status in ("warning", "error")
                                or bool(error_msg)
                                or tracked_state in ("importfailed", "importblocked", "ignored")
                            )

                            items.append(
                                DownloadItem(
                                    id=str(r.get("id", "")),
                                    source=source,  # type: ignore[arg-type]
                                    title=title,
                                    status=r.get("status", "queued"),
                                    progress=pct,
                                    size_bytes=size,
                                    downloaded_bytes=done,
                                    download_speed_bps=0,
                                    eta_seconds=None,
                                    category=source,
                                    media_label=media_label,
                                    reason=" · ".join(reason_parts),
                                    added_at=added_ts,
                                    in_library=in_lib,
                                    is_phantom=is_phantom,
                                )
                            )
                except Exception:
                    pass
        return items

    async def _post_qbit(
        self, client: httpx.AsyncClient, paths: list[str], data: dict[str, Any]
    ) -> tuple[bool, int]:
        base = self.settings.qbittorrent_url.rstrip("/")
        last_code = 500
        for p in paths:
            resp = await client.post(f"{base}{p}", data=data)
            last_code = resp.status_code
            if resp.status_code == 200:
                return True, 200
            if resp.status_code != 404:
                return False, resp.status_code
        return False, last_code

    async def perform_action(self, action: str, payload: dict[str, Any]) -> ActionResult:
        source = str(payload.get("source") or "qbittorrent").lower()
        item_id = str(payload.get("hashes") or payload.get("id") or "")

        # 1. Sonarr / Radarr queue removal
        if source in ("sonarr", "radarr") and action in ("delete", "remove"):
            url = self.settings.sonarr_url if source == "sonarr" else self.settings.radarr_url
            api_key = self.settings.sonarr_api_key if source == "sonarr" else self.settings.radarr_api_key
            if not url or not api_key or not item_id:
                return ActionResult(
                    ok=False,
                    module=self.id,
                    action=action,
                    message=f"{source.capitalize()} is not configured or missing queue item id.",
                )
            remove_from_client = "true" if payload.get("delete_files", True) else "false"
            blocklist = "true" if payload.get("blocklist", False) else "false"
            async with httpx.AsyncClient(timeout=8.0) as client:
                resp = await client.delete(
                    f"{url.rstrip('/')}/api/v3/queue/{item_id}",
                    headers={"X-Api-Key": api_key},
                    params={"removeFromClient": remove_from_client, "blocklist": blocklist},
                )
                ok = resp.status_code in (200, 204)
                return ActionResult(
                    ok=ok,
                    module=self.id,
                    action=action,
                    message=f"Removed item from {source.capitalize()} queue." if ok else f"Failed ({resp.status_code}).",
                )

        # 2. Bulk cleanup of phantom / already-in-library downloads
        if action == "cleanup_stale":
            all_items = await self.list_downloads()
            qbit_hashes = [
                i.id
                for i in all_items
                if i.source == "qbittorrent" and (i.is_phantom or (i.in_library and i.progress >= 99.9))
            ]
            arr_items = [
                i for i in all_items if i.source in ("sonarr", "radarr") and i.is_phantom
            ]
            if not qbit_hashes and not arr_items:
                return ActionResult(
                    ok=True,
                    module=self.id,
                    action=action,
                    message="No phantom or completed in-library downloads to clean up.",
                )
            delete_files = bool(payload.get("delete_files", False))
            removed = 0
            async with httpx.AsyncClient(timeout=8.0) as client:
                if qbit_hashes and self.settings.qbittorrent_url:
                    await self._qbit_client(client)
                    ok, _ = await self._post_qbit(
                        client,
                        ["/api/v2/torrents/delete"],
                        {
                            "hashes": "|".join(qbit_hashes),
                            "deleteFiles": "true" if delete_files else "false",
                        },
                    )
                    if ok:
                        removed += len(qbit_hashes)
                for item in arr_items:
                    url = self.settings.sonarr_url if item.source == "sonarr" else self.settings.radarr_url
                    api_key = self.settings.sonarr_api_key if item.source == "sonarr" else self.settings.radarr_api_key
                    if not url or not api_key:
                        continue
                    resp = await client.delete(
                        f"{url.rstrip('/')}/api/v3/queue/{item.id}",
                        headers={"X-Api-Key": api_key},
                        params={"removeFromClient": "true", "blocklist": "false"},
                    )
                    if resp.status_code in (200, 204):
                        removed += 1
            return ActionResult(
                ok=True,
                module=self.id,
                action=action,
                message=f"Cleaned up {removed} phantom / in-library download(s).",
            )

        # 3. qBittorrent individual actions
        if not self.settings.qbittorrent_url:
            return ActionResult(
                ok=False,
                module=self.id,
                action=action,
                message="qBittorrent is not configured.",
            )
        hashes = item_id or "all"
        async with httpx.AsyncClient(timeout=8.0) as client:
            await self._qbit_client(client)
            if action in ("pause", "stop"):
                ok, code = await self._post_qbit(
                    client,
                    ["/api/v2/torrents/stop", "/api/v2/torrents/pause"],
                    {"hashes": hashes},
                )
                return ActionResult(
                    ok=ok,
                    module=self.id,
                    action=action,
                    message="Torrent paused/stopped." if ok else f"Failed to pause torrent: {code}",
                )
            if action in ("resume", "start"):
                ok, code = await self._post_qbit(
                    client,
                    ["/api/v2/torrents/start", "/api/v2/torrents/resume"],
                    {"hashes": hashes},
                )
                return ActionResult(
                    ok=ok,
                    module=self.id,
                    action=action,
                    message="Torrent resumed." if ok else f"Failed to resume torrent: {code}",
                )
            if action in ("delete", "remove"):
                delete_files = bool(payload.get("delete_files", False))
                ok, code = await self._post_qbit(
                    client,
                    ["/api/v2/torrents/delete"],
                    {"hashes": hashes, "deleteFiles": "true" if delete_files else "false"},
                )
                return ActionResult(
                    ok=ok,
                    module=self.id,
                    action=action,
                    message=(
                        "Torrent & downloaded files deleted."
                        if delete_files
                        else "Torrent removed from list."
                    )
                    if ok
                    else f"Failed to remove torrent: {code}",
                )

            return ActionResult(
                ok=False,
                module=self.id,
                action=action,
                message=f"Unsupported downloads action: {action}",
            )
