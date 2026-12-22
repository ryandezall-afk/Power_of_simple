from __future__ import annotations

import base64
import time
from typing import Any
from urllib.parse import urljoin

import httpx
from fastapi.responses import StreamingResponse

from app.core.config import Settings, load_custom_services
from app.modules.connections_mod import KNOWN_ENDPOINTS, read_service_api_key
from app.modules.storage_mod import StorageModule

ALLOWED_COMPANION_SERVICES: dict[str, dict[str, Any]] = {
    "readarr": {
        "name": "Readarr",
        "category": "books",
        "url_attr": "readarr_url",
        "key_attr": "readarr_api_key",
        "auth_style": "x-api-key",
    },
    "shelfmark": {
        "name": "Shelfmark",
        "category": "books",
        "url_attr": "shelfmark_url",
        "key_attr": "shelfmark_api_key",
        "auth_style": "x-api-key",
    },
    "prowlarr": {
        "name": "Prowlarr",
        "category": "indexers",
        "url_attr": "prowlarr_url",
        "key_attr": "prowlarr_api_key",
        "auth_style": "x-api-key",
    },
    "audiobookshelf": {
        "name": "Audiobookshelf",
        "category": "audiobooks",
        "url_attr": "audiobookshelf_url",
        "key_attr": "audiobookshelf_api_key",
        "auth_style": "bearer",
    },
    "kavita": {
        "name": "Kavita",
        "category": "books",
        "url_attr": "kavita_url",
        "key_attr": "kavita_api_key",
        "auth_style": "bearer",
    },
    "komga": {
        "name": "Komga",
        "category": "manga",
        "url_attr": "komga_url",
        "key_attr": "komga_api_key",
        "auth_style": "x-api-key",
    },
    "suwayomi": {
        "name": "Suwayomi",
        "category": "manga",
        "url_attr": "suwayomi_url",
        "key_attr": None,
        "auth_style": "none",
    },
    "qbittorrent": {
        "name": "qBittorrent",
        "category": "downloads",
        "url_attr": "qbittorrent_url",
        "key_attr": None,
        "auth_style": "none",
    },
    "deemix": {
        "name": "Deemix",
        "category": "music",
        "url_attr": "deemix_url",
        "key_attr": "deemix_arl",
        "auth_style": "cookie-arl",
    },
    "lidarr": {
        "name": "Lidarr",
        "category": "music",
        "url_attr": "lidarr_url",
        "key_attr": "lidarr_api_key",
        "auth_style": "x-api-key",
    },
    "jellyfin": {
        "name": "Jellyfin",
        "category": "media",
        "url_attr": "jellyfin_url",
        "key_attr": "jellyfin_api_key",
        "auth_style": "mediabrowser",
    },
    "sonarr": {
        "name": "Sonarr",
        "category": "tv",
        "url_attr": "sonarr_url",
        "key_attr": "sonarr_api_key",
        "auth_style": "x-api-key",
    },
    "radarr": {
        "name": "Radarr",
        "category": "movies",
        "url_attr": "radarr_url",
        "key_attr": "radarr_api_key",
        "auth_style": "x-api-key",
    },
}

ALLOWED_PROXY_METHODS = {"GET", "POST", "PUT", "PATCH", "DELETE"}


_AUTO_DETECT_CONTAINER_PORTS: dict[str, int] = {
    "shelfmark": 8084,
    "suwayomi": 4567,
    "kavita": 5000,
    "audiobookshelf": 80,
    "readarr": 8787,
    "prowlarr": 9696,
    "komga": 25600,
    "qbittorrent": 8080,
}


def _get_running_containers_map() -> dict[str, Any] | None:
    """Return a map of lowercase container name -> running Container, or None if Docker is unavailable."""
    try:
        import docker  # type: ignore

        client = docker.from_env(timeout=2)
        try:
            running = client.containers.list(filters={"status": "running"})
            return {
                str(c.name or "").lstrip("/").strip().lower(): c
                for c in running
                if getattr(c, "name", None)
            }
        finally:
            client.close()
    except Exception:
        return None


def _url_for_running_container(
    service_id: str,
    running_containers: dict[str, Any],
) -> str | None:
    """Build the reachable internal URL for a running companion container (routing via gluetun when VPN-routed)."""
    port = _AUTO_DETECT_CONTAINER_PORTS.get(service_id)
    if not port and service_id in KNOWN_ENDPOINTS:
        port = int(KNOWN_ENDPOINTS[service_id]["port"])
    if not port:
        return None

    c = running_containers.get(service_id)
    if c is None:
        return None

    nm = str(((c.attrs or {}).get("HostConfig") or {}).get("NetworkMode") or "")
    if nm == "service:gluetun":
        return f"http://gluetun:{port}"
    if nm.startswith("container:"):
        target_ref = nm.split(":", 1)[1]
        gluetun = running_containers.get("gluetun")
        if target_ref == "gluetun" or (
            gluetun is not None and target_ref in (gluetun.id, gluetun.short_id)
        ):
            return f"http://gluetun:{port}"
    return f"http://{service_id}:{port}"


def _detect_companion_container_url(service_id: str) -> str | None:
    """Detect a running companion container and route via gluetun if sharing its network namespace."""
    running_containers = _get_running_containers_map()
    if not running_containers:
        return None
    return _url_for_running_container(service_id, running_containers)


def _is_internal_service_host(url: str, service_id: str) -> bool:
    """True when a URL targets the bare Docker service hostname (e.g. http://shelfmark:8084)."""
    from urllib.parse import urlparse

    try:
        host = (urlparse(url).hostname or "").strip().lower()
        return host == service_id
    except Exception:
        return False


def _resolve_service_target(service_id: str, settings: Settings) -> tuple[str | None, str | None, dict[str, Any]]:
    meta = ALLOWED_COMPANION_SERVICES[service_id]
    explicit_url = getattr(settings, meta["url_attr"], None)
    base_url = explicit_url
    api_key = getattr(settings, meta["key_attr"], None) if meta["key_attr"] else None

    if not base_url or not api_key:
        for svc in load_custom_services(settings.custom_services_path):
            if str(svc.get("id", "")).strip().lower() == service_id:
                if not base_url:
                    base_url = svc.get("internal_url") or svc.get("url")
                if not api_key:
                    api_key = svc.get("api_key") or svc.get("token")
                break

    detected_url = _detect_companion_container_url(service_id)
    if detected_url and not explicit_url:
        # When the companion container is running locally, prefer its live Docker-internal URL
        # (routing via http://gluetun:<port> when VPN-routed) over any LAN or stale URL in
        # custom_services.yaml, unless explicitly overridden via POS_<SERVICE>_URL.
        base_url = detected_url

    if not base_url and service_id in KNOWN_ENDPOINTS:
        ep = KNOWN_ENDPOINTS[service_id]
        base_url = f"{ep['scheme']}://{ep['host']}:{ep['port']}"

    if not api_key and meta["key_attr"]:
        detected = read_service_api_key(service_id).get("api_key")
        if detected:
            api_key = str(detected).strip()

    return (str(base_url).rstrip("/") if base_url else None, str(api_key).strip() if api_key else None, meta)


_KAVITA_JWT_CACHE: dict[tuple[str, str], tuple[str, float]] = {}
_KAVITA_JWT_TTL_SECONDS = 900.0

_QBIT_SID_CACHE: dict[tuple[str, str], tuple[str, float]] = {}
_QBIT_SID_TTL_SECONDS = 900.0


async def _resolve_qbittorrent_sid(
    base_url: str,
    username: str,
    password: str,
    *,
    force_refresh: bool = False,
) -> str | None:
    """Authenticate with qBittorrent WebUI and cache its SID session cookie."""
    clean_base = base_url.rstrip("/")
    cache_key = (clean_base, username)
    now = time.monotonic()
    if not force_refresh:
        cached = _QBIT_SID_CACHE.get(cache_key)
        if cached and cached[1] > now:
            return cached[0]

    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            resp = await client.post(
                f"{clean_base}/api/v2/auth/login",
                data={"username": username, "password": password},
                headers={"Referer": f"{clean_base}/", "Origin": clean_base},
            )
            if resp.status_code == 200 and resp.text.strip() == "Ok.":
                sid_cookie = resp.cookies.get("SID")
                if sid_cookie:
                    _QBIT_SID_CACHE[cache_key] = (sid_cookie, now + _QBIT_SID_TTL_SECONDS)
                    return sid_cookie
    except Exception:
        pass
    return None


async def _resolve_kavita_jwt(base_url: str, api_key: str) -> str:
    """Exchange a Kavita API key for a Bearer JWT, caching briefly to avoid per-page auth."""
    clean_key = api_key.strip()
    if "/opds/" in clean_key:
        clean_key = clean_key.rsplit("/opds/", 1)[-1].strip("/")
    if clean_key.count(".") == 2:
        return clean_key

    cache_key = (base_url.rstrip("/"), clean_key)
    cached = _KAVITA_JWT_CACHE.get(cache_key)
    now = time.monotonic()
    if cached and cached[1] > now:
        return cached[0]

    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            resp = await client.post(
                f"{base_url.rstrip('/')}/api/Plugin/authenticate",
                params={"apiKey": clean_key, "pluginName": "PowerOfSimple"},
            )
            if resp.status_code == 200:
                token = str(resp.json().get("token") or "").strip()
                if token:
                    _KAVITA_JWT_CACHE[cache_key] = (token, now + _KAVITA_JWT_TTL_SECONDS)
                    return token
    except Exception:
        pass
    return clean_key


def list_companion_services(settings: Settings) -> list[dict[str, Any]]:
    """Return configured companion services without exposing any API keys or secrets.

    When Docker is reachable, a local container-backed service is only reported as
    configured if its container is actually running (preventing deleted/stopped
    containers with leftover config files on disk from appearing as Connected).
    Explicit external URLs (e.g. a separate host/IP) remain supported.
    """
    items: list[dict[str, Any]] = []
    custom_services = load_custom_services(settings.custom_services_path)
    running_containers = _get_running_containers_map()

    for sid, meta in ALLOWED_COMPANION_SERVICES.items():
        explicit_url = getattr(settings, meta["url_attr"], None)
        explicit_key = getattr(settings, meta["key_attr"], None) if meta["key_attr"] else None
        custom_entry = next(
            (s for s in custom_services if str(s.get("id", "")).strip().lower() == sid),
            None,
        )

        if running_containers is not None:
            container_running = sid in running_containers
            # Allow explicit env-var URLs pointing to an external/non-container host even if no local container exists
            has_external_explicit_url = bool(
                explicit_url and not _is_internal_service_host(str(explicit_url), sid)
            )
            configured = bool(container_running or has_external_explicit_url)
        else:
            # Docker socket unavailable (e.g. unit tests or non-Docker host): rely on explicit/custom config only.
            configured = bool(explicit_url or explicit_key or custom_entry is not None)

        items.append(
            {
                "id": sid,
                "name": meta["name"],
                "category": meta["category"],
                "configured": configured,
            }
        )
    return items


def get_companion_media_storage(storage_mod: StorageModule, settings: Settings) -> dict[str, Any]:
    drives = storage_mod.get_drives()
    return {
        "media_dirs": settings.media_dirs,
        "downloads_dir": settings.downloads_dir,
        "drives": [d.model_dump() for d in drives],
    }


async def _prepare_companion_request(
    service_id: str,
    *,
    method: str,
    path: str,
    settings: Settings,
    extra_headers: dict[str, str] | None = None,
) -> tuple[str, str, str, dict[str, str], dict[str, str]]:
    sid = service_id.strip().lower()
    if sid not in ALLOWED_COMPANION_SERVICES:
        raise ValueError(f"Unsupported companion service: {service_id}")

    upper_method = method.strip().upper()
    if upper_method not in ALLOWED_PROXY_METHODS:
        raise ValueError(f"Unsupported HTTP method: {method}")

    clean_path = "/" + path.lstrip("/")
    if ".." in clean_path or "://" in clean_path:
        raise ValueError("Invalid proxy path.")

    base_url, api_key, meta = _resolve_service_target(sid, settings)
    if not base_url:
        raise ValueError(f"Service '{sid}' is not configured on this Home Server.")

    target_url = urljoin(base_url + "/", clean_path.lstrip("/"))
    headers: dict[str, str] = {}
    if extra_headers:
        headers.update(extra_headers)
    cookies: dict[str, str] = {}

    if sid == "qbittorrent":
        headers.setdefault("Referer", f"{base_url}/")
        headers.setdefault("Origin", base_url)
        qbit_user = getattr(settings, "qbittorrent_username", None)
        qbit_pass = getattr(settings, "qbittorrent_password", None)
        if qbit_user and qbit_pass:
            sid_cookie = await _resolve_qbittorrent_sid(base_url, str(qbit_user), str(qbit_pass))
            if sid_cookie:
                cookies["SID"] = sid_cookie

    if api_key:
        style = meta["auth_style"]
        if style == "x-api-key":
            headers["X-Api-Key"] = api_key
        elif style == "bearer":
            bearer_token = await _resolve_kavita_jwt(base_url, api_key) if sid == "kavita" else api_key
            headers["Authorization"] = f"Bearer {bearer_token}"
        elif style == "mediabrowser":
            headers["X-Emby-Token"] = api_key
        elif style == "cookie-arl":
            cookies["arl"] = api_key

    return sid, upper_method, target_url, headers, cookies


async def proxy_companion_request(
    service_id: str,
    *,
    method: str,
    path: str,
    params: dict[str, Any] | None,
    body: Any,
    settings: Settings,
    content_type: str | None = None,
) -> dict[str, Any]:
    """
    Forward an authenticated companion app request to a whitelisted internal container,
    injecting server-side API keys strictly on the backend.
    """
    sid, upper_method, target_url, headers, cookies = await _prepare_companion_request(
        service_id,
        method=method,
        path=path,
        settings=settings,
        extra_headers={"Accept": "application/json, */*"},
    )

    request_kwargs: dict[str, Any] = {
        "params": params or None,
        "headers": headers,
        "cookies": cookies or None,
    }
    if upper_method in {"POST", "PUT", "PATCH", "DELETE"} and body is not None:
        if content_type == "application/x-www-form-urlencoded" and isinstance(body, dict):
            request_kwargs["data"] = body
        else:
            request_kwargs["json"] = body

    async with httpx.AsyncClient(timeout=25.0, follow_redirects=False) as client:
        resp = await client.request(upper_method, target_url, **request_kwargs)
        if sid == "qbittorrent" and resp.status_code == 403:
            qbit_user = getattr(settings, "qbittorrent_username", None)
            qbit_pass = getattr(settings, "qbittorrent_password", None)
            if qbit_user and qbit_pass:
                base_url, _, _ = _resolve_service_target(sid, settings)
                if base_url:
                    fresh_sid = await _resolve_qbittorrent_sid(
                        base_url, str(qbit_user), str(qbit_pass), force_refresh=True
                    )
                    if fresh_sid:
                        retry_cookies = dict(cookies)
                        retry_cookies["SID"] = fresh_sid
                        request_kwargs["cookies"] = retry_cookies
                        resp = await client.request(upper_method, target_url, **request_kwargs)

    resp_ct = resp.headers.get("content-type", "")
    lower_ct = resp_ct.lower()
    parsed_data: Any
    is_binary = False
    if "application/json" in lower_ct or "+json" in lower_ct:
        try:
            parsed_data = resp.json()
        except Exception:
            parsed_data = resp.text
    elif lower_ct.startswith(("text/", "application/xml", "application/xhtml", "application/javascript")) or not resp.content:
        parsed_data = resp.text
    else:
        parsed_data = base64.b64encode(resp.content).decode("ascii")
        is_binary = True

    result: dict[str, Any] = {
        "ok": 200 <= resp.status_code < 300,
        "status_code": resp.status_code,
        "service": sid,
        "data": parsed_data,
    }
    if is_binary:
        result["encoding"] = "base64"
        result["content_type"] = resp_ct
    return result


_FORWARDED_REQUEST_HEADERS = ("range", "if-range", "accept", "content-type")
_FORWARDED_RESPONSE_HEADERS = (
    "content-type",
    "content-length",
    "content-range",
    "accept-ranges",
    "etag",
    "last-modified",
    "cache-control",
    "content-disposition",
)


async def stream_companion_request(
    service_id: str,
    *,
    method: str,
    path: str,
    params: dict[str, Any] | None,
    raw_body: bytes | None,
    incoming_headers: dict[str, str],
    settings: Settings,
) -> StreamingResponse:
    """
    Stream a companion proxy request (supporting GET/POST/PUT/PATCH/DELETE, binary media,
    and HTTP Range requests for audio seeking, EPUB/CBZ downloads, and manga pages).
    """
    extra_headers: dict[str, str] = {}
    for h_name in _FORWARDED_REQUEST_HEADERS:
        val = incoming_headers.get(h_name)
        if val:
            extra_headers[h_name] = val

    _sid, upper_method, target_url, headers, cookies = await _prepare_companion_request(
        service_id,
        method=method,
        path=path,
        settings=settings,
        extra_headers=extra_headers,
    )

    client = httpx.AsyncClient(timeout=60.0, follow_redirects=False)
    try:
        req = client.build_request(
            upper_method,
            target_url,
            params=params or None,
            content=raw_body if upper_method in {"POST", "PUT", "PATCH", "DELETE"} and raw_body else None,
            headers=headers,
            cookies=cookies or None,
        )
        upstream = await client.send(req, stream=True)
    except Exception:
        await client.aclose()
        raise

    resp_headers: dict[str, str] = {}
    for h_name in _FORWARDED_RESPONSE_HEADERS:
        val = upstream.headers.get(h_name)
        if val:
            resp_headers[h_name] = val

    async def _iter_stream():
        try:
            async for chunk in upstream.aiter_bytes(chunk_size=65536):
                yield chunk
        finally:
            await upstream.aclose()
            await client.aclose()

    return StreamingResponse(
        _iter_stream(),
        status_code=upstream.status_code,
        headers=resp_headers,
        media_type=upstream.headers.get("content-type"),
    )
