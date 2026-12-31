from __future__ import annotations

import asyncio
import hashlib
from typing import Any
from urllib.parse import quote

import httpx

from app.core.config import get_settings
from app.modules.connections_mod import login_qbittorrent
from app.modules.tool_adapters import _api_key, _base_url, _resolve_adapter


# ---------------- FIELD EXTRACTION HELPERS ----------------

_SECRET_KEYS = {"apikey", "api_key", "password", "pass", "token", "secret", "arl", "signingkey"}


def _infer_field_type(key: str, val: Any) -> str:
    if isinstance(val, bool):
        return "boolean"
    if isinstance(val, (int, float)):
        return "number"
    kl = key.lower()
    if any(s in kl for s in _SECRET_KEYS):
        return "password"
    return "text"


def _human_label(key: str) -> str:
    # Convert camelCase or snake_case to Title Case
    out: list[str] = []
    for i, ch in enumerate(key.replace("_", " ")):
        if i > 0 and ch.isupper() and key[i - 1].islower():
            out.append(" ")
        out.append(ch)
    return "".join(out).strip().title()


def _dict_to_fields(
    data: dict[str, Any],
    *,
    specs: list[tuple[str, str, str, list[str] | None]] | None = None,
    exclude: set[str] | None = None,
    include_extra: bool = True,
) -> list[dict[str, Any]]:
    """Convert a flat/partially-nested dict into UI form fields.

    If `specs` is given, those fields come first in order: (key, label, type, options).
    When `include_extra` is True, any remaining scalar keys in `data` (not in `exclude`)
    are appended automatically so every setting exposed by the container is editable.
    """
    skip = exclude or set()
    fields: list[dict[str, Any]] = []
    seen: set[str] = set()

    if specs:
        for key, label, ftype, options in specs:
            if key in skip or key not in data:
                continue
            seen.add(key)
            val = data[key]
            fields.append(
                {
                    "key": key,
                    "label": label,
                    "type": ftype,
                    "value": val if val is not None else "",
                    **({"options": options} if options else {}),
                }
            )

    if include_extra:
        for key, val in data.items():
            if key in seen or key in skip:
                continue
            if isinstance(val, (dict, list)):
                continue
            fields.append(
                {
                    "key": key,
                    "label": _human_label(key),
                    "type": _infer_field_type(key, val),
                    "value": val if val is not None else "",
                }
            )
    return fields


def _arr_item_fields(item: dict[str, Any]) -> list[dict[str, Any]]:
    """Extract editable fields from an Arr collection item (including nested `fields` array)."""
    fields: list[dict[str, Any]] = []
    skip = {"id", "fields", "presets", "specifications", "formatItems", "items", "tags", "message", "implementation", "implementationName", "configContract", "infoLink"}
    for key, val in item.items():
        if key in skip or isinstance(val, (dict, list)):
            continue
        if key == "minimumAvailability":
            fields.append(
                {
                    "key": key,
                    "label": "Minimum Availability",
                    "type": "select",
                    "value": val if val is not None else "released",
                    "options": ["announced", "inCinemas", "released", "preDB"],
                }
            )
            continue
        fields.append(
            {
                "key": key,
                "label": _human_label(key),
                "type": _infer_field_type(key, val),
                "value": val if val is not None else "",
            }
        )

    for sub in item.get("fields") or []:
        if not isinstance(sub, dict) or "name" not in sub:
            continue
        name = str(sub["name"])
        val = sub.get("value")
        if isinstance(val, (dict, list)):
            continue
        raw_type = str(sub.get("type") or "").lower()
        select_opts = sub.get("selectOptions")
        options: list[str] | None = None
        if isinstance(select_opts, list) and select_opts:
            options = [str(o.get("value", o.get("name", ""))) for o in select_opts if isinstance(o, dict)]
            ftype = "select"
        elif raw_type in ("checkbox", "bool", "boolean") or isinstance(val, bool):
            ftype = "boolean"
        elif raw_type in ("number", "int") or isinstance(val, (int, float)):
            ftype = "number"
        elif raw_type == "password" or any(s in name.lower() for s in _SECRET_KEYS):
            ftype = "password"
        else:
            ftype = "text"

        fields.append(
            {
                "key": f"__field__.{name}",
                "label": str(sub.get("label") or _human_label(name)),
                "type": ftype,
                "value": val if val is not None else (False if ftype == "boolean" else ""),
                **({"options": options} if options else {}),
                **({"help": str(sub["helpText"])} if sub.get("helpText") else {}),
            }
        )
    return fields


def _apply_arr_item_updates(item: dict[str, Any], updates: dict[str, Any]) -> dict[str, Any]:
    """Merge flat + `__field__.<name>` updates back into an Arr item payload."""
    merged = dict(item)
    nested_updates: dict[str, Any] = {}
    for k, v in updates.items():
        if k.startswith("__field__."):
            nested_updates[k[len("__field__."):]] = v
        else:
            merged[k] = v

    if nested_updates and isinstance(merged.get("fields"), list):
        new_fields = []
        for sub in merged["fields"]:
            if isinstance(sub, dict) and sub.get("name") in nested_updates:
                sub_copy = dict(sub)
                sub_copy["value"] = nested_updates[sub["name"]]
                new_fields.append(sub_copy)
            else:
                new_fields.append(sub)
        merged["fields"] = new_fields
    return merged


# ---------------- PUBLIC DISPATCHERS ----------------


async def get_tool_settings(svc: dict[str, Any]) -> dict[str, Any]:
    sid = str(svc.get("id", "")).lower()
    adapter = _resolve_adapter(svc)
    base = _base_url(svc)
    key = _api_key(svc)

    res: dict[str, Any]
    if adapter in ("sonarr", "radarr", "prowlarr", "lidarr", "readarr", "arr"):
        kind = sid if sid in ("sonarr", "radarr", "prowlarr", "lidarr", "readarr") else (adapter if adapter in ("sonarr", "radarr", "prowlarr", "lidarr", "readarr") else "radarr")
        res = await _arr_settings(kind, base, key)
    elif adapter == "qbittorrent":
        res = await _qbit_settings(base)
    elif adapter == "jellyfin":
        res = await _jellyfin_settings(base, key)
    elif adapter == "seerr":
        res = await _seerr_settings(base, key)
    elif adapter == "deemix":
        res = await _deemix_settings(base)
    elif adapter == "homeassistant":
        res = await _ha_settings(base, key)
    elif adapter == "gluetun":
        res = await _gluetun_settings(svc, base)
    elif adapter == "portainer":
        res = await _portainer_settings(base, key)
    elif adapter == "flaresolverr":
        res = await _flaresolverr_settings(base)
    elif adapter == "kavita":
        res = await _kavita_settings(base, key)
    elif adapter == "suwayomi":
        res = await _suwayomi_settings(base)
    elif adapter == "bazarr":
        res = await _bazarr_settings(base, key)
    elif adapter == "sabnzbd":
        res = await _sabnzbd_settings(base, key)
    elif adapter == "audiobookshelf":
        res = await _audiobookshelf_settings(base, key)
    elif adapter == "tautulli":
        res = await _tautulli_settings(base, key)
    elif adapter == "syncthing":
        res = await _syncthing_settings(base, key)
    elif adapter == "live-sports":
        res = await _live_sports_settings(svc, base)
    else:
        res = {"adapter": adapter, "service_id": sid, "sections": []}

    # Always append universal Docker container sections (Runtime, Env, Mounts & Ports)
    # so every current and future container has full editable settings out of the box.
    docker_secs = _docker_container_sections(sid)
    if docker_secs:
        existing_ids = {s.get("id") for s in res.get("sections", [])}
        for ds in docker_secs:
            if ds["id"] not in existing_ids:
                res.setdefault("sections", []).append(ds)
    return res


async def save_tool_setting_section(
    svc: dict[str, Any], section_id: str, values: dict[str, Any]
) -> dict[str, Any]:
    sid = str(svc.get("id", "")).lower()
    adapter = _resolve_adapter(svc)
    base = _base_url(svc)
    key = _api_key(svc)

    if section_id in ("docker_runtime", "docker_env"):
        return await _docker_save_section(sid, section_id, values)
    if adapter in ("sonarr", "radarr", "prowlarr", "lidarr", "readarr", "arr"):
        kind = sid if sid in ("sonarr", "radarr", "prowlarr", "lidarr", "readarr") else (adapter if adapter in ("sonarr", "radarr", "prowlarr", "lidarr", "readarr") else "radarr")
        return await _arr_save_section(kind, base, key, section_id, values)
    if adapter == "qbittorrent":
        return await _qbit_save_section(base, section_id, values)
    if adapter == "jellyfin":
        return await _jellyfin_save_section(base, key, section_id, values)
    if adapter == "seerr":
        return await _seerr_save_section(base, key, section_id, values)
    if adapter == "deemix":
        return await _deemix_save_section(base, values)
    if adapter == "homeassistant":
        return await _ha_save_section(base, key, section_id, values)
    if adapter == "gluetun":
        return await _gluetun_save_section(svc, base, section_id, values)
    if adapter == "portainer":
        return await _portainer_save_section(base, key, section_id, values)
    if adapter == "kavita":
        return await _kavita_save_section(base, key, section_id, values)
    if adapter == "suwayomi":
        return await _suwayomi_save_section(base, section_id, values)
    if adapter == "bazarr":
        return await _bazarr_save_section(base, key, section_id, values)
    if adapter == "sabnzbd":
        return await _sabnzbd_save_section(base, key, section_id, values)
    if adapter == "audiobookshelf":
        return await _audiobookshelf_save_section(base, key, section_id, values)
    if adapter == "tautulli":
        return await _tautulli_save_section(base, key, section_id, values)
    if adapter == "syncthing":
        return await _syncthing_save_section(base, key, section_id, values)
    if adapter == "live-sports":
        return await _live_sports_save_section(svc, section_id, values)

    return {"ok": False, "message": f"Saving section '{section_id}' is not supported for {adapter}"}


async def mutate_tool_setting_item(
    svc: dict[str, Any],
    section_id: str,
    op: str,
    item_id: str | None = None,
    payload: dict[str, Any] | None = None,
) -> dict[str, Any]:
    sid = str(svc.get("id", "")).lower()
    adapter = _resolve_adapter(svc)
    base = _base_url(svc)
    key = _api_key(svc)
    data = payload or {}

    if section_id == "docker_env":
        return await _docker_mutate_env_item(sid, op, item_id, data)
    if adapter in ("sonarr", "radarr", "prowlarr", "lidarr", "readarr", "arr"):
        kind = sid if sid in ("sonarr", "radarr", "prowlarr", "lidarr", "readarr") else (adapter if adapter in ("sonarr", "radarr", "prowlarr", "lidarr", "readarr") else "radarr")
        return await _arr_mutate_item(kind, base, key, section_id, op, item_id, data)
    if adapter == "qbittorrent":
        return await _qbit_mutate_item(base, section_id, op, item_id, data)
    if adapter == "jellyfin":
        return await _jellyfin_mutate_item(base, key, section_id, op, item_id, data)
    if adapter == "seerr":
        return await _seerr_mutate_item(base, key, section_id, op, item_id, data)
    if adapter == "sabnzbd":
        return await _sabnzbd_mutate_item(base, key, section_id, op, item_id, data)
    if adapter == "syncthing":
        return await _syncthing_mutate_item(base, key, section_id, op, item_id, data)
    if adapter == "suwayomi":
        return await _suwayomi_mutate_item(base, section_id, op, item_id, data)
    if adapter == "kavita":
        return await _kavita_mutate_item(base, key, section_id, op, item_id, data)
    if adapter == "audiobookshelf":
        return await _audiobookshelf_mutate_item(base, key, section_id, op, item_id, data)

    return {"ok": False, "message": f"Item {op} not supported for {adapter}"}


async def get_tool_system(svc: dict[str, Any]) -> dict[str, Any]:
    sid = str(svc.get("id", "")).lower()
    adapter = _resolve_adapter(svc)
    base = _base_url(svc)
    key = _api_key(svc)

    if adapter in ("sonarr", "radarr", "prowlarr", "lidarr", "readarr", "arr"):
        kind = sid if sid in ("sonarr", "radarr", "prowlarr", "lidarr", "readarr") else (adapter if adapter in ("sonarr", "radarr", "prowlarr", "lidarr", "readarr") else "radarr")
        return await _arr_system(kind, base, key)
    if adapter == "qbittorrent":
        return await _qbit_system(base)
    if adapter == "jellyfin":
        res = await _jellyfin_system(base, key)
        if not res.get("status"):
            return _docker_container_system(sid, adapter)
        return res
    if adapter == "seerr":
        return await _seerr_system(base, key)
    if adapter == "deemix":
        return await _deemix_system(base)
    if adapter == "homeassistant":
        res = await _ha_system(base, key)
        if not res.get("status"):
            return _docker_container_system(sid, adapter)
        return res
    if adapter == "gluetun":
        return await _gluetun_system(svc, base)
    if adapter == "portainer":
        return await _portainer_system(sid, base)
    if adapter == "flaresolverr":
        return await _flaresolverr_system(sid, base)
    if adapter == "kavita":
        return await _kavita_system(sid, base, key)
    if adapter == "suwayomi":
        return await _suwayomi_system(sid, base)
    if adapter == "bazarr":
        return await _bazarr_system(sid, base, key)
    if adapter == "sabnzbd":
        return await _sabnzbd_system(sid, base, key)
    if adapter == "audiobookshelf":
        return await _audiobookshelf_system(sid, base, key)
    if adapter == "tautulli":
        return await _tautulli_system(sid, base, key)
    if adapter == "syncthing":
        return await _syncthing_system(sid, base, key)
    if adapter == "live-sports":
        return await _live_sports_system(svc, sid, base)

    return _docker_container_system(sid, adapter)


async def run_tool_system_action(
    svc: dict[str, Any], action: str, payload: dict[str, Any]
) -> dict[str, Any]:
    sid = str(svc.get("id", "")).lower()
    adapter = _resolve_adapter(svc)
    base = _base_url(svc)
    key = _api_key(svc)

    if action in ("docker_restart", "docker_start", "docker_stop"):
        return await _docker_system_action(sid, action)
    if adapter in ("sonarr", "radarr", "prowlarr", "lidarr", "readarr", "arr"):
        kind = sid if sid in ("sonarr", "radarr", "prowlarr", "lidarr", "readarr") else (adapter if adapter in ("sonarr", "radarr", "prowlarr", "lidarr", "readarr") else "radarr")
        return await _arr_system_action(kind, base, key, action, payload)
    if adapter == "kavita":
        return await _kavita_system_action(base, key, action)
    if adapter == "suwayomi":
        return await _suwayomi_system_action(base, action)
    if adapter == "qbittorrent":
        return await _qbit_system_action(base, action)
    if adapter == "jellyfin":
        return await _jellyfin_system_action(base, key, action, payload)
    if adapter == "seerr":
        return await _seerr_system_action(base, key, action, payload)
    if adapter == "homeassistant":
        return await _ha_system_action(base, key, action)
    if adapter == "gluetun":
        return await _gluetun_system_action(svc, base, action)
    if adapter == "bazarr":
        return await _bazarr_system_action(base, key, action)
    if adapter == "sabnzbd":
        return await _sabnzbd_system_action(base, key, action)
    if adapter == "audiobookshelf":
        return await _audiobookshelf_system_action(base, key, action)
    if adapter == "tautulli":
        return await _tautulli_system_action(base, key, action)
    if adapter == "syncthing":
        return await _syncthing_system_action(base, key, action)

    return {"ok": False, "message": f"Unknown system action '{action}' for {adapter}"}


# ---------------- ARR SUITE (RADARR / SONARR / PROWLARR) ----------------

_ARR_FORM_PATHS: dict[str, str] = {
    "mediamanagement": "/config/mediamanagement",
    "naming": "/config/naming",
    "indexer_options": "/config/indexer",
    "downloadclient_options": "/config/downloadclient",
    "general": "/config/host",
    "ui": "/config/ui",
    "development": "/config/development",
}

_ARR_COLLECTION_PATHS: dict[str, str] = {
    "rootfolder": "/rootfolder",
    "qualityprofile": "/qualityprofile",
    "delayprofile": "/delayprofile",
    "releaseprofile": "/releaseprofile",
    "qualitydefinition": "/qualitydefinition",
    "customformat": "/customformat",
    "indexer": "/indexer",
    "indexerproxy": "/indexerproxy",
    "downloadclient": "/downloadclient",
    "remotepathmapping": "/remotepathmapping",
    "importlist": "/importlist",
    "applications": "/applications",
    "notification": "/notification",
    "metadata": "/metadata",
    "tag": "/tag",
}

_ARR_MIN_AVAIL_OPTIONS: list[str] = ["announced", "inCinemas", "released"]

_ARR_SCHEMA_SECTIONS: set[str] = {
    "indexer",
    "indexerproxy",
    "applications",
    "downloadclient",
    "importlist",
    "notification",
    "qualityprofile",
}

_ARR_CREATE_FIELDS: dict[str, list[dict[str, Any]]] = {
    "tag": [{"key": "label", "label": "Tag Name", "type": "text", "value": ""}],
    "rootfolder": [{"key": "path", "label": "Folder Path", "type": "text", "value": ""}],
    "remotepathmapping": [
        {"key": "host", "label": "Host (Download Client)", "type": "text", "value": "gluetun"},
        {"key": "remotePath", "label": "Remote Path", "type": "text", "value": "/downloads/"},
        {"key": "localPath", "label": "Local Path", "type": "text", "value": "/downloads/"},
    ],
    "delayprofile": [
        {"key": "preferredProtocol", "label": "Preferred Protocol", "type": "select", "value": "usenet", "options": ["usenet", "torrent"]},
        {"key": "enableUsenet", "label": "Enable Usenet", "type": "boolean", "value": True},
        {"key": "enableTorrent", "label": "Enable Torrent", "type": "boolean", "value": True},
        {"key": "usenetDelay", "label": "Usenet Delay (minutes)", "type": "number", "value": 0},
        {"key": "torrentDelay", "label": "Torrent Delay (minutes)", "type": "number", "value": 0},
        {"key": "bypassIfHighestQuality", "label": "Bypass If Highest Quality", "type": "boolean", "value": False},
        {"key": "bypassIfAboveCustomFormatScore", "label": "Bypass Above Custom Format Score", "type": "boolean", "value": False},
        {"key": "minimumCustomFormatScore", "label": "Minimum Custom Format Score", "type": "number", "value": 0},
    ],
    "releaseprofile": [
        {"key": "name", "label": "Name", "type": "text", "value": ""},
        {"key": "enabled", "label": "Enabled", "type": "boolean", "value": True},
        {"key": "required", "label": "Must Contain (comma-separated)", "type": "text", "value": ""},
        {"key": "ignored", "label": "Must Not Contain (comma-separated)", "type": "text", "value": ""},
    ],
    "customformat": [
        {"key": "name", "label": "Name", "type": "text", "value": ""},
        {"key": "includeCustomFormatWhenRenaming", "label": "Include Custom Format When Renaming", "type": "boolean", "value": False},
    ],
    "qualityprofile": [
        {"key": "name", "label": "Name", "type": "text", "value": ""},
        {"key": "upgradeAllowed", "label": "Upgrades Allowed", "type": "boolean", "value": True},
    ],
}


def _arr_ver(kind: str) -> str:
    return "v1" if kind in ("prowlarr", "lidarr", "readarr") else "v3"


async def _arr_get(client: httpx.AsyncClient, base: str, ver: str, headers: dict[str, str], path: str) -> Any:
    try:
        r = await client.get(f"{base}/api/{ver}{path}", headers=headers)
        if r.status_code == 200:
            return r.json()
    except Exception:
        pass
    return None


# ---- Sonarr/Radarr quality profile helpers ----
# The /qualityprofile API needs: a name, at least one allowed quality, and a `cutoff`
# that is the id of an allowed quality (or group). The raw schema exposes `cutoff` as a
# bare number, which is meaningless to users, so we present qualities by name.

_QP_QUALITY_PREFIX = "__quality__."
_QP_DEFAULT_OFF = {
    "unknown", "workprint", "cam", "telesync", "telecine", "regional", "dvdscr", "raw-hd", "br-disk",
}


def _arr_qp_entry(it: dict[str, Any]) -> tuple[Any, str]:
    q = it.get("quality")
    if isinstance(q, dict):
        return q.get("id"), str(q.get("name") or q.get("id"))
    return it.get("id"), str(it.get("name") or it.get("id"))


def _arr_qp_fields(item: dict[str, Any]) -> list[dict[str, Any]]:
    items = [it for it in (item.get("items") or []) if isinstance(it, dict)]
    is_new = not item.get("id")
    entries = []
    for it in items:
        eid, name = _arr_qp_entry(it)
        allowed = bool(it.get("allowed"))
        if is_new and not any(bool(x.get("allowed")) for x in items):
            allowed = name.lower() not in _QP_DEFAULT_OFF
        entries.append((eid, name, allowed))
    allowed_entries = [e for e in entries if e[2]]
    cutoff_name = ""
    for eid, name, allowed in allowed_entries:
        if eid == item.get("cutoff"):
            cutoff_name = name
    if not cutoff_name and allowed_entries:
        cutoff_name = allowed_entries[-1][1]  # highest allowed quality

    fields: list[dict[str, Any]] = [
        {"key": "name", "label": "Profile Name", "type": "text", "value": item.get("name") or "", "help": "Required."},
        {
            "key": "upgradeAllowed", "label": "Upgrades Allowed", "type": "boolean",
            "value": True if is_new else bool(item.get("upgradeAllowed")),
            "help": "Keep upgrading files until the cutoff quality is met.",
        },
        {
            "key": "cutoff", "label": "Upgrade Until Quality (Cutoff)", "type": "select",
            "value": cutoff_name, "options": [e[1] for e in entries],
            "help": "Must be one of the allowed qualities below; otherwise the highest allowed is used.",
        },
    ]
    for key, label, help_ in (
        ("minFormatScore", "Minimum Custom Format Score", "Releases scoring below this are rejected."),
        ("cutoffFormatScore", "Upgrade Until Custom Format Score", "Stop upgrading once this score is reached."),
        ("minUpgradeFormatScore", "Minimum Custom Format Score Increment", "Smallest score gain required to upgrade (at least 1)."),
    ):
        if key in item:
            val = item.get(key)
            fields.append({"key": key, "label": label, "type": "number", "value": val if isinstance(val, (int, float)) else 0, "help": help_})
    for eid, name, allowed in entries:
        fields.append({"key": f"{_QP_QUALITY_PREFIX}{eid}", "label": f"Allow: {name}", "type": "boolean", "value": allowed})
    return fields


def _arr_qp_split(payload: dict[str, Any]) -> tuple[dict[str, Any], dict[int, bool]]:
    clean: dict[str, Any] = {}
    qmap: dict[int, bool] = {}
    for k, v in payload.items():
        if isinstance(k, str) and k.startswith(_QP_QUALITY_PREFIX):
            try:
                qmap[int(k[len(_QP_QUALITY_PREFIX):])] = bool(v)
            except ValueError:
                pass
        else:
            clean[k] = v
    return clean, qmap


def _arr_qp_finalize(body: dict[str, Any], qmap: dict[int, bool]) -> str | None:
    """Apply quality toggles and validate a profile body in place. Returns an error message or None."""
    name = str(body.get("name") or "").strip()
    if not name:
        return "Profile name is required."
    body["name"] = name
    items = [it for it in (body.get("items") or []) if isinstance(it, dict)]
    if qmap:
        for it in items:
            eid, _ = _arr_qp_entry(it)
            if eid in qmap:
                it["allowed"] = qmap[eid]
                for sub in it.get("items") or []:
                    if isinstance(sub, dict):
                        sub["allowed"] = qmap[eid]
    allowed = [_arr_qp_entry(it) for it in items if it.get("allowed")]
    if not allowed:
        return "Select at least one allowed quality."
    cutoff = body.get("cutoff")
    cutoff_id: Any = None
    if isinstance(cutoff, (int, float)) and not isinstance(cutoff, bool):
        cutoff_id = int(cutoff)
    elif isinstance(cutoff, str) and cutoff.strip().isdigit():
        cutoff_id = int(cutoff.strip())
    elif isinstance(cutoff, str):
        for eid, ename in allowed:
            if ename == cutoff:
                cutoff_id = eid
    if cutoff_id not in [eid for eid, _ in allowed]:
        cutoff_id = allowed[-1][0]
    body["cutoff"] = cutoff_id
    body["upgradeAllowed"] = bool(body.get("upgradeAllowed"))
    for k in ("minFormatScore", "cutoffFormatScore", "minUpgradeFormatScore"):
        if k in body:
            try:
                body[k] = int(float(body[k]))
            except (TypeError, ValueError):
                body[k] = 0
    if "minUpgradeFormatScore" in body and body["minUpgradeFormatScore"] < 1:
        body["minUpgradeFormatScore"] = 1
    return None


def _arr_format_collection_item(sec_id: str, item: dict[str, Any]) -> dict[str, Any]:
    iid = str(item.get("id", ""))
    title = (
        item.get("name")
        or item.get("title")
        or item.get("label")
        or item.get("path")
        or f"Item #{iid}"
    )
    subtitle_parts: list[str] = []
    if item.get("implementationName"):
        subtitle_parts.append(str(item["implementationName"]))
    elif item.get("protocol"):
        subtitle_parts.append(str(item["protocol"]))
    if sec_id == "qualitydefinition":
        q = item.get("quality") or {}
        if isinstance(q, dict) and q.get("name"):
            title = str(q["name"])
        subtitle_parts.append(
            f"Min {item.get('minSize', 0)} · Pref {item.get('preferredSize', 0)} · Max {item.get('maxSize', 0)} MB/min"
        )
    elif sec_id == "rootfolder" and item.get("freeSpace") is not None:
        gb = round(float(item["freeSpace"]) / (1024**3), 1)
        subtitle_parts.append(f"{gb} GB free")
    elif sec_id == "delayprofile":
        title = f"Delay Profile #{iid}"
        subtitle_parts.append(
            f"Usenet {item.get('usenetDelay', 0)}m · Torrent {item.get('torrentDelay', 0)}m"
        )
    elif sec_id == "qualityprofile":
        subtitle_parts.append(
            "Upgrades allowed" if item.get("upgradeAllowed") else "No upgrades"
        )
    elif sec_id == "tag":
        title = str(item.get("label") or title)

    if item.get("priority") is not None:
        subtitle_parts.append(f"Priority {item['priority']}")

    enabled: bool | None = None
    if "enable" in item:
        enabled = bool(item["enable"])
    elif "enabled" in item:
        enabled = bool(item["enabled"])
    elif "enableRss" in item:
        enabled = bool(item["enableRss"])

    badges: list[str] = []
    if item.get("protocol"):
        badges.append(str(item["protocol"]))
    if item.get("enableRss"):
        badges.append("RSS")
    if item.get("enableAutomaticSearch"):
        badges.append("Auto Search")

    return {
        "id": iid,
        "title": str(title),
        "subtitle": " · ".join(subtitle_parts),
        "enabled": enabled,
        "badges": badges,
        "fields": _arr_qp_fields(item) if sec_id == "qualityprofile" else _arr_item_fields(item),
        "raw": item,
    }


def _arr_headers(key: str) -> dict[str, str]:
    # ASP.NET Core HostFilteringMiddleware in Arr apps rejects Docker hostnames (e.g. prowlarr:9696)
    # with HTTP 400 unless Host is localhost or explicitly whitelisted.
    return {"X-Api-Key": key, "Host": "localhost"}


_API_PROMPT_META: dict[str, tuple[str, str, str]] = {
    "jellyfin": (
        "Jellyfin API Key",
        "Connect an API key from Jellyfin Dashboard → API Keys to unlock General, Playback & Transcoding, Libraries, Users, and Plugins.",
        "Paste Jellyfin API key...",
    ),
    "homeassistant": (
        "Home Assistant Long-Lived Access Token",
        "Create a token in Home Assistant → Profile → Security → Long-Lived Access Tokens to unlock Core Config and Integrations.",
        "Paste Long-Lived Access Token...",
    ),
    "portainer": (
        "Portainer API Key",
        "Create an access token in Portainer → My Account → Access Tokens to unlock Environments and Stack management.",
        "Paste Portainer API key...",
    ),
    "radarr": (
        "Radarr API Key",
        "Connect your Radarr API key (Settings → General → API Key) to unlock all 17 Radarr settings sections.",
        "Paste Radarr API key...",
    ),
    "sonarr": (
        "Sonarr API Key",
        "Connect your Sonarr API key (Settings → General → API Key) to unlock all 18 Sonarr settings sections.",
        "Paste Sonarr API key...",
    ),
    "prowlarr": (
        "Prowlarr API Key",
        "Connect your Prowlarr API key (Settings → General → API Key) to unlock Indexers, Proxies, Apps, and Download Clients.",
        "Paste Prowlarr API key...",
    ),
    "seerr": (
        "Seerr API Key",
        "Connect your Seerr API key (Settings → General → API Key) to unlock General, Radarr/Sonarr Servers, and Users.",
        "Paste Seerr API key...",
    ),
    "lidarr": (
        "Lidarr API Key",
        "Connect your Lidarr API key (Settings → General → API Key) to unlock all Lidarr settings.",
        "Paste Lidarr API key...",
    ),
    "readarr": (
        "Readarr API Key",
        "Connect your Readarr API key (Settings → General → API Key) to unlock all Readarr settings.",
        "Paste Readarr API key...",
    ),
    "bazarr": (
        "Bazarr API Key",
        "Connect your Bazarr API key (Settings → General → Security) to unlock Bazarr settings & tasks.",
        "Paste Bazarr API key...",
    ),
    "sabnzbd": (
        "SABnzbd API Key",
        "Connect your SABnzbd API key (Config → General → API Key) to unlock SABnzbd config & queue.",
        "Paste SABnzbd API key...",
    ),
    "kavita": (
        "Kavita API Key / JWT",
        "Connect your Kavita API key (User Settings → 3rd Party Clients / OPDS) to unlock Libraries, Server Settings, and Users.",
        "Paste Kavita API key...",
    ),
    "audiobookshelf": (
        "Audiobookshelf API Token",
        "Connect your Audiobookshelf token (Settings → Users → API Token) to unlock Libraries & Server info.",
        "Paste Audiobookshelf token...",
    ),
    "tautulli": (
        "Tautulli API Key",
        "Connect your Tautulli API key (Settings → Web Interface → API) to unlock Server Info & Settings.",
        "Paste Tautulli API key...",
    ),
    "syncthing": (
        "Syncthing API Key",
        "Connect your Syncthing API key (Actions → Settings → API Key) to unlock Folders, Devices, and System status.",
        "Paste Syncthing API key...",
    ),
}


def _build_api_prompt(adapter: str, error_note: str | None = None) -> dict[str, str] | None:
    meta = _API_PROMPT_META.get(adapter)
    if not meta:
        return None
    label, hint, placeholder = meta
    return {
        "label": label,
        "hint": f"{error_note} {hint}".strip() if error_note else hint,
        "placeholder": placeholder,
    }


async def _arr_settings(kind: str, base: str, key: str) -> dict[str, Any]:
    ver = _arr_ver(kind)
    headers = _arr_headers(key)
    if not key or not base:
        return {"adapter": kind, "service_id": kind, "sections": [], "api_prompt": _build_api_prompt(kind)}

    if kind == "prowlarr":
        plan: list[tuple[str, str, str, str]] = [
            ("indexer", "Indexers", "collection", "/indexer"),
            ("indexerproxy", "Indexer Proxies (FlareSolverr)", "collection", "/indexerproxy"),
            ("applications", "Apps", "collection", "/applications"),
            ("downloadclient", "Download Clients", "collection", "/downloadclient"),
            ("notification", "Connect (Notifications)", "collection", "/notification"),
            ("tag", "Tags", "collection", "/tag"),
            ("general", "General", "form", "/config/host"),
            ("ui", "UI", "form", "/config/ui"),
            ("development", "Development", "form", "/config/development"),
        ]
    else:
        plan = [
            ("mediamanagement", "Media Management", "form", "/config/mediamanagement"),
            ("naming", "Naming", "form", "/config/naming"),
            ("rootfolder", "Root Folders", "collection", "/rootfolder"),
            ("qualityprofile", "Profiles", "collection", "/qualityprofile"),
            ("delayprofile", "Delay Profiles", "collection", "/delayprofile"),
            ("qualitydefinition", "Quality", "collection", "/qualitydefinition"),
            ("customformat", "Custom Formats", "collection", "/customformat"),
            ("indexer", "Indexers", "collection", "/indexer"),
            ("indexer_options", "Indexer Options", "form", "/config/indexer"),
            ("downloadclient", "Download Clients", "collection", "/downloadclient"),
            ("downloadclient_options", "Download Client Options", "form", "/config/downloadclient"),
            ("remotepathmapping", "Remote Path Mappings", "collection", "/remotepathmapping"),
            ("importlist", "Import Lists", "collection", "/importlist"),
            ("notification", "Connect", "collection", "/notification"),
            ("metadata", "Metadata", "collection", "/metadata"),
            ("tag", "Tags", "collection", "/tag"),
            ("general", "General", "form", "/config/host"),
            ("ui", "UI", "form", "/config/ui"),
            ("development", "Development", "form", "/config/development"),
        ]
        if kind == "sonarr":
            plan.insert(5, ("releaseprofile", "Release Profiles", "collection", "/releaseprofile"))

    schema_targets = [
        (sec_id, f"{path}/schema")
        for sec_id, _, s_kind, path in plan
        if s_kind == "collection" and sec_id in _ARR_SCHEMA_SECTIONS
    ]

    sections: list[dict[str, Any]] = []
    async with httpx.AsyncClient(timeout=10.0) as client:
        auth_check = await client.get(f"{base}/api/{ver}/system/status", headers=headers)
        if auth_check.status_code in (401, 403):
            return {
                "adapter": kind,
                "service_id": kind,
                "sections": [],
                "api_prompt": _build_api_prompt(kind, f"{kind.capitalize()} rejected the API key (HTTP {auth_check.status_code})."),
            }
        plan_coros = [_arr_get(client, base, ver, headers, path) for _, _, _, path in plan]
        schema_coros = [_arr_get(client, base, ver, headers, spath) for _, spath in schema_targets]
        movie_coro = [_arr_get(client, base, ver, headers, "/movie")] if kind == "radarr" else []
        all_results = await asyncio.gather(*plan_coros, *schema_coros, *movie_coro)

    results = all_results[: len(plan)]
    schema_results = all_results[len(plan) : len(plan) + len(schema_targets)]
    movies_payload = all_results[-1] if kind == "radarr" else None
    schemas_by_sec: dict[str, list[dict[str, Any]]] = {}
    for (sec_id, _), spayload in zip(schema_targets, schema_results):
        if isinstance(spayload, list):
            schemas_by_sec[sec_id] = [x for x in spayload if isinstance(x, dict)]
        elif isinstance(spayload, dict):
            schemas_by_sec[sec_id] = [spayload]

    if kind == "radarr":
        cur_min_avail = _radarr_majority_min_availability(movies_payload)
        opts = list(_ARR_MIN_AVAIL_OPTIONS)
        if cur_min_avail not in opts:
            opts.append(cur_min_avail)
        sections.append(
            {
                "id": "minimum_availability",
                "label": "Minimum Availability",
                "kind": "form",
                "description": "Control which release stage triggers movie downloads in Radarr (Announced, In Cinemas, or Released).",
                "fields": [
                    {
                        "key": "minimumAvailability",
                        "label": "Minimum Availability",
                        "type": "select",
                        "value": cur_min_avail,
                        "options": opts,
                        "help": "Release stage required before Radarr searches and grabs a movie.",
                    },
                    {
                        "key": "applyToExisting",
                        "label": "Apply to Existing Monitored Movies",
                        "type": "boolean",
                        "value": True,
                        "help": "Bulk-update monitored movies in Radarr to this release stage.",
                    },
                    {
                        "key": "syncSeerr",
                        "label": "Sync Default to Seerr",
                        "type": "boolean",
                        "value": True,
                        "help": "Also update Seerr's Radarr server default Minimum Availability for new requests.",
                    },
                ],
                "raw": {
                    "minimumAvailability": cur_min_avail,
                    "applyToExisting": True,
                    "syncSeerr": True,
                },
            }
        )

    for (sec_id, label, s_kind, _), payload in zip(plan, results):
        if payload is None:
            continue
        if s_kind == "form" and isinstance(payload, dict):
            sections.append(
                {
                    "id": sec_id,
                    "label": label,
                    "kind": "form",
                    "fields": _dict_to_fields(payload, exclude={"id"}),
                    "raw": payload,
                }
            )
        elif s_kind == "collection" and isinstance(payload, list):
            can_test = sec_id in ("indexer", "indexerproxy", "downloadclient", "importlist", "notification", "applications")
            can_toggle = sec_id in ("indexer", "downloadclient", "importlist", "notification", "metadata")
            can_create = sec_id not in ("qualitydefinition", "metadata")
            can_delete = sec_id not in ("qualitydefinition", "metadata")
            sec_obj: dict[str, Any] = {
                "id": sec_id,
                "label": label,
                "kind": "collection",
                "canCreate": can_create,
                "canDelete": can_delete,
                "canTest": can_test,
                "canToggle": can_toggle,
                "items": [_arr_format_collection_item(sec_id, item) for item in payload if isinstance(item, dict)],
            }
            if can_create:
                if sec_id in schemas_by_sec and schemas_by_sec[sec_id]:
                    sec_obj["createTemplates"] = [
                        _arr_format_collection_item(sec_id, tpl) for tpl in schemas_by_sec[sec_id]
                    ]
                elif sec_id in _ARR_CREATE_FIELDS:
                    sec_obj["createFields"] = _ARR_CREATE_FIELDS[sec_id]
            sections.append(sec_obj)

    return {"adapter": kind, "service_id": kind, "sections": sections}


def _radarr_majority_min_availability(movies_payload: Any) -> str:
    if not isinstance(movies_payload, list) or not movies_payload:
        return "released"
    counts: dict[str, int] = {}
    monitored = [m for m in movies_payload if isinstance(m, dict) and m.get("monitored")]
    pool = monitored or [m for m in movies_payload if isinstance(m, dict)]
    for m in pool:
        val = str(m.get("minimumAvailability") or "").strip()
        if val:
            counts[val] = counts.get(val, 0) + 1
    if not counts:
        return "released"
    return max(counts, key=lambda k: counts[k])


async def apply_radarr_minimum_availability(
    base: str,
    key: str,
    min_avail: str,
    *,
    apply_to_existing: bool = True,
    sync_seerr: bool = True,
) -> dict[str, Any]:
    headers = _arr_headers(key)
    updated_movies = 0
    synced_seerr = False

    async with httpx.AsyncClient(timeout=12.0) as client:
        if apply_to_existing:
            m_r = await client.get(f"{base}/api/v3/movie", headers=headers)
            if m_r.status_code != 200:
                return {"ok": False, "message": f"Failed to load Radarr movies (HTTP {m_r.status_code})"}
            movies = m_r.json() if isinstance(m_r.json(), list) else []
            monitored_ids = [
                m["id"] for m in movies
                if isinstance(m, dict) and m.get("id") and m.get("monitored") and m.get("minimumAvailability") != min_avail
            ]
            target_ids = monitored_ids or [
                m["id"] for m in movies
                if isinstance(m, dict) and m.get("id") and m.get("minimumAvailability") != min_avail
            ]
            if target_ids:
                ed_r = await client.put(
                    f"{base}/api/v3/movie/editor",
                    headers=headers,
                    json={"movieIds": target_ids, "minimumAvailability": min_avail},
                )
                if ed_r.status_code not in (200, 202):
                    return {"ok": False, "message": f"Radarr movie update failed (HTTP {ed_r.status_code}): {ed_r.text[:200]}"}
                updated_movies = len(target_ids)

        if sync_seerr:
            seerr_base = _base_url({"id": "seerr"})
            seerr_key = _api_key({"id": "seerr"})
            if seerr_base and seerr_key:
                try:
                    sr = await client.get(f"{seerr_base}/api/v1/settings/radarr", headers={"X-Api-Key": seerr_key})
                    if sr.status_code == 200 and isinstance(sr.json(), list):
                        for srv in sr.json():
                            if isinstance(srv, dict) and srv.get("id") is not None:
                                srv_copy = {**srv, "minimumAvailability": min_avail}
                                ur = await client.put(
                                    f"{seerr_base}/api/v1/settings/radarr/{srv['id']}",
                                    headers={"X-Api-Key": seerr_key},
                                    json=srv_copy,
                                )
                                if ur.status_code == 200:
                                    synced_seerr = True
                except Exception:
                    pass

    parts = [f"Minimum Availability set to '{min_avail}'"]
    if apply_to_existing:
        parts.append(f"updated {updated_movies} movie(s)")
    if synced_seerr:
        parts.append("synced Seerr Radarr default")
    return {"ok": True, "message": " — ".join(parts)}


async def _arr_save_section(
    kind: str, base: str, key: str, section_id: str, values: dict[str, Any]
) -> dict[str, Any]:
    if kind == "radarr" and section_id == "minimum_availability":
        min_avail = str(values.get("minimumAvailability") or "released")
        apply_existing = bool(values.get("applyToExisting", True))
        sync_seerr = bool(values.get("syncSeerr", True))
        return await apply_radarr_minimum_availability(
            base, key, min_avail, apply_to_existing=apply_existing, sync_seerr=sync_seerr
        )
    path = _ARR_FORM_PATHS.get(section_id)
    if not path:
        return {"ok": False, "message": f"Unknown form section '{section_id}'"}
    ver = _arr_ver(kind)
    headers = _arr_headers(key)
    async with httpx.AsyncClient(timeout=10.0) as client:
        cur_r = await client.get(f"{base}/api/{ver}{path}", headers=headers)
        if cur_r.status_code != 200:
            return {"ok": False, "message": f"Failed to load {section_id}: HTTP {cur_r.status_code}"}
        current = cur_r.json()
        merged = {**current, **values}
        obj_id = merged.get("id")
        put_url = f"{base}/api/{ver}{path}/{obj_id}" if obj_id is not None else f"{base}/api/{ver}{path}"
        r = await client.put(put_url, headers=headers, json=merged)
        if r.status_code in (200, 201, 202):
            return {"ok": True, "message": f"Saved {section_id} settings"}
        return {"ok": False, "message": f"Save failed (HTTP {r.status_code}): {r.text[:200]}"}


async def _arr_mutate_item(
    kind: str,
    base: str,
    key: str,
    section_id: str,
    op: str,
    item_id: str | None,
    payload: dict[str, Any],
) -> dict[str, Any]:
    path = _ARR_COLLECTION_PATHS.get(section_id)
    if not path:
        return {"ok": False, "message": f"Unknown collection section '{section_id}'"}
    ver = _arr_ver(kind)
    headers = _arr_headers(key)
    async with httpx.AsyncClient(timeout=12.0) as client:
        if op == "create":
            req_payload = dict(payload)
            qmap: dict[int, bool] = {}
            if section_id == "qualityprofile":
                req_payload, qmap = _arr_qp_split(req_payload)
            if isinstance(req_payload.get("raw"), dict):
                body = dict(req_payload["raw"])
            else:
                base_obj = req_payload.pop("__base__", None)
                if isinstance(base_obj, dict):
                    body = _apply_arr_item_updates(base_obj, req_payload)
                else:
                    body = req_payload
            if body.get("id") in (0, "", None):
                body.pop("id", None)
            if section_id == "qualityprofile":
                qp_err = _arr_qp_finalize(body, qmap)
                if qp_err:
                    return {"ok": False, "message": qp_err}
            if section_id == "releaseprofile":
                for list_k in ("required", "ignored"):
                    v = body.get(list_k)
                    if isinstance(v, str):
                        body[list_k] = [p.strip() for p in v.split(",") if p.strip()]
            elif section_id == "customformat":
                body.setdefault("specifications", [])
            elif section_id == "delayprofile":
                body.setdefault("tags", [])
            r = await client.post(f"{base}/api/{ver}{path}", headers=headers, json=body)
            if r.status_code in (200, 201):
                return {"ok": True, "message": f"Created item in {section_id}", "item": r.json()}
            return {"ok": False, "message": f"Create failed (HTTP {r.status_code}): {r.text[:200]}"}

        if not item_id:
            return {"ok": False, "message": "Missing item_id"}

        if op == "delete":
            r = await client.delete(f"{base}/api/{ver}{path}/{item_id}", headers=headers)
            if r.status_code in (200, 204):
                return {"ok": True, "message": f"Deleted item #{item_id}"}
            return {"ok": False, "message": f"Delete failed (HTTP {r.status_code}): {r.text[:200]}"}

        # Load current item for update or test
        cur_r = await client.get(f"{base}/api/{ver}{path}/{item_id}", headers=headers)
        if cur_r.status_code != 200:
            return {"ok": False, "message": f"Item #{item_id} not found (HTTP {cur_r.status_code})"}
        current = cur_r.json()
        upd_qmap: dict[int, bool] = {}
        if section_id == "qualityprofile":
            payload, upd_qmap = _arr_qp_split(payload)
        merged = payload.get("raw") if isinstance(payload.get("raw"), dict) else _apply_arr_item_updates(current, payload)
        if section_id == "qualityprofile" and op == "update":
            qp_err = _arr_qp_finalize(merged, upd_qmap)
            if qp_err:
                return {"ok": False, "message": qp_err}

        if op == "test":
            r = await client.post(f"{base}/api/{ver}{path}/test", headers=headers, json=merged)
            if r.status_code in (200, 202):
                return {"ok": True, "message": f"{merged.get('name') or item_id} test passed"}
            return {"ok": False, "message": f"Test failed (HTTP {r.status_code}): {r.text[:240]}"}

        if op == "update":
            r = await client.put(f"{base}/api/{ver}{path}/{item_id}", headers=headers, json=merged)
            if r.status_code in (200, 202):
                return {"ok": True, "message": f"Updated {merged.get('name') or item_id}"}
            return {"ok": False, "message": f"Update failed (HTTP {r.status_code}): {r.text[:240]}"}

    return {"ok": False, "message": f"Unsupported operation '{op}'"}


async def _arr_system(kind: str, base: str, key: str) -> dict[str, Any]:
    ver = _arr_ver(kind)
    headers = _arr_headers(key)
    if not key or not base:
        return {"adapter": kind, "service_id": kind, "status": {}, "health": [], "disks": [], "tasks": [], "backups": [], "updates": [], "events": [], "actions": []}

    async with httpx.AsyncClient(timeout=10.0) as client:
        status_d, health_d, disk_d, task_d, backup_d, update_d, log_d = await asyncio.gather(
            _arr_get(client, base, ver, headers, "/system/status"),
            _arr_get(client, base, ver, headers, "/health"),
            _arr_get(client, base, ver, headers, "/diskspace"),
            _arr_get(client, base, ver, headers, "/system/task"),
            _arr_get(client, base, ver, headers, "/system/backup"),
            _arr_get(client, base, ver, headers, "/update"),
            _arr_get(client, base, ver, headers, "/log?page=1&pageSize=30&sortKey=time&sortDirection=descending"),
        )

    events = []
    if isinstance(log_d, dict) and isinstance(log_d.get("records"), list):
        events = [
            {
                "time": str(r.get("time", "")),
                "level": str(r.get("level", "info")),
                "logger": str(r.get("logger", "")),
                "message": str(r.get("message", "")),
            }
            for r in log_d["records"]
        ]

    return {
        "adapter": kind,
        "service_id": kind,
        "status": status_d if isinstance(status_d, dict) else {},
        "health": health_d if isinstance(health_d, list) else [],
        "disks": disk_d if isinstance(disk_d, list) else [],
        "tasks": task_d if isinstance(task_d, list) else [],
        "backups": backup_d if isinstance(backup_d, list) else [],
        "updates": update_d if isinstance(update_d, list) else [],
        "events": events,
        "actions": [
            {"id": "health_check", "label": "Run Health Check"},
            {"id": "create_backup", "label": "Create Backup"},
            {"id": "check_updates", "label": "Check for Updates"},
            {"id": "restart_app", "label": "Restart App"},
        ],
    }


async def _arr_system_action(
    kind: str, base: str, key: str, action: str, payload: dict[str, Any]
) -> dict[str, Any]:
    ver = _arr_ver(kind)
    headers = _arr_headers(key)
    async with httpx.AsyncClient(timeout=10.0) as client:
        if action == "restart_app":
            r = await client.post(f"{base}/api/{ver}/system/restart", headers=headers)
            return {"ok": r.status_code in (200, 201, 202), "message": f"Restart triggered ({r.status_code})"}

        cmd_map = {
            "create_backup": "Backup",
            "check_updates": "CheckForUpdate",
            "health_check": "CheckHealth",
        }
        cmd_name = payload.get("taskName") if action == "run_task" else cmd_map.get(action)
        if not cmd_name:
            return {"ok": False, "message": f"Unknown system action '{action}'"}
        r = await client.post(f"{base}/api/{ver}/command", headers=headers, json={"name": cmd_name})
        return {"ok": r.status_code in (200, 201, 202), "message": f"Triggered {cmd_name} (HTTP {r.status_code})"}


# ---------------- QBITTORRENT SUITE ----------------

_QBIT_GROUPS: list[tuple[str, str, list[tuple[str, str, str, list[str] | None]]]] = [
    (
        "qbit_downloads",
        "Downloads",
        [
            ("save_path", "Default Save Path", "text", None),
            ("temp_path_enabled", "Use Incomplete Torrents Path", "boolean", None),
            ("temp_path", "Incomplete Torrents Path", "text", None),
            ("preallocate_all", "Pre-allocate Disk Space", "boolean", None),
            ("incomplete_files_ext", "Append .!qB to Incomplete Files", "boolean", None),
            ("auto_tmm_enabled", "Default Torrent Management Mode (Auto)", "boolean", None),
            ("create_subfolder_enabled", "Create Subfolder for Torrents", "boolean", None),
            ("start_paused_enabled", "Do Not Start Downloads Automatically", "boolean", None),
        ],
    ),
    (
        "qbit_connection",
        "Connection",
        [
            ("listen_port", "Listening Port", "number", None),
            ("random_port", "Use Random Port on Startup", "boolean", None),
            ("upnp", "Use UPnP / NAT-PMP Port Forwarding", "boolean", None),
            ("max_connec", "Global Maximum Connections", "number", None),
            ("max_connec_per_torrent", "Max Connections Per Torrent", "number", None),
            ("max_uploads", "Global Maximum Upload Slots", "number", None),
            ("max_uploads_per_torrent", "Max Upload Slots Per Torrent", "number", None),
        ],
    ),
    (
        "qbit_speed",
        "Speed",
        [
            ("dl_limit", "Global Download Limit (bytes/s, 0 = unlimited)", "number", None),
            ("up_limit", "Global Upload Limit (bytes/s, 0 = unlimited)", "number", None),
            ("alt_dl_limit", "Alternative Download Limit (bytes/s)", "number", None),
            ("alt_up_limit", "Alternative Upload Limit (bytes/s)", "number", None),
            ("limit_utp_rate", "Apply Rate Limit to uTP", "boolean", None),
            ("limit_tcp_overhead", "Apply Rate Limit to Transport Overhead", "boolean", None),
            ("limit_lan_peers", "Apply Rate Limit to Peers on LAN", "boolean", None),
            ("scheduler_enabled", "Enable Bandwidth Scheduler", "boolean", None),
        ],
    ),
    (
        "qbit_bittorrent",
        "BitTorrent",
        [
            ("dht", "Enable DHT (Decentralized Network)", "boolean", None),
            ("pex", "Enable Peer Exchange (PeX)", "boolean", None),
            ("lsd", "Enable Local Peer Discovery (LSD)", "boolean", None),
            ("anonymous_mode", "Enable Anonymous Mode", "boolean", None),
            ("queueing_enabled", "Torrent Queueing", "boolean", None),
            ("max_active_downloads", "Max Active Downloads", "number", None),
            ("max_active_uploads", "Max Active Uploads", "number", None),
            ("max_active_torrents", "Max Active Torrents", "number", None),
            ("max_ratio_enabled", "Enable Max Share Ratio", "boolean", None),
            ("max_ratio", "Max Share Ratio", "number", None),
            ("max_seeding_time_enabled", "Enable Max Seeding Time", "boolean", None),
            ("max_seeding_time", "Max Seeding Time (minutes)", "number", None),
        ],
    ),
    (
        "qbit_webui",
        "Web UI",
        [
            ("web_ui_port", "Web UI Port", "number", None),
            ("web_ui_username", "Web UI Username", "text", None),
            ("bypass_local_auth", "Bypass Auth for Localhost", "boolean", None),
            ("bypass_auth_subnet_whitelist_enabled", "Bypass Auth for Whitelisted Subnets", "boolean", None),
            ("bypass_auth_subnet_whitelist", "Whitelisted Subnets (comma-separated)", "text", None),
            ("web_ui_csrf_protection_enabled", "Enable CSRF Protection", "boolean", None),
            ("web_ui_host_header_validation_enabled", "Enable Host Header Validation", "boolean", None),
        ],
    ),
]


async def _qbit_settings(base: str) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=10.0) as client:
        await login_qbittorrent(client, base)
        prefs_r, cats_r, tags_r = await asyncio.gather(
            client.get(f"{base}/api/v2/app/preferences"),
            client.get(f"{base}/api/v2/torrents/categories"),
            client.get(f"{base}/api/v2/torrents/tags"),
        )
    if prefs_r.status_code in (401, 403):
        return {
            "adapter": "qbittorrent",
            "service_id": "qbittorrent",
            "message": f"qBittorrent authentication required (HTTP {prefs_r.status_code}). Configure POS_QBITTORRENT_USERNAME/PASSWORD or enable Docker subnet auth bypass in qBittorrent Web UI.",
            "sections": [],
        }
    prefs = prefs_r.json() if prefs_r.status_code == 200 and isinstance(prefs_r.json(), dict) else {}
    cats = cats_r.json() if cats_r.status_code == 200 else {}
    tags = tags_r.json() if tags_r.status_code == 200 and isinstance(tags_r.json(), list) else []

    grouped_keys: set[str] = set()
    sections: list[dict[str, Any]] = []
    for sec_id, label, specs in _QBIT_GROUPS:
        for k, _, _, _ in specs:
            grouped_keys.add(k)
        sections.append(
            {
                "id": sec_id,
                "label": label,
                "kind": "form",
                "fields": _dict_to_fields(prefs, specs=specs, include_extra=False) if prefs else [],
                "raw": {k: prefs[k] for k, _, _, _ in specs if k in prefs},
            }
        )

    # All remaining scalar preferences from qBittorrent (Advanced / RSS / Proxy / Scheduling / Logging / etc.)
    if prefs:
        extra_fields = _dict_to_fields(prefs, exclude=grouped_keys, include_extra=True)
        if extra_fields:
            sections.append(
                {
                    "id": "qbit_advanced",
                    "label": "Advanced & Other Preferences",
                    "kind": "form",
                    "description": "Every remaining native qBittorrent preference (RSS, proxy, disk cache, scheduler, logging).",
                    "fields": extra_fields,
                    "raw": {f["key"]: prefs[f["key"]] for f in extra_fields if f["key"] in prefs},
                }
            )

    # Categories collection
    cat_items = []
    if isinstance(cats, dict):
        for name, c in cats.items():
            save_path = c.get("savePath", "") if isinstance(c, dict) else ""
            cat_items.append(
                {
                    "id": name,
                    "title": name,
                    "subtitle": save_path or "(default save path)",
                    "fields": [
                        {"key": "category", "label": "Category", "type": "text", "value": name},
                        {"key": "savePath", "label": "Save Path", "type": "text", "value": save_path},
                    ],
                    "raw": {"category": name, "savePath": save_path},
                }
            )
    sections.append(
        {
            "id": "qbit_categories",
            "label": "Categories",
            "kind": "collection",
            "canCreate": True,
            "canDelete": True,
            "canTest": False,
            "canToggle": False,
            "items": cat_items,
            "createFields": [
                {"key": "category", "label": "Category Name", "type": "text", "value": ""},
                {"key": "savePath", "label": "Save Path", "type": "text", "value": ""},
            ],
        }
    )

    sections.append(
        {
            "id": "qbit_tags",
            "label": "Tags",
            "kind": "collection",
            "canCreate": True,
            "canDelete": True,
            "canTest": False,
            "canToggle": False,
            "items": [
                {
                    "id": str(t),
                    "title": str(t),
                    "subtitle": "Torrent tag",
                    "fields": [{"key": "tags", "label": "Tag Name", "type": "text", "value": str(t)}],
                    "raw": {"tags": str(t)},
                }
                for t in tags
            ],
            "createFields": [{"key": "tags", "label": "Tag Name(s) (comma-separated)", "type": "text", "value": ""}],
        }
    )

    return {"adapter": "qbittorrent", "service_id": "qbittorrent", "sections": sections}


async def _qbit_save_section(base: str, section_id: str, values: dict[str, Any]) -> dict[str, Any]:
    import json

    async with httpx.AsyncClient(timeout=10.0) as client:
        await login_qbittorrent(client, base)
        r = await client.post(
            f"{base}/api/v2/app/setPreferences",
            data={"json": json.dumps(values)},
            headers={"Referer": base},
        )
    if r.status_code == 200:
        return {"ok": True, "message": f"Saved {section_id} preferences"}
    if r.status_code in (401, 403):
        return {"ok": False, "message": f"qBittorrent auth failed (HTTP {r.status_code}) — configure POS_QBITTORRENT_USERNAME/PASSWORD or subnet bypass."}
    return {"ok": False, "message": f"Failed to save preferences (HTTP {r.status_code})"}


async def _qbit_mutate_item(
    base: str, section_id: str, op: str, item_id: str | None, payload: dict[str, Any]
) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=10.0) as client:
        await login_qbittorrent(client, base)
        if section_id == "qbit_categories":
            if op == "create":
                r = await client.post(
                    f"{base}/api/v2/torrents/createCategory",
                    data={"category": payload.get("category", ""), "savePath": payload.get("savePath", "")},
                    headers={"Referer": base},
                )
                return {"ok": r.status_code == 200, "message": "Category created" if r.status_code == 200 else f"HTTP {r.status_code}"}
            if op == "update":
                r = await client.post(
                    f"{base}/api/v2/torrents/editCategory",
                    data={"category": payload.get("category") or item_id or "", "savePath": payload.get("savePath", "")},
                    headers={"Referer": base},
                )
                return {"ok": r.status_code == 200, "message": "Category updated" if r.status_code == 200 else f"HTTP {r.status_code}"}
            if op == "delete" and item_id:
                r = await client.post(
                    f"{base}/api/v2/torrents/removeCategories",
                    data={"categories": item_id},
                    headers={"Referer": base},
                )
                return {"ok": r.status_code == 200, "message": f"Removed category {item_id}" if r.status_code == 200 else f"HTTP {r.status_code}"}
            return {"ok": False, "message": "Invalid category operation"}
        if section_id == "qbit_tags":
            if op == "create":
                tags_val = str(payload.get("tags") or payload.get("name") or "").strip()
                if not tags_val:
                    return {"ok": False, "message": "Tag name is required"}
                r = await client.post(f"{base}/api/v2/torrents/createTags", data={"tags": tags_val}, headers={"Referer": base})
                return {"ok": r.status_code == 200, "message": f"Created tag(s): {tags_val}" if r.status_code == 200 else f"HTTP {r.status_code}"}
            if op == "delete" and item_id:
                r = await client.post(f"{base}/api/v2/torrents/deleteTags", data={"tags": item_id}, headers={"Referer": base})
                return {"ok": r.status_code == 200, "message": f"Deleted tag {item_id}" if r.status_code == 200 else f"HTTP {r.status_code}"}
            return {"ok": False, "message": "Invalid tag operation"}
    return {"ok": False, "message": f"Unsupported section {section_id}"}


async def _qbit_system(base: str) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=10.0) as client:
        await login_qbittorrent(client, base)
        ver_r, webver_r, xfer_r, log_r = await asyncio.gather(
            client.get(f"{base}/api/v2/app/version"),
            client.get(f"{base}/api/v2/app/webapiVersion"),
            client.get(f"{base}/api/v2/transfer/info"),
            client.get(f"{base}/api/v2/log/main?last_known_id=-1"),
        )
    health: list[dict[str, Any]] = []
    if ver_r.status_code in (401, 403):
        health.append(
            {
                "source": "qBittorrent Auth",
                "type": "error",
                "message": f"Authentication required (HTTP {ver_r.status_code}). Configure POS_QBITTORRENT_USERNAME/PASSWORD or enable Docker subnet auth bypass.",
            }
        )
    xfer = xfer_r.json() if xfer_r.status_code == 200 else {}
    logs = log_r.json() if log_r.status_code == 200 else []
    events = [
        {"time": str(l.get("timestamp", "")), "level": str(l.get("type", "info")), "logger": "qBittorrent", "message": str(l.get("message", ""))}
        for l in (logs[-30:] if isinstance(logs, list) else [])
    ]
    return {
        "adapter": "qbittorrent",
        "service_id": "qbittorrent",
        "status": {
            "version": ver_r.text.strip() if ver_r.status_code == 200 else "auth required",
            "webapiVersion": webver_r.text.strip() if webver_r.status_code == 200 else "auth required",
            "connectionStatus": xfer.get("connection_status", "unknown"),
            "dhtNodes": xfer.get("dht_nodes", 0),
        },
        "health": health,
        "disks": [],
        "tasks": [],
        "backups": [],
        "updates": [],
        "events": list(reversed(events)),
        "actions": [
            {"id": "toggle_alt_speed", "label": "Toggle Alt Speed Limits"},
            {"id": "pause_all", "label": "Pause All Torrents"},
            {"id": "resume_all", "label": "Resume All Torrents"},
        ],
    }


async def _qbit_system_action(base: str, action: str) -> dict[str, Any]:
    ep = {
        "toggle_alt_speed": "/api/v2/transfer/toggleSpeedLimitsMode",
        "pause_all": "/api/v2/torrents/pause",
        "resume_all": "/api/v2/torrents/resume",
    }.get(action)
    if not ep:
        return {"ok": False, "message": f"Unknown action {action}"}
    data = {"hashes": "all"} if action in ("pause_all", "resume_all") else None
    async with httpx.AsyncClient(timeout=10.0) as client:
        await login_qbittorrent(client, base)
        r = await client.post(f"{base}{ep}", data=data, headers={"Referer": base})
    return {"ok": r.status_code == 200, "message": f"Executed {action} (HTTP {r.status_code})"}


# ---------------- JELLYFIN SUITE ----------------

_JELLYFIN_COLLECTION_TYPES = [
    "books",
    "movies",
    "tvshows",
    "music",
    "musicvideos",
    "homevideos",
    "boxsets",
    "mixed",
]


def _jf_parse_paths(raw_paths: Any) -> list[str]:
    if isinstance(raw_paths, list):
        parts = [str(p).strip() for p in raw_paths]
    else:
        text = str(raw_paths or "").replace("\r\n", "\n").replace("\n", ",")
        parts = [p.strip() for p in text.split(",")]
    seen: set[str] = set()
    out: list[str] = []
    for p in parts:
        if p and p not in seen:
            seen.add(p)
            out.append(p)
    return out


def _jf_repo_id(repo: dict[str, Any]) -> str:
    raw = f"{repo.get('Name', '')}|{repo.get('Url', '')}".encode("utf-8", errors="ignore")
    return hashlib.sha1(raw).hexdigest()[:12]


def _jf_normalize_guid(val: Any) -> str:
    return str(val or "").strip().lower().replace("-", "")


async def _jellyfin_settings(base: str, key: str) -> dict[str, Any]:
    headers = {"Authorization": f'MediaBrowser Token="{key}"'}
    if not key or not base:
        return {"adapter": "jellyfin", "service_id": "jellyfin", "sections": [], "api_prompt": _build_api_prompt("jellyfin")}

    async with httpx.AsyncClient(timeout=15.0) as client:
        results = await asyncio.gather(
            client.get(f"{base}/System/Configuration", headers=headers),
            client.get(f"{base}/System/Configuration/Encoding", headers=headers),
            client.get(f"{base}/Library/VirtualFolders", headers=headers),
            client.get(f"{base}/Users", headers=headers),
            client.get(f"{base}/Plugins", headers=headers),
            client.get(f"{base}/Packages", headers=headers),
            client.get(f"{base}/Repositories", headers=headers),
            return_exceptions=True,
        )

    def _ok_resp(idx: int) -> httpx.Response | None:
        r = results[idx]
        return r if isinstance(r, httpx.Response) else None

    cfg_r = _ok_resp(0)
    enc_r = _ok_resp(1)
    lib_r = _ok_resp(2)
    usr_r = _ok_resp(3)
    plg_r = _ok_resp(4)
    pkg_r = _ok_resp(5)
    rep_r = _ok_resp(6)

    if cfg_r is not None and cfg_r.status_code in (401, 403):
        return {
            "adapter": "jellyfin",
            "service_id": "jellyfin",
            "sections": [],
            "api_prompt": _build_api_prompt("jellyfin", "Current key was rejected (HTTP 401)."),
        }

    sections: list[dict[str, Any]] = []
    if cfg_r is not None and cfg_r.status_code == 200:
        cfg = cfg_r.json()
        sections.append(
            {
                "id": "jf_general",
                "label": "General & Server",
                "kind": "form",
                "fields": _dict_to_fields(
                    cfg,
                    specs=[
                        ("ServerName", "Server Name", "text", None),
                        ("UICulture", "UI Language", "text", None),
                        ("PreferredMetadataLanguage", "Metadata Language", "text", None),
                        ("MetadataCountryCode", "Metadata Country", "text", None),
                        ("LibraryScanFanoutConcurrency", "Library Scan Parallelism", "number", None),
                        ("ParallelImageEncodingLimit", "Parallel Image Encoding Limit", "number", None),
                        ("EnableMetrics", "Enable Prometheus Metrics", "boolean", None),
                        ("CachePath", "Cache Path", "text", None),
                    ],
                ),
                "raw": cfg,
            }
        )

    if enc_r is not None and enc_r.status_code == 200:
        enc = enc_r.json()
        sections.append(
            {
                "id": "jf_encoding",
                "label": "Playback & Transcoding",
                "kind": "form",
                "fields": _dict_to_fields(
                    enc,
                    specs=[
                        ("HardwareAccelerationType", "Hardware Acceleration", "select", ["none", "qsv", "vaapi", "nvenc", "amf", "videotoolbox"]),
                        ("EnableHardwareEncoding", "Enable Hardware Encoding", "boolean", None),
                        ("EnableTonemapping", "Enable HDR Tone Mapping", "boolean", None),
                        ("EnableThrottling", "Throttle Transcodes", "boolean", None),
                        ("ThrottleDelaySeconds", "Throttle Delay (s)", "number", None),
                        ("TranscodingTempPath", "Transcode Temp Path", "text", None),
                        ("H264Crf", "H.264 CRF", "number", None),
                        ("H265Crf", "H.265 CRF", "number", None),
                    ],
                ),
                "raw": enc,
            }
        )

    if lib_r is not None and lib_r.status_code == 200:
        libs = lib_r.json()
        sections.append(
            {
                "id": "jf_libraries",
                "label": "Libraries",
                "kind": "collection",
                "description": "Add, edit, or remove Jellyfin media libraries (Movies, Shows, Books/Audiobooks/Manga, Music, etc.).",
                "canCreate": True,
                "canDelete": True,
                "canTest": False,
                "canToggle": False,
                "createFields": [
                    {
                        "key": "name",
                        "label": "Library Name",
                        "type": "text",
                        "value": "",
                        "help": "Display name in Jellyfin (e.g. Audiobooks, Manga, Movies).",
                    },
                    {
                        "key": "collectionType",
                        "label": "Content Type",
                        "type": "select",
                        "value": "books",
                        "options": _JELLYFIN_COLLECTION_TYPES,
                        "help": "Use 'books' for audiobooks, comics, or manga.",
                    },
                    {
                        "key": "paths",
                        "label": "Folder Paths",
                        "type": "text",
                        "value": "",
                        "help": "Container path(s), comma-separated (e.g. /media/audiobooks or /media/manga).",
                    },
                    {
                        "key": "refreshLibrary",
                        "label": "Scan Library Immediately",
                        "type": "boolean",
                        "value": True,
                        "help": "Trigger a Jellyfin library scan right after adding.",
                    },
                ],
                "items": [
                    {
                        "id": str(l.get("ItemId") or l.get("Name")),
                        "title": str(l.get("Name", "Library")),
                        "subtitle": f"{l.get('CollectionType') or 'mixed'} · {', '.join(l.get('Locations') or [])}",
                        "badges": [str(l.get("CollectionType") or "mixed")],
                        "fields": [
                            {"key": "name", "label": "Library Name", "type": "text", "value": str(l.get("Name", ""))},
                            {
                                "key": "paths",
                                "label": "Folder Paths",
                                "type": "text",
                                "value": ", ".join(str(p) for p in (l.get("Locations") or [])),
                                "help": "Comma-separated container paths. Added or removed paths sync directly to Jellyfin.",
                            },
                            {
                                "key": "refreshLibrary",
                                "label": "Scan After Saving",
                                "type": "boolean",
                                "value": True,
                            },
                        ],
                        "raw": l,
                    }
                    for l in (libs if isinstance(libs, list) else [])
                ],
            }
        )

    if usr_r is not None and usr_r.status_code == 200:
        users = usr_r.json()
        sections.append(
            {
                "id": "jf_users",
                "label": "Users",
                "kind": "collection",
                "canCreate": False,
                "canDelete": False,
                "canTest": False,
                "canToggle": False,
                "items": [
                    {
                        "id": str(u.get("Id")),
                        "title": str(u.get("Name", "User")),
                        "subtitle": "Administrator" if (u.get("Policy") or {}).get("IsAdministrator") else "Standard User",
                        "enabled": not bool((u.get("Policy") or {}).get("IsDisabled")),
                        "fields": _dict_to_fields(u.get("Policy") or {}),
                        "raw": u,
                    }
                    for u in (users if isinstance(users, list) else [])
                ],
            }
        )

    if plg_r is not None and plg_r.status_code == 200:
        plugins = plg_r.json() if isinstance(plg_r.json(), list) else []
        installed_guids = {_jf_normalize_guid(p.get("Id")) for p in plugins if isinstance(p, dict)}
        installed_names = {str(p.get("Name") or "").strip().lower() for p in plugins if isinstance(p, dict)}

        catalog_templates: list[dict[str, Any]] = []
        if pkg_r is not None and pkg_r.status_code == 200:
            pkgs = pkg_r.json()
            if isinstance(pkgs, list):
                sorted_pkgs = sorted(
                    (p for p in pkgs if isinstance(p, dict) and p.get("name")),
                    key=lambda p: str(p.get("name") or "").lower(),
                )
                for pkg in sorted_pkgs:
                    pkg_name = str(pkg.get("name") or "").strip()
                    pkg_guid = str(pkg.get("guid") or "").strip()
                    pkg_cat = str(pkg.get("category") or "Plugin").strip()
                    pkg_owner = str(pkg.get("owner") or "").strip()
                    pkg_desc = str(pkg.get("overview") or pkg.get("description") or "").strip()
                    raw_versions = pkg.get("versions") if isinstance(pkg.get("versions"), list) else []
                    versions = [
                        str(v.get("version"))
                        for v in raw_versions
                        if isinstance(v, dict) and v.get("version")
                    ]
                    repo_url = ""
                    if raw_versions and isinstance(raw_versions[0], dict):
                        repo_url = str(raw_versions[0].get("repositoryUrl") or "")
                    is_installed = (
                        (_jf_normalize_guid(pkg_guid) in installed_guids and bool(pkg_guid))
                        or pkg_name.lower() in installed_names
                    )
                    sub_parts = [pkg_cat]
                    if pkg_owner:
                        sub_parts.append(pkg_owner)
                    if is_installed:
                        sub_parts.append("Installed")
                    catalog_templates.append(
                        {
                            "id": pkg_guid or pkg_name,
                            "title": pkg_name,
                            "subtitle": " · ".join(sub_parts),
                            "fields": [
                                {
                                    "key": "name",
                                    "label": "Plugin Name",
                                    "type": "text",
                                    "value": pkg_name,
                                    "help": pkg_desc[:220] if pkg_desc else None,
                                },
                                {
                                    "key": "version",
                                    "label": "Version",
                                    "type": "select",
                                    "value": "latest",
                                    "options": ["latest", *versions],
                                    "help": "Leave as 'latest' to install the newest compatible version.",
                                },
                                {
                                    "key": "assemblyGuid",
                                    "label": "Plugin GUID",
                                    "type": "text",
                                    "value": pkg_guid,
                                    "help": "Auto-filled from the Jellyfin catalog.",
                                },
                            ],
                            "raw": {
                                "name": pkg_name,
                                "assemblyGuid": pkg_guid,
                                "repositoryUrl": repo_url,
                            },
                        }
                    )

        plugin_sec: dict[str, Any] = {
            "id": "jf_plugins",
            "label": "Plugins",
            "kind": "collection",
            "description": "Install plugins from your Jellyfin catalog, toggle them on/off, or uninstall them. Restart Jellyfin after installing or removing a plugin.",
            "canCreate": True,
            "canDelete": True,
            "canTest": False,
            "canToggle": True,
            "createFields": [
                {
                    "key": "name",
                    "label": "Plugin Name",
                    "type": "text",
                    "value": "",
                    "help": "Exact plugin name from a configured Jellyfin repository (e.g. Bookshelf).",
                },
                {
                    "key": "version",
                    "label": "Version (optional)",
                    "type": "text",
                    "value": "",
                    "help": "Leave blank to install the latest compatible version.",
                },
                {
                    "key": "assemblyGuid",
                    "label": "Plugin GUID (optional)",
                    "type": "text",
                    "value": "",
                },
            ],
            "items": [
                {
                    "id": str(p.get("Id")),
                    "title": str(p.get("Name", "Plugin")),
                    "subtitle": f"v{p.get('Version', '?')} · {p.get('Status') or 'Active'}",
                    "enabled": str(p.get("Status") or "").lower() != "disabled",
                    "badges": [
                        f"v{p.get('Version', '?')}",
                        *(["Restart Required"] if str(p.get("Status") or "").lower() == "restart" else []),
                    ],
                    "fields": _dict_to_fields(p),
                    "raw": p,
                }
                for p in plugins
                if isinstance(p, dict)
            ],
        }
        if catalog_templates:
            plugin_sec["createTemplates"] = catalog_templates
        sections.append(plugin_sec)

    if rep_r is not None and rep_r.status_code == 200:
        repos = rep_r.json() if isinstance(rep_r.json(), list) else []
        sections.append(
            {
                "id": "jf_plugin_repos",
                "label": "Plugin Repositories",
                "kind": "collection",
                "description": "Add third-party Jellyfin plugin repository manifest URLs (e.g. AniList, Intro Skipper) to expand the installable plugin catalog.",
                "canCreate": True,
                "canDelete": True,
                "canTest": False,
                "canToggle": True,
                "createFields": [
                    {
                        "key": "Name",
                        "label": "Repository Name",
                        "type": "text",
                        "value": "",
                        "help": "Friendly name for this plugin repository.",
                    },
                    {
                        "key": "Url",
                        "label": "Manifest URL",
                        "type": "text",
                        "value": "",
                        "help": "Direct URL to the repository manifest.json.",
                    },
                    {
                        "key": "Enabled",
                        "label": "Enabled",
                        "type": "boolean",
                        "value": True,
                    },
                ],
                "items": [
                    {
                        "id": _jf_repo_id(r),
                        "title": str(r.get("Name") or "Repository"),
                        "subtitle": str(r.get("Url") or ""),
                        "enabled": bool(r.get("Enabled", True)),
                        "fields": [
                            {"key": "Name", "label": "Repository Name", "type": "text", "value": str(r.get("Name") or "")},
                            {"key": "Url", "label": "Manifest URL", "type": "text", "value": str(r.get("Url") or "")},
                            {"key": "Enabled", "label": "Enabled", "type": "boolean", "value": bool(r.get("Enabled", True))},
                        ],
                        "raw": r,
                    }
                    for r in repos
                    if isinstance(r, dict)
                ],
            }
        )

    return {"adapter": "jellyfin", "service_id": "jellyfin", "sections": sections}


async def _jellyfin_save_section(base: str, key: str, section_id: str, values: dict[str, Any]) -> dict[str, Any]:
    headers = {"Authorization": f'MediaBrowser Token="{key}"'}
    ep = "/System/Configuration" if section_id == "jf_general" else "/System/Configuration/Encoding" if section_id == "jf_encoding" else None
    if not ep:
        return {"ok": False, "message": f"Unknown Jellyfin section {section_id}"}
    async with httpx.AsyncClient(timeout=10.0) as client:
        cur = await client.get(f"{base}{ep}", headers=headers)
        if cur.status_code != 200:
            return {"ok": False, "message": f"Failed to read config (HTTP {cur.status_code})"}
        merged = {**cur.json(), **values}
        r = await client.post(f"{base}{ep}", headers=headers, json=merged)
        return {"ok": r.status_code in (200, 204), "message": f"Saved {section_id}" if r.status_code in (200, 204) else f"HTTP {r.status_code}"}


async def _jellyfin_mutate_item(
    base: str, key: str, section_id: str, op: str, item_id: str | None, payload: dict[str, Any]
) -> dict[str, Any]:
    headers = {"Authorization": f'MediaBrowser Token="{key}"'}
    raw = payload.get("raw") if isinstance(payload.get("raw"), dict) else payload

    if section_id == "jf_libraries":
        async with httpx.AsyncClient(timeout=15.0) as client:
            if op == "create":
                name = str(raw.get("name") or raw.get("Name") or "").strip()
                if not name:
                    return {"ok": False, "message": "Library name is required."}
                collection_type = str(raw.get("collectionType") or raw.get("CollectionType") or "").strip().lower()
                paths = _jf_parse_paths(raw.get("paths") if "paths" in raw else raw.get("Locations"))
                refresh = bool(raw.get("refreshLibrary", True))
                params: list[tuple[str, str]] = [
                    ("name", name),
                    ("refreshLibrary", "true" if refresh else "false"),
                ]
                if collection_type and collection_type != "mixed":
                    params.append(("collectionType", collection_type))
                for p in paths:
                    params.append(("paths", p))
                body: dict[str, Any] = {}
                if paths:
                    body["LibraryOptions"] = {"PathInfos": [{"Path": p} for p in paths]}
                r = await client.post(f"{base}/Library/VirtualFolders", headers=headers, params=params, json=body)
                if r.status_code in (200, 204):
                    return {"ok": True, "message": f"Created Jellyfin library '{name}'."}
                return {"ok": False, "message": f"Failed to create library '{name}' (HTTP {r.status_code}): {r.text[:200]}"}

            libs_r = await client.get(f"{base}/Library/VirtualFolders", headers=headers)
            libs = libs_r.json() if libs_r.status_code == 200 and isinstance(libs_r.json(), list) else []
            target = next(
                (
                    l for l in libs
                    if isinstance(l, dict) and (str(l.get("ItemId") or "") == str(item_id) or str(l.get("Name") or "") == str(item_id))
                ),
                None,
            )

            if op == "delete" and item_id:
                lib_name = str((target or {}).get("Name") or item_id)
                r = await client.delete(
                    f"{base}/Library/VirtualFolders",
                    headers=headers,
                    params={"name": lib_name, "refreshLibrary": "true"},
                )
                if r.status_code in (200, 204):
                    return {"ok": True, "message": f"Removed library '{lib_name}'."}
                return {"ok": False, "message": f"Failed to remove library '{lib_name}' (HTTP {r.status_code}): {r.text[:200]}"}

            if op == "update" and item_id:
                if not target:
                    return {"ok": False, "message": "Library not found in Jellyfin."}
                cur_name = str(target.get("Name") or "")
                cur_paths = [str(p) for p in (target.get("Locations") or []) if p]
                new_name = str(raw.get("name") or raw.get("Name") or cur_name).strip()
                refresh = bool(raw.get("refreshLibrary", True))
                active_name = cur_name

                if new_name and new_name != cur_name:
                    ren_r = await client.post(
                        f"{base}/Library/VirtualFolders/Name",
                        headers=headers,
                        params={"name": cur_name, "newName": new_name, "refreshLibrary": "false"},
                    )
                    if ren_r.status_code not in (200, 204):
                        return {"ok": False, "message": f"Failed to rename library (HTTP {ren_r.status_code}): {ren_r.text[:200]}"}
                    active_name = new_name

                if "paths" in raw or "Locations" in raw:
                    desired_paths = _jf_parse_paths(raw.get("paths") if "paths" in raw else raw.get("Locations"))
                    to_add = [p for p in desired_paths if p not in cur_paths]
                    to_remove = [p for p in cur_paths if p not in desired_paths]
                    for p in to_add:
                        add_r = await client.post(
                            f"{base}/Library/VirtualFolders/Paths",
                            headers=headers,
                            params={"refreshLibrary": "true" if refresh else "false"},
                            json={"Name": active_name, "Path": p},
                        )
                        if add_r.status_code not in (200, 204):
                            return {"ok": False, "message": f"Failed to add path '{p}' (HTTP {add_r.status_code}): {add_r.text[:200]}"}
                    for p in to_remove:
                        rem_r = await client.delete(
                            f"{base}/Library/VirtualFolders/Paths",
                            headers=headers,
                            params={"name": active_name, "path": p, "refreshLibrary": "true" if refresh else "false"},
                        )
                        if rem_r.status_code not in (200, 204):
                            return {"ok": False, "message": f"Failed to remove path '{p}' (HTTP {rem_r.status_code}): {rem_r.text[:200]}"}

                return {"ok": True, "message": f"Updated library '{active_name}'."}

    if section_id == "jf_plugins":
        async with httpx.AsyncClient(timeout=30.0) as client:
            if op == "create":
                base_tpl = payload.get("__base__") if isinstance(payload.get("__base__"), dict) else {}
                name = str(raw.get("name") or base_tpl.get("name") or "").strip()
                if not name:
                    return {"ok": False, "message": "Plugin name is required."}
                guid = str(raw.get("assemblyGuid") or base_tpl.get("assemblyGuid") or "").strip()
                version = str(raw.get("version") or "").strip()
                repo_url = str(raw.get("repositoryUrl") or base_tpl.get("repositoryUrl") or "").strip()
                params_dict: dict[str, str] = {}
                if guid:
                    params_dict["assemblyGuid"] = guid
                if version and version.lower() != "latest":
                    params_dict["version"] = version
                if repo_url:
                    params_dict["repositoryUrl"] = repo_url
                r = await client.post(
                    f"{base}/Packages/Installed/{quote(name, safe='')}",
                    headers=headers,
                    params=params_dict,
                )
                if r.status_code in (200, 204):
                    return {"ok": True, "message": f"Installed plugin '{name}'. Restart Jellyfin to activate it."}
                return {"ok": False, "message": f"Failed to install '{name}' (HTTP {r.status_code}): {r.text[:200]}"}

            plg_r = await client.get(f"{base}/Plugins", headers=headers)
            plugins = plg_r.json() if plg_r.status_code == 200 and isinstance(plg_r.json(), list) else []
            plugin = next(
                (p for p in plugins if isinstance(p, dict) and str(p.get("Id") or "") == str(item_id)),
                None,
            )

            if op == "update" and item_id:
                if not plugin:
                    return {"ok": False, "message": "Plugin not found in Jellyfin."}
                if "enabled" in raw or "enable" in raw:
                    want_enabled = bool(raw.get("enabled") if "enabled" in raw else raw.get("enable"))
                    version = str(plugin.get("Version") or "")
                    action_seg = "Enable" if want_enabled else "Disable"
                    r = await client.post(
                        f"{base}/Plugins/{quote(str(item_id), safe='')}/{quote(version, safe='')}/{action_seg}",
                        headers=headers,
                    )
                    if r.status_code in (200, 204):
                        state_word = "Enabled" if want_enabled else "Disabled"
                        return {"ok": True, "message": f"{state_word} plugin '{plugin.get('Name')}'. Restart Jellyfin to apply."}
                    return {"ok": False, "message": f"Failed to update plugin (HTTP {r.status_code}): {r.text[:200]}"}
                return {"ok": False, "message": "Use the toggle switch to enable/disable or delete to uninstall a plugin."}

            if op == "delete" and item_id:
                version = str((plugin or {}).get("Version") or "")
                pname = str((plugin or {}).get("Name") or item_id)
                if version:
                    r = await client.delete(
                        f"{base}/Plugins/{quote(str(item_id), safe='')}/{quote(version, safe='')}",
                        headers=headers,
                    )
                    if r.status_code in (404, 405):
                        r = await client.delete(f"{base}/Plugins/{quote(str(item_id), safe='')}", headers=headers)
                else:
                    r = await client.delete(f"{base}/Plugins/{quote(str(item_id), safe='')}", headers=headers)
                if r.status_code in (200, 204):
                    return {"ok": True, "message": f"Uninstalled plugin '{pname}'. Restart Jellyfin to complete removal."}
                return {"ok": False, "message": f"Failed to uninstall '{pname}' (HTTP {r.status_code}): {r.text[:200]}"}

    if section_id == "jf_plugin_repos":
        async with httpx.AsyncClient(timeout=15.0) as client:
            cur_r = await client.get(f"{base}/Repositories", headers=headers)
            if cur_r.status_code != 200 or not isinstance(cur_r.json(), list):
                return {"ok": False, "message": f"Failed to read Jellyfin repositories (HTTP {cur_r.status_code})"}
            repos: list[dict[str, Any]] = [r for r in cur_r.json() if isinstance(r, dict)]

            if op == "create":
                name = str(raw.get("Name") or raw.get("name") or "").strip()
                url = str(raw.get("Url") or raw.get("url") or "").strip()
                enabled = bool(raw.get("Enabled", True))
                if not name or not url:
                    return {"ok": False, "message": "Repository Name and Manifest URL are required."}
                if not (url.startswith("http://") or url.startswith("https://")):
                    return {"ok": False, "message": "Manifest URL must start with http:// or https://."}
                repos.append({"Name": name, "Url": url, "Enabled": enabled})
                r = await client.post(f"{base}/Repositories", headers=headers, json=repos)
                if r.status_code in (200, 204):
                    return {"ok": True, "message": f"Added plugin repository '{name}'."}
                return {"ok": False, "message": f"Failed to add repository (HTTP {r.status_code}): {r.text[:200]}"}

            if op == "update" and item_id:
                found = False
                for repo in repos:
                    if _jf_repo_id(repo) == item_id:
                        found = True
                        if "Name" in raw or "name" in raw:
                            repo["Name"] = str(raw.get("Name") or raw.get("name") or repo.get("Name") or "").strip()
                        if "Url" in raw or "url" in raw:
                            repo["Url"] = str(raw.get("Url") or raw.get("url") or repo.get("Url") or "").strip()
                        if "Enabled" in raw:
                            repo["Enabled"] = bool(raw["Enabled"])
                        elif "enabled" in raw:
                            repo["Enabled"] = bool(raw["enabled"])
                        elif "enable" in raw:
                            repo["Enabled"] = bool(raw["enable"])
                        break
                if not found:
                    return {"ok": False, "message": "Plugin repository not found."}
                r = await client.post(f"{base}/Repositories", headers=headers, json=repos)
                if r.status_code in (200, 204):
                    return {"ok": True, "message": "Updated plugin repository."}
                return {"ok": False, "message": f"Failed to update repository (HTTP {r.status_code}): {r.text[:200]}"}

            if op == "delete" and item_id:
                new_repos = [repo for repo in repos if _jf_repo_id(repo) != item_id]
                if len(new_repos) == len(repos):
                    return {"ok": False, "message": "Plugin repository not found."}
                r = await client.post(f"{base}/Repositories", headers=headers, json=new_repos)
                if r.status_code in (200, 204):
                    return {"ok": True, "message": "Removed plugin repository."}
                return {"ok": False, "message": f"Failed to remove repository (HTTP {r.status_code}): {r.text[:200]}"}

    if section_id == "jf_users" and op == "update" and item_id:
        async with httpx.AsyncClient(timeout=10.0) as client:
            cur = await client.get(f"{base}/Users/{item_id}", headers=headers)
            if cur.status_code != 200:
                return {"ok": False, "message": f"User not found (HTTP {cur.status_code})"}
            policy = {**(cur.json().get("Policy") or {}), **payload}
            r = await client.post(f"{base}/Users/{item_id}/Policy", headers=headers, json=policy)
            return {"ok": r.status_code in (200, 204), "message": "Updated user policy" if r.status_code in (200, 204) else f"HTTP {r.status_code}"}
    return {"ok": False, "message": f"Operation '{op}' not supported on {section_id}"}


async def _jellyfin_system(base: str, key: str) -> dict[str, Any]:
    headers = {"Authorization": f'MediaBrowser Token="{key}"'}
    async with httpx.AsyncClient(timeout=10.0) as client:
        info_r, tasks_r, act_r = await asyncio.gather(
            client.get(f"{base}/System/Info", headers=headers),
            client.get(f"{base}/ScheduledTasks", headers=headers),
            client.get(f"{base}/System/ActivityLog/Entries?limit=30", headers=headers),
        )
    info = info_r.json() if info_r.status_code == 200 else {}
    tasks = tasks_r.json() if tasks_r.status_code == 200 else []
    act = act_r.json() if act_r.status_code == 200 else {}
    events = [
        {
            "time": str(e.get("Date", "")),
            "level": str(e.get("Severity", "Information")),
            "logger": str(e.get("Type", "Activity")),
            "message": str(e.get("Name", "")),
        }
        for e in (act.get("Items") or [])
    ]
    return {
        "adapter": "jellyfin",
        "service_id": "jellyfin",
        "status": {
            "serverName": info.get("ServerName"),
            "version": info.get("Version"),
            "operatingSystem": info.get("OperatingSystem"),
            "hasPendingRestart": info.get("HasPendingRestart"),
        },
        "health": [],
        "disks": [],
        "tasks": [
            {
                "id": t.get("Id"),
                "name": t.get("Name"),
                "taskName": t.get("Id"),
                "state": t.get("State"),
                "lastExecution": (t.get("LastExecutionResult") or {}).get("EndTimeUtc"),
            }
            for t in (tasks if isinstance(tasks, list) else [])
        ],
        "backups": [],
        "updates": [],
        "events": events,
        "actions": [
            {"id": "scan_libraries", "label": "Scan All Libraries"},
            {"id": "restart_app", "label": "Restart Jellyfin"},
        ],
    }


async def _jellyfin_system_action(base: str, key: str, action: str, payload: dict[str, Any]) -> dict[str, Any]:
    headers = {"Authorization": f'MediaBrowser Token="{key}"'}
    async with httpx.AsyncClient(timeout=10.0) as client:
        if action == "scan_libraries":
            r = await client.post(f"{base}/Library/Refresh", headers=headers)
            return {"ok": r.status_code in (200, 204), "message": "Library scan started"}
        if action == "restart_app":
            r = await client.post(f"{base}/System/Restart", headers=headers)
            return {"ok": r.status_code in (200, 204), "message": "Jellyfin restart triggered"}
        if action == "run_task" and payload.get("taskName"):
            r = await client.post(f"{base}/ScheduledTasks/Running/{payload['taskName']}", headers=headers)
            return {"ok": r.status_code in (200, 204), "message": "Scheduled task started"}
    return {"ok": False, "message": f"Unknown action {action}"}


# ---------------- SEERR SUITE ----------------


_SEERR_FORM_ENDPOINTS: dict[str, tuple[str, str]] = {
    "seerr_main": ("General", "/api/v1/settings/main"),
    "seerr_jellyfin": ("Jellyfin", "/api/v1/settings/jellyfin"),
    "seerr_plex": ("Plex", "/api/v1/settings/plex"),
    "seerr_tautulli": ("Tautulli", "/api/v1/settings/tautulli"),
    "seerr_notif_discord": ("Notifications: Discord", "/api/v1/settings/notifications/discord"),
    "seerr_notif_email": ("Notifications: Email", "/api/v1/settings/notifications/email"),
    "seerr_notif_webhook": ("Notifications: Webhook", "/api/v1/settings/notifications/webhook"),
}


async def _seerr_settings(base: str, key: str) -> dict[str, Any]:
    headers = {"X-Api-Key": key}
    if not key or not base:
        return {"adapter": "seerr", "service_id": "seerr", "sections": [], "api_prompt": _build_api_prompt("seerr")}
    form_keys = list(_SEERR_FORM_ENDPOINTS.keys())
    async with httpx.AsyncClient(timeout=10.0) as client:
        all_r = await asyncio.gather(
            *[client.get(f"{base}{_SEERR_FORM_ENDPOINTS[k][1]}", headers=headers) for k in form_keys],
            client.get(f"{base}/api/v1/settings/radarr", headers=headers),
            client.get(f"{base}/api/v1/settings/sonarr", headers=headers),
            client.get(f"{base}/api/v1/user?take=50", headers=headers),
            return_exceptions=True,
        )

    form_resps = all_r[: len(form_keys)]
    rad_r, son_r, usr_r = all_r[len(form_keys) :]
    if isinstance(form_resps[0], httpx.Response) and form_resps[0].status_code in (401, 403):
        return {
            "adapter": "seerr",
            "service_id": "seerr",
            "sections": [],
            "api_prompt": _build_api_prompt("seerr", f"Seerr rejected the API key (HTTP {form_resps[0].status_code})."),
        }

    sections: list[dict[str, Any]] = []
    for k, resp in zip(form_keys, form_resps):
        if isinstance(resp, httpx.Response) and resp.status_code == 200 and isinstance(resp.json(), dict):
            payload = resp.json()
            # Flatten nested `options` dict on notification agent payloads for clean UI editing
            if k.startswith("seerr_notif_") and isinstance(payload.get("options"), dict):
                flat = {kk: vv for kk, vv in payload.items() if kk != "options" and not isinstance(vv, (dict, list))}
                for ok_k, ok_v in payload["options"].items():
                    if not isinstance(ok_v, (dict, list)):
                        flat[f"options.{ok_k}"] = ok_v
                fields = _dict_to_fields(flat)
            else:
                fields = _dict_to_fields(payload)
            sections.append(
                {
                    "id": k,
                    "label": _SEERR_FORM_ENDPOINTS[k][0],
                    "kind": "form",
                    "fields": fields,
                    "raw": payload,
                }
            )

    for sec_id, label, resp in [
        ("seerr_radarr", "Radarr Servers", rad_r),
        ("seerr_sonarr", "Sonarr Servers", son_r),
    ]:
        if isinstance(resp, httpx.Response) and resp.status_code == 200:
            arr = resp.json()
            sections.append(
                {
                    "id": sec_id,
                    "label": label,
                    "kind": "collection",
                    "canCreate": True,
                    "canDelete": True,
                    "canTest": True,
                    "canToggle": False,
                    "items": [
                        {
                            "id": str(s.get("id")),
                            "title": str(s.get("name", f"Server #{s.get('id')}")),
                            "subtitle": f"{s.get('hostname')}:{s.get('port')} · {s.get('activeProfileName', '')}",
                            "fields": _dict_to_fields(
                                s,
                                specs=[
                                    ("minimumAvailability", "Minimum Availability", "select", _ARR_MIN_AVAIL_OPTIONS),
                                ]
                                if sec_id == "seerr_radarr"
                                else None,
                                exclude={"id"},
                            ),
                            "raw": s,
                        }
                        for s in (arr if isinstance(arr, list) else [])
                    ],
                    "createFields": [
                        {"key": "name", "label": "Name", "type": "text", "value": "Radarr" if sec_id == "seerr_radarr" else "Sonarr"},
                        {"key": "hostname", "label": "Hostname", "type": "text", "value": "radarr" if sec_id == "seerr_radarr" else "sonarr"},
                        {"key": "port", "label": "Port", "type": "number", "value": 7878 if sec_id == "seerr_radarr" else 8989},
                        {"key": "apiKey", "label": "API Key", "type": "password", "value": ""},
                        {"key": "useSsl", "label": "Use SSL", "type": "boolean", "value": False},
                        {"key": "activeDirectory", "label": "Root Folder", "type": "text", "value": "/movies" if sec_id == "seerr_radarr" else "/tv"},
                        {"key": "activeProfileId", "label": "Quality Profile ID", "type": "number", "value": 1},
                        {"key": "isDefault", "label": "Default Server", "type": "boolean", "value": True},
                    ],
                }
            )
    if isinstance(usr_r, httpx.Response) and usr_r.status_code == 200:
        users = (usr_r.json() or {}).get("results") or []
        sections.append(
            {
                "id": "seerr_users",
                "label": "Users",
                "kind": "collection",
                "canCreate": False,
                "canDelete": False,
                "canTest": False,
                "canToggle": False,
                "items": [
                    {
                        "id": str(u.get("id")),
                        "title": str(u.get("displayName") or u.get("email") or u.get("username")),
                        "subtitle": str(u.get("email") or ""),
                        "fields": _dict_to_fields(u, exclude={"id"}),
                        "raw": u,
                    }
                    for u in users
                ],
            }
        )
    return {"adapter": "seerr", "service_id": "seerr", "sections": sections}


async def _seerr_save_section(base: str, key: str, section_id: str, values: dict[str, Any]) -> dict[str, Any]:
    spec = _SEERR_FORM_ENDPOINTS.get(section_id)
    if not spec:
        return {"ok": False, "message": f"Unknown section {section_id}"}
    label, path = spec
    headers = {"X-Api-Key": key}
    async with httpx.AsyncClient(timeout=10.0) as client:
        cur = await client.get(f"{base}{path}", headers=headers)
        existing = cur.json() if cur.status_code == 200 and isinstance(cur.json(), dict) else {}
        merged = dict(existing)
        if section_id.startswith("seerr_notif_"):
            opts = dict(existing.get("options") or {})
            for vk, vv in values.items():
                if vk.startswith("options."):
                    opts[vk[len("options."):]] = vv
                elif vk == "options" and isinstance(vv, dict):
                    opts.update(vv)
                else:
                    merged[vk] = vv
            merged["options"] = opts
        else:
            merged.update(values)
        r = await client.post(f"{base}{path}", headers=headers, json=merged)
        return {
            "ok": r.status_code in (200, 201),
            "message": f"Saved Seerr {label} settings" if r.status_code in (200, 201) else f"Failed (HTTP {r.status_code}): {r.text[:200]}",
        }


async def _seerr_mutate_item(
    base: str, key: str, section_id: str, op: str, item_id: str | None, payload: dict[str, Any]
) -> dict[str, Any]:
    ep_map = {"seerr_radarr": "/api/v1/settings/radarr", "seerr_sonarr": "/api/v1/settings/sonarr"}
    ep = ep_map.get(section_id)
    if not ep:
        return {"ok": False, "message": f"Unsupported Seerr section '{section_id}'"}
    headers = {"X-Api-Key": key}
    async with httpx.AsyncClient(timeout=10.0) as client:
        if op == "create":
            body = dict(payload["raw"]) if isinstance(payload.get("raw"), dict) else dict(payload)
            body.pop("__base__", None)
            r = await client.post(f"{base}{ep}", headers=headers, json=body)
            return {
                "ok": r.status_code in (200, 201),
                "message": "Created Seerr server" if r.status_code in (200, 201) else f"Create failed (HTTP {r.status_code}): {r.text[:200]}",
            }
        if not item_id:
            return {"ok": False, "message": "Missing item_id"}
        if op == "delete":
            r = await client.delete(f"{base}{ep}/{item_id}", headers=headers)
            return {
                "ok": r.status_code in (200, 204),
                "message": "Deleted server" if r.status_code in (200, 204) else f"Delete failed (HTTP {r.status_code}): {r.text[:200]}",
            }
        if op in ("update", "test"):
            list_r = await client.get(f"{base}{ep}", headers=headers)
            existing: dict[str, Any] = {}
            if list_r.status_code == 200 and isinstance(list_r.json(), list):
                existing = next((x for x in list_r.json() if str(x.get("id")) == str(item_id)), {})
            body = dict(payload["raw"]) if isinstance(payload.get("raw"), dict) else {**existing, **payload}
            body.pop("__base__", None)
            if op == "test":
                r = await client.post(f"{base}{ep}/test", headers=headers, json=body)
                return {
                    "ok": r.status_code in (200, 201),
                    "message": "Seerr connection test passed" if r.status_code in (200, 201) else f"Test failed (HTTP {r.status_code}): {r.text[:200]}",
                }
            r = await client.put(f"{base}{ep}/{item_id}", headers=headers, json=body)
            return {
                "ok": r.status_code == 200,
                "message": "Updated server" if r.status_code == 200 else f"Update failed (HTTP {r.status_code}): {r.text[:200]}",
            }
    return {"ok": False, "message": f"Unsupported op {op}"}


async def _seerr_system(base: str, key: str) -> dict[str, Any]:
    headers = {"X-Api-Key": key}
    async with httpx.AsyncClient(timeout=10.0) as client:
        st_r, jobs_r, logs_r = await asyncio.gather(
            client.get(f"{base}/api/v1/status", headers=headers),
            client.get(f"{base}/api/v1/settings/jobs", headers=headers),
            client.get(f"{base}/api/v1/settings/logs?take=30", headers=headers),
        )
    st = st_r.json() if st_r.status_code == 200 else {}
    jobs = jobs_r.json() if jobs_r.status_code == 200 else []
    logs = (logs_r.json() or {}).get("results") if logs_r.status_code == 200 else []
    return {
        "adapter": "seerr",
        "service_id": "seerr",
        "status": st,
        "health": [],
        "disks": [],
        "tasks": [
            {
                "id": j.get("id"),
                "name": j.get("name"),
                "taskName": j.get("id"),
                "nextExecutionTime": j.get("nextExecutionTime"),
            }
            for j in (jobs if isinstance(jobs, list) else [])
        ],
        "backups": [],
        "updates": [],
        "events": [
            {"time": str(l.get("timestamp", "")), "level": str(l.get("level", "info")), "logger": str(l.get("label", "")), "message": str(l.get("message", ""))}
            for l in (logs if isinstance(logs, list) else [])
        ],
        "actions": [],
    }


async def _seerr_system_action(base: str, key: str, action: str, payload: dict[str, Any]) -> dict[str, Any]:
    if action == "run_task" and payload.get("taskName"):
        async with httpx.AsyncClient(timeout=10.0) as client:
            r = await client.post(
                f"{base}/api/v1/settings/jobs/{payload['taskName']}/run",
                headers={"X-Api-Key": key},
            )
            return {
                "ok": r.status_code == 200,
                "message": f"Triggered job {payload['taskName']}" if r.status_code == 200 else f"Failed (HTTP {r.status_code}): {r.text[:180]}",
            }
    return {"ok": False, "message": f"Unknown action {action}"}


# ---------------- DEEMIX SUITE ----------------


async def _deemix_settings(base: str) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.get(f"{base}/api/getSettings")
    data = r.json() if r.status_code == 200 else {}
    settings = data.get("settings") if isinstance(data, dict) and "settings" in data else data
    if not isinstance(settings, dict):
        settings = {}

    deemix_groups: list[tuple[str, str, list[tuple[str, str, str, list[str] | None]]]] = [
        (
            "deemix_downloads",
            "Downloads & Quality",
            [
                ("downloadLocation", "Download Location", "text", None),
                ("maxBitrate", "Preferred Bitrate", "select", ["9", "3", "1"]),
                ("fallbackBitrate", "Fallback Bitrate", "boolean", None),
                ("fallbackSearch", "Fallback Search", "boolean", None),
                ("overwriteFile", "Overwrite Files", "select", ["n", "y", "e", "b", "l"]),
                ("createSingleFolder", "Create Single Folder", "boolean", None),
                ("queueConcurrency", "Queue Concurrency", "number", None),
            ],
        ),
        (
            "deemix_folders",
            "Folders & Naming",
            [
                ("createArtistFolder", "Create Artist Folder", "boolean", None),
                ("createAlbumFolder", "Create Album Folder", "boolean", None),
                ("createCDFolder", "Create CD Folder", "boolean", None),
                ("createPlaylistFolder", "Create Playlist Folder", "boolean", None),
                ("tracknameTemplate", "Track Name Template", "text", None),
                ("albumTracknameTemplate", "Album Track Template", "text", None),
                ("playlistTracknameTemplate", "Playlist Track Template", "text", None),
                ("artistNameTemplate", "Artist Folder Template", "text", None),
            ],
        ),
        (
            "deemix_covers",
            "Covers & Tags",
            [
                ("saveArtwork", "Save Cover Artwork", "boolean", None),
                ("embedArtwork", "Embed Cover Artwork", "boolean", None),
                ("localArtworkSize", "Local Artwork Size", "number", None),
                ("embeddedArtworkSize", "Embedded Artwork Size", "number", None),
                ("saveArtworkArtist", "Save Artist Artwork", "boolean", None),
                ("removeAlbumVersion", "Remove Album Version", "boolean", None),
                ("titleCasing", "Title Casing", "select", ["nothing", "lower", "upper", "title", "sentence"]),
                ("artistCasing", "Artist Casing", "select", ["nothing", "lower", "upper", "title", "sentence"]),
            ],
        ),
    ]
    grouped_keys: set[str] = set()
    sections: list[dict[str, Any]] = []
    for sec_id, label, specs in deemix_groups:
        for k, _, _, _ in specs:
            grouped_keys.add(k)
        sections.append(
            {
                "id": sec_id,
                "label": label,
                "kind": "form",
                "fields": _dict_to_fields(settings, specs=specs, include_extra=False),
                "raw": {k: settings[k] for k, _, _, _ in specs if k in settings},
            }
        )
    extra_fields = _dict_to_fields(settings, exclude=grouped_keys, include_extra=True)
    if extra_fields:
        sections.append(
            {
                "id": "deemix_advanced",
                "label": "Advanced & Other",
                "kind": "form",
                "fields": extra_fields,
                "raw": {f["key"]: settings[f["key"]] for f in extra_fields if f["key"] in settings},
            }
        )
    return {"adapter": "deemix", "service_id": "deemix", "sections": sections}


async def _deemix_save_section(base: str, values: dict[str, Any]) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=10.0) as client:
        cur_r = await client.get(f"{base}/api/getSettings")
        cur_data = cur_r.json() if cur_r.status_code == 200 else {}
        cur_settings = cur_data.get("settings") if isinstance(cur_data, dict) and "settings" in cur_data else cur_data
        merged = {**(cur_settings if isinstance(cur_settings, dict) else {}), **values}
        r = await client.post(f"{base}/api/changeSettings", json={"settings": merged})
        if r.status_code == 404:
            r = await client.post(f"{base}/api/saveSettings", json={"settings": merged})
        return {"ok": r.status_code == 200, "message": "Saved Deemix settings" if r.status_code == 200 else f"Save failed (HTTP {r.status_code})"}


async def _deemix_system(base: str) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=10.0) as client:
        q_r = await client.get(f"{base}/api/getQueue")
    q = q_r.json() if q_r.status_code == 200 else {}
    return {
        "adapter": "deemix",
        "service_id": "deemix",
        "status": {"queueLength": len(q.get("queue", {})) if isinstance(q, dict) else 0},
        "health": [],
        "disks": [],
        "tasks": [],
        "backups": [],
        "updates": [],
        "events": [],
        "actions": [],
    }


# ---------------- HOME ASSISTANT SUITE ----------------


async def _ha_settings(base: str, key: str) -> dict[str, Any]:
    if not key:
        return {
            "adapter": "homeassistant",
            "service_id": "homeassistant",
            "sections": [],
            "api_prompt": _build_api_prompt("homeassistant"),
        }
    headers = {"Authorization": f"Bearer {key}"}
    try:
        async with httpx.AsyncClient(timeout=6.0) as client:
            r = await client.get(f"{base}/api/config", headers=headers)
    except Exception as exc:
        return {"adapter": "homeassistant", "service_id": "homeassistant", "message": f"Home Assistant unreachable at {base}: {exc}", "sections": []}
    if r.status_code in (401, 403):
        return {
            "adapter": "homeassistant",
            "service_id": "homeassistant",
            "sections": [],
            "api_prompt": _build_api_prompt("homeassistant", "Current token was rejected (HTTP 401)."),
        }
    cfg = r.json() if r.status_code == 200 else {}
    comps = cfg.get("components") or []
    sections = [
        {
            "id": "ha_core",
            "label": "Core Configuration",
            "kind": "form",
            "fields": _dict_to_fields(cfg, exclude={"components", "whitelist_external_dirs", "allowlist_external_dirs", "allowlist_external_urls"}),
            "raw": cfg,
        },
        {
            "id": "ha_components",
            "label": f"Integrations ({len(comps)})",
            "kind": "collection",
            "canCreate": False,
            "canDelete": False,
            "canTest": False,
            "canToggle": False,
            "items": [
                {"id": c, "title": str(c), "subtitle": "Loaded component", "fields": [], "raw": {"component": c}}
                for c in sorted(comps)[:120]
            ],
        },
    ]
    return {"adapter": "homeassistant", "service_id": "homeassistant", "sections": sections}


async def _ha_save_section(base: str, key: str, section_id: str, values: dict[str, Any]) -> dict[str, Any]:
    if not key:
        return {"ok": False, "message": "Home Assistant token is required."}
    if section_id != "ha_core":
        return {"ok": False, "message": f"Unsupported Home Assistant section '{section_id}'"}
    allowed_keys = {
        "location_name", "latitude", "longitude", "elevation",
        "unit_system", "time_zone", "currency", "country", "language",
        "external_url", "internal_url",
    }
    body = {k: v for k, v in values.items() if k in allowed_keys and v != ""}
    if not body:
        return {"ok": False, "message": "No writable Home Assistant core settings in payload."}
    headers = {"Authorization": f"Bearer {key}"}
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.post(f"{base}/api/config/core/update", headers=headers, json=body)
    return {
        "ok": r.status_code in (200, 201),
        "message": "Saved Home Assistant core settings" if r.status_code in (200, 201) else f"Save failed (HTTP {r.status_code}): {r.text[:180]}",
    }


async def _ha_system(base: str, key: str) -> dict[str, Any]:
    if not key:
        return {"adapter": "homeassistant", "service_id": "homeassistant", "status": {}, "health": [], "disks": [], "tasks": [], "backups": [], "updates": [], "events": [], "actions": []}
    headers = {"Authorization": f"Bearer {key}"}
    try:
        async with httpx.AsyncClient(timeout=6.0) as client:
            cfg_r = await client.get(f"{base}/api/config", headers=headers)
        cfg = cfg_r.json() if cfg_r.status_code == 200 else {}
    except Exception:
        cfg = {}
    if not cfg:
        return {"adapter": "homeassistant", "service_id": "homeassistant", "status": {}, "health": [], "disks": [], "tasks": [], "backups": [], "updates": [], "events": [], "actions": []}
    return {
        "adapter": "homeassistant",
        "service_id": "homeassistant",
        "status": {
            "locationName": cfg.get("location_name"),
            "version": cfg.get("version"),
            "state": cfg.get("state"),
            "timeZone": cfg.get("time_zone"),
        },
        "health": [],
        "disks": [],
        "tasks": [],
        "backups": [],
        "updates": [],
        "events": [],
        "actions": [
            {"id": "reload_core", "label": "Reload Core Config"},
            {"id": "reload_automations", "label": "Reload Automations"},
            {"id": "restart_app", "label": "Restart Home Assistant"},
        ],
    }


async def _ha_system_action(base: str, key: str, action: str) -> dict[str, Any]:
    headers = {"Authorization": f"Bearer {key}"}
    ep = {
        "restart_app": "/api/services/homeassistant/restart",
        "reload_core": "/api/services/homeassistant/reload_core_config",
        "reload_automations": "/api/services/automation/reload",
    }.get(action)
    if not ep:
        return {"ok": False, "message": f"Unknown action {action}"}
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.post(f"{base}{ep}", headers=headers, json={})
    return {"ok": r.status_code in (200, 201), "message": f"Executed {action} (HTTP {r.status_code})"}



# ---------------- GLUETUN VPN SUITE ----------------


_GLUETUN_AUTH_ERROR = (
    'Gluetun control server rejected unauthenticated access (HTTP 401). '
    'Set POS_GLUETUN_API_KEY in pos-agent or configure '
    'HTTP_CONTROL_SERVER_AUTH_DEFAULT_ROLE={"auth":"none"} on your Gluetun container.'
)


def _gluetun_control_url(svc: dict[str, Any], base: str) -> str:
    import os

    env_url = (os.getenv("POS_GLUETUN_URL") or "").strip().rstrip("/")
    if env_url:
        return env_url
    if base and (":8050" in base or ":8000" in base):
        return base
    return "http://gluetun:8000"


def _gluetun_headers(svc: dict[str, Any] | None = None) -> dict[str, str]:
    import os

    key = (
        (os.getenv("POS_GLUETUN_API_KEY") or "").strip()
        or ((get_settings().gluetun_api_key or "").strip())
        or (str((svc or {}).get("api_key") or "").strip())
    )
    return {"X-API-Key": key} if key else {}


async def _gluetun_settings(svc: dict[str, Any], base: str) -> dict[str, Any]:
    ctrl = _gluetun_control_url(svc, base)
    headers = _gluetun_headers(svc)
    sections: list[dict[str, Any]] = []
    async with httpx.AsyncClient(timeout=5.0) as client:
        vpn_r, ip_r, pf_r = await asyncio.gather(
            client.get(f"{ctrl}/v1/vpn/status", headers=headers),
            client.get(f"{ctrl}/v1/publicip/ip", headers=headers),
            client.get(f"{ctrl}/v1/openvpn/portforwarded", headers=headers),
            return_exceptions=True,
        )
    responses = (vpn_r, ip_r, pf_r)
    unauthorized = any(isinstance(r, httpx.Response) and r.status_code == 401 for r in responses)
    vpn_data = vpn_r.json() if isinstance(vpn_r, httpx.Response) and vpn_r.status_code == 200 else {}
    ip_data = ip_r.json() if isinstance(ip_r, httpx.Response) and ip_r.status_code == 200 else {}
    pf_data = pf_r.json() if isinstance(pf_r, httpx.Response) and pf_r.status_code == 200 else {}

    if vpn_data:
        sections.append(
            {
                "id": "gluetun_vpn",
                "label": "VPN Tunnel",
                "kind": "form",
                "fields": [
                    {
                        "key": "status",
                        "label": "VPN Tunnel Status",
                        "type": "select",
                        "value": str(vpn_data.get("status", "running")),
                        "options": ["running", "stopped"],
                    }
                ],
                "raw": vpn_data,
            }
        )
    if ip_data or pf_data:
        merged = {**(ip_data if isinstance(ip_data, dict) else {}), **(pf_data if isinstance(pf_data, dict) else {})}
        sections.append(
            {
                "id": "gluetun_network",
                "label": "Public IP & Port Forward",
                "kind": "form",
                "fields": _dict_to_fields(merged),
                "raw": merged,
            }
        )
    if unauthorized and not sections:
        return {"adapter": "gluetun", "service_id": "gluetun", "sections": [], "message": _GLUETUN_AUTH_ERROR}
    return {"adapter": "gluetun", "service_id": "gluetun", "sections": sections}


async def _gluetun_save_section(svc: dict[str, Any], base: str, section_id: str, values: dict[str, Any]) -> dict[str, Any]:
    if section_id != "gluetun_vpn":
        return {"ok": False, "message": "Only VPN Tunnel status is writable via Gluetun API."}
    ctrl = _gluetun_control_url(svc, base)
    headers = _gluetun_headers(svc)
    async with httpx.AsyncClient(timeout=8.0) as client:
        r = await client.put(f"{ctrl}/v1/vpn/status", json={"status": values.get("status", "running")}, headers=headers)
    if r.status_code == 401:
        return {"ok": False, "message": _GLUETUN_AUTH_ERROR}
    return {"ok": r.status_code == 200, "message": f"VPN status set to {values.get('status')}" if r.status_code == 200 else f"HTTP {r.status_code}"}


async def _gluetun_system(svc: dict[str, Any], base: str) -> dict[str, Any]:
    ctrl = _gluetun_control_url(svc, base)
    headers = _gluetun_headers(svc)
    async with httpx.AsyncClient(timeout=5.0) as client:
        vpn_r, ip_r, pf_r = await asyncio.gather(
            client.get(f"{ctrl}/v1/vpn/status", headers=headers),
            client.get(f"{ctrl}/v1/publicip/ip", headers=headers),
            client.get(f"{ctrl}/v1/openvpn/portforwarded", headers=headers),
            return_exceptions=True,
        )
    responses = (vpn_r, ip_r, pf_r)
    unauthorized = any(isinstance(r, httpx.Response) and r.status_code == 401 for r in responses)
    vpn_data = vpn_r.json() if isinstance(vpn_r, httpx.Response) and vpn_r.status_code == 200 else {}
    ip_data = ip_r.json() if isinstance(ip_r, httpx.Response) and ip_r.status_code == 200 else {}
    pf_data = pf_r.json() if isinstance(pf_r, httpx.Response) and pf_r.status_code == 200 else {}
    base_sys = _docker_container_system("gluetun", "gluetun")
    if unauthorized:
        base_sys["health"] = [
            {"source": "Gluetun Auth", "type": "warning", "message": _GLUETUN_AUTH_ERROR},
            *base_sys.get("health", []),
        ]
    base_sys["status"] = {
        **base_sys.get("status", {}),
        "vpnStatus": vpn_data.get("status"),
        "publicIp": ip_data.get("public_ip"),
        "country": ip_data.get("country"),
        "city": ip_data.get("city"),
        "forwardedPort": pf_data.get("port"),
    }
    base_sys["actions"] = [
        {"id": "gluetun_restart_vpn", "label": "Restart VPN Tunnel"},
        *base_sys.get("actions", []),
    ]
    return base_sys


async def _gluetun_system_action(svc: dict[str, Any], base: str, action: str) -> dict[str, Any]:
    if action == "gluetun_restart_vpn":
        ctrl = _gluetun_control_url(svc, base)
        headers = _gluetun_headers(svc)
        async with httpx.AsyncClient(timeout=12.0) as client:
            stop_r = await client.put(f"{ctrl}/v1/vpn/status", json={"status": "stopped"}, headers=headers)
            if stop_r.status_code == 401:
                return {"ok": False, "message": _GLUETUN_AUTH_ERROR}
            r = await client.put(f"{ctrl}/v1/vpn/status", json={"status": "running"}, headers=headers)
        if r.status_code == 401:
            return {"ok": False, "message": _GLUETUN_AUTH_ERROR}
        return {"ok": r.status_code == 200, "message": "VPN tunnel restarted" if r.status_code == 200 else f"HTTP {r.status_code}"}
    return {"ok": False, "message": f"Unknown action {action}"}


# ---------------- PORTAINER & FLARESOLVERR SUITES ----------------


async def _portainer_settings(base: str, key: str) -> dict[str, Any]:
    sections: list[dict[str, Any]] = []
    headers = {"X-API-Key": key} if key else {}
    try:
        async with httpx.AsyncClient(timeout=6.0) as client:
            st_r = await client.get(f"{base}/api/status", headers=headers)
            if st_r.status_code == 200:
                st = st_r.json()
                sections.append({"id": "portainer_status", "label": "Portainer Info", "kind": "form", "fields": _dict_to_fields(st), "raw": st})
            if key:
                set_r, ep_r = await asyncio.gather(
                    client.get(f"{base}/api/settings", headers=headers),
                    client.get(f"{base}/api/endpoints", headers=headers),
                    return_exceptions=True,
                )
                if isinstance(set_r, httpx.Response) and set_r.status_code in (401, 403):
                    return {"adapter": "portainer", "service_id": "portainer", "sections": sections, "api_prompt": _build_api_prompt("portainer", f"API key rejected (HTTP {set_r.status_code}).")}
                if isinstance(set_r, httpx.Response) and set_r.status_code == 200 and isinstance(set_r.json(), dict):
                    ps = set_r.json()
                    sections.insert(0, {"id": "portainer_settings", "label": "Global Settings", "kind": "form", "fields": _dict_to_fields(ps), "raw": ps})
                if isinstance(ep_r, httpx.Response) and ep_r.status_code == 200 and isinstance(ep_r.json(), list):
                    sections.append(
                        {
                            "id": "portainer_endpoints",
                            "label": "Environments",
                            "kind": "collection",
                            "canCreate": False,
                            "canDelete": False,
                            "canTest": False,
                            "canToggle": False,
                            "items": [
                                {"id": str(e.get("Id")), "title": str(e.get("Name")), "subtitle": str(e.get("URL", "")), "fields": _dict_to_fields(e), "raw": e}
                                for e in ep_r.json()
                            ],
                        }
                    )
    except Exception:
        pass
    return {
        "adapter": "portainer",
        "service_id": "portainer",
        "sections": sections,
        **({"api_prompt": _build_api_prompt("portainer")} if not key else {}),
    }


async def _portainer_save_section(base: str, key: str, section_id: str, values: dict[str, Any]) -> dict[str, Any]:
    if not key:
        return {"ok": False, "message": "Portainer API key is required."}
    if section_id != "portainer_settings":
        return {"ok": False, "message": f"Section '{section_id}' is read-only."}
    headers = {"X-API-Key": key}
    async with httpx.AsyncClient(timeout=8.0) as client:
        cur_r = await client.get(f"{base}/api/settings", headers=headers)
        merged = {**(cur_r.json() if cur_r.status_code == 200 and isinstance(cur_r.json(), dict) else {}), **values}
        r = await client.put(f"{base}/api/settings", headers=headers, json=merged)
    return {
        "ok": r.status_code == 200,
        "message": "Saved Portainer settings" if r.status_code == 200 else f"Save failed (HTTP {r.status_code}): {r.text[:180]}",
    }


async def _portainer_system(sid: str, base: str) -> dict[str, Any]:
    sys_data = _docker_container_system(sid, "portainer")
    try:
        async with httpx.AsyncClient(timeout=4.0) as client:
            r = await client.get(f"{base}/api/status")
            if r.status_code == 200:
                st = r.json()
                sys_data["status"].update({"portainerVersion": st.get("Version"), "instanceId": st.get("InstanceID")})
    except Exception:
        pass
    return sys_data


async def _flaresolverr_settings(base: str) -> dict[str, Any]:
    sections: list[dict[str, Any]] = []
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            r = await client.get(f"{base}/")
            if r.status_code == 200:
                info = r.json()
                sections.append({"id": "flaresolverr_info", "label": "FlareSolverr Info", "kind": "form", "fields": _dict_to_fields(info), "raw": info})
    except Exception:
        pass
    return {"adapter": "flaresolverr", "service_id": "flaresolverr", "sections": sections}


async def _flaresolverr_system(sid: str, base: str) -> dict[str, Any]:
    sys_data = _docker_container_system(sid, "flaresolverr")
    try:
        async with httpx.AsyncClient(timeout=4.0) as client:
            r = await client.get(f"{base}/")
            if r.status_code == 200:
                info = r.json()
                sys_data["status"].update({"flaresolverrVersion": info.get("version"), "userAgent": info.get("userAgent")})
    except Exception:
        pass
    return sys_data


# ---------------- LIVE SPORTS SUITE ----------------


async def _live_sports_settings(svc: dict[str, Any], base: str) -> dict[str, Any]:
    from app.modules.tool_adapters import _resolve_live_sports_runtime

    sid = str(svc.get("id") or "live-sports").lower()
    rt = _resolve_live_sports_runtime(svc, base)
    env = rt["env"]
    gt_label = rt["gluetun_name"] or "Gluetun"

    net_raw = {
        "BASE_URL": str(env.get("BASE_URL") or "").strip().rstrip("/"),
        "host_port": int(rt["host_port"]),
        "container_port": int(rt["container_port"]),
        "check_interval": int(rt["check_interval"]),
        "route_via_vpn": bool(rt["vpn_routed"]),
    }
    net_sec = {
        "id": "live_sports_network",
        "label": "Server, Port & VPN",
        "kind": "form",
        "description": (
            f"Container-level network settings for {rt['container_name']}. "
            f"When VPN routing is enabled, port mapping is moved onto {gt_label} and Compose uses "
            f"network_mode: service:{rt['gluetun_service_name'] or gt_label}."
        ),
        "fields": [
            {
                "key": "BASE_URL",
                "label": "BASE_URL (no trailing slash)",
                "type": "text",
                "value": net_raw["BASE_URL"],
                "help": "Explicit http://<host-or-tailscale>:<port> used inside /playlist.m3u so Docker's internal IP never leaks.",
            },
            {
                "key": "host_port",
                "label": f"Published Host Port (on {gt_label} if VPN enabled)",
                "type": "number",
                "value": net_raw["host_port"],
                "help": "Port exposed to your LAN / Tailscale clients (default: 8765).",
            },
            {
                "key": "container_port",
                "label": "Container Listening Port (--port)",
                "type": "number",
                "value": net_raw["container_port"],
                "help": "Internal port server.py binds to via --port (default: 8765).",
            },
            {
                "key": "check_interval",
                "label": "Health Check Interval (seconds, --check-interval)",
                "type": "number",
                "value": net_raw["check_interval"],
                "help": "Seconds between ffprobe channel health scans (default: 180).",
            },
            {
                "key": "route_via_vpn",
                "label": (
                    f"Route through ProtonVPN ({gt_label})"
                    if rt["gluetun_name"]
                    else "Route through ProtonVPN (Gluetun not detected)"
                ),
                "type": "boolean",
                "value": net_raw["route_via_vpn"],
                "help": (
                    f"Uses network_mode: service:{rt['gluetun_service_name'] or gt_label} with depends_on: service_healthy."
                    if rt["gluetun_name"]
                    else "Deploy Gluetun first before enabling VPN routing."
                ),
            },
        ],
        "raw": net_raw,
    }

    dl_starts_raw = str(env.get("DL_STARTS_PER_WINDOW") or "4").strip()
    dl_starts_num = int(dl_starts_raw) if dl_starts_raw.isdigit() else 4
    sources_raw = {
        "DL_TURNSTILE_URL": str(env.get("DL_TURNSTILE_URL") or "").strip(),
        "DL_STARTS_PER_WINDOW": max(1, dl_starts_num),
        "ALERT_WEBHOOK": str(env.get("ALERT_WEBHOOK") or "").strip(),
        "STATE_FILE": str(env.get("STATE_FILE") or "/data/state.json").strip(),
    }
    sources_sec = {
        "id": "live_sports_sources",
        "label": "Sources, Rate Limits & Alerts",
        "kind": "form",
        "description": "Real environment variables supported by yowmamasita/live-sports. Leaving DL_TURNSTILE_URL blank gracefully disables DaddyLive while all other sources continue working.",
        "fields": [
            {
                "key": "DL_TURNSTILE_URL",
                "label": "DL_TURNSTILE_URL (Optional DaddyLive Solver)",
                "type": "text",
                "value": sources_raw["DL_TURNSTILE_URL"],
                "help": "Leave blank to keep DaddyLive disabled without marking the container unhealthy.",
            },
            {
                "key": "DL_STARTS_PER_WINDOW",
                "label": "DL_STARTS_PER_WINDOW (per 10 min)",
                "type": "number",
                "value": sources_raw["DL_STARTS_PER_WINDOW"],
                "help": "Max new DaddyLive channels started in a 10-minute window before returning 429 Retry-After (default: 4).",
            },
            {
                "key": "ALERT_WEBHOOK",
                "label": "ALERT_WEBHOOK (Optional)",
                "type": "text",
                "value": sources_raw["ALERT_WEBHOOK"],
                "help": "Optional webhook URL that receives plain-text POST alerts when a source degrades.",
            },
            {
                "key": "STATE_FILE",
                "label": "STATE_FILE Path",
                "type": "text",
                "value": sources_raw["STATE_FILE"],
                "help": "Persisted catalog & ticket state file inside the container (default: /data/state.json).",
            },
        ],
        "raw": sources_raw,
    }

    return {
        "adapter": "live-sports",
        "service_id": sid,
        "sections": [net_sec, sources_sec],
    }


async def _live_sports_save_section(
    svc: dict[str, Any], section_id: str, values: dict[str, Any]
) -> dict[str, Any]:
    from app.modules.tool_adapters import _resolve_live_sports_runtime

    sid = str(svc.get("id") or "live-sports").lower()
    dm, c = _find_docker_container(sid)
    if not c:
        return {"ok": False, "message": f"Docker container for '{sid}' not found."}

    rt = _resolve_live_sports_runtime(svc)
    env_map = dict(rt["env"])

    if section_id == "live_sports_network":
        base_url = str(values.get("BASE_URL") or "").strip().rstrip("/")
        if base_url:
            env_map["BASE_URL"] = base_url
        else:
            env_map.pop("BASE_URL", None)

        hp = int(values.get("host_port") or rt["host_port"] or 8765)
        cp = int(values.get("container_port") or rt["container_port"] or 8765)
        interval = max(30, int(values.get("check_interval") or rt["check_interval"] or 180))
        route_via_vpn = bool(values.get("route_via_vpn", rt["vpn_routed"]))

        if not (1 <= hp <= 65535) or not (1 <= cp <= 65535):
            return {"ok": False, "message": "Ports must be between 1 and 65535."}

        cmd_args: list[str] = []
        if cp != 8765:
            cmd_args.extend(["--port", str(cp)])
        if interval != 180:
            cmd_args.extend(["--check-interval", str(interval)])

        payload: dict[str, Any] = {
            "container_id": c.id,
            "env": [f"{k}={v}" for k, v in env_map.items()],
            "ports": [{"host_port": str(hp), "container_port": str(cp), "protocol": "tcp"}],
            "route_via_vpn": route_via_vpn,
        }
        if cmd_args:
            payload["command"] = cmd_args
        else:
            payload["clear_command"] = True

        res = await dm.perform_action("update_config", payload)
        return {"ok": res.ok, "message": res.message}

    if section_id == "live_sports_sources":
        for key in ("DL_TURNSTILE_URL", "ALERT_WEBHOOK"):
            val = str(values.get(key) or "").strip()
            if val:
                env_map[key] = val
            else:
                env_map.pop(key, None)
        dl_starts = max(1, int(values.get("DL_STARTS_PER_WINDOW") or 4))
        env_map["DL_STARTS_PER_WINDOW"] = str(dl_starts)
        state_file = str(values.get("STATE_FILE") or "/data/state.json").strip() or "/data/state.json"
        env_map["STATE_FILE"] = state_file

        res = await dm.perform_action(
            "update_config",
            {
                "container_id": c.id,
                "env": [f"{k}={v}" for k, v in env_map.items()],
            },
        )
        return {"ok": res.ok, "message": res.message}

    return {"ok": False, "message": f"Unsupported Live Sports settings section '{section_id}'."}


async def _live_sports_system(svc: dict[str, Any], sid: str, base: str) -> dict[str, Any]:
    from app.modules.tool_adapters import _fetch_live_sports_endpoints, _format_duration_short, _resolve_live_sports_runtime

    base_sys = _docker_container_system(sid, "live-sports")
    rt = _resolve_live_sports_runtime(svc, base)
    reachable_url, healthz, status_code, _ = await _fetch_live_sports_endpoints(rt["internal_candidates"])

    status_map = dict(base_sys.get("status") or {})
    status_map["vpnRouted"] = f"Yes ({rt['gluetun_name']})" if rt["vpn_routed"] else "No (Direct)"
    status_map["hostPort"] = rt["host_port"]
    status_map["containerPort"] = rt["container_port"]
    status_map["checkInterval"] = f"{rt['check_interval']}s"
    if rt["base_url"]:
        status_map["baseUrl"] = rt["base_url"]

    health_items: list[dict[str, str]] = []
    if healthz:
        dl = healthz.get("daddylive") if isinstance(healthz.get("daddylive"), dict) else {}
        sources = healthz.get("sources") if isinstance(healthz.get("sources"), dict) else {}
        dl_disabled_reason = str(dl.get("disabled") or "").strip()
        dl_disabled_gracefully = (not bool(str(rt["env"].get("DL_TURNSTILE_URL") or "").strip())) or (
            bool(dl_disabled_reason and "DL_TURNSTILE_URL" in dl_disabled_reason)
        )

        status_map["healthzHttp"] = status_code
        status_map["onlineChannels"] = healthz.get("alive", 0)
        status_map["totalChannels"] = healthz.get("channels", 0)
        status_map["serverUptime"] = _format_duration_short(healthz.get("uptime"))
        status_map["lastScanDuration"] = f"{healthz.get('last_scan_duration', 0)}s"
        status_map["daddyliveMode"] = "Disabled (no solver)" if dl_disabled_gracefully else str(dl.get("mode") or "off")
        if reachable_url:
            status_map["internalEndpoint"] = reachable_url

        for sname, sdata in sources.items():
            if not isinstance(sdata, dict):
                continue
            if sname == "daddylive" and dl_disabled_gracefully:
                continue
            if sdata.get("broken"):
                err = sdata.get("last_error") or sdata.get("dead_reason") or "Source marked degraded"
                health_items.append({"type": "warning", "source": sname, "message": str(err)})
            elif sdata.get("dead_reason"):
                health_items.append({"type": "warning", "source": sname, "message": str(sdata["dead_reason"])})
    else:
        health_items.append(
            {
                "type": "error",
                "source": "live-sports",
                "message": "Unable to reach /healthz endpoint.",
            }
        )

    base_sys["status"] = status_map
    base_sys["health"] = health_items
    return base_sys


# ---------------- UNIVERSAL DOCKER CONTAINER SUITE (FOR ALL CONTAINERS) ----------------


def _find_docker_container(sid: str):
    from app.core.config import get_settings
    from app.modules.docker_mod import DockerModule

    dm = DockerModule(get_settings())
    containers = dm.list_containers(include_stats=False)
    sl = sid.lower()
    match = next((c for c in containers if c.name.lower() == sl or c.id == sid), None)
    if not match:
        match = next((c for c in containers if sl in c.name.lower()), None)
    return dm, match


def _docker_container_sections(sid: str) -> list[dict[str, Any]]:
    try:
        _, c = _find_docker_container(sid)
    except Exception:
        return []
    if not c:
        return []

    runtime_raw = {
        "restart_policy": c.restart_policy or "unless-stopped",
        "cpu_limit": c.cpu_limit or 0,
        "memory_cap_mb": c.memory_cap_mb or 0,
    }
    runtime_sec = {
        "id": "docker_runtime",
        "label": "Container Runtime",
        "kind": "form",
        "description": "Docker restart policy and resource limits.",
        "fields": [
            {
                "key": "restart_policy",
                "label": "Restart Policy",
                "type": "select",
                "value": runtime_raw["restart_policy"],
                "options": ["unless-stopped", "always", "on-failure", "no"],
            },
            {"key": "cpu_limit", "label": "CPU Limit (cores, 0 = unlimited)", "type": "number", "value": runtime_raw["cpu_limit"]},
            {"key": "memory_cap_mb", "label": "Memory Cap (MB, 0 = unlimited)", "type": "number", "value": runtime_raw["memory_cap_mb"]},
        ],
        "raw": runtime_raw,
    }

    env_items = []
    for line in c.env or []:
        if "=" in line:
            k, v = line.split("=", 1)
        else:
            k, v = line, ""
        env_items.append(
            {
                "id": k,
                "title": k,
                "subtitle": "••••••••" if any(s in k.lower() for s in _SECRET_KEYS) else v,
                "fields": [
                    {"key": "key", "label": "Variable Name", "type": "text", "value": k},
                    {"key": "value", "label": "Value", "type": _infer_field_type(k, v), "value": v},
                ],
                "raw": {"key": k, "value": v},
            }
        )
    env_sec = {
        "id": "docker_env",
        "label": "Environment Variables",
        "kind": "collection",
        "description": "Saving or adding environment variables recreates the container.",
        "canCreate": True,
        "canDelete": True,
        "canTest": False,
        "canToggle": False,
        "items": env_items,
    }

    mount_items = [
        {
            "id": f"mount-{i}",
            "title": str(m.get("destination") or m.get("source") or ""),
            "subtitle": f"{m.get('source', '')} → {m.get('destination', '')} ({m.get('mode') or ('rw' if m.get('rw', True) else 'ro')})",
            "fields": [],
            "raw": {"source": m.get("source", ""), "destination": m.get("destination", ""), "mode": m.get("mode", ""), "rw": (m.get("mode") != "ro")},
        }
        for i, m in enumerate(c.mounts or [])
        if isinstance(m, dict)
    ]
    for p in c.ports or []:
        mount_items.append(
            {
                "id": f"port-{p}",
                "title": f"Port {p}",
                "subtitle": "Published Docker port mapping",
                "fields": [],
                "raw": {"port": p},
            }
        )
    mounts_sec = {
        "id": "docker_mounts",
        "label": "Volumes & Ports",
        "kind": "collection",
        "canCreate": False,
        "canDelete": False,
        "canTest": False,
        "canToggle": False,
        "items": mount_items,
    }

    return [runtime_sec, env_sec, mounts_sec]


async def _docker_save_section(sid: str, section_id: str, values: dict[str, Any]) -> dict[str, Any]:
    dm, c = _find_docker_container(sid)
    if not c:
        return {"ok": False, "message": f"Docker container for '{sid}' not found"}
    if section_id == "docker_runtime":
        res = await dm.perform_action(
            "update_limits",
            {
                "container_id": c.id,
                "restart_policy": values.get("restart_policy") or "unless-stopped",
                "cpu_limit": float(values.get("cpu_limit") or 0),
                "memory_cap_mb": int(values.get("memory_cap_mb") or 0),
            },
        )
        return {"ok": res.ok, "message": res.message}
    return {"ok": False, "message": f"Unsupported Docker section '{section_id}'"}


async def _docker_mutate_env_item(sid: str, op: str, item_id: str | None, payload: dict[str, Any]) -> dict[str, Any]:
    dm, c = _find_docker_container(sid)
    if not c:
        return {"ok": False, "message": f"Docker container for '{sid}' not found"}

    env_map: dict[str, str] = {}
    order: list[str] = []
    for line in c.env or []:
        k, v = line.split("=", 1) if "=" in line else (line, "")
        env_map[k] = v
        order.append(k)

    if op == "create":
        k = str(payload.get("key") or payload.get("name") or "").strip()
        if not k:
            return {"ok": False, "message": "Environment variable name is required"}
        if k not in env_map:
            order.append(k)
        env_map[k] = str(payload.get("value") or "")
    elif op == "update" and item_id:
        new_k = str(payload.get("key") or item_id).strip()
        if item_id in env_map and new_k != item_id:
            del env_map[item_id]
            order = [new_k if x == item_id else x for x in order]
        if new_k not in order:
            order.append(new_k)
        env_map[new_k] = str(payload.get("value") or "")
    elif op == "delete" and item_id:
        env_map.pop(item_id, None)
        order = [x for x in order if x != item_id]
    else:
        return {"ok": False, "message": f"Unsupported env operation '{op}'"}

    new_env = [f"{k}={env_map[k]}" for k in order if k in env_map]
    res = await dm.perform_action("update_env", {"container_id": c.id, "env": new_env})
    return {"ok": res.ok, "message": res.message}


def _docker_container_system(sid: str, adapter: str) -> dict[str, Any]:
    try:
        dm, c = _find_docker_container(sid)
    except Exception:
        return {"adapter": adapter, "service_id": sid, "status": {}, "health": [], "disks": [], "tasks": [], "backups": [], "updates": [], "events": [], "actions": []}
    if not c:
        return {"adapter": adapter, "service_id": sid, "status": {}, "health": [], "disks": [], "tasks": [], "backups": [], "updates": [], "events": [], "actions": []}

    logs_raw = dm.get_logs(c.id, tail=25)
    events = [
        {"time": "", "level": "log", "logger": c.name, "message": line}
        for line in logs_raw.splitlines()[-25:]
        if line.strip()
    ]
    return {
        "adapter": adapter,
        "service_id": sid,
        "status": {
            "container": c.name,
            "state": c.state,
            "status": c.status,
            "image": c.image,
            "uptime": c.uptime or "",
            "restartPolicy": c.restart_policy or "",
            "vpnRouted": bool(c.vpn_routed),
        },
        "health": [],
        "disks": [],
        "tasks": [],
        "backups": [],
        "updates": [],
        "events": list(reversed(events)),
        "actions": [
            {"id": "docker_restart", "label": "Restart Container"},
            {"id": "docker_stop" if c.state == "running" else "docker_start", "label": "Stop Container" if c.state == "running" else "Start Container"},
        ],
    }


async def _docker_system_action(sid: str, action: str) -> dict[str, Any]:
    dm, c = _find_docker_container(sid)
    if not c:
        return {"ok": False, "message": f"Container '{sid}' not found"}
    act = action.replace("docker_", "")
    res = await dm.perform_action(act, {"container_id": c.id})
    return {"ok": res.ok, "message": res.message}



# ---------------- KAVITA & SUWAYOMI SUITES ----------------


async def _kavita_auth_headers(client: httpx.AsyncClient, base: str, key: str) -> dict[str, str]:
    if not key:
        return {}
    clean_key = key.strip()
    if "/opds/" in clean_key:
        clean_key = clean_key.rsplit("/opds/", 1)[-1].strip("/")
    # Kavita accepts an API key exchanged at /api/Plugin/authenticate?apiKey=...&pluginName=PowerOfSimple
    # OR a direct JWT token. Try plugin exchange first; if key is already a JWT, use Bearer directly.
    if clean_key.count(".") == 2:
        return {"Authorization": f"Bearer {clean_key}"}
    try:
        r = await client.post(f"{base}/api/Plugin/authenticate", params={"apiKey": clean_key, "pluginName": "PowerOfSimple"})
        if r.status_code == 200 and r.json().get("token"):
            return {"Authorization": f"Bearer {r.json()['token']}"}
    except Exception:
        pass
    return {"Authorization": f"Bearer {clean_key}"}


async def _kavita_settings(base: str, key: str) -> dict[str, Any]:
    if not key or not base:
        return {"adapter": "kavita", "service_id": "kavita", "sections": [], "api_prompt": _build_api_prompt("kavita")}
    sections: list[dict[str, Any]] = []
    async with httpx.AsyncClient(timeout=8.0) as client:
        headers = await _kavita_auth_headers(client, base, key)
        st_r, lib_r, usr_r = await asyncio.gather(
            client.get(f"{base}/api/Settings", headers=headers),
            client.get(f"{base}/api/Library/libraries", headers=headers),
            client.get(f"{base}/api/Users", headers=headers),
            return_exceptions=True,
        )
    if isinstance(st_r, httpx.Response) and st_r.status_code in (401, 403):
        return {"adapter": "kavita", "service_id": "kavita", "sections": [], "api_prompt": _build_api_prompt("kavita", "Key was rejected (HTTP 401).")}
    if isinstance(st_r, httpx.Response) and st_r.status_code == 200:
        st = st_r.json()
        if isinstance(st, dict):
            sections.append({"id": "kavita_settings", "label": "Server Settings", "kind": "form", "fields": _dict_to_fields(st), "raw": st})
    if isinstance(lib_r, httpx.Response) and lib_r.status_code == 200 and isinstance(lib_r.json(), list):
        sections.append(
            {
                "id": "kavita_libraries",
                "label": "Libraries",
                "kind": "collection",
                "canCreate": True,
                "canDelete": True,
                "canTest": False,
                "canToggle": False,
                "items": [
                    {
                        "id": str(l.get("id")),
                        "title": str(l.get("name", "Library")),
                        "subtitle": ", ".join(l.get("folders") or []),
                        "fields": _dict_to_fields(l),
                        "raw": l,
                    }
                    for l in lib_r.json()
                ],
                "createFields": [
                    {"key": "name", "label": "Library Name", "type": "text", "value": ""},
                    {
                        "key": "type",
                        "label": "Library Type",
                        "type": "select",
                        "value": 0,
                        "options": [
                            {"value": 0, "label": "Manga"},
                            {"value": 1, "label": "Comic"},
                            {"value": 2, "label": "Book"},
                            {"value": 3, "label": "Light Novel"},
                            {"value": 4, "label": "Images"},
                        ],
                    },
                    {"key": "folders", "label": "Folders (comma-separated, e.g. /manga)", "type": "text", "value": "/manga"},
                    {"key": "folderWatching", "label": "Folder Watching", "type": "boolean", "value": True},
                    {"key": "includeInDashboard", "label": "Include in Dashboard", "type": "boolean", "value": True},
                    {"key": "includeInRecommended", "label": "Include in Recommended", "type": "boolean", "value": True},
                    {"key": "includeInSearch", "label": "Include in Search", "type": "boolean", "value": True},
                    {"key": "manageCollections", "label": "Manage Collections", "type": "boolean", "value": True},
                    {"key": "manageReadingLists", "label": "Manage Reading Lists", "type": "boolean", "value": True},
                ],
            }
        )
    if isinstance(usr_r, httpx.Response) and usr_r.status_code == 200 and isinstance(usr_r.json(), list):
        sections.append(
            {
                "id": "kavita_users",
                "label": "Users",
                "kind": "collection",
                "canCreate": False,
                "canDelete": False,
                "canTest": False,
                "canToggle": False,
                "items": [
                    {
                        "id": str(u.get("id")),
                        "title": str(u.get("username", "User")),
                        "subtitle": ", ".join(u.get("roles") or []),
                        "fields": _dict_to_fields(u),
                        "raw": u,
                    }
                    for u in usr_r.json()
                ],
            }
        )
    return {"adapter": "kavita", "service_id": "kavita", "sections": sections}


async def _kavita_save_section(base: str, key: str, section_id: str, values: dict[str, Any]) -> dict[str, Any]:
    if section_id != "kavita_settings":
        return {"ok": False, "message": f"Unknown Kavita section {section_id}"}
    async with httpx.AsyncClient(timeout=8.0) as client:
        headers = await _kavita_auth_headers(client, base, key)
        cur = await client.get(f"{base}/api/Settings", headers=headers)
        merged = {**(cur.json() if cur.status_code == 200 else {}), **values}
        r = await client.post(f"{base}/api/Settings", headers=headers, json=merged)
        return {"ok": r.status_code == 200, "message": "Saved Kavita settings" if r.status_code == 200 else f"HTTP {r.status_code}"}


async def _kavita_mutate_item(
    base: str, key: str, section_id: str, op: str, item_id: str | None, payload: dict[str, Any]
) -> dict[str, Any]:
    if not key:
        return {"ok": False, "message": "Kavita API key is required."}
    if section_id != "kavita_libraries":
        return {"ok": False, "message": f"Unsupported Kavita section '{section_id}'"}
    async with httpx.AsyncClient(timeout=10.0) as client:
        headers = await _kavita_auth_headers(client, base, key)
        if op == "create":
            name = str(payload.get("name") or "").strip()
            if not name:
                return {"ok": False, "message": "Library name is required."}
            raw_folders = payload.get("folders")
            folders = (
                [str(f).strip() for f in raw_folders if str(f).strip()]
                if isinstance(raw_folders, list)
                else [f.strip() for f in str(raw_folders or "").split(",") if f.strip()]
            )
            if not folders:
                return {"ok": False, "message": "At least one folder path is required."}
            body = {
                "name": name,
                "type": int(payload.get("type") or 0),
                "folders": folders,
                "folderWatching": bool(payload.get("folderWatching", True)),
                "includeInDashboard": bool(payload.get("includeInDashboard", True)),
                "includeInRecommended": bool(payload.get("includeInRecommended", True)),
                "includeInSearch": bool(payload.get("includeInSearch", True)),
                "manageCollections": bool(payload.get("manageCollections", True)),
                "manageReadingLists": bool(payload.get("manageReadingLists", True)),
                "fileGroupTypes": [0, 1, 2, 3],
            }
            r = await client.post(f"{base}/api/Library/create", headers=headers, json=body)
            return {
                "ok": r.status_code in (200, 201),
                "message": f"Created Kavita library '{name}'" if r.status_code in (200, 201) else f"HTTP {r.status_code}: {r.text[:160]}",
            }
        if op == "delete" and item_id:
            r = await client.delete(f"{base}/api/Library/delete", headers=headers, params={"libraryId": item_id})
            return {
                "ok": r.status_code in (200, 204),
                "message": f"Deleted Kavita library #{item_id}" if r.status_code in (200, 204) else f"HTTP {r.status_code}",
            }
    return {"ok": False, "message": f"Unsupported op '{op}'"}


async def _kavita_system(sid: str, base: str, key: str) -> dict[str, Any]:
    sys_data = _docker_container_system(sid, "kavita")
    if key and base:
        try:
            async with httpx.AsyncClient(timeout=6.0) as client:
                headers = await _kavita_auth_headers(client, base, key)
                r = await client.get(f"{base}/api/Server/server-info-slim", headers=headers)
                if r.status_code != 200:
                    r = await client.get(f"{base}/api/Server/server-info", headers=headers)
                if r.status_code == 200 and isinstance(r.json(), dict):
                    info = r.json()
                    sys_data["status"].update({"kavitaVersion": info.get("kavitaVersion"), "installId": info.get("installId")})
                    sys_data["actions"] = [
                        {"id": "kavita_scan_all", "label": "Scan All Libraries"},
                        {"id": "kavita_refresh_metadata", "label": "Refresh Metadata"},
                        {"id": "kavita_backup_db", "label": "Backup Database"},
                        {"id": "kavita_clear_cache", "label": "Clear Cache"},
                        *sys_data.get("actions", []),
                    ]
        except Exception:
            pass
    return sys_data


async def _kavita_system_action(base: str, key: str, action: str) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=10.0) as client:
        headers = await _kavita_auth_headers(client, base, key)
        if action == "kavita_scan_all":
            r = await client.post(f"{base}/api/Library/scan-all", headers=headers)
            return {"ok": r.status_code == 200, "message": "Kavita library scan started" if r.status_code == 200 else f"HTTP {r.status_code}"}
        if action == "kavita_refresh_metadata":
            r = await client.post(f"{base}/api/Library/refresh-metadata", headers=headers)
            return {"ok": r.status_code == 200, "message": "Kavita metadata refresh started" if r.status_code == 200 else f"HTTP {r.status_code}"}
        if action == "kavita_backup_db":
            r = await client.post(f"{base}/api/Server/backup-db", headers=headers)
            return {"ok": r.status_code == 200, "message": "Kavita database backup started" if r.status_code == 200 else f"HTTP {r.status_code}"}
        if action == "kavita_clear_cache":
            r = await client.post(f"{base}/api/Server/clear-cache", headers=headers)
            return {"ok": r.status_code == 200, "message": "Kavita cache cleared" if r.status_code == 200 else f"HTTP {r.status_code}"}
    return {"ok": False, "message": f"Unknown action {action}"}


_SUWAYOMI_SETTINGS_QUERY = """
query GetSuwayomiSettings {
  settings {
    downloadsPath
    downloadAsCbz
    autoDownloadNewChapters
    autoDownloadNewChaptersLimit
    excludeEntryWithUnreadChapters
    extensionRepos
    maxSourcesInParallel
    globalUpdateInterval
  }
}
"""


async def _suwayomi_settings(base: str) -> dict[str, Any]:
    sections: list[dict[str, Any]] = []
    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            ab_r, gql_r, ext_r, cat_r, src_r = await asyncio.gather(
                client.get(f"{base}/api/v1/settings/about"),
                client.post(f"{base}/api/graphql", json={"query": _SUWAYOMI_SETTINGS_QUERY}),
                client.get(f"{base}/api/v1/extension/list"),
                client.get(f"{base}/api/v1/category"),
                client.get(f"{base}/api/v1/source/list"),
                return_exceptions=True,
            )
        if isinstance(gql_r, httpx.Response) and gql_r.status_code == 200:
            gql_data = (gql_r.json() or {}).get("data") or {}
            st = gql_data.get("settings")
            if isinstance(st, dict) and st:
                st_display = dict(st)
                if isinstance(st_display.get("extensionRepos"), list):
                    st_display["extensionRepos"] = ", ".join(st_display["extensionRepos"])
                sections.append(
                    {
                        "id": "suwayomi_settings",
                        "label": "Download & Extension Settings",
                        "kind": "form",
                        "fields": _dict_to_fields(st_display),
                        "raw": st_display,
                    }
                )
        if isinstance(ab_r, httpx.Response) and ab_r.status_code == 200 and isinstance(ab_r.json(), dict):
            sections.append({"id": "suwayomi_about", "label": "Server Info", "kind": "form", "fields": _dict_to_fields(ab_r.json()), "raw": ab_r.json()})
        if isinstance(ext_r, httpx.Response) and ext_r.status_code == 200 and isinstance(ext_r.json(), list):
            exts = ext_r.json()
            # Sort installed extensions first, then by name
            exts_sorted = sorted(exts, key=lambda e: (not bool(e.get("installed")), str(e.get("name", "")).lower()))
            sections.append(
                {
                    "id": "suwayomi_extensions",
                    "label": "Extensions",
                    "kind": "collection",
                    "canCreate": False,
                    "canDelete": True,
                    "canTest": False,
                    "canToggle": True,
                    "items": [
                        {
                            "id": str(e.get("pkgName") or e.get("apkName") or i),
                            "title": str(e.get("name") or e.get("pkgName") or "Extension"),
                            "subtitle": f"{e.get('lang', 'all')} · v{e.get('versionName', '?')} · {'Installed' if e.get('installed') else 'Available'}",
                            "enabled": bool(e.get("installed")),
                            "fields": _dict_to_fields(e),
                            "raw": e,
                        }
                        for i, e in enumerate(exts_sorted[:120])
                    ],
                }
            )
        if isinstance(cat_r, httpx.Response) and cat_r.status_code == 200 and isinstance(cat_r.json(), list):
            sections.append(
                {
                    "id": "suwayomi_categories",
                    "label": "Categories",
                    "kind": "collection",
                    "canCreate": True,
                    "canDelete": True,
                    "canTest": False,
                    "canToggle": False,
                    "items": [{"id": str(c.get("id")), "title": str(c.get("name", "Category")), "subtitle": f"Order {c.get('order', 0)}", "fields": _dict_to_fields(c, exclude={"id"}), "raw": c} for c in cat_r.json()],
                    "createFields": [{"key": "name", "label": "Category Name", "type": "text", "value": ""}],
                }
            )
        if isinstance(src_r, httpx.Response) and src_r.status_code == 200 and isinstance(src_r.json(), list):
            sections.append(
                {
                    "id": "suwayomi_sources",
                    "label": "Sources",
                    "kind": "collection",
                    "canCreate": False,
                    "canDelete": False,
                    "canTest": False,
                    "canToggle": False,
                    "items": [{"id": str(s.get("id")), "title": str(s.get("displayName") or s.get("name")), "subtitle": str(s.get("lang", "")), "fields": _dict_to_fields(s), "raw": s} for s in src_r.json()[:80]],
                }
            )
    except Exception:
        pass
    return {"adapter": "suwayomi", "service_id": "suwayomi", "sections": sections}


async def _suwayomi_save_section(base: str, section_id: str, values: dict[str, Any]) -> dict[str, Any]:
    if section_id != "suwayomi_settings":
        return {"ok": False, "message": f"Saving '{section_id}' is not supported for Suwayomi."}
    settings_input: dict[str, Any] = {}
    for k in (
        "downloadsPath",
        "downloadAsCbz",
        "autoDownloadNewChapters",
        "autoDownloadNewChaptersLimit",
        "excludeEntryWithUnreadChapters",
        "maxSourcesInParallel",
        "globalUpdateInterval",
    ):
        if k in values:
            settings_input[k] = values[k]
    if "extensionRepos" in values:
        raw_repos = values["extensionRepos"]
        settings_input["extensionRepos"] = (
            [str(r).strip() for r in raw_repos if str(r).strip()]
            if isinstance(raw_repos, list)
            else [r.strip() for r in str(raw_repos or "").split(",") if r.strip()]
        )
    mutation = """
    mutation SetSuwayomiSettings($input: SetSettingsInput!) {
      setSettings(input: $input) {
        settings { downloadsPath downloadAsCbz }
      }
    }
    """
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.post(f"{base}/api/graphql", json={"query": mutation, "variables": {"input": {"settings": settings_input}}})
    if r.status_code == 200 and not (r.json() or {}).get("errors"):
        return {"ok": True, "message": "Saved Suwayomi settings"}
    return {"ok": False, "message": f"Save failed (HTTP {r.status_code}): {r.text[:160]}"}


async def _suwayomi_mutate_item(
    base: str, section_id: str, op: str, item_id: str | None, payload: dict[str, Any]
) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=15.0) as client:
        if section_id == "suwayomi_extensions" and item_id:
            if op == "toggle":
                install = bool(payload.get("enabled", True))
                endpoint = "install" if install else "uninstall"
                r = await client.get(f"{base}/api/v1/extension/{endpoint}/{item_id}")
                return {
                    "ok": r.status_code in (200, 204),
                    "message": f"{'Installed' if install else 'Uninstalled'} extension {item_id}" if r.status_code in (200, 204) else f"HTTP {r.status_code}",
                }
            if op == "delete":
                r = await client.get(f"{base}/api/v1/extension/uninstall/{item_id}")
                return {"ok": r.status_code in (200, 204), "message": f"Uninstalled extension {item_id}" if r.status_code in (200, 204) else f"HTTP {r.status_code}"}
            return {"ok": False, "message": f"Unsupported op '{op}' for extensions"}

        if section_id != "suwayomi_categories":
            return {"ok": False, "message": f"Unsupported Suwayomi section '{section_id}'"}
        if op == "create":
            name = str(payload.get("name") or "").strip()
            if not name:
                return {"ok": False, "message": "Category name is required."}
            r = await client.post(f"{base}/api/v1/category", data={"name": name})
            return {"ok": r.status_code in (200, 201), "message": f"Created category '{name}'" if r.status_code in (200, 201) else f"HTTP {r.status_code}"}
        if op == "update" and item_id:
            name = str(payload.get("name") or "").strip()
            r = await client.patch(f"{base}/api/v1/category/{item_id}", data={"name": name})
            return {"ok": r.status_code in (200, 204), "message": "Updated category" if r.status_code in (200, 204) else f"HTTP {r.status_code}"}
        if op == "delete" and item_id:
            r = await client.delete(f"{base}/api/v1/category/{item_id}")
            return {"ok": r.status_code in (200, 204), "message": f"Deleted category #{item_id}" if r.status_code in (200, 204) else f"HTTP {r.status_code}"}
    return {"ok": False, "message": f"Unsupported op '{op}'"}


async def _suwayomi_system(sid: str, base: str) -> dict[str, Any]:
    sys_data = _docker_container_system(sid, "suwayomi")
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            r = await client.get(f"{base}/api/v1/settings/about")
            if r.status_code == 200 and isinstance(r.json(), dict):
                ab = r.json()
                sys_data["status"].update({"suwayomiVersion": ab.get("version"), "buildType": ab.get("buildType")})
                sys_data["actions"] = [
                    {"id": "suwayomi_update_library", "label": "Update Library Chapters"},
                    {"id": "suwayomi_download_start", "label": "Start Download Queue"},
                    {"id": "suwayomi_download_stop", "label": "Pause Download Queue"},
                    {"id": "suwayomi_download_clear", "label": "Clear Download Queue"},
                    *sys_data.get("actions", []),
                ]
    except Exception:
        pass
    return sys_data


async def _suwayomi_system_action(base: str, action: str) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=10.0) as client:
        if action == "suwayomi_update_library":
            r = await client.post(f"{base}/api/v1/update/fetch")
            return {"ok": r.status_code in (200, 204), "message": "Suwayomi library update started" if r.status_code in (200, 204) else f"HTTP {r.status_code}"}
        if action == "suwayomi_download_start":
            r = await client.get(f"{base}/api/v1/download/start")
            return {"ok": r.status_code in (200, 204), "message": "Suwayomi download queue started" if r.status_code in (200, 204) else f"HTTP {r.status_code}"}
        if action == "suwayomi_download_stop":
            r = await client.get(f"{base}/api/v1/download/stop")
            return {"ok": r.status_code in (200, 204), "message": "Suwayomi download queue paused" if r.status_code in (200, 204) else f"HTTP {r.status_code}"}
        if action == "suwayomi_download_clear":
            r = await client.get(f"{base}/api/v1/download/clear")
            return {"ok": r.status_code in (200, 204), "message": "Suwayomi download queue cleared" if r.status_code in (200, 204) else f"HTTP {r.status_code}"}
    return {"ok": False, "message": f"Unknown action '{action}'"}


# ---------------- BAZARR / SABNZBD / AUDIOBOOKSHELF / TAUTULLI / SYNCTHING ----------------


async def _bazarr_settings(base: str, key: str) -> dict[str, Any]:
    if not key or not base:
        return {"adapter": "bazarr", "service_id": "bazarr", "sections": [], "api_prompt": _build_api_prompt("bazarr")}
    headers = {"X-API-KEY": key}
    sections: list[dict[str, Any]] = []
    try:
        async with httpx.AsyncClient(timeout=6.0) as client:
            r = await client.get(f"{base}/api/system/settings", headers=headers)
        if r.status_code in (401, 403):
            return {"adapter": "bazarr", "service_id": "bazarr", "sections": [], "api_prompt": _build_api_prompt("bazarr", f"Key rejected (HTTP {r.status_code}).")}
        if r.status_code == 200 and isinstance(r.json(), dict):
            for group_name, group_val in r.json().items():
                if isinstance(group_val, dict):
                    sections.append({"id": f"bazarr_{group_name}", "label": _human_label(group_name), "kind": "form", "fields": _dict_to_fields(group_val), "raw": group_val})
    except Exception as exc:
        return {"adapter": "bazarr", "service_id": "bazarr", "message": f"Bazarr unreachable at {base}: {exc}", "sections": []}
    return {"adapter": "bazarr", "service_id": "bazarr", "sections": sections}


async def _bazarr_save_section(base: str, key: str, section_id: str, values: dict[str, Any]) -> dict[str, Any]:
    if not key:
        return {"ok": False, "message": "Bazarr API key is required."}
    if not section_id.startswith("bazarr_"):
        return {"ok": False, "message": f"Unknown Bazarr section '{section_id}'"}
    group = section_id[len("bazarr_"):]
    form_data: dict[str, str] = {}
    for k, v in values.items():
        if isinstance(v, bool):
            form_data[f"settings-{group}-{k}"] = "true" if v else "false"
        elif v is not None:
            form_data[f"settings-{group}-{k}"] = str(v)
    async with httpx.AsyncClient(timeout=8.0) as client:
        r = await client.post(f"{base}/api/system/settings", headers={"X-API-KEY": key}, data=form_data)
    return {
        "ok": r.status_code in (200, 204),
        "message": f"Saved Bazarr {_human_label(group)} settings" if r.status_code in (200, 204) else f"Save failed (HTTP {r.status_code}): {r.text[:180]}",
    }


async def _bazarr_system(sid: str, base: str, key: str) -> dict[str, Any]:
    sys_data = _docker_container_system(sid, "bazarr")
    if key and base:
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                r = await client.get(f"{base}/api/system/status", headers={"X-API-KEY": key})
                h_r = await client.get(f"{base}/api/system/health", headers={"X-API-KEY": key})
                if r.status_code == 200 and isinstance(r.json(), dict):
                    st = r.json().get("data") or r.json()
                    if isinstance(st, dict):
                        sys_data["status"].update({"bazarrVersion": st.get("bazarr_version"), "sonarrVersion": st.get("sonarr_version"), "radarrVersion": st.get("radarr_version")})
                        sys_data["actions"] = [{"id": "bazarr_restart", "label": "Restart Bazarr"}, *sys_data.get("actions", [])]
                if h_r.status_code == 200 and isinstance(h_r.json(), dict):
                    issues = h_r.json().get("data") or []
                    if isinstance(issues, list):
                        sys_data["health"] = [{"source": str(i.get("object", "Bazarr")), "type": "warning", "message": str(i.get("issue", ""))} for i in issues if isinstance(i, dict)]
        except Exception:
            pass
    return sys_data


async def _bazarr_system_action(base: str, key: str, action: str) -> dict[str, Any]:
    if not key:
        return {"ok": False, "message": "Bazarr API key is required."}
    if action == "bazarr_restart":
        async with httpx.AsyncClient(timeout=8.0) as client:
            r = await client.post(f"{base}/api/system", headers={"X-API-KEY": key}, params={"action": "restart"})
        return {"ok": r.status_code in (200, 204), "message": "Bazarr restart triggered" if r.status_code in (200, 204) else f"HTTP {r.status_code}"}
    return {"ok": False, "message": f"Unknown Bazarr action '{action}'"}


async def _sabnzbd_settings(base: str, key: str) -> dict[str, Any]:
    if not key or not base:
        return {"adapter": "sabnzbd", "service_id": "sabnzbd", "sections": [], "api_prompt": _build_api_prompt("sabnzbd")}
    sections: list[dict[str, Any]] = []
    try:
        async with httpx.AsyncClient(timeout=6.0) as client:
            r = await client.get(f"{base}/api", params={"mode": "get_config", "apikey": key, "output": "json"})
        if r.status_code == 200 and isinstance(r.json(), dict):
            raw = r.json()
            if raw.get("status") is False:
                return {"adapter": "sabnzbd", "service_id": "sabnzbd", "sections": [], "api_prompt": _build_api_prompt("sabnzbd", str(raw.get("error") or "SABnzbd rejected API key."))}
            cfg = raw.get("config") or {}
            for sec_name in ("misc", "logging", "switches", "servers", "categories"):
                val = cfg.get(sec_name)
                if isinstance(val, dict):
                    sections.append({"id": f"sab_{sec_name}", "label": _human_label(sec_name), "kind": "form", "fields": _dict_to_fields(val), "raw": val})
                elif isinstance(val, list):
                    is_cat = sec_name == "categories"
                    sections.append(
                        {
                            "id": f"sab_{sec_name}",
                            "label": _human_label(sec_name),
                            "kind": "collection",
                            "canCreate": is_cat,
                            "canDelete": is_cat,
                            "canTest": False,
                            "canToggle": False,
                            "items": [{"id": str(x.get("name") or i), "title": str(x.get("name") or x.get("host") or i), "subtitle": str(x.get("dir") or x.get("host") or ""), "fields": _dict_to_fields(x), "raw": x} for i, x in enumerate(val) if isinstance(x, dict)],
                            **(
                                {
                                    "createFields": [
                                        {"key": "name", "label": "Category Name", "type": "text", "value": ""},
                                        {"key": "dir", "label": "Folder / Path", "type": "text", "value": ""},
                                        {"key": "priority", "label": "Priority", "type": "number", "value": -100},
                                    ]
                                }
                                if is_cat
                                else {}
                            ),
                        }
                    )
    except Exception as exc:
        return {"adapter": "sabnzbd", "service_id": "sabnzbd", "message": f"SABnzbd unreachable at {base}: {exc}", "sections": []}
    return {"adapter": "sabnzbd", "service_id": "sabnzbd", "sections": sections}


async def _sabnzbd_save_section(base: str, key: str, section_id: str, values: dict[str, Any]) -> dict[str, Any]:
    if not key:
        return {"ok": False, "message": "SABnzbd API key is required."}
    if not section_id.startswith("sab_"):
        return {"ok": False, "message": f"Unknown SABnzbd section '{section_id}'"}
    sec = section_id[len("sab_"):]
    async with httpx.AsyncClient(timeout=10.0) as client:
        for k, v in values.items():
            if isinstance(v, (dict, list)):
                continue
            val_str = ("1" if v else "0") if isinstance(v, bool) else str(v)
            r = await client.get(
                f"{base}/api",
                params={"mode": "set_config", "section": sec, "keyword": k, "value": val_str, "apikey": key, "output": "json"},
            )
            if r.status_code != 200 or (isinstance(r.json(), dict) and r.json().get("status") is False):
                err = r.json().get("error") if r.status_code == 200 and isinstance(r.json(), dict) else f"HTTP {r.status_code}"
                return {"ok": False, "message": f"Failed saving {k}: {err}"}
    return {"ok": True, "message": f"Saved SABnzbd {_human_label(sec)} settings"}


async def _sabnzbd_mutate_item(
    base: str, key: str, section_id: str, op: str, item_id: str | None, payload: dict[str, Any]
) -> dict[str, Any]:
    if not key:
        return {"ok": False, "message": "SABnzbd API key is required."}
    if section_id != "sab_categories":
        return {"ok": False, "message": f"Item mutation not supported for {section_id}"}
    async with httpx.AsyncClient(timeout=8.0) as client:
        if op in ("create", "update"):
            name = str(payload.get("name") or item_id or "").strip()
            if not name:
                return {"ok": False, "message": "Category name is required."}
            params = {
                "mode": "set_config",
                "section": "categories",
                "keyword": name,
                "name": name,
                "dir": str(payload.get("dir") or ""),
                "priority": str(payload.get("priority", -100)),
                "apikey": key,
                "output": "json",
            }
            r = await client.get(f"{base}/api", params=params)
            ok = r.status_code == 200 and not (isinstance(r.json(), dict) and r.json().get("status") is False)
            return {"ok": ok, "message": f"Saved category '{name}'" if ok else f"Failed (HTTP {r.status_code})"}
        if op == "delete" and item_id:
            r = await client.get(
                f"{base}/api",
                params={"mode": "del_config", "section": "categories", "keyword": item_id, "apikey": key, "output": "json"},
            )
            ok = r.status_code == 200 and not (isinstance(r.json(), dict) and r.json().get("status") is False)
            return {"ok": ok, "message": f"Deleted category '{item_id}'" if ok else f"Failed (HTTP {r.status_code})"}
    return {"ok": False, "message": f"Unsupported op '{op}'"}


async def _sabnzbd_system(sid: str, base: str, key: str) -> dict[str, Any]:
    sys_data = _docker_container_system(sid, "sabnzbd")
    if key and base:
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                r = await client.get(f"{base}/api", params={"mode": "queue", "apikey": key, "output": "json"})
                if r.status_code == 200:
                    raw = r.json()
                    if isinstance(raw, dict) and raw.get("status") is False:
                        sys_data["health"] = [{"source": "SABnzbd Auth", "type": "error", "message": str(raw.get("error") or "Invalid API key")}]
                    else:
                        q = (raw or {}).get("queue") or {}
                        sys_data["status"].update({"sabnzbdVersion": q.get("version"), "diskspace1": q.get("diskspace1"), "speed": q.get("speed"), "paused": q.get("paused")})
                        sys_data["actions"] = [
                            {"id": "sab_pause", "label": "Pause Queue"},
                            {"id": "sab_resume", "label": "Resume Queue"},
                            {"id": "sab_restart", "label": "Restart SABnzbd"},
                            *sys_data.get("actions", []),
                        ]
        except Exception:
            pass
    return sys_data


async def _sabnzbd_system_action(base: str, key: str, action: str) -> dict[str, Any]:
    if not key:
        return {"ok": False, "message": "SABnzbd API key is required."}
    mode = {"sab_pause": "pause", "sab_resume": "resume", "sab_restart": "restart"}.get(action)
    if not mode:
        return {"ok": False, "message": f"Unknown SABnzbd action '{action}'"}
    async with httpx.AsyncClient(timeout=8.0) as client:
        r = await client.get(f"{base}/api", params={"mode": mode, "apikey": key, "output": "json"})
    ok = r.status_code == 200 and not (isinstance(r.json(), dict) and r.json().get("status") is False)
    return {"ok": ok, "message": f"SABnzbd {mode} executed" if ok else f"Failed (HTTP {r.status_code})"}


async def _audiobookshelf_settings(base: str, key: str) -> dict[str, Any]:
    if not key or not base:
        return {"adapter": "audiobookshelf", "service_id": "audiobookshelf", "sections": [], "api_prompt": _build_api_prompt("audiobookshelf")}
    headers = {"Authorization": f"Bearer {key}"}
    sections: list[dict[str, Any]] = []
    try:
        async with httpx.AsyncClient(timeout=6.0) as client:
            auth_r, lib_r, usr_r = await asyncio.gather(
                client.post(f"{base}/api/authorize", headers=headers),
                client.get(f"{base}/api/libraries", headers=headers),
                client.get(f"{base}/api/users", headers=headers),
                return_exceptions=True,
            )
        if isinstance(lib_r, httpx.Response) and lib_r.status_code in (401, 403):
            return {"adapter": "audiobookshelf", "service_id": "audiobookshelf", "sections": [], "api_prompt": _build_api_prompt("audiobookshelf", f"Token rejected (HTTP {lib_r.status_code}).")}
        if isinstance(auth_r, httpx.Response) and auth_r.status_code == 200 and isinstance(auth_r.json(), dict):
            srv_settings = auth_r.json().get("serverSettings") or {}
            if isinstance(srv_settings, dict) and srv_settings:
                sections.append(
                    {
                        "id": "abs_settings",
                        "label": "Server Settings",
                        "kind": "form",
                        "fields": _dict_to_fields(srv_settings, exclude={"id", "version"}),
                        "raw": srv_settings,
                    }
                )
        if isinstance(lib_r, httpx.Response) and lib_r.status_code == 200:
            libs = (lib_r.json() or {}).get("libraries") or []
            sections.append(
                {
                    "id": "abs_libraries",
                    "label": "Libraries",
                    "kind": "collection",
                    "canCreate": True,
                    "canDelete": True,
                    "canTest": False,
                    "canToggle": False,
                    "items": [{"id": str(l.get("id")), "title": str(l.get("name")), "subtitle": str(l.get("mediaType", "")), "fields": _dict_to_fields(l), "raw": l} for l in libs],
                    "createFields": [
                        {"key": "name", "label": "Library Name", "type": "text", "value": "Audiobooks"},
                        {
                            "key": "mediaType",
                            "label": "Media Type",
                            "type": "select",
                            "value": "book",
                            "options": [
                                {"value": "book", "label": "Audiobooks / Books"},
                                {"value": "podcast", "label": "Podcasts"},
                            ],
                        },
                        {"key": "folders", "label": "Folders (comma-separated, e.g. /audiobooks)", "type": "text", "value": "/audiobooks"},
                        {
                            "key": "provider",
                            "label": "Metadata Provider",
                            "type": "select",
                            "value": "audible",
                            "options": [
                                {"value": "audible", "label": "Audible"},
                                {"value": "google", "label": "Google Books"},
                                {"value": "openlibrary", "label": "Open Library"},
                                {"value": "itunes", "label": "iTunes"},
                            ],
                        },
                    ],
                }
            )
        if isinstance(usr_r, httpx.Response) and usr_r.status_code == 200:
            users = (usr_r.json() or {}).get("users") or []
            sections.append(
                {
                    "id": "abs_users",
                    "label": "Users",
                    "kind": "collection",
                    "canCreate": True,
                    "canDelete": True,
                    "canTest": False,
                    "canToggle": False,
                    "items": [{"id": str(u.get("id")), "title": str(u.get("username")), "subtitle": str(u.get("type", "user")), "fields": _dict_to_fields(u, exclude={"token"}), "raw": u} for u in users],
                    "createFields": [
                        {"key": "username", "label": "Username", "type": "text", "value": ""},
                        {"key": "password", "label": "Password", "type": "password", "value": ""},
                        {
                            "key": "type",
                            "label": "Role",
                            "type": "select",
                            "value": "user",
                            "options": [
                                {"value": "user", "label": "User"},
                                {"value": "admin", "label": "Admin"},
                            ],
                        },
                    ],
                }
            )
    except Exception as exc:
        return {"adapter": "audiobookshelf", "service_id": "audiobookshelf", "message": f"Audiobookshelf unreachable at {base}: {exc}", "sections": []}
    return {"adapter": "audiobookshelf", "service_id": "audiobookshelf", "sections": sections}


async def _audiobookshelf_save_section(base: str, key: str, section_id: str, values: dict[str, Any]) -> dict[str, Any]:
    if not key:
        return {"ok": False, "message": "Audiobookshelf API token is required."}
    if section_id != "abs_settings":
        return {"ok": False, "message": f"Unsupported Audiobookshelf section '{section_id}'"}
    async with httpx.AsyncClient(timeout=8.0) as client:
        r = await client.patch(f"{base}/api/settings", headers={"Authorization": f"Bearer {key}"}, json=values)
    return {
        "ok": r.status_code in (200, 204),
        "message": "Saved Audiobookshelf server settings" if r.status_code in (200, 204) else f"Save failed (HTTP {r.status_code}): {r.text[:180]}",
    }


async def _audiobookshelf_mutate_item(
    base: str, key: str, section_id: str, op: str, item_id: str | None, payload: dict[str, Any]
) -> dict[str, Any]:
    if not key:
        return {"ok": False, "message": "Audiobookshelf API token is required."}
    headers = {"Authorization": f"Bearer {key}"}
    async with httpx.AsyncClient(timeout=10.0) as client:
        if section_id == "abs_libraries":
            if op == "create":
                name = str(payload.get("name") or "").strip()
                raw_folders = payload.get("folders")
                folder_list = (
                    [str(f).strip() for f in raw_folders if str(f).strip()]
                    if isinstance(raw_folders, list)
                    else [f.strip() for f in str(raw_folders or "").split(",") if f.strip()]
                )
                if not name or not folder_list:
                    return {"ok": False, "message": "Library name and at least one folder path are required."}
                body = {
                    "name": name,
                    "mediaType": str(payload.get("mediaType") or "book"),
                    "provider": str(payload.get("provider") or "audible"),
                    "folders": [{"fullPath": fp} for fp in folder_list],
                }
                r = await client.post(f"{base}/api/libraries", headers=headers, json=body)
                return {
                    "ok": r.status_code in (200, 201),
                    "message": f"Created library '{name}'" if r.status_code in (200, 201) else f"HTTP {r.status_code}: {r.text[:160]}",
                }
            if op == "delete" and item_id:
                r = await client.delete(f"{base}/api/libraries/{item_id}", headers=headers)
                return {"ok": r.status_code in (200, 204), "message": "Deleted library" if r.status_code in (200, 204) else f"HTTP {r.status_code}"}
        if section_id == "abs_users":
            if op == "create":
                username = str(payload.get("username") or "").strip()
                password = str(payload.get("password") or "")
                if not username or not password:
                    return {"ok": False, "message": "Username and password are required."}
                r = await client.post(
                    f"{base}/api/users",
                    headers=headers,
                    json={"username": username, "password": password, "type": str(payload.get("type") or "user"), "isActive": True},
                )
                return {"ok": r.status_code in (200, 201), "message": f"Created user '{username}'" if r.status_code in (200, 201) else f"HTTP {r.status_code}"}
            if op == "delete" and item_id:
                r = await client.delete(f"{base}/api/users/{item_id}", headers=headers)
                return {"ok": r.status_code in (200, 204), "message": "Deleted user" if r.status_code in (200, 204) else f"HTTP {r.status_code}"}
    return {"ok": False, "message": f"Unsupported op '{op}' for {section_id}"}


async def _audiobookshelf_system(sid: str, base: str, key: str) -> dict[str, Any]:
    sys_data = _docker_container_system(sid, "audiobookshelf")
    if base:
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                r = await client.get(f"{base}/status")
                if r.status_code == 200 and isinstance(r.json(), dict):
                    st = r.json()
                    sys_data["status"].update({"serverVersion": st.get("serverVersion"), "isInit": st.get("isInit")})
                if key:
                    sys_data["actions"] = [
                        {"id": "abs_scan_all", "label": "Scan All Libraries"},
                        {"id": "abs_backup", "label": "Create Backup"},
                        *sys_data.get("actions", []),
                    ]
        except Exception:
            pass
    return sys_data


async def _audiobookshelf_system_action(base: str, key: str, action: str) -> dict[str, Any]:
    if not key:
        return {"ok": False, "message": "Audiobookshelf API token is required."}
    headers = {"Authorization": f"Bearer {key}"}
    if action == "abs_backup":
        async with httpx.AsyncClient(timeout=15.0) as client:
            r = await client.post(f"{base}/api/backups", headers=headers)
        return {"ok": r.status_code in (200, 201), "message": "Audiobookshelf backup created" if r.status_code in (200, 201) else f"HTTP {r.status_code}"}
    if action == "abs_scan_all":
        headers = {"Authorization": f"Bearer {key}"}
        async with httpx.AsyncClient(timeout=10.0) as client:
            lib_r = await client.get(f"{base}/api/libraries", headers=headers)
            if lib_r.status_code != 200:
                return {"ok": False, "message": f"Failed listing libraries (HTTP {lib_r.status_code})"}
            libs = (lib_r.json() or {}).get("libraries") or []
            scanned = 0
            for l in libs:
                if l.get("id"):
                    sr = await client.post(f"{base}/api/libraries/{l['id']}/scan", headers=headers)
                    if sr.status_code < 400:
                        scanned += 1
        return {"ok": True, "message": f"Triggered scan for {scanned} library/libraries."}
    return {"ok": False, "message": f"Unknown Audiobookshelf action '{action}'"}


async def _tautulli_settings(base: str, key: str) -> dict[str, Any]:
    if not key or not base:
        return {"adapter": "tautulli", "service_id": "tautulli", "sections": [], "api_prompt": _build_api_prompt("tautulli")}
    sections: list[dict[str, Any]] = []
    try:
        async with httpx.AsyncClient(timeout=6.0) as client:
            r = await client.get(f"{base}/api/v2", params={"apikey": key, "cmd": "get_settings"})
        if r.status_code == 200:
            resp_obj = (r.json() or {}).get("response") or {}
            if resp_obj.get("result") == "error":
                return {"adapter": "tautulli", "service_id": "tautulli", "sections": [], "api_prompt": _build_api_prompt("tautulli", str(resp_obj.get("message") or "Invalid API key."))}
            data = resp_obj.get("data") or {}
            if isinstance(data, dict):
                for g, gv in data.items():
                    if isinstance(gv, dict):
                        sections.append({"id": f"tautulli_{g}", "label": _human_label(g), "kind": "form", "fields": _dict_to_fields(gv), "raw": gv})
    except Exception as exc:
        return {"adapter": "tautulli", "service_id": "tautulli", "message": f"Tautulli unreachable at {base}: {exc}", "sections": []}
    return {"adapter": "tautulli", "service_id": "tautulli", "sections": sections}


async def _tautulli_save_section(base: str, key: str, section_id: str, values: dict[str, Any]) -> dict[str, Any]:
    if not key:
        return {"ok": False, "message": "Tautulli API key is required."}
    if not section_id.startswith("tautulli_"):
        return {"ok": False, "message": f"Unknown Tautulli section '{section_id}'"}
    section_name = section_id[len("tautulli_"):]
    params: dict[str, str] = {"apikey": key, "cmd": "set_config", "section": section_name}
    for k, v in values.items():
        if isinstance(v, (dict, list)):
            continue
        params[k] = ("1" if v else "0") if isinstance(v, bool) else str(v)
    async with httpx.AsyncClient(timeout=8.0) as client:
        r = await client.post(f"{base}/api/v2", data=params)
    if r.status_code == 200:
        resp_obj = (r.json() or {}).get("response") or {}
        if resp_obj.get("result") == "success":
            return {"ok": True, "message": f"Saved Tautulli {_human_label(section_name)} settings"}
        return {"ok": False, "message": str(resp_obj.get("message") or "Tautulli rejected settings update")}
    return {"ok": False, "message": f"Save failed (HTTP {r.status_code})"}


async def _tautulli_system(sid: str, base: str, key: str) -> dict[str, Any]:
    sys_data = _docker_container_system(sid, "tautulli")
    if key and base:
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                r = await client.get(f"{base}/api/v2", params={"apikey": key, "cmd": "get_tautulli_info"})
                if r.status_code == 200:
                    resp_obj = (r.json() or {}).get("response") or {}
                    if resp_obj.get("result") == "error":
                        sys_data["health"] = [{"source": "Tautulli Auth", "type": "error", "message": str(resp_obj.get("message") or "Invalid API key")}]
                    else:
                        info = resp_obj.get("data") or {}
                        if isinstance(info, dict):
                            sys_data["status"].update({"tautulliVersion": info.get("tautulli_version"), "branch": info.get("tautulli_branch")})
                            sys_data["actions"] = [
                                {"id": "tautulli_refresh_libs", "label": "Refresh Libraries List"},
                                {"id": "tautulli_restart", "label": "Restart Tautulli"},
                                *sys_data.get("actions", []),
                            ]
        except Exception:
            pass
    return sys_data


async def _tautulli_system_action(base: str, key: str, action: str) -> dict[str, Any]:
    if not key:
        return {"ok": False, "message": "Tautulli API key is required."}
    cmd = {"tautulli_refresh_libs": "refresh_libraries_list", "tautulli_restart": "restart"}.get(action)
    if not cmd:
        return {"ok": False, "message": f"Unknown Tautulli action '{action}'"}
    async with httpx.AsyncClient(timeout=8.0) as client:
        r = await client.get(f"{base}/api/v2", params={"apikey": key, "cmd": cmd})
    ok = r.status_code == 200 and ((r.json() or {}).get("response") or {}).get("result") == "success"
    return {"ok": ok, "message": f"Tautulli {cmd} executed" if ok else f"Failed (HTTP {r.status_code})"}


async def _syncthing_settings(base: str, key: str) -> dict[str, Any]:
    if not key or not base:
        return {"adapter": "syncthing", "service_id": "syncthing", "sections": [], "api_prompt": _build_api_prompt("syncthing")}
    sections: list[dict[str, Any]] = []
    try:
        async with httpx.AsyncClient(timeout=6.0) as client:
            r = await client.get(f"{base}/rest/config", headers={"X-API-Key": key})
        if r.status_code in (401, 403):
            return {"adapter": "syncthing", "service_id": "syncthing", "sections": [], "api_prompt": _build_api_prompt("syncthing", f"Key rejected (HTTP {r.status_code}).")}
        if r.status_code == 200 and isinstance(r.json(), dict):
            cfg = r.json()
            if isinstance(cfg.get("options"), dict):
                sections.append({"id": "syncthing_options", "label": "Options", "kind": "form", "fields": _dict_to_fields(cfg["options"]), "raw": cfg["options"]})
            if isinstance(cfg.get("gui"), dict):
                sections.append({"id": "syncthing_gui", "label": "Web GUI", "kind": "form", "fields": _dict_to_fields(cfg["gui"]), "raw": cfg["gui"]})
            if isinstance(cfg.get("folders"), list):
                sections.append(
                    {
                        "id": "syncthing_folders",
                        "label": "Folders",
                        "kind": "collection",
                        "canCreate": True,
                        "canDelete": True,
                        "canTest": False,
                        "canToggle": True,
                        "items": [
                            {
                                "id": str(f.get("id")),
                                "title": str(f.get("label") or f.get("id")),
                                "subtitle": str(f.get("path", "")),
                                "enabled": not bool(f.get("paused", False)),
                                "fields": _dict_to_fields(f),
                                "raw": f,
                            }
                            for f in cfg["folders"]
                        ],
                        "createFields": [
                            {"key": "id", "label": "Folder ID", "type": "text", "value": ""},
                            {"key": "label", "label": "Label", "type": "text", "value": ""},
                            {"key": "path", "label": "Path", "type": "text", "value": "/data"},
                        ],
                    }
                )
    except Exception as exc:
        return {"adapter": "syncthing", "service_id": "syncthing", "message": f"Syncthing unreachable at {base}: {exc}", "sections": []}
    return {"adapter": "syncthing", "service_id": "syncthing", "sections": sections}


async def _syncthing_save_section(base: str, key: str, section_id: str, values: dict[str, Any]) -> dict[str, Any]:
    if not key:
        return {"ok": False, "message": "Syncthing API key is required."}
    ep_map = {"syncthing_options": "/rest/config/options", "syncthing_gui": "/rest/config/gui"}
    ep = ep_map.get(section_id)
    if not ep:
        return {"ok": False, "message": f"Unknown Syncthing section '{section_id}'"}
    headers = {"X-API-Key": key}
    async with httpx.AsyncClient(timeout=8.0) as client:
        r = await client.patch(f"{base}{ep}", headers=headers, json=values)
    return {
        "ok": r.status_code in (200, 204),
        "message": f"Saved Syncthing {section_id.replace('syncthing_', '')}" if r.status_code in (200, 204) else f"Save failed (HTTP {r.status_code}): {r.text[:180]}",
    }


async def _syncthing_mutate_item(
    base: str, key: str, section_id: str, op: str, item_id: str | None, payload: dict[str, Any]
) -> dict[str, Any]:
    if not key:
        return {"ok": False, "message": "Syncthing API key is required."}
    if section_id != "syncthing_folders":
        return {"ok": False, "message": f"Unsupported Syncthing section '{section_id}'"}
    headers = {"X-API-Key": key}
    async with httpx.AsyncClient(timeout=8.0) as client:
        if op == "create":
            body = dict(payload["raw"]) if isinstance(payload.get("raw"), dict) else dict(payload)
            body.pop("__base__", None)
            if not body.get("id") or not body.get("path"):
                return {"ok": False, "message": "Folder ID and path are required."}
            r = await client.post(f"{base}/rest/config/folders", headers=headers, json=body)
            return {"ok": r.status_code in (200, 201, 204), "message": f"Added Syncthing folder '{body['id']}'" if r.status_code in (200, 201, 204) else f"HTTP {r.status_code}: {r.text[:180]}"}
        if op == "update" and item_id:
            body = dict(payload["raw"]) if isinstance(payload.get("raw"), dict) else dict(payload)
            if "enabled" in body:
                body["paused"] = not bool(body.pop("enabled"))
            r = await client.patch(f"{base}/rest/config/folders/{quote(item_id, safe='')}", headers=headers, json=body)
            return {"ok": r.status_code in (200, 204), "message": f"Updated folder '{item_id}'" if r.status_code in (200, 204) else f"HTTP {r.status_code}: {r.text[:180]}"}
        if op == "delete" and item_id:
            r = await client.delete(f"{base}/rest/config/folders/{quote(item_id, safe='')}", headers=headers)
            return {"ok": r.status_code in (200, 204), "message": f"Deleted folder '{item_id}'" if r.status_code in (200, 204) else f"HTTP {r.status_code}: {r.text[:180]}"}
    return {"ok": False, "message": f"Unsupported op '{op}'"}


async def _syncthing_system(sid: str, base: str, key: str) -> dict[str, Any]:
    sys_data = _docker_container_system(sid, "syncthing")
    if key and base:
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                r = await client.get(f"{base}/rest/system/status", headers={"X-API-Key": key})
                v_r = await client.get(f"{base}/rest/system/version", headers={"X-API-Key": key})
                if r.status_code == 200 and isinstance(r.json(), dict):
                    st = r.json()
                    sys_data["status"].update({"myID": st.get("myID"), "uptime": st.get("uptime")})
                if v_r.status_code == 200 and isinstance(v_r.json(), dict):
                    sys_data["status"]["syncthingVersion"] = v_r.json().get("version")
                sys_data["actions"] = [
                    {"id": "syncthing_rescan", "label": "Rescan All Folders"},
                    {"id": "syncthing_restart", "label": "Restart Syncthing"},
                    *sys_data.get("actions", []),
                ]
        except Exception:
            pass
    return sys_data


async def _syncthing_system_action(base: str, key: str, action: str) -> dict[str, Any]:
    if not key:
        return {"ok": False, "message": "Syncthing API key is required."}
    ep = {"syncthing_rescan": "/rest/db/scan", "syncthing_restart": "/rest/system/restart"}.get(action)
    if not ep:
        return {"ok": False, "message": f"Unknown Syncthing action '{action}'"}
    async with httpx.AsyncClient(timeout=8.0) as client:
        r = await client.post(f"{base}{ep}", headers={"X-API-Key": key})
    return {"ok": r.status_code in (200, 204), "message": f"Executed {action}" if r.status_code in (200, 204) else f"HTTP {r.status_code}"}
