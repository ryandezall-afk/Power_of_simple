from __future__ import annotations

import base64
import json
from pathlib import Path
import re
import secrets
import uuid
import xml.etree.ElementTree as ET
from typing import Any
from urllib.parse import urlparse

import httpx

from app.config import get_settings, load_custom_services, save_custom_services
from app.modules.docker_mod import DockerModule

HOST_CONFIGS_DIR = Path("/host_server/configs")

# Canonical internal Docker network endpoints for known containers
KNOWN_ENDPOINTS: dict[str, dict[str, Any]] = {
    "radarr": {"name": "Radarr", "host": "radarr", "port": 7878, "scheme": "http", "health_path": "/api/v3/system/status"},
    "sonarr": {"name": "Sonarr", "host": "sonarr", "port": 8989, "scheme": "http", "health_path": "/api/v3/system/status"},
    "prowlarr": {"name": "Prowlarr", "host": "prowlarr", "port": 9696, "scheme": "http", "health_path": "/api/v1/system/status"},
    "seerr": {"name": "Seerr", "host": "seerr", "port": 5055, "scheme": "http", "health_path": "/api/v1/status"},
    "jellyfin": {"name": "Jellyfin", "host": "jellyfin", "port": 8096, "scheme": "http", "health_path": "/System/Info/Public"},
    "qbittorrent": {"name": "qBittorrent", "host": "gluetun", "port": 8080, "scheme": "http", "health_path": "/api/v2/app/version"},
    "flaresolverr": {"name": "FlareSolverr", "host": "flaresolverr", "port": 8191, "scheme": "http", "health_path": "/health"},
    "deemix": {"name": "Deemix", "host": "deemix", "port": 6595, "scheme": "http", "health_path": "/"},
    "dispatcharr": {"name": "Dispatcharr", "host": "dispatcharr", "port": 9191, "scheme": "http", "health_path": "/"},
    "kavita": {"name": "Kavita", "host": "kavita", "port": 5000, "scheme": "http", "health_path": "/api/health"},
    "suwayomi": {"name": "Suwayomi", "host": "suwayomi", "port": 4567, "scheme": "http", "health_path": "/api/v1/settings/about"},
    "lidarr": {"name": "Lidarr", "host": "lidarr", "port": 8686, "scheme": "http", "health_path": "/api/v1/system/status"},
    "readarr": {"name": "Readarr", "host": "readarr", "port": 8787, "scheme": "http", "health_path": "/api/v1/system/status"},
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

# Which target containers are compatible for auto-wiring from a given source service
COMPATIBLE_TARGETS: dict[str, list[str]] = {
    "seerr": ["radarr", "sonarr", "jellyfin"],
    "prowlarr": ["radarr", "sonarr", "flaresolverr"],
    "sonarr": ["qbittorrent", "prowlarr"],
    "radarr": ["qbittorrent", "prowlarr"],
}


def _service_config_dir(service_id: str) -> Path:
    return HOST_CONFIGS_DIR / service_id.lower()


def read_service_api_key(service_id: str) -> dict[str, Any]:
    sid = service_id.lower()
    cfg_dir = _service_config_dir(sid)

    # 1. Arr stack (config.xml)
    if sid in ("radarr", "sonarr", "prowlarr", "lidarr", "readarr", "bazarr"):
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

    # 2. Seerr / Jellyseerr (settings.json)
    if sid in ("seerr", "jellyseerr"):
        json_path = cfg_dir / "settings.json"
        if json_path.exists():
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

    # 3. Fallback to custom_services.yaml
    services = load_custom_services(get_settings().custom_services_path)
    svc = next((s for s in services if str(s.get("id", "")).lower() == sid), None)
    if svc and svc.get("api_key"):
        return {
            "api_key": str(svc["api_key"]),
            "source": "custom_services.yaml",
            "can_regenerate": False,
        }

    return {"api_key": None, "source": None, "can_regenerate": sid in ("radarr", "sonarr", "prowlarr", "seerr")}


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
    elif sid in ("seerr", "jellyseerr"):
        json_path = cfg_dir / "settings.json"
        if not json_path.exists():
            return {"ok": False, "message": f"Settings file not found at {json_path}"}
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


async def _test_endpoint(
    url: str,
    api_key: str | None = None,
    target_id: str | None = None,
) -> dict[str, Any]:
    clean = url.rstrip("/")
    tid = (target_id or "").lower()
    probe_path = (KNOWN_ENDPOINTS.get(tid) or {}).get("health_path", "")
    probe_url = f"{clean}{probe_path}" if probe_path and not clean.endswith(probe_path) else clean
    effective_key = api_key
    if (not effective_key or set(effective_key.strip()) <= {"*", "•"}) and tid:
        effective_key = read_service_api_key(tid).get("api_key")
    headers: dict[str, str] = {"Host": "localhost"} if tid in ("radarr", "sonarr", "prowlarr") else {}
    if effective_key:
        headers["X-Api-Key"] = effective_key
        if tid == "jellyfin":
            headers["Authorization"] = f'MediaBrowser Token="{effective_key}"'
        else:
            headers["X-Emby-Token"] = effective_key
    try:
        async with httpx.AsyncClient(timeout=3.5, follow_redirects=True) as client:
            resp = await client.get(probe_url, headers=headers)
            if resp.status_code < 400:
                return {"ok": True, "status_code": resp.status_code, "detail": f"Connected (HTTP {resp.status_code})"}
            if resp.status_code in (401, 403):
                return {"ok": False, "status_code": resp.status_code, "detail": f"Auth failed (HTTP {resp.status_code}) — check API key"}
            return {"ok": False, "status_code": resp.status_code, "detail": f"HTTP {resp.status_code}"}
    except httpx.ConnectError as exc:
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

    # 1. Seerr connections (settings.json)
    if sid in ("seerr", "jellyseerr"):
        json_path = _service_config_dir("seerr") / "settings.json"
        if json_path.exists():
            data = json.loads(json_path.read_text(encoding="utf-8"))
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
                    **test,
                })
            jf = data.get("jellyfin") or {}
            if jf.get("ip"):
                host = str(jf.get("ip") or "")
                port = int(jf.get("port") or 8096)
                ssl = bool(jf.get("useSsl"))
                url = f"{'https' if ssl else 'http'}://{host}:{port}"
                test = await _test_endpoint(url, jf.get("apiKey"), "jellyfin")
                connections.append({
                    "conn_id": "seerr:jellyfin:0",
                    "target_id": "jellyfin",
                    "name": "Jellyfin",
                    "kind": "Media Player",
                    "host": host,
                    "port": port,
                    "use_ssl": ssl,
                    "url": url,
                    "api_key": jf.get("apiKey") or "",
                    "recommended_url": "http://jellyfin:8096",
                    "uses_lan_ip": _is_broken_host(host),
                    **test,
                })

    # 2. Prowlarr connections (applications + indexer proxies via REST API)
    elif sid == "prowlarr" and api_key:
        base = "http://prowlarr:9696"
        async with httpx.AsyncClient(timeout=5.0) as client:
            apps_resp = await client.get(f"{base}/api/v1/applications", headers={"X-Api-Key": api_key})
            if apps_resp.status_code == 200:
                for app in apps_resp.json():
                    fields = {f["name"]: f.get("value") for f in (app.get("fields") or []) if "name" in f}
                    target_url = str(fields.get("baseUrl") or "")
                    prowlarr_url = str(fields.get("prowlarrUrl") or "")
                    app_key = str(fields.get("apiKey") or "")
                    impl = str(app.get("implementation") or app.get("name") or "").lower()
                    tid = "radarr" if "radarr" in impl else "sonarr" if "sonarr" in impl else impl
                    host, port, ssl = _extract_host_port(target_url, 7878 if tid == "radarr" else 8989)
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
                        "recommended_url": f"http://{tid}:{port}",
                        "uses_lan_ip": _is_broken_host(host) or _is_broken_host(_extract_host_port(prowlarr_url)[0]),
                        **test,
                    })

            proxy_resp = await client.get(f"{base}/api/v1/indexerproxy", headers={"X-Api-Key": api_key})
            if proxy_resp.status_code == 200:
                for prx in proxy_resp.json():
                    fields = {f["name"]: f.get("value") for f in (prx.get("fields") or []) if "name" in f}
                    target_url = str(fields.get("host") or "")
                    host, port, ssl = _extract_host_port(target_url, 8191)
                    test = await _test_endpoint(target_url, None, "flaresolverr")
                    connections.append({
                        "conn_id": f"prowlarr:proxy:{prx['id']}",
                        "target_id": "flaresolverr",
                        "name": prx.get("name") or "FlareSolverr",
                        "kind": "Indexer Proxy",
                        "host": host,
                        "port": port,
                        "use_ssl": ssl,
                        "url": target_url,
                        "api_key": "",
                        "recommended_url": "http://flaresolverr:8191",
                        "uses_lan_ip": _is_broken_host(host),
                        **test,
                    })

    # 3. Sonarr / Radarr connections (download clients + indexers via REST API)
    elif sid in ("sonarr", "radarr") and api_key:
        default_port = 8989 if sid == "sonarr" else 7878
        base = f"http://{sid}:{default_port}"
        async with httpx.AsyncClient(timeout=5.0) as client:
            dc_resp = await client.get(f"{base}/api/v3/downloadclient", headers={"X-Api-Key": api_key})
            if dc_resp.status_code == 200:
                for dc in dc_resp.json():
                    fields = {f["name"]: f.get("value") for f in (dc.get("fields") or []) if "name" in f}
                    host = str(fields.get("host") or "")
                    port = int(fields.get("port") or 8080)
                    ssl = bool(fields.get("useSsl"))
                    url = f"{'https' if ssl else 'http'}://{host}:{port}"
                    impl = str(dc.get("implementation") or dc.get("name") or "").lower()
                    tid = "qbittorrent" if "qbittorrent" in impl else impl
                    test = await _test_endpoint(url, None, tid)
                    connections.append({
                        "conn_id": f"{sid}:dc:{dc['id']}",
                        "target_id": tid,
                        "name": dc.get("name") or "qBittorrent",
                        "kind": "Download Client",
                        "host": host,
                        "port": port,
                        "use_ssl": ssl,
                        "url": url,
                        "api_key": "",
                        "recommended_url": "http://gluetun:8080" if tid == "qbittorrent" else url,
                        "uses_lan_ip": _is_broken_host(host),
                        **test,
                    })

            idx_resp = await client.get(f"{base}/api/v3/indexer", headers={"X-Api-Key": api_key})
            if idx_resp.status_code == 200:
                seen_urls: set[str] = set()
                for idx in idx_resp.json():
                    fields = {f["name"]: f.get("value") for f in (idx.get("fields") or []) if "name" in f}
                    url = str(fields.get("baseUrl") or "")
                    if not url or url in seen_urls:
                        continue
                    seen_urls.add(url)
                    host, port, ssl = _extract_host_port(url, 9696)
                    if "prowlarr" in str(idx.get("name", "")).lower() or port == 9696 or host == "prowlarr":
                        test = await _test_endpoint(url, read_service_api_key("prowlarr").get("api_key"), "prowlarr")
                        connections.append({
                            "conn_id": f"{sid}:indexer:{idx['id']}",
                            "target_id": "prowlarr",
                            "name": idx.get("name") or "Prowlarr",
                            "kind": "Indexer",
                            "host": host,
                            "port": port,
                            "use_ssl": ssl,
                            "url": url,
                            "api_key": "",
                            "recommended_url": "http://prowlarr:9696",
                            "uses_lan_ip": _is_broken_host(host),
                            **test,
                        })

    # Build checklist of compatible containers on the server
    connected_targets = {c["target_id"] for c in connections}
    target_ids = COMPATIBLE_TARGETS.get(sid, [k for k in KNOWN_ENDPOINTS if k != sid])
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
        })

    return {
        "service_id": sid,
        "api_key": api_key,
        "api_key_source": key_info.get("source"),
        "can_regenerate": bool(key_info.get("can_regenerate")),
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

    if sid in ("seerr", "jellyseerr"):
        json_path = _service_config_dir("seerr") / "settings.json"
        if not json_path.exists():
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
            data.setdefault("jellyfin", {})["ip"] = clean_host
            data["jellyfin"]["port"] = port
            data["jellyfin"]["useSsl"] = use_ssl
            if api_key is not None and api_key.strip():
                data["jellyfin"]["apiKey"] = api_key.strip()
        else:
            return {"ok": False, "message": f"Unknown connection id: {conn_id}"}
        json_path.write_text(json.dumps(data, indent=1), encoding="utf-8")
        docker_mod.container_action("seerr", "restart")
        return {"ok": True, "message": f"Updated connection to {url} and restarted Seerr."}

    my_key = read_service_api_key(sid).get("api_key")
    if not my_key:
        return {"ok": False, "message": f"API key for {sid} not found."}

    if sid == "prowlarr":
        parts = conn_id.split(":")
        kind = parts[1] if len(parts) >= 3 else ""
        item_id = parts[2] if len(parts) >= 3 else ""
        base = "http://prowlarr:9696"
        async with httpx.AsyncClient(timeout=6.0) as client:
            if kind == "app":
                r = await client.get(f"{base}/api/v1/applications/{item_id}", headers={"X-Api-Key": my_key})
                if r.status_code != 200:
                    return {"ok": False, "message": f"Failed to load Prowlarr app {item_id}."}
                obj = r.json()
                for f in obj.get("fields") or []:
                    if f.get("name") == "baseUrl":
                        f["value"] = url
                    elif f.get("name") == "prowlarrUrl":
                        f["value"] = "http://prowlarr:9696"
                    elif f.get("name") == "apiKey" and api_key and api_key.strip():
                        f["value"] = api_key.strip()
                put_r = await client.put(f"{base}/api/v1/applications/{item_id}", headers={"X-Api-Key": my_key}, json=obj)
                if put_r.status_code >= 400:
                    return {"ok": False, "message": f"Prowlarr rejected update: {put_r.text}"}
                return {"ok": True, "message": f"Updated Prowlarr app to {url}."}
            if kind == "proxy":
                r = await client.get(f"{base}/api/v1/indexerproxy/{item_id}", headers={"X-Api-Key": my_key})
                if r.status_code != 200:
                    return {"ok": False, "message": f"Failed to load Prowlarr proxy {item_id}."}
                obj = r.json()
                for f in obj.get("fields") or []:
                    if f.get("name") == "host":
                        f["value"] = url
                put_r = await client.put(f"{base}/api/v1/indexerproxy/{item_id}", headers={"X-Api-Key": my_key}, json=obj)
                if put_r.status_code >= 400:
                    return {"ok": False, "message": f"Prowlarr rejected proxy update: {put_r.text}"}
                return {"ok": True, "message": f"Updated Prowlarr proxy to {url}."}

    if sid in ("sonarr", "radarr"):
        default_port = 8989 if sid == "sonarr" else 7878
        base = f"http://{sid}:{default_port}"
        parts = conn_id.split(":")
        kind = parts[1] if len(parts) >= 3 else ""
        item_id = parts[2] if len(parts) >= 3 else ""
        async with httpx.AsyncClient(timeout=6.0) as client:
            if kind == "dc":
                r = await client.get(f"{base}/api/v3/downloadclient/{item_id}", headers={"X-Api-Key": my_key})
                if r.status_code != 200:
                    return {"ok": False, "message": f"Failed to load download client {item_id}."}
                obj = r.json()
                for f in obj.get("fields") or []:
                    if f.get("name") == "host":
                        f["value"] = clean_host
                    elif f.get("name") == "port":
                        f["value"] = port
                    elif f.get("name") == "useSsl":
                        f["value"] = use_ssl
                put_r = await client.put(f"{base}/api/v3/downloadclient/{item_id}", headers={"X-Api-Key": my_key}, json=obj)
                if put_r.status_code >= 400:
                    return {"ok": False, "message": f"Failed to update download client: {put_r.text}"}
                return {"ok": True, "message": f"Updated download client to {url}."}

    return {"ok": False, "message": f"Editing connection '{conn_id}' on '{sid}' is not supported."}


async def autowire_targets(
    service_id: str,
    target_ids: list[str],
    docker_mod: DockerModule,
) -> dict[str, Any]:
    """Automatically fill in internal Docker addresses + auto-discovered API keys for checked targets."""
    sid = service_id.lower()
    targets = {t.lower() for t in target_ids}
    updated_names: list[str] = []

    if sid in ("seerr", "jellyseerr"):
        json_path = _service_config_dir("seerr") / "settings.json"
        if not json_path.exists():
            return {"ok": False, "message": "Seerr settings.json not found."}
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
            jf = data.setdefault("jellyfin", {})
            jf["ip"] = "jellyfin"
            jf["port"] = 8096
            jf["useSsl"] = False
            updated_names.append("Jellyfin (jellyfin:8096)")

        json_path.write_text(json.dumps(data, indent=1), encoding="utf-8")
        docker_mod.container_action("seerr", "restart")
        return {
            "ok": True,
            "message": f"Auto-wired {', '.join(updated_names) or 'selected services'} and restarted Seerr.",
        }

    my_key = read_service_api_key(sid).get("api_key")
    if not my_key:
        return {"ok": False, "message": f"Could not auto-read API key for {sid}."}

    if sid == "prowlarr":
        base = "http://prowlarr:9696"
        async with httpx.AsyncClient(timeout=6.0) as client:
            apps_resp = await client.get(f"{base}/api/v1/applications", headers={"X-Api-Key": my_key})
            if apps_resp.status_code == 200:
                for app in apps_resp.json():
                    impl = str(app.get("implementation") or app.get("name") or "").lower()
                    tid = "radarr" if "radarr" in impl else "sonarr" if "sonarr" in impl else ""
                    if tid and tid in targets:
                        ep = KNOWN_ENDPOINTS[tid]
                        t_key = read_service_api_key(tid).get("api_key")
                        for f in app.get("fields") or []:
                            if f.get("name") == "baseUrl":
                                f["value"] = f"http://{ep['host']}:{ep['port']}"
                            elif f.get("name") == "prowlarrUrl":
                                f["value"] = "http://prowlarr:9696"
                            elif f.get("name") == "apiKey" and t_key:
                                f["value"] = t_key
                        await client.put(f"{base}/api/v1/applications/{app['id']}", headers={"X-Api-Key": my_key}, json=app)
                        updated_names.append(f"{ep['name']} ({ep['host']}:{ep['port']})")

            if "flaresolverr" in targets:
                prx_resp = await client.get(f"{base}/api/v1/indexerproxy", headers={"X-Api-Key": my_key})
                if prx_resp.status_code == 200:
                    for prx in prx_resp.json():
                        for f in prx.get("fields") or []:
                            if f.get("name") == "host":
                                f["value"] = "http://flaresolverr:8191"
                        await client.put(f"{base}/api/v1/indexerproxy/{prx['id']}", headers={"X-Api-Key": my_key}, json=prx)
                        updated_names.append("FlareSolverr (flaresolverr:8191)")

        return {
            "ok": True,
            "message": f"Auto-wired {', '.join(updated_names) or 'selected Prowlarr targets'}.",
        }

    if sid in ("sonarr", "radarr"):
        default_port = 8989 if sid == "sonarr" else 7878
        base = f"http://{sid}:{default_port}"
        async with httpx.AsyncClient(timeout=6.0) as client:
            if "qbittorrent" in targets:
                dc_resp = await client.get(f"{base}/api/v3/downloadclient", headers={"X-Api-Key": my_key})
                if dc_resp.status_code == 200:
                    for dc in dc_resp.json():
                        if "qbittorrent" in str(dc.get("implementation") or dc.get("name") or "").lower():
                            for f in dc.get("fields") or []:
                                if f.get("name") == "host":
                                    f["value"] = "gluetun"
                                elif f.get("name") == "port":
                                    f["value"] = 8080
                                elif f.get("name") == "useSsl":
                                    f["value"] = False
                            await client.put(f"{base}/api/v3/downloadclient/{dc['id']}", headers={"X-Api-Key": my_key}, json=dc)
                            updated_names.append("qBittorrent (gluetun:8080)")

            if "prowlarr" in targets:
                idx_resp = await client.get(f"{base}/api/v3/indexer", headers={"X-Api-Key": my_key})
                if idx_resp.status_code == 200:
                    for idx in idx_resp.json():
                        fields = {f["name"]: f for f in (idx.get("fields") or []) if "name" in f}
                        base_field = fields.get("baseUrl")
                        if base_field and ("prowlarr" in str(idx.get("name", "")).lower() or ":9696" in str(base_field.get("value", ""))):
                            cur_url = str(base_field.get("value", ""))
                            new_url = re.sub(r"https?://[^/:]+:9696", "http://prowlarr:9696", cur_url)
                            if new_url != cur_url:
                                base_field["value"] = new_url
                                await client.put(f"{base}/api/v3/indexer/{idx['id']}", headers={"X-Api-Key": my_key}, json=idx)
                                updated_names.append("Prowlarr (prowlarr:9696)")

        return {
            "ok": True,
            "message": f"Auto-wired {', '.join(updated_names) or 'selected targets'}.",
        }

    return {"ok": False, "message": f"Auto-wiring is not yet supported for '{sid}'."}
