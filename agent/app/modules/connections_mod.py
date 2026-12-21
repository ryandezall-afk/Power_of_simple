from __future__ import annotations

import base64
import configparser
import json
from pathlib import Path
import re
import secrets
import uuid
import xml.etree.ElementTree as ET
from typing import Any
from urllib.parse import urlparse

import httpx
import yaml

from app.core.config import get_settings, load_custom_services, save_custom_services
from app.modules.docker_mod import DockerModule

HOST_CONFIGS_DIR = Path("/host_server/configs")

# Canonical internal Docker network endpoints for known containers
KNOWN_ENDPOINTS: dict[str, dict[str, Any]] = {
    "radarr": {"name": "Radarr", "host": "radarr", "port": 7878, "scheme": "http", "health_path": "/api/v3/system/status"},
    "sonarr": {"name": "Sonarr", "host": "sonarr", "port": 8989, "scheme": "http", "health_path": "/api/v3/system/status"},
    "prowlarr": {"name": "Prowlarr", "host": "prowlarr", "port": 9696, "scheme": "http", "health_path": "/api/v1/system/status"},
    "seerr": {"name": "Seerr", "host": "seerr", "port": 5055, "scheme": "http", "health_path": "/api/v1/status"},
    "jellyseerr": {"name": "Jellyseerr", "host": "jellyseerr", "port": 5055, "scheme": "http", "health_path": "/api/v1/status"},
    "jellyfin": {"name": "Jellyfin", "host": "jellyfin", "port": 8096, "scheme": "http", "health_path": "/System/Info/Public"},
    "plex": {"name": "Plex", "host": "plex", "port": 32400, "scheme": "http", "health_path": "/identity"},
    "qbittorrent": {"name": "qBittorrent", "host": "gluetun", "port": 8080, "scheme": "http", "health_path": "/api/v2/app/version"},
    "flaresolverr": {"name": "FlareSolverr", "host": "flaresolverr", "port": 8191, "scheme": "http", "health_path": "/health"},
    "deemix": {"name": "Deemix", "host": "deemix", "port": 6595, "scheme": "http", "health_path": "/"},
    "dispatcharr": {"name": "Dispatcharr", "host": "dispatcharr", "port": 9191, "scheme": "http", "health_path": "/"},
    "kavita": {"name": "Kavita", "host": "kavita", "port": 5000, "scheme": "http", "health_path": "/api/health"},
    "suwayomi": {"name": "Suwayomi", "host": "suwayomi", "port": 4567, "scheme": "http", "health_path": "/api/v1/settings/about"},
    "lidarr": {"name": "Lidarr", "host": "lidarr", "port": 8686, "scheme": "http", "health_path": "/api/v1/system/status"},
    "readarr": {"name": "Readarr", "host": "readarr", "port": 8787, "scheme": "http", "health_path": "/api/v1/system/status"},
    "shelfmark": {"name": "Shelfmark", "host": "shelfmark", "port": 8084, "scheme": "http", "health_path": "/api/stats"},
    "bazarr": {"name": "Bazarr", "host": "bazarr", "port": 6767, "scheme": "http", "health_path": "/api/system/status"},
    "sabnzbd": {"name": "SABnzbd", "host": "sabnzbd", "port": 8080, "scheme": "http", "health_path": "/api?mode=version&output=json"},
    "audiobookshelf": {"name": "Audiobookshelf", "host": "audiobookshelf", "port": 80, "scheme": "http", "health_path": "/healthcheck"},
    "tautulli": {"name": "Tautulli", "host": "tautulli", "port": 8181, "scheme": "http", "health_path": "/api/v2?cmd=status"},
    "syncthing": {"name": "Syncthing", "host": "syncthing", "port": 8384, "scheme": "http", "health_path": "/rest/noauth/health"},
    "adguardhome": {"name": "AdGuard Home", "host": "adguardhome", "port": 80, "scheme": "http", "health_path": "/control/status"},
    "pihole": {"name": "Pi-hole", "host": "pihole", "port": 80, "scheme": "http", "health_path": "/admin/api.php"},
    "grafana": {"name": "Grafana", "host": "grafana", "port": 3000, "scheme": "http", "health_path": "/api/health"},
    "uptime-kuma": {"name": "Uptime Kuma", "host": "uptime-kuma", "port": 3001, "scheme": "http", "health_path": "/"},
    "vaultwarden": {"name": "Vaultwarden", "host": "vaultwarden", "port": 80, "scheme": "http", "health_path": "/alive"},
}

# Compatible outgoing target containers for each source service
COMPATIBLE_TARGETS: dict[str, list[str]] = {
    "seerr": ["radarr", "sonarr", "jellyfin"],
    "jellyseerr": ["radarr", "sonarr", "jellyfin"],
    "overseerr": ["radarr", "sonarr", "jellyfin"],
    "prowlarr": ["radarr", "sonarr", "lidarr", "readarr", "flaresolverr"],
    "sonarr": ["qbittorrent", "sabnzbd", "prowlarr", "jellyfin"],
    "radarr": ["qbittorrent", "sabnzbd", "prowlarr", "jellyfin"],
    "lidarr": ["qbittorrent", "sabnzbd", "prowlarr", "jellyfin"],
    "readarr": ["qbittorrent", "sabnzbd", "prowlarr"],
    "bazarr": ["sonarr", "radarr"],
}

# Recommended compatible containers pre-selected when auto-selecting targets
RECOMMENDED_TARGETS: dict[str, list[str]] = {
    "seerr": ["radarr", "sonarr", "jellyfin"],
    "jellyseerr": ["radarr", "sonarr", "jellyfin"],
    "overseerr": ["radarr", "sonarr", "jellyfin"],
    "prowlarr": ["radarr", "sonarr", "lidarr", "readarr", "flaresolverr"],
    "sonarr": ["qbittorrent", "prowlarr"],
    "radarr": ["qbittorrent", "prowlarr"],
    "lidarr": ["qbittorrent", "prowlarr"],
    "readarr": ["qbittorrent", "prowlarr"],
    "bazarr": ["sonarr", "radarr"],
}


def _service_config_dir(service_id: str) -> Path:
    return HOST_CONFIGS_DIR / service_id.lower()


def _seerr_settings_path(sid: str) -> Path | None:
    for candidate in (sid, "seerr", "jellyseerr", "overseerr"):
        p = _service_config_dir(candidate) / "settings.json"
        if p.exists():
            return p
    return None


def _bazarr_config_path(sid: str = "bazarr") -> Path | None:
    cfg_dir = _service_config_dir(sid)
    for rel in (Path("config") / "config.yaml", Path("config.yaml")):
        p = cfg_dir / rel
        if p.exists():
            return p
    return None


def _service_base_url(service_id: str) -> str:
    sid = service_id.lower()
    services = load_custom_services(get_settings().custom_services_path)
    svc = next((s for s in services if str(s.get("id", "")).lower() == sid), None)
    if svc:
        internal = str(svc.get("internal_url") or "").strip().rstrip("/")
        if internal and not _is_broken_host(_extract_host_port(internal)[0]) and ".ts.net" not in internal.lower():
            return internal
    ep = KNOWN_ENDPOINTS.get(sid)
    if ep:
        return f"{ep['scheme']}://{ep['host']}:{ep['port']}"
    if svc:
        raw = str(svc.get("internal_url") or svc.get("url") or "").strip().rstrip("/")
        if raw:
            return raw
    return f"http://{sid}:80"


def read_service_api_key(service_id: str) -> dict[str, Any]:
    sid = service_id.lower()
    cfg_dir = _service_config_dir(sid)

    # 1. Arr stack (config.xml)
    if sid in ("radarr", "sonarr", "prowlarr", "lidarr", "readarr"):
        xml_path = cfg_dir / "config.xml"
        if xml_path.exists():
            try:
                tree = ET.parse(xml_path)
                root = tree.getroot()
                api_el = root.find("ApiKey")
                key = (api_el.text or "").strip() if api_el is not None else ""
                return {
                    "api_key": key or None,
                    "source": str(xml_path),
                    "can_regenerate": True,
                }
            except Exception:
                pass

    # 2. Bazarr (config/config.yaml)
    if sid == "bazarr":
        yaml_path = _bazarr_config_path(sid)
        if yaml_path:
            try:
                data = yaml.safe_load(yaml_path.read_text(encoding="utf-8")) or {}
                key = str((data.get("auth") or {}).get("apikey") or "").strip()
                if key:
                    return {
                        "api_key": key,
                        "source": str(yaml_path),
                        "can_regenerate": False,
                    }
            except Exception:
                pass

    # 3. Seerr / Jellyseerr / Overseerr (settings.json)
    if sid in ("seerr", "jellyseerr", "overseerr"):
        json_path = _seerr_settings_path(sid)
        if json_path:
            try:
                data = json.loads(json_path.read_text(encoding="utf-8"))
                key = str((data.get("main") or {}).get("apiKey") or "").strip()
                return {
                    "api_key": key or None,
                    "source": str(json_path),
                    "can_regenerate": True,
                }
            except Exception:
                pass

    # 4. Tautulli (config.ini)
    if sid == "tautulli":
        ini_path = cfg_dir / "config.ini"
        if ini_path.exists():
            try:
                cp = configparser.ConfigParser()
                cp.read(ini_path, encoding="utf-8")
                key = cp.get("General", "api_key", fallback="").strip()
                if key:
                    return {
                        "api_key": key,
                        "source": str(ini_path),
                        "can_regenerate": False,
                    }
            except Exception:
                pass

    # 5. Fallback to custom_services.yaml
    services = load_custom_services(get_settings().custom_services_path)
    svc = next((s for s in services if str(s.get("id", "")).lower() == sid), None)
    if svc and svc.get("api_key"):
        return {
            "api_key": str(svc["api_key"]),
            "source": "custom_services.yaml",
            "can_regenerate": False,
        }

    return {
        "api_key": None,
        "source": None,
        "can_regenerate": sid in ("radarr", "sonarr", "prowlarr", "lidarr", "readarr", "seerr", "jellyseerr", "overseerr"),
    }


def regenerate_service_api_key(
    service_id: str,
    docker_mod: DockerModule,
) -> dict[str, Any]:
    sid = service_id.lower()
    cfg_dir = _service_config_dir(sid)
    new_key: str

    if sid in ("radarr", "sonarr", "prowlarr", "lidarr", "readarr"):
        xml_path = cfg_dir / "config.xml"
        if not xml_path.exists():
            return {"ok": False, "message": f"Config file not found at {xml_path}"}
        new_key = secrets.token_hex(16)
        raw = xml_path.read_text(encoding="utf-8")
        if "<ApiKey>" in raw:
            updated = re.sub(r"<ApiKey>.*?</ApiKey>", f"<ApiKey>{new_key}</ApiKey>", raw, flags=re.DOTALL)
        else:
            updated = raw.replace("</Config>", f"  <ApiKey>{new_key}</ApiKey>\n</Config>")
        xml_path.write_text(updated, encoding="utf-8")
    elif sid in ("seerr", "jellyseerr", "overseerr"):
        json_path = _seerr_settings_path(sid)
        if not json_path:
            return {"ok": False, "message": f"Settings file not found for {service_id}."}
        raw_str = f"{int(secrets.randbits(48))}-{uuid.uuid4()}"
        new_key = base64.b64encode(raw_str.encode("utf-8")).decode("utf-8")
        data = json.loads(json_path.read_text(encoding="utf-8"))
        data.setdefault("main", {})["apiKey"] = new_key
        json_path.write_text(json.dumps(data, indent=1), encoding="utf-8")
    else:
        return {"ok": False, "message": f"API key regeneration is not supported for '{service_id}'."}

    # Sync custom_services.yaml so Power of Simple stays authenticated
    cfg_path = get_settings().custom_services_path
    services = load_custom_services(cfg_path)
    changed = False
    for s in services:
        if str(s.get("id", "")).lower() == sid:
            s["api_key"] = new_key
            changed = True
    if changed:
        save_custom_services(services, cfg_path)

    # Restart container so it picks up the new API key
    restart_res = docker_mod.container_action(sid, "restart")
    return {
        "ok": True,
        "api_key": new_key,
        "message": f"Regenerated API key for {service_id} and restarted container."
        if restart_res.ok
        else f"Regenerated API key for {service_id} (restart manually if needed).",
    }


def _is_broken_host(host: str) -> bool:
    h = (host or "").strip().lower()
    if not h:
        return True
    if h in ("localhost", "127.0.0.1", "::1"):
        return True
    if re.match(r"^192\.168\.\d+\.\d+$", h) or re.match(r"^10\.\d+\.\d+\.\d+$", h):
        return True
    return False


def _infer_target_id(name_or_impl: str, url_or_host: str = "", port: int = 0) -> str:
    text = f"{name_or_impl} {url_or_host}".lower()
    for candidate in (
        "radarr",
        "sonarr",
        "prowlarr",
        "lidarr",
        "readarr",
        "qbittorrent",
        "sabnzbd",
        "nzbget",
        "transmission",
        "deluge",
        "flaresolverr",
        "jellyfin",
        "plex",
        "emby",
        "tautulli",
        "jackett",
        "audiobookshelf",
        "kavita",
    ):
        if candidate in text:
            return candidate
    if port == 9696:
        return "prowlarr"
    if port == 8191:
        return "flaresolverr"
    if port == 7878:
        return "radarr"
    if port == 8989:
        return "sonarr"
    if port == 8096:
        return "jellyfin"
    return (name_or_impl or "service").strip().lower().replace(" ", "-")


def _recommended_url_for(target_id: str, fallback_url: str) -> str:
    ep = KNOWN_ENDPOINTS.get(target_id.lower())
    if ep:
        return f"{ep['scheme']}://{ep['host']}:{ep['port']}"
    return fallback_url


async def login_qbittorrent(
    client: httpx.AsyncClient,
    base_url: str,
    username: str | None = None,
    password: str | None = None,
) -> bool:
    """Authenticate an httpx client against qBittorrent WebUI API v2 when credentials are available."""
    base = (base_url or "").strip().rstrip("/")
    if not base:
        return False
    settings = get_settings()
    user = (username if username is not None else settings.qbittorrent_username) or ""
    pwd = (password if password is not None else settings.qbittorrent_password) or ""
    user = user.strip()
    if not user or not pwd or set(pwd.strip()) <= {"*", "•"}:
        return False
    try:
        resp = await client.post(
            f"{base}/api/v2/auth/login",
            data={"username": user, "password": pwd},
            headers={"Referer": base},
        )
        return resp.status_code == 200 and resp.text.strip() == "Ok."
    except Exception:
        return False


async def _test_arr_resource(
    client: httpx.AsyncClient,
    base: str,
    api_ver: str,
    headers: dict[str, str],
    resource: str,
    payload: dict[str, Any],
    fallback_label: str = "Connection test failed",
) -> dict[str, Any] | None:
    """Ask Sonarr/Radarr/Prowlarr to test a configured resource using its stored credentials."""
    try:
        resp = await client.post(
            f"{base}/api/{api_ver}/{resource}/test",
            headers=headers,
            json=payload,
            timeout=6.0,
        )
        if resp.status_code in (200, 202):
            return {
                "ok": True,
                "status_code": resp.status_code,
                "detail": f"Connected (verified by app, HTTP {resp.status_code})",
            }
        if resp.status_code == 400:
            detail = fallback_label
            try:
                body = resp.json()
                if isinstance(body, list) and body:
                    first = body[0]
                    if isinstance(first, dict) and first.get("errorMessage"):
                        detail = str(first["errorMessage"]).strip()
                elif isinstance(body, dict) and body.get("message"):
                    detail = str(body["message"]).strip()
            except Exception:
                pass
            return {"ok": False, "status_code": 400, "detail": detail}
        return None
    except Exception:
        return None


def _validate_probe_payload(tid: str, resp: httpx.Response) -> tuple[bool, str]:
    """Verify the HTTP 2xx/3xx response is a real service API payload, not an auth/error page."""
    ctype = (resp.headers.get("content-type") or "").lower()
    text = (resp.text or "").strip()

    if tid in ("radarr", "sonarr", "prowlarr", "lidarr", "readarr"):
        try:
            data = resp.json()
            if isinstance(data, dict) and (data.get("version") or data.get("appName")):
                ver = data.get("version") or "ok"
                return True, f"Connected (v{ver}, HTTP {resp.status_code})"
            return False, "Invalid Arr API payload (expected JSON system status — check URL/proxy)"
        except Exception:
            return False, f"Expected JSON from {tid.capitalize()} API, received {ctype or 'non-JSON'} (HTTP {resp.status_code})"

    if tid == "jellyfin":
        try:
            data = resp.json()
            if isinstance(data, dict) and (data.get("ServerName") or data.get("Version") or data.get("Id")):
                return True, f"Connected ({data.get('ServerName') or 'Jellyfin'} v{data.get('Version', '?')}, HTTP {resp.status_code})"
            return False, "Invalid Jellyfin response (missing ServerName/Version)"
        except Exception:
            return False, f"Expected JSON from Jellyfin, received {ctype or 'non-JSON'}"

    if tid in ("seerr", "jellyseerr", "overseerr"):
        try:
            data = resp.json()
            if isinstance(data, dict) and ("version" in data or "status" in data):
                return True, f"Connected (v{data.get('version', '?')}, HTTP {resp.status_code})"
            return False, "Invalid Seerr status payload"
        except Exception:
            return False, f"Expected JSON from Seerr, received {ctype or 'non-JSON'}"

    if tid == "qbittorrent":
        if text.lower().startswith("<!doctype") or text.lower().startswith("<html") or not text:
            return False, "Unexpected HTML/empty response from qBittorrent WebUI API"
        return True, f"Connected (qBittorrent {text[:32]}, HTTP {resp.status_code})"

    if tid == "tautulli":
        try:
            data = resp.json()
            r_obj = (data.get("response") or {}) if isinstance(data, dict) else {}
            if r_obj.get("result") == "error":
                return False, f"Tautulli auth/API error: {r_obj.get('message') or 'Invalid apikey'}"
            if r_obj.get("result") == "success":
                return True, f"Connected (Tautulli API OK, HTTP {resp.status_code})"
            return False, "Unexpected Tautulli API response"
        except Exception:
            return False, f"Expected JSON from Tautulli, received {ctype or 'non-JSON'}"

    if tid == "sabnzbd":
        try:
            data = resp.json()
            if isinstance(data, dict):
                if data.get("status") is False:
                    return False, f"SABnzbd error: {data.get('error') or 'Auth/API rejected'}"
                if data.get("version") or "status" in data:
                    ver = data.get("version") or "ok"
                    return True, f"Connected (SABnzbd {ver}, HTTP {resp.status_code})"
            return False, "Unexpected SABnzbd API response"
        except Exception:
            return False, f"Expected JSON from SABnzbd, received {ctype or 'non-JSON'}"

    if tid == "plex":
        if "MachineIdentifier" in text or "machineIdentifier" in text or "MediaContainer" in text:
            return True, f"Connected (Plex identity verified, HTTP {resp.status_code})"
        return False, "Unexpected response from Plex /identity"

    if tid == "flaresolverr":
        try:
            data = resp.json()
            if isinstance(data, dict) and (data.get("status") == "ok" or data.get("version")):
                return True, f"Connected (FlareSolverr OK, HTTP {resp.status_code})"
            return False, "Unexpected FlareSolverr health payload"
        except Exception:
            return False, f"Expected JSON from FlareSolverr, received {ctype or 'non-JSON'}"

    if tid == "bazarr":
        try:
            data = resp.json()
            if isinstance(data, dict) and ("data" in data or "bazarr_version" in data):
                return True, f"Connected (Bazarr OK, HTTP {resp.status_code})"
            return False, "Unexpected Bazarr status payload"
        except Exception:
            return False, f"Expected JSON from Bazarr, received {ctype or 'non-JSON'}"

    return True, f"Connected (HTTP {resp.status_code})"


async def _test_endpoint(
    url: str,
    api_key: str | None = None,
    target_id: str | None = None,
) -> dict[str, Any]:
    clean = (url or "").strip().rstrip("/")
    if not clean or clean in ("http://:80", "https://:80", "http://", "https://"):
        return {"ok": False, "status_code": None, "detail": "No host configured"}
    tid = (target_id or "").lower()
    probe_path = (KNOWN_ENDPOINTS.get(tid) or {}).get("health_path", "")
    if probe_path and not clean.endswith(probe_path):
        parsed = urlparse(clean)
        origin = f"{parsed.scheme}://{parsed.netloc}" if parsed.scheme and parsed.netloc else clean
        probe_url = f"{origin}{probe_path}"
    else:
        probe_url = clean
    effective_key = api_key
    if (not effective_key or set(effective_key.strip()) <= {"*", "•"}) and tid:
        effective_key = read_service_api_key(tid).get("api_key")
    if effective_key and tid in ("tautulli", "sabnzbd") and "apikey=" not in probe_url.lower():
        sep = "&" if "?" in probe_url else "?"
        probe_url = f"{probe_url}{sep}apikey={effective_key}"
    headers: dict[str, str] = {"Host": "localhost"} if tid in ("radarr", "sonarr", "prowlarr", "lidarr", "readarr") else {}
    if effective_key:
        headers["X-Api-Key"] = effective_key
        if tid == "jellyfin":
            headers["Authorization"] = f'MediaBrowser Token="{effective_key}"'
        elif tid == "bazarr":
            headers["X-API-KEY"] = effective_key
        elif tid == "audiobookshelf":
            headers["Authorization"] = f"Bearer {effective_key}"
        else:
            headers["X-Emby-Token"] = effective_key
    try:
        async with httpx.AsyncClient(timeout=4.0, follow_redirects=True) as client:
            if tid == "qbittorrent":
                parsed_q = urlparse(clean)
                q_origin = f"{parsed_q.scheme}://{parsed_q.netloc}" if parsed_q.scheme and parsed_q.netloc else clean
                await login_qbittorrent(client, q_origin)
            resp = await client.get(probe_url, headers=headers)
            if 200 <= resp.status_code < 400:
                valid, msg = _validate_probe_payload(tid, resp)
                return {"ok": valid, "status_code": resp.status_code, "detail": msg}
            if resp.status_code in (401, 403):
                if tid == "qbittorrent":
                    return {
                        "ok": False,
                        "status_code": resp.status_code,
                        "detail": f"Auth failed (HTTP {resp.status_code}) — configure POS_QBITTORRENT_USERNAME/PASSWORD or whitelist Docker subnet in qBittorrent Web UI",
                    }
                return {"ok": False, "status_code": resp.status_code, "detail": f"Auth failed (HTTP {resp.status_code}) — check API key"}
            return {"ok": False, "status_code": resp.status_code, "detail": f"HTTP {resp.status_code}"}
    except httpx.TimeoutException:
        return {"ok": False, "status_code": None, "detail": f"Timed out connecting to {probe_url}"}
    except httpx.ConnectError as exc:
        err_s = str(exc)
        if "Name or service not known" in err_s or "Temporary failure in name resolution" in err_s or "getaddrinfo" in err_s:
            return {"ok": False, "status_code": None, "detail": f"DNS resolution failed — container/host unreachable on Docker network ({exc})"}
        return {"ok": False, "status_code": None, "detail": f"Connection refused / unreachable ({exc})"}
    except Exception as exc:
        return {"ok": False, "status_code": None, "detail": str(exc)}


def _extract_host_port(url_or_host: str, default_port: int = 80) -> tuple[str, int, bool]:
    raw = (url_or_host or "").strip()
    if "://" in raw:
        p = urlparse(raw)
        return (p.hostname or "", p.port or (443 if p.scheme == "https" else default_port), p.scheme == "https")
    if ":" in raw:
        h, p_str = raw.rsplit(":", 1)
        try:
            return (h, int(p_str), False)
        except ValueError:
            return (raw, default_port, False)
    return (raw, default_port, False)


def _arr_field_map(obj: dict[str, Any]) -> dict[str, Any]:
    return {f["name"]: f.get("value") for f in (obj.get("fields") or []) if "name" in f}


async def _collect_seerr_connections(
    sid: str,
    api_key: str | None,
) -> tuple[list[dict[str, Any]], str | None, str | None]:
    connections: list[dict[str, Any]] = []
    json_path = _seerr_settings_path(sid)
    data: dict[str, Any] | None = None
    source: str | None = None

    if json_path:
        try:
            data = json.loads(json_path.read_text(encoding="utf-8"))
            source = "settings.json"
        except Exception as exc:
            return [], None, f"Failed to read {json_path.name}: {exc}"

    if data is None and api_key:
        base = _service_base_url(sid)
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                headers = {"X-Api-Key": api_key}
                r_rad = await client.get(f"{base}/api/v1/settings/radarr", headers=headers)
                r_son = await client.get(f"{base}/api/v1/settings/sonarr", headers=headers)
                r_jf = await client.get(f"{base}/api/v1/settings/jellyfin", headers=headers)
                r_plex = await client.get(f"{base}/api/v1/settings/plex", headers=headers)
                data = {
                    "radarr": r_rad.json() if r_rad.status_code == 200 else [],
                    "sonarr": r_son.json() if r_son.status_code == 200 else [],
                    "jellyfin": r_jf.json() if r_jf.status_code == 200 else {},
                    "plex": r_plex.json() if r_plex.status_code == 200 else {},
                }
                source = "Seerr API"
        except Exception as exc:
            return [], None, f"Could not reach {sid} API: {exc}"

    if data is None:
        return [], None, f"Could not locate settings.json or API access for {sid}."

    editable_file = source == "settings.json"

    for idx, r in enumerate(data.get("radarr") or []):
        host = str(r.get("hostname") or "")
        port = int(r.get("port") or 7878)
        ssl = bool(r.get("useSsl"))
        url = f"{'https' if ssl else 'http'}://{host}:{port}"
        test = await _test_endpoint(url, r.get("apiKey"), "radarr")
        connections.append({
            "conn_id": f"seerr:radarr:{idx}",
            "target_id": "radarr",
            "name": r.get("name") or "Radarr",
            "kind": "Media Server",
            "host": host,
            "port": port,
            "use_ssl": ssl,
            "url": url,
            "api_key": r.get("apiKey") or "",
            "recommended_url": "http://radarr:7878",
            "uses_lan_ip": _is_broken_host(host),
            "enabled": True,
            "source": source,
            "editable": editable_file,
            "removable": editable_file,
            **test,
        })

    for idx, s in enumerate(data.get("sonarr") or []):
        host = str(s.get("hostname") or "")
        port = int(s.get("port") or 8989)
        ssl = bool(s.get("useSsl"))
        url = f"{'https' if ssl else 'http'}://{host}:{port}"
        test = await _test_endpoint(url, s.get("apiKey"), "sonarr")
        connections.append({
            "conn_id": f"seerr:sonarr:{idx}",
            "target_id": "sonarr",
            "name": s.get("name") or "Sonarr",
            "kind": "Media Server",
            "host": host,
            "port": port,
            "use_ssl": ssl,
            "url": url,
            "api_key": s.get("apiKey") or "",
            "recommended_url": "http://sonarr:8989",
            "uses_lan_ip": _is_broken_host(host),
            "enabled": True,
            "source": source,
            "editable": editable_file,
            "removable": editable_file,
            **test,
        })

    jf = data.get("jellyfin") or {}
    jf_host = str(jf.get("ip") or jf.get("hostname") or "").strip()
    if jf_host:
        port = int(jf.get("port") or 8096)
        ssl = bool(jf.get("useSsl"))
        url = f"{'https' if ssl else 'http'}://{jf_host}:{port}"
        test = await _test_endpoint(url, jf.get("apiKey"), "jellyfin")
        connections.append({
            "conn_id": "seerr:jellyfin:0",
            "target_id": "jellyfin",
            "name": jf.get("name") or "Jellyfin",
            "kind": "Media Player",
            "host": jf_host,
            "port": port,
            "use_ssl": ssl,
            "url": url,
            "api_key": jf.get("apiKey") or "",
            "recommended_url": "http://jellyfin:8096",
            "uses_lan_ip": _is_broken_host(jf_host),
            "enabled": True,
            "source": source,
            "editable": editable_file,
            "removable": False,
            **test,
        })

    plex = data.get("plex") or {}
    plex_host = str(plex.get("ip") or plex.get("hostname") or "").strip()
    if plex_host:
        port = int(plex.get("port") or 32400)
        ssl = bool(plex.get("useSsl"))
        url = f"{'https' if ssl else 'http'}://{plex_host}:{port}"
        test = await _test_endpoint(url, None, "plex")
        connections.append({
            "conn_id": "seerr:plex:0",
            "target_id": "plex",
            "name": plex.get("name") or "Plex",
            "kind": "Media Player",
            "host": plex_host,
            "port": port,
            "use_ssl": ssl,
            "url": url,
            "api_key": "",
            "recommended_url": url,
            "uses_lan_ip": _is_broken_host(plex_host),
            "enabled": True,
            "source": source,
            "editable": editable_file,
            "removable": False,
            **test,
        })

    tautulli = data.get("tautulli") or {}
    tau_host = str(tautulli.get("hostname") or tautulli.get("ip") or "").strip()
    if tau_host:
        port = int(tautulli.get("port") or 8181)
        ssl = bool(tautulli.get("useSsl"))
        url = f"{'https' if ssl else 'http'}://{tau_host}:{port}"
        test = await _test_endpoint(url, tautulli.get("apiKey"), "tautulli")
        connections.append({
            "conn_id": "seerr:tautulli:0",
            "target_id": "tautulli",
            "name": "Tautulli",
            "kind": "Analytics",
            "host": tau_host,
            "port": port,
            "use_ssl": ssl,
            "url": url,
            "api_key": tautulli.get("apiKey") or "",
            "recommended_url": "http://tautulli:8181",
            "uses_lan_ip": _is_broken_host(tau_host),
            "enabled": True,
            "source": source,
            "editable": editable_file,
            "removable": False,
            **test,
        })

    return connections, source, None


async def _collect_prowlarr_connections(
    api_key: str | None,
) -> tuple[list[dict[str, Any]], str | None, str | None]:
    if not api_key:
        return [], None, "Prowlarr API key not found. Start Prowlarr or add its API key to query connected apps."
    base = _service_base_url("prowlarr")
    connections: list[dict[str, Any]] = []
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            headers = {"X-Api-Key": api_key, "Host": "localhost"}
            apps_resp = await client.get(f"{base}/api/v1/applications", headers=headers)
            if apps_resp.status_code in (401, 403):
                return [], "Prowlarr API", "Prowlarr rejected the API key (HTTP 401/403)."
            if apps_resp.status_code == 200:
                for app in apps_resp.json():
                    fields = _arr_field_map(app)
                    target_url = str(fields.get("baseUrl") or "")
                    prowlarr_url = str(fields.get("prowlarrUrl") or "")
                    app_key = str(fields.get("apiKey") or "")
                    impl = str(app.get("implementation") or app.get("name") or "")
                    tid = _infer_target_id(impl, target_url)
                    default_port = (KNOWN_ENDPOINTS.get(tid) or {}).get("port", 80)
                    host, port, ssl = _extract_host_port(target_url, default_port)
                    test = await _test_arr_resource(client, base, "v1", headers, "applications", app, "Sync app test failed")
                    if test is None:
                        test = await _test_endpoint(target_url, app_key, tid)
                    connections.append({
                        "conn_id": f"prowlarr:app:{app['id']}",
                        "target_id": tid,
                        "name": app.get("name") or tid.capitalize(),
                        "kind": "Sync App",
                        "host": host,
                        "port": port,
                        "use_ssl": ssl,
                        "url": target_url,
                        "secondary_url": prowlarr_url,
                        "api_key": app_key,
                        "recommended_url": _recommended_url_for(tid, target_url),
                        "uses_lan_ip": _is_broken_host(host) or (bool(prowlarr_url) and _is_broken_host(_extract_host_port(prowlarr_url)[0])),
                        "enabled": bool(app.get("enable", True)),
                        "source": "Prowlarr API",
                        "editable": True,
                        "removable": True,
                        **test,
                    })

            proxy_resp = await client.get(f"{base}/api/v1/indexerproxy", headers=headers)
            if proxy_resp.status_code == 200:
                for prx in proxy_resp.json():
                    fields = _arr_field_map(prx)
                    target_url = str(fields.get("host") or "")
                    host, port, ssl = _extract_host_port(target_url, 8191)
                    tid = _infer_target_id(str(prx.get("implementation") or prx.get("name") or "flaresolverr"), target_url, port)
                    test = await _test_endpoint(target_url, None, tid)
                    connections.append({
                        "conn_id": f"prowlarr:proxy:{prx['id']}",
                        "target_id": tid,
                        "name": prx.get("name") or "FlareSolverr",
                        "kind": "Indexer Proxy",
                        "host": host,
                        "port": port,
                        "use_ssl": ssl,
                        "url": target_url,
                        "api_key": "",
                        "recommended_url": _recommended_url_for(tid, target_url),
                        "uses_lan_ip": _is_broken_host(host),
                        "enabled": bool(prx.get("enable", True)),
                        "source": "Prowlarr API",
                        "editable": True,
                        "removable": True,
                        **test,
                    })

            dc_resp = await client.get(f"{base}/api/v1/downloadclient", headers=headers)
            if dc_resp.status_code == 200:
                for dc in dc_resp.json():
                    fields = _arr_field_map(dc)
                    host = str(fields.get("host") or "")
                    port = int(fields.get("port") or 8080)
                    ssl = bool(fields.get("useSsl"))
                    url = f"{'https' if ssl else 'http'}://{host}:{port}"
                    tid = _infer_target_id(str(dc.get("implementation") or dc.get("name") or ""), host, port)
                    test = await _test_arr_resource(client, base, "v1", headers, "downloadclient", dc, "Download client test failed")
                    if test is None:
                        test = await _test_endpoint(url, None, tid)
                    connections.append({
                        "conn_id": f"prowlarr:dc:{dc['id']}",
                        "target_id": tid,
                        "name": dc.get("name") or tid.capitalize(),
                        "kind": "Download Client",
                        "host": host,
                        "port": port,
                        "use_ssl": ssl,
                        "url": url,
                        "api_key": "",
                        "recommended_url": _recommended_url_for(tid, url),
                        "uses_lan_ip": _is_broken_host(host),
                        "enabled": bool(dc.get("enable", True)),
                        "source": "Prowlarr API",
                        "editable": True,
                        "removable": True,
                        **test,
                    })
        return connections, "Prowlarr API", None
    except Exception as exc:
        return [], "Prowlarr API", f"Could not reach Prowlarr API ({exc}). Make sure the container is running."


async def _collect_arr_connections(
    sid: str,
    api_key: str | None,
) -> tuple[list[dict[str, Any]], str | None, str | None]:
    if not api_key:
        return [], None, f"{sid.capitalize()} API key not found. Start {sid.capitalize()} or add its API key to query connections."
    api_ver = "v1" if sid in ("lidarr", "readarr") else "v3"
    base = _service_base_url(sid)
    connections: list[dict[str, Any]] = []
    source_label = f"{sid.capitalize()} API"
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            headers = {"X-Api-Key": api_key, "Host": "localhost"}

            # 1. Download Clients
            dc_resp = await client.get(f"{base}/api/{api_ver}/downloadclient", headers=headers)
            if dc_resp.status_code in (401, 403):
                return [], source_label, f"{sid.capitalize()} rejected the API key (HTTP {dc_resp.status_code})."
            if dc_resp.status_code == 200:
                for dc in dc_resp.json():
                    fields = _arr_field_map(dc)
                    host = str(fields.get("host") or "")
                    port = int(fields.get("port") or 8080)
                    ssl = bool(fields.get("useSsl"))
                    url = f"{'https' if ssl else 'http'}://{host}:{port}"
                    tid = _infer_target_id(str(dc.get("implementation") or dc.get("name") or ""), host, port)
                    test = await _test_arr_resource(client, base, api_ver, headers, "downloadclient", dc, "Download client test failed")
                    if test is None:
                        test = await _test_endpoint(url, None, tid)
                    connections.append({
                        "conn_id": f"{sid}:dc:{dc['id']}",
                        "target_id": tid,
                        "name": dc.get("name") or tid.capitalize(),
                        "kind": "Download Client",
                        "host": host,
                        "port": port,
                        "use_ssl": ssl,
                        "url": url,
                        "api_key": "",
                        "recommended_url": _recommended_url_for(tid, url),
                        "uses_lan_ip": _is_broken_host(host),
                        "enabled": bool(dc.get("enable", True)),
                        "source": source_label,
                        "editable": True,
                        "removable": True,
                        **test,
                    })

            # 2. Indexers (show ALL configured indexers, including manual Torznab/Newznab/Jackett/Prowlarr)
            idx_resp = await client.get(f"{base}/api/{api_ver}/indexer", headers=headers)
            if idx_resp.status_code == 200:
                seen_urls: set[str] = set()
                for idx in idx_resp.json():
                    fields = _arr_field_map(idx)
                    url = str(fields.get("baseUrl") or "").strip()
                    if not url or url in seen_urls:
                        continue
                    seen_urls.add(url)
                    host, port, ssl = _extract_host_port(url, 9696)
                    tid = _infer_target_id(str(idx.get("name") or idx.get("implementation") or ""), url, port)
                    target_key = read_service_api_key(tid).get("api_key") if tid in KNOWN_ENDPOINTS else str(fields.get("apiKey") or "")
                    test = await _test_endpoint(url, target_key, tid if tid in KNOWN_ENDPOINTS else None)
                    connections.append({
                        "conn_id": f"{sid}:indexer:{idx['id']}",
                        "target_id": tid,
                        "name": idx.get("name") or "Indexer",
                        "kind": "Indexer",
                        "host": host,
                        "port": port,
                        "use_ssl": ssl,
                        "url": url,
                        "api_key": str(fields.get("apiKey") or ""),
                        "recommended_url": _recommended_url_for(tid, url),
                        "uses_lan_ip": _is_broken_host(host),
                        "enabled": bool(idx.get("enableRss", True) or idx.get("enableAutomaticSearch", True) or idx.get("enable", True)),
                        "source": source_label,
                        "editable": True,
                        "removable": True,
                        **test,
                    })

            # 3. Connect / Notifications (Jellyfin, Plex, Emby, Tautulli, Webhook, etc.)
            notif_resp = await client.get(f"{base}/api/{api_ver}/notification", headers=headers)
            if notif_resp.status_code == 200:
                for n in notif_resp.json():
                    fields = _arr_field_map(n)
                    impl = str(n.get("implementation") or n.get("name") or "")
                    host = str(fields.get("host") or fields.get("server") or "").strip()
                    raw_url = str(fields.get("url") or fields.get("baseUrl") or "").strip()
                    if raw_url:
                        host, port, ssl = _extract_host_port(raw_url, 80)
                        url = raw_url
                    elif host:
                        port = int(fields.get("port") or 8096)
                        ssl = bool(fields.get("useSsl"))
                        url = f"{'https' if ssl else 'http'}://{host}:{port}"
                    else:
                        continue
                    tid = _infer_target_id(impl, url, port)
                    notif_key = str(fields.get("apiKey") or fields.get("token") or "")
                    test = await _test_endpoint(url, notif_key or None, tid if tid in KNOWN_ENDPOINTS else None)
                    connections.append({
                        "conn_id": f"{sid}:notification:{n['id']}",
                        "target_id": tid,
                        "name": n.get("name") or impl or "Notification",
                        "kind": "Connect / Notify",
                        "host": host,
                        "port": port,
                        "use_ssl": ssl,
                        "url": url,
                        "api_key": notif_key,
                        "recommended_url": _recommended_url_for(tid, url),
                        "uses_lan_ip": _is_broken_host(host),
                        "enabled": bool(n.get("onGrab", True) or n.get("onDownload", True) or n.get("onImport", True)),
                        "source": source_label,
                        "editable": True,
                        "removable": True,
                        **test,
                    })
        return connections, source_label, None
    except Exception as exc:
        return [], source_label, f"Could not reach {sid.capitalize()} API ({exc}). Make sure the container is running."


async def _collect_bazarr_connections(
    api_key: str | None,
) -> tuple[list[dict[str, Any]], str | None, str | None]:
    connections: list[dict[str, Any]] = []
    cfg: dict[str, Any] | None = None
    source: str | None = None
    yaml_path = _bazarr_config_path("bazarr")

    if yaml_path:
        try:
            cfg = yaml.safe_load(yaml_path.read_text(encoding="utf-8")) or {}
            source = "config.yaml"
        except Exception:
            cfg = None

    if cfg is None and api_key:
        base = _service_base_url("bazarr")
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                r = await client.get(f"{base}/api/system/settings", headers={"X-API-KEY": api_key})
                if r.status_code == 200 and isinstance(r.json(), dict):
                    cfg = r.json()
                    source = "Bazarr API"
        except Exception as exc:
            return [], None, f"Could not reach Bazarr API: {exc}"

    if cfg is None:
        return [], None, "Could not locate Bazarr config.yaml or API access."

    general = cfg.get("general") or {}
    editable = source == "config.yaml"

    for arr_name, default_port in (("sonarr", 8989), ("radarr", 7878)):
        use_flag = general.get(f"use_{arr_name}", True)
        sec = cfg.get(arr_name) or {}
        host = str(sec.get("ip") or "").strip()
        if not host and not use_flag:
            continue
        if not host:
            continue
        port = int(sec.get("port") or default_port)
        ssl = bool(sec.get("ssl"))
        base_url = str(sec.get("base_url") or "").strip()
        url = f"{'https' if ssl else 'http'}://{host}:{port}{base_url}".rstrip("/")
        key = str(sec.get("apikey") or "")
        test = await _test_endpoint(url, key, arr_name)
        connections.append({
            "conn_id": f"bazarr:{arr_name}:0",
            "target_id": arr_name,
            "name": arr_name.capitalize(),
            "kind": "Media Server",
            "host": host,
            "port": port,
            "use_ssl": ssl,
            "url": url,
            "api_key": key,
            "recommended_url": f"http://{arr_name}:{default_port}",
            "uses_lan_ip": _is_broken_host(host),
            "enabled": bool(use_flag),
            "source": source,
            "editable": editable,
            "removable": False,
            **test,
        })

    return connections, source, None


async def _collect_tautulli_connections() -> tuple[list[dict[str, Any]], str | None, str | None]:
    ini_path = _service_config_dir("tautulli") / "config.ini"
    if not ini_path.exists():
        return [], None, None
    connections: list[dict[str, Any]] = []
    try:
        cp = configparser.ConfigParser()
        cp.read(ini_path, encoding="utf-8")
        pms_ip = cp.get("PMS", "pms_ip", fallback="").strip()
        pms_url = cp.get("PMS", "pms_url", fallback="").strip()
        pms_port = cp.getint("PMS", "pms_port", fallback=32400)
        pms_ssl = cp.getboolean("PMS", "pms_ssl", fallback=False)
        pms_name = cp.get("PMS", "pms_name", fallback="Plex Media Server").strip() or "Plex Media Server"
        if pms_url or pms_ip:
            url = pms_url or f"{'https' if pms_ssl else 'http'}://{pms_ip}:{pms_port}"
            host, port, ssl = _extract_host_port(url, pms_port)
            test = await _test_endpoint(url, None, "plex")
            connections.append({
                "conn_id": "tautulli:plex:0",
                "target_id": "plex",
                "name": pms_name,
                "kind": "Media Player",
                "host": host,
                "port": port,
                "use_ssl": ssl,
                "url": url,
                "api_key": "",
                "recommended_url": url,
                "uses_lan_ip": _is_broken_host(host),
                "enabled": True,
                "source": "config.ini",
                "editable": False,
                "removable": False,
                **test,
            })
        return connections, "config.ini", None
    except Exception as exc:
        return [], None, f"Failed to read Tautulli config.ini: {exc}"


async def get_service_connections(
    service_id: str,
    docker_mod: DockerModule,
) -> dict[str, Any]:
    sid = service_id.lower()
    key_info = read_service_api_key(sid)
    api_key = key_info.get("api_key")
    containers = docker_mod.list_containers(include_stats=False)
    container_map = {c.name.lower(): c for c in containers}

    connections: list[dict[str, Any]] = []
    query_source: str | None = None
    query_error: str | None = None

    if sid in ("seerr", "jellyseerr", "overseerr"):
        connections, query_source, query_error = await _collect_seerr_connections(sid, api_key)
    elif sid == "prowlarr":
        connections, query_source, query_error = await _collect_prowlarr_connections(api_key)
    elif sid in ("sonarr", "radarr", "lidarr", "readarr"):
        connections, query_source, query_error = await _collect_arr_connections(sid, api_key)
    elif sid == "bazarr":
        connections, query_source, query_error = await _collect_bazarr_connections(api_key)
    elif sid == "tautulli":
        connections, query_source, query_error = await _collect_tautulli_connections()

    # Build checklist of compatible containers only (never dump unrelated containers)
    connected_targets = {c["target_id"] for c in connections}
    target_ids = COMPATIBLE_TARGETS.get(sid, [])
    recommended_set = set(RECOMMENDED_TARGETS.get(sid, []))
    available_targets: list[dict[str, Any]] = []
    for tid in target_ids:
        ep = KNOWN_ENDPOINTS.get(tid)
        if not ep:
            continue
        c_info = container_map.get(tid)
        t_key = read_service_api_key(tid).get("api_key")
        available_targets.append({
            "id": tid,
            "name": ep["name"],
            "installed": c_info is not None,
            "running": c_info.state == "running" if c_info else False,
            "host": ep["host"],
            "port": ep["port"],
            "internal_url": f"{ep['scheme']}://{ep['host']}:{ep['port']}",
            "has_api_key": bool(t_key),
            "connected": tid in connected_targets,
            "recommended": tid in recommended_set,
        })

    return {
        "service_id": sid,
        "api_key": api_key,
        "api_key_source": key_info.get("source"),
        "can_regenerate": bool(key_info.get("can_regenerate")),
        "query_source": query_source,
        "query_error": query_error,
        "supports_autowire": sid in COMPATIBLE_TARGETS,
        "connections": connections,
        "available_targets": available_targets,
    }


async def update_service_connection(
    service_id: str,
    conn_id: str,
    host: str,
    port: int,
    use_ssl: bool,
    api_key: str | None,
    docker_mod: DockerModule,
) -> dict[str, Any]:
    sid = service_id.lower()
    clean_host = host.strip()
    if "://" in clean_host:
        h, p, ssl = _extract_host_port(clean_host, port)
        clean_host = h
        port = p
        use_ssl = ssl
    url = f"{'https' if use_ssl else 'http'}://{clean_host}:{port}"

    if sid in ("seerr", "jellyseerr", "overseerr"):
        json_path = _seerr_settings_path(sid)
        if not json_path:
            return {"ok": False, "message": "Seerr settings.json not found."}
        data = json.loads(json_path.read_text(encoding="utf-8"))
        parts = conn_id.split(":")
        kind = parts[1] if len(parts) >= 3 else ""
        idx = int(parts[2]) if len(parts) >= 3 and parts[2].isdigit() else 0
        if kind == "radarr" and idx < len(data.get("radarr") or []):
            data["radarr"][idx]["hostname"] = clean_host
            data["radarr"][idx]["port"] = port
            data["radarr"][idx]["useSsl"] = use_ssl
            if api_key is not None and api_key.strip():
                data["radarr"][idx]["apiKey"] = api_key.strip()
        elif kind == "sonarr" and idx < len(data.get("sonarr") or []):
            data["sonarr"][idx]["hostname"] = clean_host
            data["sonarr"][idx]["port"] = port
            data["sonarr"][idx]["useSsl"] = use_ssl
            if api_key is not None and api_key.strip():
                data["sonarr"][idx]["apiKey"] = api_key.strip()
        elif kind == "jellyfin":
            jf = data.setdefault("jellyfin", {})
            jf["ip"] = clean_host
            jf["port"] = port
            jf["useSsl"] = use_ssl
            if api_key is not None and api_key.strip():
                jf["apiKey"] = api_key.strip()
        elif kind == "plex":
            plex = data.setdefault("plex", {})
            plex["ip"] = clean_host
            plex["port"] = port
            plex["useSsl"] = use_ssl
        elif kind == "tautulli":
            tau = data.setdefault("tautulli", {})
            tau["hostname"] = clean_host
            tau["port"] = port
            tau["useSsl"] = use_ssl
            if api_key is not None and api_key.strip():
                tau["apiKey"] = api_key.strip()
        else:
            return {"ok": False, "message": f"Unknown connection id: {conn_id}"}
        json_path.write_text(json.dumps(data, indent=1), encoding="utf-8")
        docker_mod.container_action(sid, "restart")
        return {"ok": True, "message": f"Updated connection to {url} and restarted {sid.capitalize()}."}

    if sid == "bazarr":
        yaml_path = _bazarr_config_path(sid)
        if not yaml_path:
            return {"ok": False, "message": "Bazarr config.yaml not found."}
        data = yaml.safe_load(yaml_path.read_text(encoding="utf-8")) or {}
        parts = conn_id.split(":")
        kind = parts[1] if len(parts) >= 3 else ""
        if kind not in ("sonarr", "radarr"):
            return {"ok": False, "message": f"Unknown Bazarr connection: {conn_id}"}
        sec = data.setdefault(kind, {})
        sec["ip"] = clean_host
        sec["port"] = port
        sec["ssl"] = use_ssl
        if api_key is not None and api_key.strip():
            sec["apikey"] = api_key.strip()
        data.setdefault("general", {})[f"use_{kind}"] = True
        yaml_path.write_text(yaml.safe_dump(data, sort_keys=False), encoding="utf-8")
        docker_mod.container_action("bazarr", "restart")
        return {"ok": True, "message": f"Updated Bazarr {kind.capitalize()} connection to {url} and restarted Bazarr."}

    my_key = read_service_api_key(sid).get("api_key")
    if not my_key:
        return {"ok": False, "message": f"API key for {sid} not found."}

    if sid == "prowlarr":
        parts = conn_id.split(":")
        kind = parts[1] if len(parts) >= 3 else ""
        item_id = parts[2] if len(parts) >= 3 else ""
        base = _service_base_url("prowlarr")
        headers = {"X-Api-Key": my_key, "Host": "localhost"}
        async with httpx.AsyncClient(timeout=6.0) as client:
            if kind == "app":
                r = await client.get(f"{base}/api/v1/applications/{item_id}", headers=headers)
                if r.status_code != 200:
                    return {"ok": False, "message": f"Failed to load Prowlarr app {item_id}."}
                obj = r.json()
                for f in obj.get("fields") or []:
                    if f.get("name") == "baseUrl":
                        f["value"] = url
                    elif f.get("name") == "prowlarrUrl":
                        f["value"] = base
                    elif f.get("name") == "apiKey" and api_key and api_key.strip():
                        f["value"] = api_key.strip()
                put_r = await client.put(f"{base}/api/v1/applications/{item_id}", headers=headers, json=obj)
                if put_r.status_code >= 400:
                    return {"ok": False, "message": f"Prowlarr rejected update: {put_r.text}"}
                return {"ok": True, "message": f"Updated Prowlarr app to {url}."}
            if kind == "proxy":
                r = await client.get(f"{base}/api/v1/indexerproxy/{item_id}", headers=headers)
                if r.status_code != 200:
                    return {"ok": False, "message": f"Failed to load Prowlarr proxy {item_id}."}
                obj = r.json()
                for f in obj.get("fields") or []:
                    if f.get("name") == "host":
                        f["value"] = url
                put_r = await client.put(f"{base}/api/v1/indexerproxy/{item_id}", headers=headers, json=obj)
                if put_r.status_code >= 400:
                    return {"ok": False, "message": f"Prowlarr rejected proxy update: {put_r.text}"}
                return {"ok": True, "message": f"Updated Prowlarr proxy to {url}."}
            if kind == "dc":
                r = await client.get(f"{base}/api/v1/downloadclient/{item_id}", headers=headers)
                if r.status_code != 200:
                    return {"ok": False, "message": f"Failed to load Prowlarr download client {item_id}."}
                obj = r.json()
                for f in obj.get("fields") or []:
                    if f.get("name") == "host":
                        f["value"] = clean_host
                    elif f.get("name") == "port":
                        f["value"] = port
                    elif f.get("name") == "useSsl":
                        f["value"] = use_ssl
                put_r = await client.put(f"{base}/api/v1/downloadclient/{item_id}", headers=headers, json=obj)
                if put_r.status_code >= 400:
                    return {"ok": False, "message": f"Prowlarr rejected download client update: {put_r.text}"}
                return {"ok": True, "message": f"Updated Prowlarr download client to {url}."}

    if sid in ("sonarr", "radarr", "lidarr", "readarr"):
        api_ver = "v1" if sid in ("lidarr", "readarr") else "v3"
        base = _service_base_url(sid)
        headers = {"X-Api-Key": my_key, "Host": "localhost"}
        parts = conn_id.split(":")
        kind = parts[1] if len(parts) >= 3 else ""
        item_id = parts[2] if len(parts) >= 3 else ""
        endpoint_map = {
            "dc": "downloadclient",
            "indexer": "indexer",
            "notification": "notification",
        }
        resource = endpoint_map.get(kind)
        if not resource:
            return {"ok": False, "message": f"Editing connection '{conn_id}' on '{sid}' is not supported."}

        async with httpx.AsyncClient(timeout=6.0) as client:
            r = await client.get(f"{base}/api/{api_ver}/{resource}/{item_id}", headers=headers)
            if r.status_code != 200:
                return {"ok": False, "message": f"Failed to load {resource} {item_id}."}
            obj = r.json()
            for f in obj.get("fields") or []:
                fname = f.get("name")
                if fname == "host":
                    f["value"] = clean_host
                elif fname == "port":
                    f["value"] = port
                elif fname == "useSsl":
                    f["value"] = use_ssl
                elif fname in ("baseUrl", "url", "server") and kind in ("indexer", "notification"):
                    f["value"] = url
                elif fname in ("apiKey", "token") and api_key and api_key.strip():
                    f["value"] = api_key.strip()
            put_r = await client.put(f"{base}/api/{api_ver}/{resource}/{item_id}", headers=headers, json=obj)
            if put_r.status_code >= 400:
                return {"ok": False, "message": f"Failed to update {resource}: {put_r.text}"}
            return {"ok": True, "message": f"Updated {resource} to {url}."}

    return {"ok": False, "message": f"Editing connection '{conn_id}' on '{sid}' is not supported."}


async def delete_service_connection(
    service_id: str,
    conn_id: str,
    docker_mod: DockerModule,
) -> dict[str, Any]:
    sid = service_id.lower()

    if sid in ("seerr", "jellyseerr", "overseerr"):
        json_path = _seerr_settings_path(sid)
        if not json_path:
            return {"ok": False, "message": "Seerr settings.json not found."}
        data = json.loads(json_path.read_text(encoding="utf-8"))
        parts = conn_id.split(":")
        kind = parts[1] if len(parts) >= 3 else ""
        idx = int(parts[2]) if len(parts) >= 3 and parts[2].isdigit() else -1
        if kind in ("radarr", "sonarr") and 0 <= idx < len(data.get(kind) or []):
            removed = data[kind].pop(idx)
            json_path.write_text(json.dumps(data, indent=1), encoding="utf-8")
            docker_mod.container_action(sid, "restart")
            return {"ok": True, "message": f"Removed {removed.get('name') or kind.capitalize()} from {sid.capitalize()} and restarted."}
        return {"ok": False, "message": f"Removing connection '{conn_id}' is not supported."}

    my_key = read_service_api_key(sid).get("api_key")
    if not my_key:
        return {"ok": False, "message": f"API key for {sid} not found."}

    parts = conn_id.split(":")
    kind = parts[1] if len(parts) >= 3 else ""
    item_id = parts[2] if len(parts) >= 3 else ""

    if sid == "prowlarr":
        resource = {"app": "applications", "proxy": "indexerproxy", "dc": "downloadclient"}.get(kind)
        if not resource:
            return {"ok": False, "message": f"Removing '{conn_id}' is not supported."}
        base = _service_base_url("prowlarr")
        async with httpx.AsyncClient(timeout=6.0) as client:
            r = await client.delete(f"{base}/api/v1/{resource}/{item_id}", headers={"X-Api-Key": my_key, "Host": "localhost"})
            if r.status_code >= 400:
                return {"ok": False, "message": f"Prowlarr rejected delete: {r.text}"}
            return {"ok": True, "message": "Removed connection from Prowlarr."}

    if sid in ("sonarr", "radarr", "lidarr", "readarr"):
        api_ver = "v1" if sid in ("lidarr", "readarr") else "v3"
        resource = {"dc": "downloadclient", "indexer": "indexer", "notification": "notification"}.get(kind)
        if not resource:
            return {"ok": False, "message": f"Removing '{conn_id}' is not supported."}
        base = _service_base_url(sid)
        async with httpx.AsyncClient(timeout=6.0) as client:
            r = await client.delete(f"{base}/api/{api_ver}/{resource}/{item_id}", headers={"X-Api-Key": my_key, "Host": "localhost"})
            if r.status_code >= 400:
                return {"ok": False, "message": f"Failed to remove {resource}: {r.text}"}
            return {"ok": True, "message": f"Removed {resource} connection from {sid.capitalize()}."}

    return {"ok": False, "message": f"Removing connections on '{sid}' is not supported."}


async def autowire_targets(
    service_id: str,
    target_ids: list[str],
    docker_mod: DockerModule,
) -> dict[str, Any]:
    """Automatically fill in internal Docker addresses + auto-discovered API keys for checked targets."""
    sid = service_id.lower()
    targets = {t.lower() for t in target_ids}
    updated_names: list[str] = []

    if sid in ("seerr", "jellyseerr", "overseerr"):
        json_path = _seerr_settings_path(sid)
        if not json_path:
            return {"ok": False, "message": f"{sid.capitalize()} settings.json not found."}
        data = json.loads(json_path.read_text(encoding="utf-8"))

        if "radarr" in targets:
            r_key = read_service_api_key("radarr").get("api_key") or ""
            radarr_list = data.get("radarr") or []
            if radarr_list:
                radarr_list[0]["hostname"] = "radarr"
                radarr_list[0]["port"] = 7878
                radarr_list[0]["useSsl"] = False
                if r_key:
                    radarr_list[0]["apiKey"] = r_key
            else:
                radarr_list.append({
                    "id": 0,
                    "name": "Radarr",
                    "hostname": "radarr",
                    "port": 7878,
                    "apiKey": r_key,
                    "useSsl": False,
                    "baseUrl": "",
                    "activeProfileId": 1,
                    "activeProfileName": "Any",
                    "activeDirectory": "/movies",
                    "is4k": False,
                    "minimumAvailability": "released",
                    "isDefault": True,
                    "externalUrl": "",
                    "syncEnabled": True,
                    "preventSearch": False,
                })
            data["radarr"] = radarr_list
            updated_names.append("Radarr (radarr:7878)")

        if "sonarr" in targets:
            s_key = read_service_api_key("sonarr").get("api_key") or ""
            sonarr_list = data.get("sonarr") or []
            if sonarr_list:
                sonarr_list[0]["hostname"] = "sonarr"
                sonarr_list[0]["port"] = 8989
                sonarr_list[0]["useSsl"] = False
                if s_key:
                    sonarr_list[0]["apiKey"] = s_key
            else:
                sonarr_list.append({
                    "id": 0,
                    "name": "Sonarr",
                    "hostname": "sonarr",
                    "port": 8989,
                    "apiKey": s_key,
                    "useSsl": False,
                    "baseUrl": "",
                    "activeProfileId": 1,
                    "activeProfileName": "Any",
                    "activeDirectory": "/tv",
                    "is4k": False,
                    "isDefault": True,
                    "externalUrl": "",
                    "syncEnabled": True,
                    "preventSearch": False,
                })
            data["sonarr"] = sonarr_list
            updated_names.append("Sonarr (sonarr:8989)")

        if "jellyfin" in targets:
            jf_key = read_service_api_key("jellyfin").get("api_key") or ""
            jf = data.setdefault("jellyfin", {})
            jf["ip"] = "jellyfin"
            jf["port"] = 8096
            jf["useSsl"] = False
            if jf_key:
                jf["apiKey"] = jf_key
            updated_names.append("Jellyfin (jellyfin:8096)")

        json_path.write_text(json.dumps(data, indent=1), encoding="utf-8")
        docker_mod.container_action(sid, "restart")
        return {
            "ok": True,
            "message": f"Auto-wired {', '.join(updated_names) or 'selected services'} and restarted {sid.capitalize()}.",
        }

    if sid == "bazarr":
        yaml_path = _bazarr_config_path("bazarr")
        if not yaml_path:
            return {"ok": False, "message": "Bazarr config.yaml not found."}
        data = yaml.safe_load(yaml_path.read_text(encoding="utf-8")) or {}
        for arr_name, default_port in (("sonarr", 8989), ("radarr", 7878)):
            if arr_name in targets:
                arr_key = read_service_api_key(arr_name).get("api_key") or ""
                sec = data.setdefault(arr_name, {})
                sec["ip"] = arr_name
                sec["port"] = default_port
                sec["ssl"] = False
                if arr_key:
                    sec["apikey"] = arr_key
                data.setdefault("general", {})[f"use_{arr_name}"] = True
                updated_names.append(f"{arr_name.capitalize()} ({arr_name}:{default_port})")
        yaml_path.write_text(yaml.safe_dump(data, sort_keys=False), encoding="utf-8")
        docker_mod.container_action("bazarr", "restart")
        return {
            "ok": True,
            "message": f"Auto-wired {', '.join(updated_names) or 'selected services'} and restarted Bazarr.",
        }

    my_key = read_service_api_key(sid).get("api_key")
    if not my_key:
        return {"ok": False, "message": f"Could not auto-read API key for {sid}."}

    if sid == "prowlarr":
        base = _service_base_url("prowlarr")
        headers = {"X-Api-Key": my_key, "Host": "localhost"}
        errors: list[str] = []
        async with httpx.AsyncClient(timeout=8.0) as client:
            apps_resp = await client.get(f"{base}/api/v1/applications", headers=headers)
            seen_app_targets: set[str] = set()
            if apps_resp.status_code == 200:
                for app in apps_resp.json():
                    impl = str(app.get("implementation") or app.get("name") or "").lower()
                    tid = _infer_target_id(impl)
                    if tid in targets and tid in KNOWN_ENDPOINTS:
                        seen_app_targets.add(tid)
                        ep = KNOWN_ENDPOINTS[tid]
                        t_key = read_service_api_key(tid).get("api_key")
                        changed = False
                        for f in app.get("fields") or []:
                            if f.get("name") == "baseUrl":
                                desired = f"http://{ep['host']}:{ep['port']}"
                                if f.get("value") != desired:
                                    f["value"] = desired
                                    changed = True
                            elif f.get("name") == "prowlarrUrl":
                                if f.get("value") != base:
                                    f["value"] = base
                                    changed = True
                            elif f.get("name") == "apiKey" and t_key and f.get("value") != t_key:
                                f["value"] = t_key
                                changed = True
                        if changed:
                            put_r = await client.put(f"{base}/api/v1/applications/{app['id']}", headers=headers, json=app)
                            if put_r.status_code >= 400:
                                errors.append(f"{ep['name']}: HTTP {put_r.status_code} ({put_r.text[:160]})")
                            else:
                                updated_names.append(f"{ep['name']} ({ep['host']}:{ep['port']})")
                        else:
                            updated_names.append(f"{ep['name']} (already configured)")

            # Create missing Prowlarr application entries for selected targets
            missing_apps = [t for t in targets if t in ("radarr", "sonarr", "lidarr", "readarr") and t not in seen_app_targets]
            if missing_apps:
                schema_r = await client.get(f"{base}/api/v1/applications/schema", headers=headers)
                schemas = schema_r.json() if schema_r.status_code == 200 and isinstance(schema_r.json(), list) else []
                for tid in missing_apps:
                    ep = KNOWN_ENDPOINTS[tid]
                    t_key = read_service_api_key(tid).get("api_key")
                    if not t_key:
                        errors.append(f"{ep['name']}: API key not found yet — start {ep['name']} or save its API key first")
                        continue
                    tmpl = next((s for s in schemas if str(s.get("implementation", "")).lower() == tid), None)
                    if not tmpl:
                        errors.append(f"{ep['name']}: Prowlarr schema not found")
                        continue
                    payload = dict(tmpl)
                    payload["name"] = ep["name"]
                    payload["syncLevel"] = payload.get("syncLevel") or "fullSync"
                    for f in payload.get("fields") or []:
                        if f.get("name") == "baseUrl":
                            f["value"] = f"http://{ep['host']}:{ep['port']}"
                        elif f.get("name") == "prowlarrUrl":
                            f["value"] = base
                        elif f.get("name") == "apiKey":
                            f["value"] = t_key
                    post_r = await client.post(f"{base}/api/v1/applications", headers=headers, json=payload)
                    if post_r.status_code >= 400:
                        errors.append(f"{ep['name']}: HTTP {post_r.status_code} ({post_r.text[:160]})")
                    else:
                        updated_names.append(f"Created {ep['name']} ({ep['host']}:{ep['port']})")
                if not errors and updated_names:
                    try:
                        await client.post(
                            f"{base}/api/v1/command",
                            headers=headers,
                            json={"name": "ApplicationIndexerSync"},
                        )
                    except Exception:
                        pass

            if "flaresolverr" in targets:
                prx_resp = await client.get(f"{base}/api/v1/indexerproxy", headers=headers)
                seen_flaresolverr = False
                if prx_resp.status_code == 200:
                    for prx in prx_resp.json():
                        seen_flaresolverr = True
                        changed = False
                        for f in prx.get("fields") or []:
                            if f.get("name") == "host" and f.get("value") != "http://flaresolverr:8191":
                                f["value"] = "http://flaresolverr:8191"
                                changed = True
                        if changed:
                            put_r = await client.put(f"{base}/api/v1/indexerproxy/{prx['id']}", headers=headers, json=prx)
                            if put_r.status_code >= 400:
                                errors.append(f"FlareSolverr: HTTP {put_r.status_code} ({put_r.text[:160]})")
                            else:
                                updated_names.append("FlareSolverr (flaresolverr:8191)")
                        else:
                            updated_names.append("FlareSolverr (already configured)")
                if not seen_flaresolverr:
                    ps_r = await client.get(f"{base}/api/v1/indexerproxy/schema", headers=headers)
                    ps_list = ps_r.json() if ps_r.status_code == 200 and isinstance(ps_r.json(), list) else []
                    tmpl = next((s for s in ps_list if "flaresolverr" in str(s.get("implementation", "")).lower()), None)
                    if tmpl:
                        payload = dict(tmpl)
                        payload["name"] = "FlareSolverr"
                        for f in payload.get("fields") or []:
                            if f.get("name") == "host":
                                f["value"] = "http://flaresolverr:8191"
                        post_r = await client.post(f"{base}/api/v1/indexerproxy", headers=headers, json=payload)
                        if post_r.status_code < 400:
                            updated_names.append("Created FlareSolverr (flaresolverr:8191)")
                        else:
                            errors.append(f"FlareSolverr: HTTP {post_r.status_code} ({post_r.text[:160]})")

        if errors:
            return {"ok": False, "message": f"Auto-wire failed: {'; '.join(errors)}"}
        return {
            "ok": True,
            "message": (
                f"Auto-wired {', '.join(updated_names)}."
                if updated_names
                else "No matching existing Prowlarr entries found to update. Add the app in Prowlarr first, then auto-wire to fix its Docker address & key."
            ),
        }

    if sid in ("sonarr", "radarr", "lidarr", "readarr"):
        api_ver = "v1" if sid in ("lidarr", "readarr") else "v3"
        base = _service_base_url(sid)
        headers = {"X-Api-Key": my_key, "Host": "localhost"}
        errors: list[str] = []
        async with httpx.AsyncClient(timeout=8.0) as client:
            if "qbittorrent" in targets or "sabnzbd" in targets:
                dc_resp = await client.get(f"{base}/api/{api_ver}/downloadclient", headers=headers)
                seen_dc_targets: set[str] = set()
                if dc_resp.status_code == 200:
                    for dc in dc_resp.json():
                        tid = _infer_target_id(str(dc.get("implementation") or dc.get("name") or ""))
                        if tid in targets and tid in KNOWN_ENDPOINTS:
                            seen_dc_targets.add(tid)
                            ep = KNOWN_ENDPOINTS[tid]
                            changed = False
                            for f in dc.get("fields") or []:
                                if f.get("name") == "host" and f.get("value") != ep["host"]:
                                    f["value"] = ep["host"]
                                    changed = True
                                elif f.get("name") == "port" and f.get("value") != ep["port"]:
                                    f["value"] = ep["port"]
                                    changed = True
                                elif f.get("name") == "useSsl" and f.get("value") is not False:
                                    f["value"] = False
                                    changed = True
                            if changed:
                                put_r = await client.put(f"{base}/api/{api_ver}/downloadclient/{dc['id']}", headers=headers, json=dc)
                                if put_r.status_code >= 400:
                                    errors.append(f"{ep['name']}: HTTP {put_r.status_code} ({put_r.text[:160]})")
                                else:
                                    updated_names.append(f"{ep['name']} ({ep['host']}:{ep['port']})")
                            else:
                                updated_names.append(f"{ep['name']} (already configured)")

                missing_dc = [t for t in targets if t in ("qbittorrent", "sabnzbd") and t not in seen_dc_targets]
                if missing_dc:
                    dc_schema_r = await client.get(f"{base}/api/{api_ver}/downloadclient/schema", headers=headers)
                    dc_schemas = dc_schema_r.json() if dc_schema_r.status_code == 200 and isinstance(dc_schema_r.json(), list) else []
                    settings = get_settings()
                    for tid in missing_dc:
                        ep = KNOWN_ENDPOINTS[tid]
                        tmpl = next((s for s in dc_schemas if str(s.get("implementation", "")).lower() == tid), None)
                        if not tmpl:
                            errors.append(f"{ep['name']}: Download client schema not found")
                            continue
                        payload = dict(tmpl)
                        payload["enable"] = True
                        payload["name"] = ep["name"]
                        for f in payload.get("fields") or []:
                            fname = f.get("name")
                            if fname == "host":
                                f["value"] = ep["host"]
                            elif fname == "port":
                                f["value"] = ep["port"]
                            elif fname == "useSsl":
                                f["value"] = False
                            elif tid == "qbittorrent" and fname == "username" and settings.qbittorrent_username:
                                f["value"] = settings.qbittorrent_username
                            elif tid == "qbittorrent" and fname == "password" and settings.qbittorrent_password:
                                f["value"] = settings.qbittorrent_password
                            elif tid == "sabnzbd" and fname == "apiKey":
                                sab_key = read_service_api_key("sabnzbd").get("api_key")
                                if sab_key:
                                    f["value"] = sab_key
                        post_r = await client.post(f"{base}/api/{api_ver}/downloadclient", headers=headers, json=payload)
                        if post_r.status_code >= 400:
                            errors.append(f"{ep['name']}: HTTP {post_r.status_code} ({post_r.text[:160]})")
                        else:
                            updated_names.append(f"Created {ep['name']} ({ep['host']}:{ep['port']})")

            if "prowlarr" in targets:
                found_prowlarr_idx = False
                idx_resp = await client.get(f"{base}/api/{api_ver}/indexer", headers=headers)
                if idx_resp.status_code == 200:
                    for idx in idx_resp.json():
                        fields = {f["name"]: f for f in (idx.get("fields") or []) if "name" in f}
                        base_field = fields.get("baseUrl")
                        if base_field and ("prowlarr" in str(idx.get("name", "")).lower() or ":9696" in str(base_field.get("value", ""))):
                            found_prowlarr_idx = True
                            cur_url = str(base_field.get("value", ""))
                            new_url = re.sub(r"https?://[^/:]+:9696", "http://prowlarr:9696", cur_url)
                            if new_url != cur_url:
                                base_field["value"] = new_url
                                put_r = await client.put(f"{base}/api/{api_ver}/indexer/{idx['id']}", headers=headers, json=idx)
                                if put_r.status_code >= 400:
                                    errors.append(f"Prowlarr indexer #{idx['id']}: HTTP {put_r.status_code}")
                                else:
                                    updated_names.append("Prowlarr (prowlarr:9696)")
                if not found_prowlarr_idx:
                    prowlarr_res = await autowire_targets("prowlarr", [sid], docker_mod)
                    if prowlarr_res.get("ok"):
                        updated_names.append("Prowlarr (prowlarr:9696)")
                    else:
                        errors.append(prowlarr_res.get("message") or "Prowlarr auto-wire failed")

            if "jellyfin" in targets:
                ep = KNOWN_ENDPOINTS["jellyfin"]
                jf_key = read_service_api_key("jellyfin").get("api_key") or ""
                notif_resp = await client.get(f"{base}/api/{api_ver}/notification", headers=headers)
                seen_jf = False
                if notif_resp.status_code == 200:
                    for n in notif_resp.json():
                        impl = str(n.get("implementation") or n.get("name") or "").lower()
                        if impl in ("mediabrowser", "jellyfin", "emby"):
                            seen_jf = True
                            changed = False
                            for f in n.get("fields") or []:
                                fname = f.get("name")
                                if fname == "host" and f.get("value") != ep["host"]:
                                    f["value"] = ep["host"]
                                    changed = True
                                elif fname == "port" and f.get("value") != ep["port"]:
                                    f["value"] = ep["port"]
                                    changed = True
                                elif fname == "useSsl" and f.get("value") is not False:
                                    f["value"] = False
                                    changed = True
                                elif fname == "apiKey" and jf_key and f.get("value") != jf_key:
                                    f["value"] = jf_key
                                    changed = True
                            if changed:
                                put_r = await client.put(f"{base}/api/{api_ver}/notification/{n['id']}", headers=headers, json=n)
                                if put_r.status_code >= 400:
                                    errors.append(f"Jellyfin: HTTP {put_r.status_code} ({put_r.text[:160]})")
                                else:
                                    updated_names.append("Jellyfin (jellyfin:8096)")
                            else:
                                updated_names.append("Jellyfin (already configured)")
                if not seen_jf:
                    if not jf_key:
                        errors.append("Jellyfin: API key not found yet — save Jellyfin's API key first")
                    else:
                        ns_r = await client.get(f"{base}/api/{api_ver}/notification/schema", headers=headers)
                        ns_list = ns_r.json() if ns_r.status_code == 200 and isinstance(ns_r.json(), list) else []
                        tmpl = next(
                            (s for s in ns_list if str(s.get("implementation", "")).lower() in ("mediabrowser", "jellyfin")),
                            None,
                        )
                        if not tmpl:
                            errors.append("Jellyfin: Notification schema not found")
                        else:
                            payload = dict(tmpl)
                            payload["name"] = "Jellyfin"
                            for flag in ("onGrab", "onDownload", "onUpgrade", "onRename", "onSeriesDelete", "onMovieDelete", "onEpisodeFileDelete"):
                                if flag in payload:
                                    payload[flag] = flag in ("onDownload", "onUpgrade", "onRename")
                            for f in payload.get("fields") or []:
                                fname = f.get("name")
                                if fname == "host":
                                    f["value"] = ep["host"]
                                elif fname == "port":
                                    f["value"] = ep["port"]
                                elif fname == "useSsl":
                                    f["value"] = False
                                elif fname == "apiKey":
                                    f["value"] = jf_key
                            post_r = await client.post(f"{base}/api/{api_ver}/notification", headers=headers, json=payload)
                            if post_r.status_code >= 400:
                                errors.append(f"Jellyfin: HTTP {post_r.status_code} ({post_r.text[:160]})")
                            else:
                                updated_names.append("Created Jellyfin (jellyfin:8096)")

        if errors:
            return {"ok": False, "message": f"Auto-wire failed: {'; '.join(errors)}"}
        return {
            "ok": True,
            "message": (
                f"Auto-wired {', '.join(updated_names)}."
                if updated_names
                else f"No matching existing {sid.capitalize()} entries found to update. Add the client/indexer in {sid.capitalize()} first, then auto-wire to fix its Docker address."
            ),
        }

    return {"ok": False, "message": f"Auto-wiring is not supported for '{sid}'."}
