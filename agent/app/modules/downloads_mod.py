from __future__ import annotations

import os
import re
import time
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx

from app.config import load_custom_services
from app.models import ActionResult, CapabilityItem, DownloadItem
from app.modules.base import AgentModule
from app.modules.connections_mod import read_service_api_key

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

    def _resolve_endpoint(self, kind: str) -> tuple[str, str]:
        if kind == "sonarr" and self.settings.sonarr_url and self.settings.sonarr_api_key:
            return self.settings.sonarr_url.rstrip("/"), self.settings.sonarr_api_key
        if kind == "radarr" and self.settings.radarr_url and self.settings.radarr_api_key:
            return self.settings.radarr_url.rstrip("/"), self.settings.radarr_api_key
        try:
            svcs = load_custom_services(self.settings.custom_services_path)
            svc = next((s for s in svcs if str(s.get("id", "")).lower() == kind), None)
            if svc:
                url = str(svc.get("internal_url") or svc.get("url") or "").strip().rstrip("/")
                key = str(svc.get("api_key") or "").strip() or str(read_service_api_key(kind).get("api_key") or "")
                return url, key
        except Exception:
            pass
        return "", ""

    def _is_configured(self) -> bool:
        son_u, son_k = self._resolve_endpoint("sonarr")
        rad_u, rad_k = self._resolve_endpoint("radarr")
        return bool(self.settings.qbittorrent_url or (son_u and son_k) or (rad_u and rad_k))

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

                            # Build human-readable "Why" explanation + actionable diagnosis
                            reasons: list[str] = []
                            if category:
                                reasons.append(f"Category: {category}")
                            elif tags:
                                reasons.append(f"Tags: {tags}")
                            else:
                                reasons.append("Manual qBittorrent download")

                            diagnosis: str | None = None
                            fix_action: dict[str, Any] | None = None
                            bucket: str = "downloading"

                            if state_l == "missingfiles":
                                bucket = "queued"
                                reasons.append("Files missing on disk (phantom)")
                                diagnosis = "Torrent files are missing on disk (likely moved or deleted outside qBittorrent)."
                                fix_action = {"action": "delete", "label": "Remove Phantom", "source": "qbittorrent", "payload": {"hashes": t.get("hash", ""), "delete_files": False}}
                            elif state_l == "error":
                                bucket = "queued"
                                reasons.append("Torrent error")
                                diagnosis = "qBittorrent reported a disk or tracker error for this torrent."
                                fix_action = {"action": "recheck", "label": "Force Recheck", "source": "qbittorrent", "payload": {"hashes": t.get("hash", "")}}
                            elif state_l in ("stalleddl", "metadl") and dlspeed == 0:
                                bucket = "queued"
                                reasons.append("Stalled — waiting for metadata/seeds")
                                diagnosis = (
                                    "0 seeds available right now — no peers have the full file."
                                    if seeds == 0
                                    else f"Connected to {seeds} seed(s) but 0 B/s — try Force Resume or check VPN/port."
                                )
                                fix_action = {"action": "force_resume", "label": "Force Resume", "source": "qbittorrent", "payload": {"hashes": t.get("hash", "")}}
                            elif state_l in ("pauseddl", "stoppeddl"):
                                bucket = "queued"
                                reasons.append("Paused")
                                diagnosis = "Download is paused in qBittorrent."
                                fix_action = {"action": "resume", "label": "Resume", "source": "qbittorrent", "payload": {"hashes": t.get("hash", "")}}
                            elif state_l in ("queueddl", "checkingdl", "checkingresumedata", "allocating"):
                                bucket = "queued"
                                reasons.append("In queue / checking")
                                diagnosis = "Waiting in qBittorrent's active download queue or verifying chunks."
                                fix_action = {"action": "force_resume", "label": "Force Start", "source": "qbittorrent", "payload": {"hashes": t.get("hash", "")}}
                            elif progress >= 99.9 and in_lib:
                                reasons.append("Completed & already copied into library")
                                diagnosis = "Already imported into your media library; still in qBittorrent for seeding."
                            elif progress >= 99.9 and not in_lib:
                                reasons.append("Completed — not matched in library yet")
                                diagnosis = "Download finished, but no matching file was found in your library folders yet (waiting on Radarr/Sonarr import or manual download)."
                                if category in ("radarr", "sonarr"):
                                    fix_action = {"action": "arr_rescan", "label": f"Rescan {category.capitalize()}", "source": category, "payload": {}}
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
                                    diagnosis=diagnosis,
                                    bucket=bucket,  # type: ignore[arg-type]
                                    fix_action=fix_action,
                                    added_at=added_on,
                                    in_library=in_lib,
                                    is_phantom=is_phantom,
                                    seeds=seeds,
                                    ratio=ratio,
                                )
                            )
                except Exception:
                    pass

            for source in ("sonarr", "radarr"):
                url, api_key = self._resolve_endpoint(source)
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
                        headers={"X-Api-Key": api_key, "Host": "localhost"},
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
                            q_status_l = str(r.get("status", "queued")).lower()
                            arr_bucket = "downloading" if q_status_l == "downloading" and not is_phantom else "queued"
                            arr_diagnosis = error_msg or ("; ".join(msg_parts) if msg_parts else None)
                            if not arr_diagnosis and arr_bucket == "queued":
                                arr_diagnosis = f"Queued in {source.capitalize()} ({tracked_state or q_status_l})."
                            arr_fix: dict[str, Any] | None = None
                            if is_phantom:
                                arr_fix = {
                                    "action": "delete",
                                    "label": "Remove & Blocklist",
                                    "source": source,
                                    "payload": {"id": str(r.get("id", "")), "delete_files": True, "blocklist": True},
                                }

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
                                    diagnosis=arr_diagnosis,
                                    bucket=arr_bucket,  # type: ignore[arg-type]
                                    fix_action=arr_fix,
                                    added_at=added_ts,
                                    in_library=in_lib,
                                    is_phantom=is_phantom,
                                )
                            )
                except Exception:
                    pass

            # 3. Seerr Requested Media (Requested bucket)
            seerr_url, seerr_key = self._resolve_endpoint("seerr")
            if seerr_url and seerr_key:
                try:
                    req_r = await client.get(
                        f"{seerr_url}/api/v1/request",
                        headers={"X-Api-Key": seerr_key},
                        params={"take": 25, "sort": "added"},
                    )
                    if req_r.status_code == 200:
                        for req in req_r.json().get("results", []):
                            media = req.get("media") or {}
                            mtype = str(req.get("type") or media.get("mediaType") or "movie").lower()
                            tmdb_id = media.get("tmdbId")
                            req_status = int(req.get("status") or 1)
                            media_status = int(media.get("status") or 1)
                            # Seerr request status: 1=Pending, 2=Approved, 3=Declined, 4=Failed
                            # Media status: 1=Unknown, 2=Pending, 3=Processing, 4=Partial, 5=Available
                            if media_status == 5:
                                continue  # Already in library/available
                            title = f"{mtype.capitalize()} #{tmdb_id or req.get('id')}"
                            if tmdb_id:
                                try:
                                    det_r = await client.get(
                                        f"{seerr_url}/api/v1/{'tv' if mtype == 'tv' else 'movie'}/{tmdb_id}",
                                        headers={"X-Api-Key": seerr_key},
                                    )
                                    if det_r.status_code == 200:
                                        det = det_r.json()
                                        title = det.get("title") or det.get("name") or title
                                except Exception:
                                    pass
                            req_by = (req.get("requestedBy") or {}).get("displayName") or "User"
                            status_label = {1: "pending", 2: "approved", 3: "declined", 4: "failed"}.get(req_status, "pending")
                            if req_status == 1:
                                diag = "Waiting for admin approval in Seerr before Radarr/Sonarr searches for it."
                                fix = {"action": "seerr_approve", "label": "Approve Request", "source": "seerr", "payload": {"id": str(req.get("id", ""))}}
                            elif req_status == 3:
                                diag = "Request was declined in Seerr."
                                fix = None
                            elif req_status == 4:
                                diag = "Request failed to send to Radarr/Sonarr — check Connections & API."
                                fix = None
                            else:
                                target_arr = "sonarr" if mtype == "tv" else "radarr"
                                diag = f"Approved in Seerr — waiting for {target_arr.capitalize()} to grab a release."
                                fix = {"action": "arr_search", "label": f"Search in {target_arr.capitalize()}", "source": target_arr, "payload": {}}

                            items.append(
                                DownloadItem(
                                    id=str(req.get("id", "")),
                                    source="seerr",
                                    title=title,
                                    status=status_label,
                                    progress=0.0,
                                    size_bytes=0,
                                    downloaded_bytes=0,
                                    download_speed_bps=0,
                                    category=mtype,
                                    media_label=f"Requested by {req_by}",
                                    reason=f"Seerr {status_label} · {mtype.upper()}",
                                    diagnosis=diag,
                                    bucket="requested",
                                    fix_action=fix,
                                    added_at=_parse_iso_to_epoch(req.get("createdAt")),
                                    in_library=False,
                                    is_phantom=False,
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

        # 1. Seerr request approval
        if source == "seerr" and action == "seerr_approve":
            seerr_url, seerr_key = self._resolve_endpoint("seerr")
            if not seerr_url or not seerr_key or not item_id:
                return ActionResult(ok=False, module=self.id, action=action, message="Seerr is not configured.")
            async with httpx.AsyncClient(timeout=8.0) as client:
                resp = await client.post(
                    f"{seerr_url}/api/v1/request/{item_id}/approve",
                    headers={"X-Api-Key": seerr_key},
                )
                ok = resp.status_code == 200
                return ActionResult(
                    ok=ok,
                    module=self.id,
                    action=action,
                    message="Request approved in Seerr." if ok else f"Seerr approve failed ({resp.status_code}).",
                )

        # 1b. Sonarr / Radarr queue removal, rescan, or missing search
        if source in ("sonarr", "radarr"):
            url, api_key = self._resolve_endpoint(source)
            if not url or not api_key:
                return ActionResult(ok=False, module=self.id, action=action, message=f"{source.capitalize()} is not configured.")
            headers = {"X-Api-Key": api_key, "Host": "localhost"}
            if action in ("arr_rescan", "arr_search"):
                cmd = "DownloadedMoviesScan" if (source == "radarr" and action == "arr_rescan") else "DownloadedEpisodesScan" if action == "arr_rescan" else ("MoviesSearch" if source == "radarr" else "MissingEpisodeSearch")
                if action == "arr_search" and source == "radarr":
                    cmd = "MissingMoviesSearch"
                async with httpx.AsyncClient(timeout=8.0) as client:
                    resp = await client.post(f"{url}/api/v3/command", headers=headers, json={"name": cmd})
                    ok = resp.status_code in (200, 201, 202)
                    return ActionResult(ok=ok, module=self.id, action=action, message=f"Triggered {cmd} in {source.capitalize()}." if ok else f"Failed ({resp.status_code}).")
            if action in ("delete", "remove") and item_id:
                remove_from_client = "true" if payload.get("delete_files", True) else "false"
                blocklist = "true" if payload.get("blocklist", False) else "false"
                async with httpx.AsyncClient(timeout=8.0) as client:
                    resp = await client.delete(
                        f"{url}/api/v3/queue/{item_id}",
                        headers=headers,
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
            if action == "force_resume":
                await self._post_qbit(client, ["/api/v2/torrents/start", "/api/v2/torrents/resume"], {"hashes": hashes})
                ok, code = await self._post_qbit(
                    client,
                    ["/api/v2/torrents/setForceStart"],
                    {"hashes": hashes, "value": "true"},
                )
                return ActionResult(
                    ok=ok,
                    module=self.id,
                    action=action,
                    message="Force-started torrent." if ok else f"Failed to force start: {code}",
                )
            if action == "recheck":
                ok, code = await self._post_qbit(
                    client,
                    ["/api/v2/torrents/recheck"],
                    {"hashes": hashes},
                )
                return ActionResult(
                    ok=ok,
                    module=self.id,
                    action=action,
                    message="Started torrent recheck." if ok else f"Failed to recheck: {code}",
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
