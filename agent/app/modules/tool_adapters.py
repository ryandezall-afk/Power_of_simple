from __future__ import annotations

import json
import re
from typing import Any
from urllib.parse import urlparse

import httpx

from app.core.models import ActionResult
from app.modules.connections_mod import KNOWN_ENDPOINTS, login_qbittorrent, read_service_api_key


def _is_lan_or_local(url: str) -> bool:
    if not url:
        return True
    try:
        host = (urlparse(url).hostname or "").lower()
    except Exception:
        return False
    if host in ("localhost", "127.0.0.1", "::1"):
        return True
    return bool(re.match(r"^192\.168\.\d+\.\d+$", host) or re.match(r"^10\.\d+\.\d+\.\d+$", host))


def _docker_gateway_ip() -> str:
    """Resolve the Docker host gateway IP from /proc/net/route without hardcoding."""
    try:
        with open("/proc/net/route", encoding="utf-8") as fh:
            for line in fh.readlines()[1:]:
                parts = line.strip().split()
                if len(parts) >= 3 and parts[1] == "00000000":
                    gw_hex = parts[2]
                    octets = [str(int(gw_hex[i : i + 2], 16)) for i in (6, 4, 2, 0)]
                    return ".".join(octets)
    except Exception:
        pass
    return "172.17.0.1"


def _rewrite_loopback_for_docker(url: str) -> str:
    if not url:
        return url
    try:
        parsed = urlparse(url)
        host = (parsed.hostname or "").lower()
        if host in ("127.0.0.1", "localhost"):
            gw = _docker_gateway_ip()
            netloc = f"{gw}:{parsed.port}" if parsed.port else gw
            return parsed._replace(netloc=netloc).geturl()
    except Exception:
        pass
    return url


def _is_external_browser_url(url: str) -> bool:
    if not url:
        return False
    try:
        parsed = urlparse(url)
        host = (parsed.hostname or "").lower()
    except Exception:
        return False
    return ".ts.net" in host


def _base_url(svc: dict[str, Any], default: str = "") -> str:
    sid = str(svc.get("id", "")).lower()
    internal = str(svc.get("internal_url") or "").strip()
    ep = KNOWN_ENDPOINTS.get(sid)
    if internal and not _is_lan_or_local(internal) and not _is_external_browser_url(internal) and not internal.lower().startswith("https://"):
        return internal.rstrip("/")
    if ep:
        return f"{ep['scheme']}://{ep['host']}:{ep['port']}"
    if internal and not _is_lan_or_local(internal) and not _is_external_browser_url(internal):
        return internal.rstrip("/")
    ext = str(svc.get("url") or "").strip()
    if ext and not _is_lan_or_local(ext) and not _is_external_browser_url(ext):
        return ext.rstrip("/")
    if ext and _is_external_browser_url(ext) and sid:
        try:
            port = urlparse(ext).port
            if port:
                return f"http://{sid}:{port}"
        except Exception:
            pass
    chosen = (
        (internal if internal and not _is_external_browser_url(internal) else "")
        or (ext if ext and not _is_external_browser_url(ext) else "")
        or default
    ).rstrip("/")
    return _rewrite_loopback_for_docker(chosen).rstrip("/")


def _api_key(svc: dict[str, Any]) -> str:
    explicit = str(svc.get("api_key") or "").strip()
    if explicit:
        return explicit
    sid = str(svc.get("id", "")).lower()
    if sid:
        detected = read_service_api_key(sid).get("api_key")
        if detected:
            return str(detected).strip()
    return ""


def _resolve_adapter(svc: dict[str, Any]) -> str:
    explicit = str(svc.get("adapter") or "").strip().lower()
    if explicit and explicit != "auto":
        return explicit
    haystack = f"{svc.get('id', '')} {svc.get('name', '')} {svc.get('internal_url', '')} {svc.get('url', '')}".lower()
    if "gluetun:8080" in haystack:
        return "qbittorrent"
    if "overseerr" in haystack or "jellyseerr" in haystack:
        return "seerr"
    if "live-sports" in haystack or "live_sports" in haystack or "yowmamasita" in haystack:
        return "live-sports"
    for candidate in (
        "jellyfin", "sonarr", "radarr", "prowlarr", "lidarr", "readarr",
        "bazarr", "sabnzbd", "qbittorrent", "deemix", "seerr", "homeassistant",
        "kavita", "suwayomi", "audiobookshelf", "tautulli", "syncthing",
        "gluetun", "portainer", "flaresolverr",
    ):
        if candidate in haystack:
            return candidate
    return "generic"


async def get_tool_dashboard(svc: dict[str, Any]) -> dict[str, Any]:
    sid = str(svc.get("id", "")).lower()
    adapter = _resolve_adapter(svc)
    base = _base_url(svc)
    key = _api_key(svc)

    try:
        if adapter == "jellyfin":
            return await _jellyfin_dashboard(svc, base, key)
        if adapter in ("sonarr", "radarr", "prowlarr", "arr"):
            arr_kind = sid if sid in ("sonarr", "radarr", "prowlarr") else (adapter if adapter in ("sonarr", "radarr", "prowlarr") else "sonarr")
            return await _arr_dashboard(svc, arr_kind, base, key)
        if adapter == "qbittorrent":
            return await _qbit_dashboard(svc, base)
        if adapter == "deemix":
            return await _deemix_dashboard(svc, base)
        if adapter == "seerr":
            return await _seerr_dashboard(svc, base, key)
        if adapter == "homeassistant":
            return await _ha_dashboard(svc, base, key)
        if adapter == "live-sports":
            return await _live_sports_dashboard(svc, base)

        return await _generic_dashboard(svc, base)
    except Exception as exc:
        return {
            "id": svc.get("id", sid),
            "name": svc.get("name", sid),
            "adapter": adapter,
            "needs_api_key": False,
            "message": f"Unable to reach {svc.get('name', sid)} at {base or '(no URL)'}: {exc}",
            "stats": [],
            "actions": [],
            "items": [],
            "settings": [],
        }


async def run_tool_adapter_action(
    svc: dict[str, Any], action: str, payload: dict[str, Any]
) -> ActionResult | None:
    sid = str(svc.get("id", "")).lower()
    adapter = _resolve_adapter(svc)
    base = _base_url(svc)
    key = _api_key(svc)

    if adapter == "jellyfin":
        return await _jellyfin_action(svc, base, key, action, payload)
    if adapter in ("sonarr", "radarr", "prowlarr", "arr"):
        arr_kind = sid if sid in ("sonarr", "radarr", "prowlarr") else (adapter if adapter in ("sonarr", "radarr", "prowlarr") else "sonarr")
        return await _arr_action(svc, arr_kind, base, key, action, payload)
    if adapter == "qbittorrent":
        return await _qbit_action(svc, base, action, payload)
    if adapter == "deemix":
        return await _deemix_action(svc, base, action, payload)
    if adapter == "seerr":
        return await _seerr_action(svc, base, key, action, payload)
    if adapter == "homeassistant":
        return await _ha_action(svc, base, key, action, payload)
    if adapter == "live-sports":
        return await _live_sports_action(svc, base, action, payload)

    return None


# ---------------- JELLYFIN ----------------
async def _jellyfin_dashboard(svc: dict[str, Any], base: str, key: str) -> dict[str, Any]:
    if not key:
        return {
            "id": svc["id"],
            "name": svc["name"],
            "adapter": "jellyfin",
            "needs_api_key": True,
            "message": "Add your Jellyfin API Key (Jellyfin -> Dashboard -> API Keys) to view stats, control playback, and edit server settings.",
            "stats": [],
            "actions": [],
            "items": [],
            "settings": [],
        }
    headers = {"Authorization": f'MediaBrowser Token="{key}"'}
    async with httpx.AsyncClient(timeout=5.0) as client:
        sessions_r = await client.get(f"{base}/Sessions", headers=headers)
        if sessions_r.status_code in (401, 403):
            return {
                "id": svc["id"],
                "name": svc["name"],
                "adapter": "jellyfin",
                "needs_api_key": True,
                "message": f"Jellyfin rejected the API key (HTTP {sessions_r.status_code}). Generate a key in Jellyfin -> Dashboard -> API Keys.",
                "stats": [],
                "actions": [],
                "items": [],
                "settings": [],
            }
        counts_r = await client.get(f"{base}/Items/Counts", headers=headers)
        libs_r = await client.get(f"{base}/Library/VirtualFolders", headers=headers)
        cfg_r = await client.get(f"{base}/System/Configuration", headers=headers)

        sessions = sessions_r.json() if sessions_r.status_code == 200 else []
        counts = counts_r.json() if counts_r.status_code == 200 else {}
        libs = libs_r.json() if libs_r.status_code == 200 and isinstance(libs_r.json(), list) else []
        cfg = cfg_r.json() if cfg_r.status_code == 200 and isinstance(cfg_r.json(), dict) else {}

    active = [s for s in sessions if s.get("NowPlayingItem")]
    items = []
    for s in active:
        np = s.get("NowPlayingItem") or {}
        play_state = s.get("PlayState") or {}
        paused = play_state.get("IsPaused", False)
        items.append(
            {
                "id": s.get("Id", ""),
                "title": np.get("Name", "Unknown"),
                "subtitle": f"{s.get('UserName', 'User')} · {s.get('Client', '')}",
                "status": "Paused" if paused else "Playing",
                "actions": [
                    {"id": "session_pause_toggle", "label": "Resume" if paused else "Pause"},
                    {"id": "session_stop", "label": "Stop"},
                ],
            }
        )
    if not items:
        for lib in libs:
            items.append(
                {
                    "id": str(lib.get("ItemId") or lib.get("Name") or ""),
                    "title": lib.get("Name", "Library"),
                    "subtitle": ", ".join(lib.get("Locations") or []) or (lib.get("CollectionType") or "Media Library"),
                    "status": lib.get("CollectionType") or "Library",
                    "actions": [],
                }
            )

    settings_list = []
    if cfg:
        settings_list = [
            {"key": "ServerName", "label": "Server Name", "type": "text", "value": cfg.get("ServerName", "")},
            {"key": "EnableMetrics", "label": "Enable Prometheus Metrics", "type": "boolean", "value": bool(cfg.get("EnableMetrics", False))},
            {"key": "EnableSlowResponseWarning", "label": "Slow Response Warning", "type": "boolean", "value": bool(cfg.get("EnableSlowResponseWarning", True))},
            {"key": "LibraryScanFanoutConcurrency", "label": "Library Scan Concurrency", "type": "number", "value": int(cfg.get("LibraryScanFanoutConcurrency", 0))},
            {"key": "ParallelImageEncodingLimit", "label": "Parallel Image Encoding Limit", "type": "number", "value": int(cfg.get("ParallelImageEncodingLimit", 0))},
            {"key": "CacheRetentionDays", "label": "Cache Retention (Days)", "type": "number", "value": int(cfg.get("CacheRetentionDays", 30))},
        ]

    return {
        "id": svc["id"],
        "name": svc["name"],
        "adapter": "jellyfin",
        "needs_api_key": False,
        "stats": [
            {"label": "Active Streams", "value": str(len(active))},
            {"label": "Movies", "value": str(counts.get("MovieCount", 0))},
            {"label": "Series", "value": str(counts.get("SeriesCount", 0))},
            {"label": "Songs", "value": str(counts.get("SongCount", 0))},
        ],
        "actions": [{"id": "scan_library", "label": "Scan All Libraries"}],
        "items": items,
        "settings": settings_list,
    }


async def _jellyfin_action(
    svc: dict[str, Any], base: str, key: str, action: str, payload: dict[str, Any]
) -> ActionResult | None:
    if not key:
        return ActionResult(ok=False, module="custom", action=action, message="Jellyfin API key is required.")
    headers = {"Authorization": f'MediaBrowser Token="{key}"'}
    async with httpx.AsyncClient(timeout=8.0) as client:
        if action == "scan_library":
            r = await client.post(f"{base}/Library/Refresh", headers=headers)
            return ActionResult(ok=r.status_code < 400, module="custom", action=action, message="Library scan triggered." if r.status_code < 400 else f"HTTP {r.status_code}")
        if action == "session_stop":
            sid = payload.get("item_id", "")
            r = await client.post(f"{base}/Sessions/{sid}/Playing/Stop", headers=headers)
            return ActionResult(ok=r.status_code < 400, module="custom", action=action, message="Playback stopped." if r.status_code < 400 else f"HTTP {r.status_code}")
        if action == "session_pause_toggle":
            sid = payload.get("item_id", "")
            r = await client.post(f"{base}/Sessions/{sid}/Playing/PlayPause", headers=headers)
            return ActionResult(ok=r.status_code < 400, module="custom", action=action, message="Playback toggled." if r.status_code < 400 else f"HTTP {r.status_code}")
        if action == "update_settings":
            updates = payload.get("settings") or {}
            cfg_r = await client.get(f"{base}/System/Configuration", headers=headers)
            if cfg_r.status_code != 200:
                return ActionResult(ok=False, module="custom", action=action, message=f"Failed to read Jellyfin config (HTTP {cfg_r.status_code})")
            cfg = cfg_r.json()
            cfg.update(updates)
            save_r = await client.post(f"{base}/System/Configuration", headers=headers, json=cfg)
            return ActionResult(
                ok=save_r.status_code < 400,
                module="custom",
                action=action,
                message="Jellyfin settings updated." if save_r.status_code < 400 else f"Failed (HTTP {save_r.status_code})",
            )
    return None


# ---------------- SONARR / RADARR / PROWLARR ----------------
async def _arr_dashboard(svc: dict[str, Any], sid: str, base: str, key: str) -> dict[str, Any]:
    if not key:
        return {
            "id": svc["id"],
            "name": svc["name"],
            "adapter": sid,
            "needs_api_key": True,
            "message": f"Add your {svc['name']} API Key (Settings -> General -> Security) to view library stats, queue, and edit settings.",
            "stats": [],
            "actions": [],
            "items": [],
            "settings": [],
        }
    headers = {"X-Api-Key": key, "Host": "localhost"}
    ver = "v1" if sid == "prowlarr" else "v3"
    async with httpx.AsyncClient(timeout=5.0) as client:
        host_r = await client.get(f"{base}/api/{ver}/config/host", headers=headers)
        if host_r.status_code in (401, 403):
            return {
                "id": svc["id"],
                "name": svc["name"],
                "adapter": sid,
                "needs_api_key": True,
                "message": f"{svc['name']} rejected the API key (HTTP {host_r.status_code}). Check Settings -> General -> Security.",
                "stats": [],
                "actions": [],
                "items": [],
                "settings": [],
            }
        host_cfg = host_r.json() if host_r.status_code == 200 and isinstance(host_r.json(), dict) else {}

        settings_list = []
        if host_cfg:
            settings_list = [
                {"key": "instanceName", "label": "Instance Name", "type": "text", "value": host_cfg.get("instanceName", svc["name"])},
                {"key": "logLevel", "label": "Log Level", "type": "select", "value": host_cfg.get("logLevel", "info"), "options": ["info", "debug", "trace"]},
                {"key": "analyticsEnabled", "label": "Send Anonymous Usage Data", "type": "boolean", "value": bool(host_cfg.get("analyticsEnabled", False))},
                {"key": "backupInterval", "label": "Backup Interval (Days)", "type": "number", "value": int(host_cfg.get("backupInterval", 7))},
                {"key": "backupRetention", "label": "Backup Retention (Days)", "type": "number", "value": int(host_cfg.get("backupRetention", 28))},
            ]

        if sid == "prowlarr":
            idx_r = await client.get(f"{base}/api/v1/indexer", headers=headers)
            indexers = idx_r.json() if idx_r.status_code == 200 else []
            items = [
                {
                    "id": str(i.get("id", "")),
                    "title": i.get("name", "Indexer"),
                    "subtitle": i.get("protocol", ""),
                    "status": "Enabled" if i.get("enable") else "Disabled",
                    "actions": [],
                }
                for i in indexers[:30]
            ]
            return {
                "id": svc["id"],
                "name": svc["name"],
                "adapter": sid,
                "needs_api_key": False,
                "stats": [
                    {"label": "Indexers", "value": str(len(indexers))},
                    {"label": "Enabled", "value": str(sum(1 for i in indexers if i.get("enable")))},
                ],
                "actions": [{"id": "arr_rss_sync", "label": "Sync Indexers"}],
                "items": items,
                "settings": settings_list,
            }

        q_r = await client.get(f"{base}/api/{ver}/queue", headers=headers, params={"pageSize": 20})
        endpoint = "series" if sid == "sonarr" else "movie"
        lib_r = await client.get(f"{base}/api/{ver}/{endpoint}", headers=headers)
        queue = q_r.json().get("records", []) if q_r.status_code == 200 else []
        lib = lib_r.json() if lib_r.status_code == 200 and isinstance(lib_r.json(), list) else []

        if sid == "radarr":
            from app.modules.tool_suite import _ARR_MIN_AVAIL_OPTIONS, _radarr_majority_min_availability

            cur_min_avail = _radarr_majority_min_availability(lib)
            opts = list(_ARR_MIN_AVAIL_OPTIONS)
            if cur_min_avail not in opts:
                opts.append(cur_min_avail)
            settings_list.append(
                {
                    "key": "minimumAvailability",
                    "label": "Minimum Availability",
                    "type": "select",
                    "value": cur_min_avail,
                    "options": opts,
                }
            )

    items = [
        {
            "id": str(r.get("id", "")),
            "title": r.get("title", "Queued item"),
            "subtitle": f"{r.get('protocol', '')} · {r.get('trackedDownloadStatus', '')}",
            "status": r.get("status", "queued"),
            "actions": [],
        }
        for r in queue
    ]
    return {
        "id": svc["id"],
        "name": svc["name"],
        "adapter": sid,
        "needs_api_key": False,
        "stats": [
            {"label": "Series" if sid == "sonarr" else "Movies", "value": str(len(lib))},
            {"label": "Queue", "value": str(len(queue))},
        ],
        "actions": [
            {"id": "arr_rss_sync", "label": "RSS Sync"},
            {"id": "arr_missing_search", "label": "Search Missing"},
        ],
        "items": items,
        "settings": settings_list,
    }


async def _arr_action(
    svc: dict[str, Any], sid: str, base: str, key: str, action: str, payload: dict[str, Any]
) -> ActionResult | None:
    if not key:
        return ActionResult(ok=False, module="custom", action=action, message=f"{svc['name']} API key is required.")
    headers = {"X-Api-Key": key, "Host": "localhost"}
    ver = "v1" if sid == "prowlarr" else "v3"
    async with httpx.AsyncClient(timeout=8.0) as client:
        if action == "update_settings":
            updates = dict(payload.get("settings") or {})
            min_avail_msg = ""
            if sid == "radarr" and "minimumAvailability" in updates:
                from app.modules.tool_suite import apply_radarr_minimum_availability

                min_avail = str(updates.pop("minimumAvailability") or "released")
                ma_res = await apply_radarr_minimum_availability(base, key, min_avail)
                if not ma_res.get("ok"):
                    return ActionResult(ok=False, module="custom", action=action, message=str(ma_res.get("message") or "Failed to update Minimum Availability"))
                min_avail_msg = str(ma_res.get("message") or "")
            if not updates:
                return ActionResult(
                    ok=True,
                    module="custom",
                    action=action,
                    message=min_avail_msg or f"{svc['name']} settings updated.",
                )
            host_r = await client.get(f"{base}/api/{ver}/config/host", headers=headers)
            if host_r.status_code != 200:
                return ActionResult(ok=False, module="custom", action=action, message=f"Failed to read config (HTTP {host_r.status_code})")
            cfg = host_r.json()
            cfg.update(updates)
            cfg_id = cfg.get("id", 1)
            put_r = await client.put(f"{base}/api/{ver}/config/host/{cfg_id}", headers=headers, json=cfg)
            msg = f"{svc['name']} settings updated."
            if min_avail_msg:
                msg = f"{msg} {min_avail_msg}"
            return ActionResult(
                ok=put_r.status_code < 400,
                module="custom",
                action=action,
                message=msg if put_r.status_code < 400 else f"Failed (HTTP {put_r.status_code})",
            )

        cmd_name = None
        if action == "arr_rss_sync":
            cmd_name = "ApplicationIndexerSync" if sid == "prowlarr" else "RssSync"
        elif action == "arr_missing_search":
            cmd_name = "MissingEpisodeSearch" if sid == "sonarr" else "MissingMoviesSearch"
        if not cmd_name:
            return None
        r = await client.post(f"{base}/api/{ver}/command", headers=headers, json={"name": cmd_name})
        return ActionResult(
            ok=r.status_code < 400,
            module="custom",
            action=action,
            message=f"{svc['name']}: {cmd_name} started." if r.status_code < 400 else f"HTTP {r.status_code}",
        )


# ---------------- QBITTORRENT ----------------
async def _qbit_dashboard(svc: dict[str, Any], base: str) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=5.0) as client:
        await login_qbittorrent(client, base)
        r = await client.get(f"{base}/api/v2/torrents/info")
        if r.status_code in (401, 403):
            return {
                "id": svc["id"],
                "name": svc["name"],
                "adapter": "qbittorrent",
                "needs_api_key": False,
                "message": f"qBittorrent rejected unauthenticated API access (HTTP {r.status_code}). Configure POS_QBITTORRENT_USERNAME / POS_QBITTORRENT_PASSWORD or enable subnet auth bypass in qBittorrent Web UI.",
                "stats": [],
                "actions": [],
                "items": [],
                "settings": [],
            }
        p_r = await client.get(f"{base}/api/v2/app/preferences")
        torrents = r.json() if r.status_code == 200 else []
        prefs = p_r.json() if p_r.status_code == 200 and isinstance(p_r.json(), dict) else {}

    items = [
        {
            "id": t.get("hash", ""),
            "title": t.get("name", "Torrent"),
            "subtitle": f"{round(float(t.get('progress', 0)) * 100, 1)}%",
            "status": t.get("state", "unknown"),
            "actions": [
                {
                    "id": "qbit_resume" if "paused" in str(t.get("state", "")).lower() else "qbit_pause",
                    "label": "Resume" if "paused" in str(t.get("state", "")).lower() else "Pause",
                }
            ],
        }
        for t in torrents[:30]
    ]
    settings_list = []
    if prefs:
        settings_list = [
            {"key": "dl_limit_kib", "label": "Download Speed Limit (KiB/s, 0 = unlimited)", "type": "number", "value": int(prefs.get("dl_limit", 0)) // 1024},
            {"key": "up_limit_kib", "label": "Upload Speed Limit (KiB/s, 0 = unlimited)", "type": "number", "value": int(prefs.get("up_limit", 0)) // 1024},
            {"key": "max_active_downloads", "label": "Max Active Downloads", "type": "number", "value": int(prefs.get("max_active_downloads", 3))},
            {"key": "max_active_uploads", "label": "Max Active Uploads", "type": "number", "value": int(prefs.get("max_active_uploads", 3))},
            {"key": "dht", "label": "Enable DHT", "type": "boolean", "value": bool(prefs.get("dht", True))},
            {"key": "pex", "label": "Enable Peer Exchange (PeX)", "type": "boolean", "value": bool(prefs.get("pex", True))},
        ]

    return {
        "id": svc["id"],
        "name": svc["name"],
        "adapter": "qbittorrent",
        "needs_api_key": False,
        "stats": [
            {"label": "Torrents", "value": str(len(torrents))},
            {"label": "Active", "value": str(sum(1 for t in torrents if int(t.get("dlspeed", 0)) > 0))},
        ],
        "actions": [
            {"id": "qbit_pause_all", "label": "Pause All"},
            {"id": "qbit_resume_all", "label": "Resume All"},
        ],
        "items": items,
        "settings": settings_list,
    }


async def _qbit_action(
    _svc: dict[str, Any], base: str, action: str, payload: dict[str, Any]
) -> ActionResult | None:
    async with httpx.AsyncClient(timeout=6.0) as client:
        await login_qbittorrent(client, base)
        if action == "update_settings":
            updates = dict(payload.get("settings") or {})
            prefs_payload: dict[str, Any] = {}
            if "dl_limit_kib" in updates:
                prefs_payload["dl_limit"] = max(0, int(updates["dl_limit_kib"])) * 1024
            if "up_limit_kib" in updates:
                prefs_payload["up_limit"] = max(0, int(updates["up_limit_kib"])) * 1024
            for k in ("max_active_downloads", "max_active_uploads", "dht", "pex"):
                if k in updates:
                    prefs_payload[k] = updates[k]
            r = await client.post(
                f"{base}/api/v2/app/setPreferences",
                data={"json": json.dumps(prefs_payload)},
                headers={"Referer": base},
            )
            return ActionResult(
                ok=r.status_code == 200,
                module="custom",
                action=action,
                message="qBittorrent preferences saved." if r.status_code == 200 else f"HTTP {r.status_code}",
            )

        endpoint = None
        hashes = "all"
        if action == "qbit_pause_all":
            endpoint = "/api/v2/torrents/pause"
        elif action == "qbit_resume_all":
            endpoint = "/api/v2/torrents/resume"
        elif action == "qbit_pause":
            endpoint = "/api/v2/torrents/pause"
            hashes = str(payload.get("item_id") or "all")
        elif action == "qbit_resume":
            endpoint = "/api/v2/torrents/resume"
            hashes = str(payload.get("item_id") or "all")
        if not endpoint:
            return None
        r = await client.post(f"{base}{endpoint}", data={"hashes": hashes}, headers={"Referer": base})
        return ActionResult(
            ok=r.status_code == 200,
            module="custom",
            action=action,
            message="qBittorrent updated." if r.status_code == 200 else f"HTTP {r.status_code}",
        )


# ---------------- SEERR ----------------
async def _seerr_dashboard(svc: dict[str, Any], base: str, key: str) -> dict[str, Any]:
    if not key:
        return {
            "id": svc["id"],
            "name": svc["name"],
            "adapter": "seerr",
            "needs_api_key": True,
            "message": "Add your Seerr API Key (Seerr -> Settings -> General -> API Key) to view requests and edit settings.",
            "stats": [],
            "actions": [],
            "items": [],
            "settings": [],
        }
    headers = {"X-Api-Key": key}
    async with httpx.AsyncClient(timeout=5.0) as client:
        req_r = await client.get(f"{base}/api/v1/request", headers=headers, params={"take": 20, "sort": "added"})
        if req_r.status_code in (401, 403):
            return {
                "id": svc["id"],
                "name": svc["name"],
                "adapter": "seerr",
                "needs_api_key": True,
                "message": f"Seerr rejected the API key (HTTP {req_r.status_code}). Check Seerr -> Settings -> General.",
                "stats": [],
                "actions": [],
                "items": [],
                "settings": [],
            }
        set_r = await client.get(f"{base}/api/v1/settings/main", headers=headers)
        reqs = req_r.json().get("results", []) if req_r.status_code == 200 else []
        cfg = set_r.json() if set_r.status_code == 200 and isinstance(set_r.json(), dict) else {}

    items = [
        {
            "id": str(r.get("id", "")),
            "title": f"{str(r.get('type', 'media')).upper()} #{(r.get('media') or {}).get('tmdbId', r.get('id'))}",
            "subtitle": f"Requested by {(r.get('requestedBy') or {}).get('displayName', 'User')}",
            "status": "Approved" if r.get("status") == 2 else ("Pending" if r.get("status") == 1 else str(r.get("status"))),
            "actions": [{"id": "seerr_approve", "label": "Approve"}] if r.get("status") == 1 else [],
        }
        for r in reqs
    ]
    settings_list = []
    if cfg:
        settings_list = [
            {"key": "applicationTitle", "label": "Application Title", "type": "text", "value": cfg.get("applicationTitle", "Seerr")},
            {"key": "hideAvailable", "label": "Hide Available Media", "type": "boolean", "value": bool(cfg.get("hideAvailable", False))},
            {"key": "localLogin", "label": "Enable Local Login", "type": "boolean", "value": bool(cfg.get("localLogin", True))},
            {"key": "trustProxy", "label": "Trust Reverse Proxy", "type": "boolean", "value": bool(cfg.get("trustProxy", False))},
        ]

    return {
        "id": svc["id"],
        "name": svc["name"],
        "adapter": "seerr",
        "needs_api_key": False,
        "stats": [
            {"label": "Recent Requests", "value": str(len(reqs))},
            {"label": "Pending", "value": str(sum(1 for r in reqs if r.get("status") == 1))},
        ],
        "actions": [],
        "items": items,
        "settings": settings_list,
    }


async def _seerr_action(
    _svc: dict[str, Any], base: str, key: str, action: str, payload: dict[str, Any]
) -> ActionResult | None:
    if not key:
        return ActionResult(ok=False, module="custom", action=action, message="Seerr API key is required.")
    headers = {"X-Api-Key": key}
    async with httpx.AsyncClient(timeout=6.0) as client:
        if action == "seerr_approve":
            rid = payload.get("item_id", "")
            r = await client.post(f"{base}/api/v1/request/{rid}/approve", headers=headers)
            return ActionResult(ok=r.status_code < 400, module="custom", action=action, message="Request approved." if r.status_code < 400 else f"HTTP {r.status_code}")
        if action == "update_settings":
            updates = payload.get("settings") or {}
            cur_r = await client.get(f"{base}/api/v1/settings/main", headers=headers)
            if cur_r.status_code != 200:
                return ActionResult(ok=False, module="custom", action=action, message=f"HTTP {cur_r.status_code}")
            cfg = cur_r.json()
            cfg.update(updates)
            post_r = await client.post(f"{base}/api/v1/settings/main", headers=headers, json=cfg)
            return ActionResult(
                ok=post_r.status_code < 400,
                module="custom",
                action=action,
                message="Seerr settings saved." if post_r.status_code < 400 else f"HTTP {post_r.status_code}",
            )
    return None


# ---------------- DEEMIX ----------------
async def _deemix_dashboard(svc: dict[str, Any], base: str) -> dict[str, Any]:
    queue_items: list[dict[str, Any]] = []
    settings_list: list[dict[str, Any]] = []
    reachable = False
    try:
        async with httpx.AsyncClient(timeout=4.0) as client:
            r = await client.get(f"{base}/api/getQueue")
            reachable = r.status_code < 500
            if r.status_code == 200:
                data = r.json()
                raw_q = data.get("queue", {}) if isinstance(data, dict) else {}
                if isinstance(raw_q, dict):
                    for qid, qitem in list(raw_q.items())[:25]:
                        queue_items.append(
                            {
                                "id": str(qid),
                                "title": qitem.get("title", "Track"),
                                "subtitle": qitem.get("artist", ""),
                                "status": qitem.get("status", "queued"),
                                "actions": [],
                            }
                        )
            sr = await client.get(f"{base}/api/getSettings")
            if sr.status_code == 200 and isinstance(sr.json(), dict):
                s = sr.json().get("settings", sr.json())
                settings_list = [
                    {"key": "maxBitrate", "label": "Preferred Bitrate", "type": "select", "value": str(s.get("maxBitrate", "9")), "options": ["9", "3", "1"]},
                    {"key": "createArtistFolder", "label": "Create Artist Folder", "type": "boolean", "value": bool(s.get("createArtistFolder", True))},
                    {"key": "createAlbumFolder", "label": "Create Album Folder", "type": "boolean", "value": bool(s.get("createAlbumFolder", True))},
                    {"key": "saveArtwork", "label": "Save Cover Artwork", "type": "boolean", "value": bool(s.get("saveArtwork", True))},
                ]
    except Exception:
        pass
    return {
        "id": svc["id"],
        "name": svc["name"],
        "adapter": "deemix",
        "needs_api_key": False,
        "stats": [
            {"label": "Status", "value": "Online" if reachable else "Unreachable"},
            {"label": "Queue", "value": str(len(queue_items))},
        ],
        "actions": [],
        "items": queue_items,
        "settings": settings_list,
    }


async def _deemix_action(
    _svc: dict[str, Any], base: str, action: str, payload: dict[str, Any]
) -> ActionResult | None:
    if action != "update_settings":
        return None
    updates = payload.get("settings") or {}
    async with httpx.AsyncClient(timeout=6.0) as client:
        sr = await client.get(f"{base}/api/getSettings")
        if sr.status_code != 200:
            return ActionResult(ok=False, module="custom", action=action, message=f"HTTP {sr.status_code}")
        cur = sr.json().get("settings", sr.json())
        cur.update(updates)
        pr = await client.post(f"{base}/api/changeSettings", json={"settings": cur})
        return ActionResult(
            ok=pr.status_code < 400,
            module="custom",
            action=action,
            message="Deemix settings saved." if pr.status_code < 400 else f"HTTP {pr.status_code}",
        )


# ---------------- HOME ASSISTANT ----------------
async def _ha_dashboard(svc: dict[str, Any], base: str, key: str) -> dict[str, Any]:
    if not key:
        return {
            "id": svc["id"],
            "name": svc["name"],
            "adapter": "homeassistant",
            "needs_api_key": True,
            "message": "Add a Home Assistant Long-Lived Access Token as the API Key to view & toggle lights, switches, and scenes.",
            "stats": [],
            "actions": [],
            "items": [],
            "settings": [],
        }
    headers = {"Authorization": f"Bearer {key}"}
    async with httpx.AsyncClient(timeout=5.0) as client:
        r = await client.get(f"{base}/api/states", headers=headers)
        if r.status_code in (401, 403):
            return {
                "id": svc["id"],
                "name": svc["name"],
                "adapter": "homeassistant",
                "needs_api_key": True,
                "message": f"Home Assistant rejected the token (HTTP {r.status_code}). Create a Long-Lived Access Token in your HA Profile.",
                "stats": [],
                "actions": [],
                "items": [],
                "settings": [],
            }
        states = r.json() if r.status_code == 200 else []
    controllable = [
        s for s in states
        if str(s.get("entity_id", "")).startswith(("light.", "switch.", "fan.", "script.", "automation."))
    ]
    items = [
        {
            "id": s["entity_id"],
            "title": (s.get("attributes") or {}).get("friendly_name") or s["entity_id"],
            "subtitle": s["entity_id"],
            "status": str(s.get("state", "unknown")),
            "actions": [{"id": "ha_toggle", "label": "Toggle"}],
        }
        for s in controllable[:40]
    ]
    return {
        "id": svc["id"],
        "name": svc["name"],
        "adapter": "homeassistant",
        "needs_api_key": False,
        "stats": [
            {"label": "Total Entities", "value": str(len(states))},
            {"label": "Controllable", "value": str(len(controllable))},
        ],
        "actions": [],
        "items": items,
        "settings": [],
    }


async def _ha_action(
    _svc: dict[str, Any], base: str, key: str, action: str, payload: dict[str, Any]
) -> ActionResult | None:
    if action != "ha_toggle" or not key:
        return None
    entity_id = str(payload.get("item_id") or "")
    domain = entity_id.split(".")[0] if "." in entity_id else "homeassistant"
    headers = {"Authorization": f"Bearer {key}"}
    async with httpx.AsyncClient(timeout=5.0) as client:
        r = await client.post(
            f"{base}/api/services/{domain}/toggle",
            headers=headers,
            json={"entity_id": entity_id},
        )
        return ActionResult(
            ok=r.status_code < 400,
            module="custom",
            action=action,
            message=f"Toggled {entity_id}." if r.status_code < 400 else f"HTTP {r.status_code}",
        )


# ---------------- LIVE SPORTS (yowmamasita/live-sports) ----------------
def _resolve_live_sports_runtime(svc: dict[str, Any], fallback_base: str = "") -> dict[str, Any]:
    """Dynamically inspect the deployed live-sports container and Gluetun state.

    Zero hardcoded IPs, hostnames, ports, or Gluetun container names.
    """
    from app.core.config import create_docker_client, get_settings
    from app.modules.docker_mod import (
        detect_container_port,
        find_gluetun_container,
        get_compose_service_name,
        resolve_mapped_host_port,
    )

    sid = str(svc.get("id") or "").strip().lower()
    info: dict[str, Any] = {
        "container_name": sid or "live-sports",
        "container_found": False,
        "vpn_routed": False,
        "gluetun_name": None,
        "gluetun_service_name": None,
        "container_port": 8765,
        "host_port": 8765,
        "check_interval": 180,
        "env": {},
        "internal_candidates": [],
        "base_url": "",
    }

    client = create_docker_client(get_settings(), timeout=4)
    if client:
        try:
            all_c = client.containers.list(all=True)
            target = None
            for c in all_c:
                if str(c.name or "").lower() == sid:
                    target = c
                    break
            if target is None:
                for c in all_c:
                    img = str(((c.attrs or {}).get("Config") or {}).get("Image") or "").lower()
                    if "live-sports" in str(c.name or "").lower() or "live-sports" in img:
                        target = c
                        break

            gluetun = find_gluetun_container(client, all_c)
            if gluetun is not None:
                info["gluetun_name"] = gluetun.name
                info["gluetun_service_name"] = get_compose_service_name(gluetun)

            if target is not None:
                info["container_found"] = True
                info["container_name"] = target.name
                attrs = target.attrs or {}
                cfg = attrs.get("Config") or {}
                hc = attrs.get("HostConfig") or {}
                env_map: dict[str, str] = {}
                for line in (cfg.get("Env") or []):
                    if "=" in line:
                        k, v = line.split("=", 1)
                        env_map[k] = v
                info["env"] = env_map

                # Detect --check-interval from Cmd
                cmd = cfg.get("Cmd") or []
                if isinstance(cmd, list):
                    for idx, tok in enumerate(cmd):
                        t = str(tok)
                        if t == "--check-interval" and idx + 1 < len(cmd) and str(cmd[idx + 1]).isdigit():
                            info["check_interval"] = int(cmd[idx + 1])
                        elif t.startswith("--check-interval=") and t.split("=", 1)[1].isdigit():
                            info["check_interval"] = int(t.split("=", 1)[1])

                c_port = detect_container_port(target, default_port=8765) or 8765
                info["container_port"] = c_port

                nm = str(hc.get("NetworkMode") or "")
                vpn_routed = False
                if gluetun is not None:
                    gt_svc = info["gluetun_service_name"] or gluetun.name
                    vpn_routed = nm in (
                        f"container:{gluetun.id}",
                        f"container:{gluetun.short_id}",
                        f"container:{gluetun.name}",
                        f"service:{gluetun.name}",
                        f"service:{gt_svc}",
                    )
                info["vpn_routed"] = vpn_routed

                if vpn_routed and gluetun is not None:
                    hp = resolve_mapped_host_port(gluetun, c_port) or c_port
                    info["host_port"] = hp
                    info["internal_candidates"].append(f"http://{gluetun.name}:{c_port}")
                    gt_svc = info["gluetun_service_name"]
                    if gt_svc and gt_svc != gluetun.name:
                        info["internal_candidates"].append(f"http://{gt_svc}:{c_port}")
                    info["internal_candidates"].append(f"http://{_docker_gateway_ip()}:{hp}")
                else:
                    hp = resolve_mapped_host_port(target, c_port) or c_port
                    info["host_port"] = hp
                    info["internal_candidates"].append(f"http://{target.name}:{c_port}")
                    info["internal_candidates"].append(f"http://{_docker_gateway_ip()}:{hp}")

                env_base = str(env_map.get("BASE_URL") or "").strip().rstrip("/")
                if env_base:
                    info["base_url"] = env_base
        except Exception:
            pass
        finally:
            client.close()

    if fallback_base:
        fb = fallback_base.rstrip("/")
        if fb not in info["internal_candidates"]:
            info["internal_candidates"].append(fb)
    if not info["base_url"]:
        ext = str(svc.get("url") or "").strip().rstrip("/")
        if ext:
            info["base_url"] = ext
    return info


def _parse_m3u_channels(m3u_text: str) -> list[dict[str, str]]:
    """Parse /playlist.m3u into read-only channel metadata without probing any streams."""
    channels: list[dict[str, str]] = []
    lines = [ln.strip() for ln in (m3u_text or "").splitlines() if ln.strip()]
    idx = 0
    while idx < len(lines):
        line = lines[idx]
        if line.startswith("#EXTINF"):
            attrs_part, _, display_name = line.partition(",")
            name = display_name.strip() or "Unnamed Channel"
            tvg_id = ""
            group = "Uncategorized"
            tvg_logo = ""
            m_id = re.search(r'tvg-id="([^"]*)"', attrs_part)
            if m_id:
                tvg_id = m_id.group(1).strip()
            m_grp = re.search(r'group-title="([^"]*)"', attrs_part)
            if m_grp and m_grp.group(1).strip():
                group = m_grp.group(1).strip()
            m_logo = re.search(r'tvg-logo="([^"]*)"', attrs_part)
            if m_logo:
                tvg_logo = m_logo.group(1).strip()

            stream_url = ""
            j = idx + 1
            while j < len(lines) and lines[j].startswith("#"):
                j += 1
            if j < len(lines):
                stream_url = lines[j]
                idx = j
            rel_path = ""
            if stream_url:
                try:
                    parsed = urlparse(stream_url)
                    rel_path = parsed.path + (f"?{parsed.query}" if parsed.query else "")
                except Exception:
                    rel_path = ""
            ch_id = tvg_id or rel_path.rsplit("/", 1)[-1] or f"ch-{len(channels)}"
            channels.append(
                {
                    "id": ch_id,
                    "name": name,
                    "group": group,
                    "tvg_logo": tvg_logo,
                    "relative_path": rel_path,
                }
            )
        idx += 1
    return channels


def _format_duration_short(seconds: int | float | None) -> str:
    if seconds is None:
        return "—"
    secs = max(0, int(seconds))
    days, rem = divmod(secs, 86400)
    hours, rem = divmod(rem, 3600)
    mins, s = divmod(rem, 60)
    if days > 0:
        return f"{days}d {hours}h"
    if hours > 0:
        return f"{hours}h {mins}m"
    if mins > 0:
        return f"{mins}m {s}s"
    return f"{s}s"


async def _fetch_live_sports_endpoints(candidates: list[str]) -> tuple[str | None, dict[str, Any] | None, int | None, str]:
    """Only poll /healthz and /playlist.m3u — NEVER probe /stream/* or DaddyLive channels."""
    async with httpx.AsyncClient(timeout=6.0) as client:
        for cand in candidates:
            try:
                hr = await client.get(f"{cand}/healthz")
                # /healthz returns 200 when ok and 503 when degraded, both with valid JSON
                if hr.status_code in (200, 503):
                    try:
                        healthz = hr.json()
                    except Exception:
                        healthz = None
                    if isinstance(healthz, dict):
                        m3u_text = ""
                        try:
                            pr = await client.get(f"{cand}/playlist.m3u")
                            if pr.status_code == 200:
                                m3u_text = pr.text
                        except Exception:
                            m3u_text = ""
                        return cand, healthz, hr.status_code, m3u_text
            except Exception:
                continue
    return None, None, None, ""


async def _live_sports_dashboard(svc: dict[str, Any], base: str) -> dict[str, Any]:
    rt = _resolve_live_sports_runtime(svc, base)
    reachable_url, healthz, status_code, m3u_text = await _fetch_live_sports_endpoints(rt["internal_candidates"])

    base_url = rt["base_url"]
    playlist_url = f"{base_url}/playlist.m3u" if base_url else ""
    stremio_url = f"{base_url}/manifest.json" if base_url else ""

    if not healthz:
        tried = ", ".join(rt["internal_candidates"]) or "(none)"
        return {
            "id": svc["id"],
            "name": svc["name"],
            "adapter": "live-sports",
            "needs_api_key": False,
            "message": f"Unable to reach Live Sports /healthz (tried: {tried}). Ensure the container is running and its port is mapped.",
            "stats": [
                {"label": "Status", "value": "Unreachable"},
                {"label": "Routing", "value": f"VPN ({rt['gluetun_name']})" if rt["vpn_routed"] else "Direct"},
            ],
            "actions": [],
            "items": [],
            "settings": [],
            "live_sports": {
                "reachable": False,
                "base_url": base_url,
                "playlist_url": playlist_url,
                "stremio_manifest_url": stremio_url,
                "vpn_routed": rt["vpn_routed"],
                "gluetun_name": rt["gluetun_name"],
                "host_port": rt["host_port"],
                "container_port": rt["container_port"],
                "check_interval": rt["check_interval"],
                "daddylive_disabled_gracefully": not bool(str(rt["env"].get("DL_TURNSTILE_URL") or "").strip()),
                "healthz": None,
            },
        }

    channels = _parse_m3u_channels(m3u_text)
    dl = healthz.get("daddylive") if isinstance(healthz.get("daddylive"), dict) else {}
    sources = healthz.get("sources") if isinstance(healthz.get("sources"), dict) else {}
    degraded = healthz.get("degraded") if isinstance(healthz.get("degraded"), list) else []

    dl_turnstile_set = bool(str(rt["env"].get("DL_TURNSTILE_URL") or "").strip())
    dl_disabled_reason = str(dl.get("disabled") or "").strip()
    dl_disabled_gracefully = (not dl_turnstile_set) or bool(dl_disabled_reason and "DL_TURNSTILE_URL" in dl_disabled_reason)

    # Filter out daddylive from degraded if it is simply disabled due to no DL_TURNSTILE_URL
    real_degraded = [s for s in degraded if not (s == "daddylive" and dl_disabled_gracefully)]
    alive_count = int(healthz.get("alive") or 0)
    total_channels = int(healthz.get("channels") or len(channels))
    active_sources = sum(
        1
        for sname, sdata in sources.items()
        if isinstance(sdata, dict)
        and not sdata.get("dead_reason")
        and not (sname == "daddylive" and dl_disabled_gracefully)
    )

    if dl_disabled_gracefully:
        dl_label = "Disabled (optional)"
    else:
        dl_mode = str(dl.get("mode") or "off")
        dl_tickets = int(dl.get("tickets") or 0)
        dl_label = f"{dl_mode} ({dl_tickets} tickets)"

    items = [
        {
            "id": ch["id"],
            "title": ch["name"],
            "subtitle": ch["group"],
            "status": "Listed",
            "actions": [],
        }
        for ch in channels
    ]

    msg = None
    if real_degraded:
        msg = f"Degraded source(s): {', '.join(real_degraded)}"
    elif not base_url:
        msg = "BASE_URL is not set on this container. Set BASE_URL in Settings so /playlist.m3u does not leak Docker's internal IP."

    return {
        "id": svc["id"],
        "name": svc["name"],
        "adapter": "live-sports",
        "needs_api_key": False,
        **({"message": msg} if msg else {}),
        "stats": [
            {"label": "Online Channels", "value": str(alive_count)},
            {"label": "Total Listed", "value": str(len(channels) or total_channels)},
            {"label": "Active Sources", "value": f"{active_sources}/{len(sources)}"},
            {"label": "Uptime", "value": _format_duration_short(healthz.get("uptime"))},
        ],
        "actions": [
            {"id": "register_jellyfin_tuner", "label": "Register M3U in Jellyfin"},
        ],
        "items": items,
        "settings": [],
        "live_sports": {
            "reachable": True,
            "http_status": status_code,
            "internal_url": reachable_url,
            "base_url": base_url,
            "playlist_url": playlist_url,
            "stremio_manifest_url": stremio_url,
            "vpn_routed": rt["vpn_routed"],
            "gluetun_name": rt["gluetun_name"],
            "host_port": rt["host_port"],
            "container_port": rt["container_port"],
            "check_interval": rt["check_interval"],
            "daddylive_label": dl_label,
            "daddylive_disabled_gracefully": dl_disabled_gracefully,
            "real_degraded": real_degraded,
            "healthz": healthz,
        },
    }


async def _live_sports_action(
    svc: dict[str, Any], base: str, action: str, payload: dict[str, Any]
) -> ActionResult | None:
    if action != "register_jellyfin_tuner":
        return None

    from app.core.config import get_settings, load_custom_services

    rt = _resolve_live_sports_runtime(svc, base)
    playlist_url = str(payload.get("playlist_url") or "").strip()
    if not playlist_url:
        base_url = rt["base_url"]
        if not base_url:
            return ActionResult(
                ok=False,
                module="custom",
                action=action,
                message="BASE_URL is not configured on Live Sports yet. Set BASE_URL in Settings first.",
            )
        playlist_url = f"{base_url.rstrip('/')}/playlist.m3u"

    # Dynamically locate Jellyfin service & API key
    services = load_custom_services(get_settings().custom_services_path)
    jf_svc = next((s for s in services if str(s.get("id", "")).lower() == "jellyfin"), {"id": "jellyfin", "name": "Jellyfin"})
    jf_base = _base_url(jf_svc)
    jf_key = _api_key(jf_svc)
    if not jf_key:
        return ActionResult(
            ok=False,
            module="custom",
            action=action,
            message="Jellyfin API key is not configured in Power of Simple. Add your Jellyfin API key first.",
        )

    headers = {"Authorization": f'MediaBrowser Token="{jf_key}"'}
    async with httpx.AsyncClient(timeout=8.0) as client:
        # Check existing Live TV config to avoid duplicate M3U tuners
        cfg_r = await client.get(f"{jf_base}/System/Configuration/livetv", headers=headers)
        if cfg_r.status_code in (401, 403):
            return ActionResult(
                ok=False,
                module="custom",
                action=action,
                message=f"Jellyfin rejected the API key (HTTP {cfg_r.status_code}).",
            )
        if cfg_r.status_code == 200:
            existing_hosts = (cfg_r.json() or {}).get("TunerHosts") or []
            for host in existing_hosts:
                if str(host.get("Type") or "").lower() == "m3u" and str(host.get("Url") or "").strip() == playlist_url:
                    return ActionResult(
                        ok=True,
                        module="custom",
                        action=action,
                        message=f"Live Sports M3U tuner ({playlist_url}) is already registered in Jellyfin.",
                        data={"playlist_url": playlist_url, "already_registered": True},
                    )

        tuner_body = {
            "Type": "m3u",
            "Url": playlist_url,
            "FriendlyName": svc.get("name") or "Live Sports",
            "TunerCount": 0,
            "AllowHWTranscoding": True,
            "EnableStreamLooping": False,
            "ImportFavoritesOnly": False,
            "IgnoreDts": False,
        }
        post_r = await client.post(f"{jf_base}/LiveTv/TunerHosts", headers=headers, json=tuner_body)
        if post_r.status_code < 400:
            return ActionResult(
                ok=True,
                module="custom",
                action=action,
                message=f"Registered Live Sports M3U tuner in Jellyfin ({playlist_url}).",
                data={"playlist_url": playlist_url, "registered": True},
            )
        return ActionResult(
            ok=False,
            module="custom",
            action=action,
            message=f"Jellyfin failed to register tuner (HTTP {post_r.status_code}): {post_r.text[:180]}",
        )


# ---------------- GENERIC FALLBACK ----------------
async def _generic_dashboard(svc: dict[str, Any], base: str) -> dict[str, Any]:
    reachable = False
    status_code = None
    if base:
        try:
            async with httpx.AsyncClient(timeout=4.0) as client:
                r = await client.get(base)
                reachable = r.status_code < 500
                status_code = r.status_code
        except Exception:
            pass
    return {
        "id": svc["id"],
        "name": svc["name"],
        "adapter": "generic",
        "needs_api_key": False,
        "stats": [
            {"label": "Reachable", "value": "Online" if reachable else "Offline"},
            {"label": "HTTP", "value": str(status_code) if status_code else "—"},
        ],
        "actions": [
            {"id": a["id"], "label": a.get("label") or a["id"]}
            for a in (svc.get("actions") or [])
        ],
        "items": [],
        "settings": [],
    }
