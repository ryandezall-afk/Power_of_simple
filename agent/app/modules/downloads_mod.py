from __future__ import annotations

import os
import shutil
import time
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx

from app.core.config import load_custom_services
from app.core.models import ActionResult, CapabilityItem, DownloadItem
from app.modules.base import AgentModule
from app.modules.connections_mod import read_service_api_key
from app.modules.media_matcher import (
    VIDEO_AUDIO_EXTS,
    LibraryIndex,
    extract_episode_info,
    extract_year,
    normalize_media_title,
    verify_folder_placement,
)


def _parse_iso_to_epoch(raw: str | None) -> int | None:
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        return int(dt.timestamp())
    except Exception:
        return None


def _format_radarr_release_stage(movie: dict[str, Any]) -> tuple[str | None, str | None]:
    """Return (badge_label, diagnosis) when a movie is waiting on Radarr Minimum Availability."""
    if movie.get("hasFile") or movie.get("isAvailable") is not False:
        return None, None
    raw_status = str(movie.get("status") or "").strip().lower()
    raw_min = str(movie.get("minimumAvailability") or "released").strip().lower()

    stage_map = {
        "incinemas": "In Cinemas",
        "announced": "Announced",
        "tba": "TBA",
        "released": "Released",
    }
    target_map = {
        "released": ("digital release", "Released"),
        "incinemas": ("cinema release", "In Cinemas"),
        "announced": ("announcement", "Announced"),
        "predb": ("PreDB release", "PreDB"),
        "tba": ("announcement", "TBA"),
    }
    stage_label = stage_map.get(raw_status) or (raw_status.capitalize() if raw_status else "Announced")
    target_label, min_avail_label = target_map.get(raw_min, ("digital release", raw_min.capitalize() or "Released"))

    badge = f"Waiting for {target_label} / {stage_label}"
    diag = f"Waiting for {target_label} ({stage_label}) — Radarr Minimum Availability is set to {min_avail_label}."
    return badge, diag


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
        son_u, son_k = self._resolve_endpoint("sonarr")
        if son_u and son_k:
            sources.append("sonarr")
        rad_u, rad_k = self._resolve_endpoint("radarr")
        if rad_u and rad_k:
            sources.append("radarr")
        seerr_u, seerr_k = self._resolve_endpoint("seerr")
        if seerr_u and seerr_k:
            sources.append("seerr")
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

    def _allowed_roots(self) -> list[Path]:
        roots: list[Path] = []
        raw_candidates = [
            *self.settings.media_dirs,
            *([self.settings.downloads_dir] if self.settings.downloads_dir else []),
            *self.settings.storage_roots,
        ]
        fs_root = Path("/").resolve()
        for raw in raw_candidates:
            if not raw or str(raw).strip() == "/":
                continue
            try:
                p = Path(raw).resolve()
            except (OSError, RuntimeError):
                continue
            if p != fs_root and p.exists() and p not in roots:
                roots.append(p)
        return roots

    def _is_within_roots(self, target: Path) -> bool:
        try:
            resolved = target.resolve()
        except (OSError, RuntimeError):
            return False
        for root in self._allowed_roots():
            if resolved == root or root in resolved.parents:
                return True
        return False

    def _find_downloads_dir(self, requested: str | None = None) -> Path | None:
        if requested:
            p = Path(requested).resolve()
            if not self._is_within_roots(p):
                raise PermissionError(f"Path '{p}' is outside configured storage roots.")
            if not p.exists() or not p.is_dir():
                raise FileNotFoundError(f"Directory '{p}' does not exist.")
            return p
        if self.settings.downloads_dir:
            p = Path(self.settings.downloads_dir).resolve()
            if p.exists() and p.is_dir():
                return p
        candidates: list[Path] = [Path("/downloads")]
        for raw_root in self.settings.storage_roots:
            r = Path(raw_root)
            if str(r) != "/" and r.exists():
                candidates.append(r / "Downloads")
                candidates.append(r / "downloads")
        for cand in candidates:
            if cand.exists() and cand.is_dir():
                return cand.resolve()
        return None

    async def _ensure_sonarr_episodes(
        self, client: httpx.AsyncClient, lib_index: LibraryIndex, series_id: int
    ) -> None:
        if series_id in lib_index.sonarr_loaded_series:
            return
        son_url, son_key = self._resolve_endpoint("sonarr")
        if not son_url or not son_key:
            lib_index.sonarr_loaded_series.add(series_id)
            return
        try:
            resp = await client.get(
                f"{son_url}/api/v3/episode",
                headers={"X-Api-Key": son_key, "Host": "localhost"},
                params={"seriesId": series_id, "includeEpisodeFile": "true"},
            )
            if resp.status_code == 200 and isinstance(resp.json(), list):
                lib_index.ingest_sonarr_episodes(series_id, resp.json())
                return
        except Exception:
            pass
        lib_index.sonarr_loaded_series.add(series_id)

    async def _build_enriched_library_index(
        self, client: httpx.AsyncClient, downloads_dir: Path | None = None
    ) -> LibraryIndex:
        idx = LibraryIndex()
        extra_roots: list[str] = []
        sonarr_series: list[dict[str, Any]] = []
        radarr_movies: list[dict[str, Any]] = []

        son_url, son_key = self._resolve_endpoint("sonarr")
        if son_url and son_key:
            headers = {"X-Api-Key": son_key, "Host": "localhost"}
            try:
                rf = await client.get(f"{son_url}/api/v3/rootfolder", headers=headers)
                if rf.status_code == 200:
                    for item in rf.json():
                        if isinstance(item, dict) and item.get("path"):
                            extra_roots.append(str(item["path"]))
            except Exception:
                pass
            try:
                sr = await client.get(f"{son_url}/api/v3/series", headers=headers)
                if sr.status_code == 200 and isinstance(sr.json(), list):
                    sonarr_series = sr.json()
            except Exception:
                pass

        rad_url, rad_key = self._resolve_endpoint("radarr")
        if rad_url and rad_key:
            headers = {"X-Api-Key": rad_key, "Host": "localhost"}
            try:
                rf = await client.get(f"{rad_url}/api/v3/rootfolder", headers=headers)
                if rf.status_code == 200:
                    for item in rf.json():
                        if isinstance(item, dict) and item.get("path"):
                            extra_roots.append(str(item["path"]))
            except Exception:
                pass
            try:
                mr = await client.get(f"{rad_url}/api/v3/movie", headers=headers)
                if mr.status_code == 200 and isinstance(mr.json(), list):
                    radarr_movies = mr.json()
            except Exception:
                pass

        idx.scan_roots(
            media_dirs=self.settings.media_dirs,
            extra_roots=extra_roots,
            exclude_dirs=[downloads_dir] if downloads_dir else None,
        )
        if sonarr_series:
            idx.ingest_sonarr_series(sonarr_series)
        if radarr_movies:
            idx.ingest_radarr_movies(radarr_movies)
        return idx

    async def list_downloads(self) -> list[DownloadItem]:
        dl_dir = self._find_downloads_dir()
        async with httpx.AsyncClient(timeout=8.0) as client:
            lib_index = await self._build_enriched_library_index(client, dl_dir)
            return await self._collect_downloads(client, lib_index, dl_dir)

    async def _collect_downloads(
        self, client: httpx.AsyncClient, lib_index: LibraryIndex, dl_dir: Path | None = None
    ) -> list[DownloadItem]:
        items: list[DownloadItem] = []
        now_ts = int(time.time())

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
                        save_path = (t.get("save_path") or "").strip() or None
                        content_path = (t.get("content_path") or "").strip() or None

                        is_anime_hint = (category or "").lower() == "anime" or "anime" in tags.lower()
                        matched_series = lib_index.find_sonarr_series(title)
                        if not matched_series and (is_anime_hint or "[" in title):
                            aliases = await lib_index.lookup_anilist_titles(title)
                            matched_series = lib_index.find_sonarr_series(title, aliases=aliases)
                        if matched_series and matched_series.get("id") is not None:
                            await self._ensure_sonarr_episodes(client, lib_index, int(matched_series["id"]))
                        lib_match = await lib_index.match_item(
                            title,
                            local_path=content_path or save_path,
                            is_anime_hint=is_anime_hint,
                            sonarr_series_id=matched_series.get("id") if matched_series else None,
                        )
                        in_lib = lib_match is not None
                        folder_status, folder_detail = verify_folder_placement(
                            content_path,
                            save_path,
                            category,
                            "qbittorrent",
                            downloads_dir=dl_dir,
                            media_dirs=self.settings.media_dirs,
                        )

                        safe_to_delete = bool(
                            lib_match
                            and lib_match.match_kind in ("exact_hardlink", "exact_file", "radarr_library", "sonarr_library")
                            and lib_match.matched_path
                        )

                        age_sec = (now_ts - added_on) if added_on else 0
                        is_phantom = (
                            state_l in ("missingfiles", "error", "unknown")
                            or (state_l in ("stalleddl", "metadl") and dlspeed == 0 and age_sec > 1800)
                            or safe_to_delete
                        )

                        reasons: list[str] = []
                        if category:
                            reasons.append(f"Category: {category}")
                        elif tags:
                            reasons.append(f"Tags: {tags}")
                        else:
                            reasons.append("Manual qBittorrent download")

                        if folder_status == "wrong_folder":
                            reasons.append("Wrong folder")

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
                        elif safe_to_delete and lib_match:
                            reasons.append(f"Safe to Delete ({lib_match.match_kind.replace('_', ' ')})")
                            diagnosis = f"{lib_match.detail} Library file: {lib_match.matched_path}"
                            fix_action = {
                                "action": "delete",
                                "label": "Safe to Delete",
                                "source": "qbittorrent",
                                "payload": {
                                    "hashes": t.get("hash", ""),
                                    "delete_files": not lib_match.is_hardlink,
                                },
                            }
                        elif progress >= 99.9 and not in_lib:
                            reasons.append("Completed — not matched in library yet")
                            diagnosis = "Download finished, but no matching file was found in your library folders yet (waiting on Radarr/Sonarr import or manual download)."
                            if category in ("radarr", "sonarr"):
                                fix_action = {"action": "arr_rescan", "label": f"Rescan {category.capitalize()}", "source": category, "payload": {}}
                        elif in_lib and lib_match:
                            reasons.append("Matching title already in library")
                            diagnosis = f"{lib_match.detail} Existing copy: {lib_match.matched_path} — still downloading ({progress}%), verify if upgrading quality."

                        if folder_status == "wrong_folder":
                            diagnosis = f"{folder_detail}" + (f" · {diagnosis}" if diagnosis else "")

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
                                matched_library_path=lib_match.matched_path if lib_match else None,
                                match_kind=lib_match.match_kind if lib_match else None,
                                folder_status=folder_status,  # type: ignore[arg-type]
                                folder_detail=folder_detail,
                                safe_to_delete=safe_to_delete,
                                save_path=content_path or save_path,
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
                        output_path = (r.get("outputPath") or "").strip() or None

                        media_label = None
                        is_anime_series = False
                        series_obj: dict[str, Any] = {}
                        ep_obj: dict[str, Any] = {}
                        movie_obj: dict[str, Any] = {}
                        if source == "sonarr":
                            series_obj = r.get("series") or {}
                            ep_obj = r.get("episode") or {}
                            s_title = series_obj.get("title")
                            is_anime_series = str(series_obj.get("seriesType") or "").lower() == "anime"
                            if series_obj.get("id") is not None:
                                await self._ensure_sonarr_episodes(client, lib_index, int(series_obj["id"]))
                            if s_title:
                                sn = ep_obj.get("seasonNumber")
                                en = ep_obj.get("episodeNumber")
                                ep_code = f" S{int(sn):02d}E{int(en):02d}" if sn is not None and en is not None else ""
                                media_label = f"{s_title}{ep_code}"
                        else:
                            movie_obj = r.get("movie") or {}
                            m_title = movie_obj.get("title")
                            if m_title:
                                yr = movie_obj.get("year")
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

                        lib_match = await lib_index.match_item(
                            title,
                            local_path=output_path,
                            media_label=media_label,
                            is_anime_hint=is_anime_series,
                            sonarr_series_id=series_obj.get("id") if source == "sonarr" else None,
                            sonarr_episode=ep_obj if source == "sonarr" else None,
                            radarr_movie=movie_obj if source == "radarr" else None,
                        )
                        in_lib = lib_match is not None
                        folder_status, folder_detail = verify_folder_placement(
                            output_path,
                            None,
                            source,
                            source,
                            downloads_dir=dl_dir,
                            media_dirs=self.settings.media_dirs,
                        )
                        safe_to_delete = bool(
                            lib_match
                            and lib_match.match_kind in ("exact_hardlink", "exact_file", "radarr_library", "sonarr_library")
                            and lib_match.matched_path
                        )

                        reason_parts = [f"Auto-requested by {source.capitalize()}"]
                        if error_msg:
                            reason_parts.append(error_msg)
                        elif msg_parts:
                            reason_parts.append(msg_parts[0])
                        elif tracked_state:
                            reason_parts.append(tracked_state)

                        is_phantom = (
                            tracked_status in ("warning", "error")
                            or bool(error_msg)
                            or tracked_state in ("importfailed", "importblocked", "ignored")
                            or safe_to_delete
                        )
                        q_status_l = str(r.get("status", "queued")).lower()
                        arr_bucket = "downloading" if q_status_l == "downloading" and not is_phantom else "queued"
                        arr_diagnosis = error_msg or ("; ".join(msg_parts) if msg_parts else None)
                        if safe_to_delete and lib_match:
                            arr_diagnosis = f"{lib_match.detail} Library file: {lib_match.matched_path}"
                        elif not arr_diagnosis and arr_bucket == "queued":
                            arr_diagnosis = f"Queued in {source.capitalize()} ({tracked_state or q_status_l})."
                        arr_fix: dict[str, Any] | None = None
                        if safe_to_delete:
                            arr_fix = {
                                "action": "delete",
                                "label": "Safe to Delete",
                                "source": source,
                                "payload": {"id": str(r.get("id", "")), "delete_files": not (lib_match and lib_match.is_hardlink), "blocklist": False},
                            }
                        elif is_phantom:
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
                                matched_library_path=lib_match.matched_path if lib_match else None,
                                match_kind=lib_match.match_kind if lib_match else None,
                                folder_status=folder_status if output_path else None,  # type: ignore[arg-type]
                                folder_detail=folder_detail if output_path else None,
                                safe_to_delete=safe_to_delete,
                                save_path=output_path,
                            )
                        )
            except Exception:
                pass

        # 3. Seerr Requested Media (Requested bucket)
        seerr_url, seerr_key = self._resolve_endpoint("seerr")
        if seerr_url and seerr_key:
            radarr_by_tmdb: dict[int, dict[str, Any]] = {}
            radarr_url, radarr_key = self._resolve_endpoint("radarr")
            if radarr_url and radarr_key:
                try:
                    rm_r = await client.get(
                        f"{radarr_url}/api/v3/movie",
                        headers={"X-Api-Key": radarr_key, "Host": "localhost"},
                    )
                    if rm_r.status_code == 200 and isinstance(rm_r.json(), list):
                        for rm in rm_r.json():
                            if isinstance(rm, dict) and rm.get("tmdbId") is not None:
                                radarr_by_tmdb[int(rm["tmdbId"])] = rm
                except Exception:
                    pass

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
                        if media_status == 5:
                            continue  # Already in library/available
                        title = f"{mtype.capitalize()} #{tmdb_id or req.get('id')}"
                        tvdb_id = None
                        if tmdb_id:
                            try:
                                det_r = await client.get(
                                    f"{seerr_url}/api/v1/{'tv' if mtype == 'tv' else 'movie'}/{tmdb_id}",
                                    headers={"X-Api-Key": seerr_key},
                                )
                                if det_r.status_code == 200:
                                    det = det_r.json()
                                    title = det.get("title") or det.get("name") or title
                                    tvdb_id = (det.get("externalIds") or {}).get("tvdbId")
                            except Exception:
                                pass
                        lib_match = await lib_index.match_item(title, is_anime_hint=(mtype == "tv"))
                        req_by = (req.get("requestedBy") or {}).get("displayName") or "User"
                        status_label = {1: "pending", 2: "approved", 3: "declined", 4: "failed"}.get(req_status, "pending")
                        release_stage: str | None = None
                        if lib_match:
                            diag = f"Already found in library ({lib_match.matched_path}) — Seerr status may still be syncing."
                            fix = None
                        elif req_status == 1:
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
                            fix = {"action": "arr_search", "label": f"Search in {target_arr.capitalize()}", "source": target_arr, "payload": {"tmdb_id": tmdb_id, "tvdb_id": tvdb_id, "title": title}}
                            if mtype == "movie" and tmdb_id is not None:
                                rm = radarr_by_tmdb.get(int(tmdb_id))
                                if rm and not rm.get("hasFile"):
                                    stage_badge, stage_diag = _format_radarr_release_stage(rm)
                                    if stage_badge and stage_diag:
                                        release_stage = stage_badge
                                        diag = stage_diag
                                    elif rm.get("monitored") is False:
                                        diag = "Movie is unmonitored in Radarr — enable monitoring to start downloading."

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
                                release_stage=release_stage,
                                bucket="requested",
                                fix_action=fix,
                                added_at=_parse_iso_to_epoch(req.get("createdAt")),
                                in_library=lib_match is not None,
                                is_phantom=False,
                                matched_library_path=lib_match.matched_path if lib_match else None,
                                match_kind=lib_match.match_kind if lib_match else None,
                                safe_to_delete=False,
                            )
                        )
            except Exception:
                pass
        return items

    async def scan_queue_and_downloads(self, downloads_path: str | None = None) -> dict[str, Any]:
        """Smart queue & downloads scanner: checks active queue items, folder placement, and leftover files."""
        dl_dir = self._find_downloads_dir(downloads_path)
        async with httpx.AsyncClient(timeout=8.0) as client:
            lib_index = await self._build_enriched_library_index(client, dl_dir)
            queue_items = await self._collect_downloads(client, lib_index, dl_dir)

            safe_to_delete: list[dict[str, Any]] = []
            needs_attention: list[dict[str, Any]] = []
            tracked_paths: set[str] = set()
            total_reclaimable = 0
            wrong_folder_count = 0

            for it in queue_items:
                if it.save_path:
                    tracked_paths.add(it.save_path.rstrip("/\\").lower())
                if it.folder_status == "wrong_folder":
                    wrong_folder_count += 1

                entry = {
                    "id": it.id,
                    "source": it.source,
                    "title": it.media_label or it.title,
                    "raw_title": it.title,
                    "status": it.status,
                    "progress": it.progress,
                    "size_bytes": it.size_bytes,
                    "is_hardlink": it.match_kind == "exact_hardlink",
                    "matched_library_path": it.matched_library_path,
                    "match_kind": it.match_kind,
                    "folder_status": it.folder_status or "unknown",
                    "folder_detail": it.folder_detail or "No folder path reported",
                    "explanation": it.diagnosis or it.reason or "Active queue item.",
                    "path": it.save_path,
                    "safe_to_delete": it.safe_to_delete,
                    "fix_action": it.fix_action,
                }
                if it.safe_to_delete and it.matched_library_path:
                    if entry["is_hardlink"] is False:
                        total_reclaimable += it.size_bytes
                    safe_to_delete.append(entry)
                else:
                    needs_attention.append(entry)

            # Also check unattached files sitting in Downloads folder not tied to any active queue entry
            if dl_dir and dl_dir.exists():
                stack = [dl_dir]
                while stack:
                    cur = stack.pop()
                    try:
                        with os.scandir(cur) as it:
                            for entry in it:
                                try:
                                    if entry.is_symlink():
                                        continue
                                    p = Path(entry.path).resolve()
                                    if not self._is_within_roots(p):
                                        continue
                                    if entry.is_dir(follow_symlinks=False):
                                        stack.append(p)
                                    elif entry.is_file(follow_symlinks=False):
                                        p_str = str(p)
                                        p_low = p_str.lower()
                                        if any(
                                            p_low == tp or p_low.startswith(tp + "/") or p_low.startswith(tp + "\\")
                                            for tp in tracked_paths
                                        ):
                                            continue
                                        st = entry.stat(follow_symlinks=False)
                                        if st.st_size < 1024 * 1024 and not entry.name.lower().endswith((".!qb", ".part", ".tmp")):
                                            continue
                                        is_anime_hint = "anime" in p_low or "[" in entry.name
                                        matched_series = lib_index.find_sonarr_series(entry.name)
                                        if not matched_series and is_anime_hint:
                                            aliases = await lib_index.lookup_anilist_titles(entry.name)
                                            matched_series = lib_index.find_sonarr_series(entry.name, aliases=aliases)
                                        if matched_series and matched_series.get("id") is not None:
                                            await self._ensure_sonarr_episodes(client, lib_index, int(matched_series["id"]))

                                        lib_match = await lib_index.match_item(
                                            entry.name,
                                            local_path=p_str,
                                            is_anime_hint=is_anime_hint,
                                            sonarr_series_id=matched_series.get("id") if matched_series else None,
                                        )
                                        is_confirmed_safe = bool(
                                            lib_match
                                            and lib_match.match_kind in ("exact_hardlink", "exact_file", "radarr_library", "sonarr_library")
                                            and lib_match.matched_path
                                        )
                                        if is_confirmed_safe and lib_match:
                                            if not lib_match.is_hardlink:
                                                total_reclaimable += st.st_size
                                            safe_to_delete.append(
                                                {
                                                    "id": f"file:{p_str}",
                                                    "source": "disk",
                                                    "title": entry.name,
                                                    "raw_title": entry.name,
                                                    "status": "unattached",
                                                    "progress": 100.0,
                                                    "size_bytes": st.st_size,
                                                    "is_hardlink": lib_match.is_hardlink,
                                                    "matched_library_path": lib_match.matched_path,
                                                    "match_kind": lib_match.match_kind,
                                                    "folder_status": "ok",
                                                    "folder_detail": f"Leftover in {p.parent}",
                                                    "explanation": f"Confirmed in library ({lib_match.detail}). Safe to delete.",
                                                    "path": p_str,
                                                    "safe_to_delete": True,
                                                    "fix_action": None,
                                                }
                                            )
                                        elif lib_match:
                                            needs_attention.append(
                                                {
                                                    "id": f"file:{p_str}",
                                                    "source": "disk",
                                                    "title": entry.name,
                                                    "raw_title": entry.name,
                                                    "status": "in_library_review",
                                                    "progress": 100.0,
                                                    "size_bytes": st.st_size,
                                                    "is_hardlink": False,
                                                    "matched_library_path": lib_match.matched_path,
                                                    "match_kind": lib_match.match_kind,
                                                    "folder_status": "ok",
                                                    "folder_detail": f"In {p.parent}",
                                                    "explanation": f"Title/API match in library ({lib_match.detail}) — manual review required (auto-delete requires exact file/hardlink match).",
                                                    "path": p_str,
                                                    "suggested_destination": self._suggest_destination_path(p, lib_index),
                                                    "safe_to_delete": False,
                                                    "fix_action": None,
                                                }
                                            )
                                        else:
                                            lname = entry.name.lower()
                                            if lname.endswith((".!qb", ".part", ".tmp")):
                                                why = "Incomplete download file (.!qb/.part/.tmp) with no active torrent."
                                            elif p.suffix.lower() in VIDEO_AUDIO_EXTS:
                                                why = "Unmatched media file in Downloads — not found in Sonarr/Radarr or library folders."
                                            else:
                                                why = "Supporting download file — not matched in library."
                                            needs_attention.append(
                                                {
                                                    "id": f"file:{p_str}",
                                                    "source": "disk",
                                                    "title": entry.name,
                                                    "raw_title": entry.name,
                                                    "status": "unmatched",
                                                    "progress": 100.0,
                                                    "size_bytes": st.st_size,
                                                    "is_hardlink": False,
                                                    "matched_library_path": None,
                                                    "match_kind": None,
                                                    "folder_status": "ok",
                                                    "folder_detail": f"In {p.parent}",
                                                    "explanation": why,
                                                    "path": p_str,
                                                    "suggested_destination": self._suggest_destination_path(p, lib_index),
                                                    "safe_to_delete": False,
                                                    "fix_action": None,
                                                }
                                            )
                                except OSError:
                                    continue
                    except OSError:
                        continue

        safe_to_delete.sort(key=lambda x: x.get("size_bytes", 0), reverse=True)
        return {
            "downloads_path": str(dl_dir) if dl_dir else None,
            "safe_to_delete": safe_to_delete,
            "needs_attention": needs_attention[:100],
            "total_reclaimable_bytes": total_reclaimable,
            "summary": {
                "total_checked": len(safe_to_delete) + len(needs_attention),
                "safe_count": len(safe_to_delete),
                "attention_count": len(needs_attention),
                "wrong_folder_count": wrong_folder_count,
            },
        }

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

    async def _arr_targeted_search(self, source: str, url: str, headers: dict[str, str], payload: dict[str, Any]) -> tuple[bool, str] | None:
        """Search for one specific title. Returns None to fall back to a global missing search."""
        url = url.rstrip("/")
        tmdb_id, tvdb_id = payload.get("tmdb_id"), payload.get("tvdb_id")
        title = str(payload.get("title") or "item")
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                if source == "radarr" and tmdb_id:
                    r = await client.get(f"{url}/api/v3/movie", headers=headers, params={"tmdbId": tmdb_id})
                    movies = r.json() if r.status_code == 200 else []
                    if not movies:
                        return False, f"'{title}' is not in Radarr yet. Check that Seerr is connected to Radarr."
                    movie = movies[0]
                    if movie.get("monitored") is False:
                        movie["monitored"] = True
                        await client.put(f"{url}/api/v3/movie/{movie['id']}", headers=headers, json=movie)
                    cmd = {"name": "MoviesSearch", "movieIds": [movie["id"]]}
                elif source == "sonarr" and (tvdb_id or title):
                    series = []
                    if tvdb_id:
                        r = await client.get(f"{url}/api/v3/series", headers=headers, params={"tvdbId": tvdb_id})
                        series = r.json() if r.status_code == 200 else []
                    if not series:
                        return False, f"'{title}' is not in Sonarr yet. Check that Seerr is connected to Sonarr."
                    cmd = {"name": "SeriesSearch", "seriesId": series[0]["id"]}
                else:
                    return None
                resp = await client.post(f"{url}/api/v3/command", headers=headers, json=cmd)
                ok = resp.status_code in (200, 201, 202)
                return ok, (f"Started {source.capitalize()} search for '{title}'." if ok else f"Search failed ({resp.status_code}).")
        except Exception as exc:
            return False, f"{source.capitalize()} search failed: {exc}"

    def _suggest_destination_path(self, src_path: Path, lib_index: LibraryIndex) -> str | None:
        """Infer the best library destination path for a downloaded media file."""
        name = src_path.name
        season, _ep = extract_episode_info(name)
        year = extract_year(name)
        norm_title = normalize_media_title(src_path.stem)

        # 1. Try matching a Sonarr series
        series = lib_index.find_sonarr_series(src_path.stem)
        if series and series.get("path"):
            base = Path(str(series["path"]))
            if season is not None:
                return str(base / f"Season {season:02d}" / name)
            return str(base / name)

        # 2. Try matching a Radarr movie
        if season is None and lib_index.radarr_title_map:
            for m_title, movies in lib_index.radarr_title_map.items():
                if not m_title or m_title not in norm_title:
                    continue
                for m in movies:
                    if m.get("path") and (year is None or m.get("year") == year):
                        return str(Path(str(m["path"])) / name)

        # 3. Fallback to first matching allowed media root
        roots = self._allowed_roots()
        if season is not None:
            for r in roots:
                if r.name.lower() in ("tv", "tv shows", "shows", "anime"):
                    title_part = norm_title.title() or src_path.stem
                    return str(r / title_part / f"Season {season:02d}" / name)
        else:
            for r in roots:
                if r.name.lower() in ("movies", "movie"):
                    title_part = norm_title.title() or src_path.stem
                    return str(r / title_part / name)
        return None

    async def perform_action(self, action: str, payload: dict[str, Any]) -> ActionResult:
        source = str(payload.get("source") or "qbittorrent").lower()
        item_id = str(payload.get("hashes") or payload.get("id") or "")

        # 0. Move or copy a downloaded file to its suggested or user-chosen destination
        if action == "move_download":
            raw_src = str(payload.get("path") or "").strip()
            if not raw_src:
                return ActionResult(ok=False, module=self.id, action=action, message="Source path is required.")
            src = Path(raw_src)
            if not self._is_within_roots(src):
                return ActionResult(ok=False, module=self.id, action=action, message="Source path is outside allowed media roots.")
            if not src.exists():
                return ActionResult(ok=False, module=self.id, action=action, message=f"Source file not found: {src}")

            raw_dest = str(payload.get("destination") or "").strip()
            if not raw_dest:
                dl_dir = self._find_downloads_dir()
                async with httpx.AsyncClient(timeout=8.0) as client:
                    lib_index = await self._build_enriched_library_index(client, dl_dir)
                raw_dest = self._suggest_destination_path(src, lib_index) or ""
            if not raw_dest:
                return ActionResult(ok=False, module=self.id, action=action, message="Could not determine destination path; please specify one.")

            dest = Path(raw_dest)
            if not self._is_within_roots(dest):
                return ActionResult(ok=False, module=self.id, action=action, message="Destination path is outside allowed media roots.")
            if dest.exists() and not bool(payload.get("overwrite", False)):
                return ActionResult(ok=False, module=self.id, action=action, message=f"Destination already exists: {dest}")

            mode = str(payload.get("mode") or "move").lower()
            try:
                dest.parent.mkdir(parents=True, exist_ok=True)
                if mode == "copy":
                    shutil.copy2(src, dest)
                    verb = "Copied"
                else:
                    shutil.move(str(src), str(dest))
                    verb = "Moved"
                return ActionResult(
                    ok=True,
                    module=self.id,
                    action=action,
                    message=f"{verb} {src.name} to {dest}",
                    data={"destination": str(dest), "mode": mode},
                )
            except OSError as exc:
                return ActionResult(ok=False, module=self.id, action=action, message=f"Failed to {mode} file: {exc}")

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
                if action == "arr_search":
                    targeted = await self._arr_targeted_search(source, url, headers, payload)
                    if targeted is not None:
                        return ActionResult(ok=targeted[0], module=self.id, action=action, message=targeted[1])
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

        # 2. Bulk cleanup of phantom / safe-to-delete in-library downloads
        if action == "cleanup_stale":
            all_items = await self.list_downloads()
            qbit_hashes = [
                i.id
                for i in all_items
                if i.source == "qbittorrent" and (i.safe_to_delete or i.is_phantom)
            ]
            arr_items = [
                i for i in all_items if i.source in ("sonarr", "radarr") and (i.safe_to_delete or i.is_phantom)
            ]
            if not qbit_hashes and not arr_items:
                return ActionResult(
                    ok=True,
                    module=self.id,
                    action=action,
                    message="No safe-to-delete or phantom downloads to clean up.",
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
                    url, api_key = self._resolve_endpoint(item.source)
                    if not url or not api_key:
                        continue
                    resp = await client.delete(
                        f"{url.rstrip('/')}/api/v3/queue/{item.id}",
                        headers={"X-Api-Key": api_key, "Host": "localhost"},
                        params={"removeFromClient": "true", "blocklist": "false"},
                    )
                    if resp.status_code in (200, 204):
                        removed += 1
            return ActionResult(
                ok=True,
                module=self.id,
                action=action,
                message=f"Cleaned up {removed} safe-to-delete / phantom download(s).",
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

