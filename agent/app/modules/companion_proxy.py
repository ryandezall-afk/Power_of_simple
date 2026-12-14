from __future__ import annotations

import base64
from typing import Any
from urllib.parse import urljoin

import httpx
from fastapi.responses import StreamingResponse

from app.core.config import Settings, load_custom_services
from app.modules.connections_mod import KNOWN_ENDPOINTS
from app.modules.storage_mod import StorageModule

ALLOWED_COMPANION_SERVICES: dict[str, dict[str, Any]] = {
    "readarr": {
        "name": "Readarr",
        "category": "books",
        "url_attr": "readarr_url",
        "key_attr": "readarr_api_key",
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


def _resolve_service_target(service_id: str, settings: Settings) -> tuple[str | None, str | None, dict[str, Any]]:
    meta = ALLOWED_COMPANION_SERVICES[service_id]
    base_url = getattr(settings, meta["url_attr"], None)
    api_key = getattr(settings, meta["key_attr"], None) if meta["key_attr"] else None

    if not base_url or not api_key:
        for svc in load_custom_services(settings.custom_services_path):
            if str(svc.get("id", "")).strip().lower() == service_id:
                if not base_url:
                    base_url = svc.get("internal_url") or svc.get("url")
                if not api_key:
                    api_key = svc.get("api_key") or svc.get("token")
                break

    if not base_url and service_id in KNOWN_ENDPOINTS:
        ep = KNOWN_ENDPOINTS[service_id]
        base_url = f"{ep['scheme']}://{ep['host']}:{ep['port']}"

    return (str(base_url).rstrip("/") if base_url else None, str(api_key).strip() if api_key else None, meta)


def list_companion_services(settings: Settings) -> list[dict[str, Any]]:
    """Return configured companion services without exposing any API keys or secrets."""
    items: list[dict[str, Any]] = []
    for sid, meta in ALLOWED_COMPANION_SERVICES.items():
        explicit_url = getattr(settings, meta["url_attr"], None)
        explicit_key = getattr(settings, meta["key_attr"], None) if meta["key_attr"] else None
        custom_match = any(
            str(s.get("id", "")).strip().lower() == sid
            for s in load_custom_services(settings.custom_services_path)
        )
        items.append(
            {
                "id": sid,
                "name": meta["name"],
                "category": meta["category"],
                "configured": bool(explicit_url or explicit_key or custom_match),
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


def _prepare_companion_request(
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

    if api_key:
        style = meta["auth_style"]
        if style == "x-api-key":
            headers["X-Api-Key"] = api_key
        elif style == "bearer":
            headers["Authorization"] = f"Bearer {api_key}"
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
    sid, upper_method, target_url, headers, cookies = _prepare_companion_request(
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

    resp_ct = resp.headers.get("content-type", "")
    lower_ct = resp_ct.lower()
    parsed_data: Any
    is_binary = False
    if "application/json" in lower_ct:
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

    _sid, upper_method, target_url, headers, cookies = _prepare_companion_request(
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
