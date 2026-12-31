from __future__ import annotations

import asyncio
import json
import os
from contextlib import asynccontextmanager
from typing import Any

import psutil
from pathlib import Path
from fastapi import Depends, FastAPI, HTTPException, Query, Request, WebSocket, WebSocketDisconnect, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from app.core.auth import (
    authenticate_websocket,
    create_companion_stream_token,
    get_owner_store,
    get_session_user_from_request,
    inspect_session_user_from_request,
    require_admin,
    require_auth,
    require_companion_media_auth,
    require_owner,
    require_supabase_identity,
    set_auth_manager,
)
from app.core.auth_users import AuthManager
from app.core.bootstrap import AGENT_VERSION, MIN_APP_VERSION, print_first_boot_banner
from app.core.config import Settings, get_settings, is_legacy_auth_enabled, is_supabase_auth_configured
from app.core.server_owner import ServerAlreadyClaimedError
from app.modules.companion_proxy import (
    get_companion_media_storage,
    list_companion_services,
    proxy_companion_request,
    stream_companion_request,
)
from app.core.db import AgentDB
from app.core.events import EventBus
from app.core.metrics_history import MetricsHistory, WindowType
from app.core.models import ActionRequest, ActionResult, CapabilitiesResponse
from app.core.ttl_cache import TTLCache
from app.modules.base import AgentModule
from app.modules.connections_mod import (
    autowire_targets,
    delete_service_connection,
    get_service_connections,
    regenerate_service_api_key,
    update_service_connection,
)
from app.modules.custom_mod import CustomServicesModule
from app.modules.diagnostics_mod import DiagnosticsModule
from app.modules.docker_mod import DockerModule
from app.modules.downloads_mod import DownloadsModule
from app.modules.storage_mod import StorageModule
from app.modules.technitium_mod import TechnitiumService
from app.modules.technitium_router import create_technitium_router

settings = get_settings()
agent_db = AgentDB(settings.db_path)
auth_manager = AuthManager(agent_db)
set_auth_manager(auth_manager)
event_bus = EventBus(db=agent_db)
metrics_history = MetricsHistory(db=agent_db)

docker_mod = DockerModule(settings)
storage_mod = StorageModule(settings)
downloads_mod = DownloadsModule(settings)
diagnostics_mod = DiagnosticsModule(settings, db=agent_db)
custom_mod = CustomServicesModule(settings)
technitium_service = TechnitiumService(settings, db=agent_db)

MODULES: dict[str, AgentModule] = {
    docker_mod.id: docker_mod,
    storage_mod.id: storage_mod,
    downloads_mod.id: downloads_mod,
    diagnostics_mod.id: diagnostics_mod,
    custom_mod.id: custom_mod,
}


_api_cache = TTLCache()
_cpu_primed = False


def _system_metrics(*, non_blocking: bool = True) -> dict[str, Any]:
    global _cpu_primed
    cached = _api_cache.get_fresh("system_metrics", 3.0)
    if cached is not None:
        return cached
    if non_blocking and _cpu_primed:
        cpu_pct = round(psutil.cpu_percent(interval=None), 1)
    else:
        cpu_pct = round(psutil.cpu_percent(interval=0.15), 1)
        _cpu_primed = True
    cores = psutil.cpu_count(logical=True) or 1
    try:
        l1, l5, l15 = os.getloadavg()
        load_avg = [round(l1, 2), round(l5, 2), round(l15, 2)]
    except (AttributeError, OSError):
        load_avg = []
    vm = psutil.virtual_memory()
    res = {
        "cpu": {
            "percent": cpu_pct,
            "cores": cores,
            "load_avg": load_avg,
        },
        "memory": {
            "total_bytes": vm.total,
            "used_bytes": vm.used,
            "available_bytes": vm.available,
            "percent": round(vm.percent, 1),
        },
    }
    _api_cache.set("system_metrics", res)
    return res


def _top_host_processes(total_mem_bytes: int, cores: int) -> list[dict[str, Any]]:
    """Sample visible processes and return top consumers normalized to host CPU% & RAM%."""
    procs: list[psutil.Process] = []
    for p in psutil.process_iter(["pid", "name"]):
        try:
            p.cpu_percent(interval=None)
            procs.append(p)
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            pass
    import time as _time
    _time.sleep(0.2)
    rows: list[dict[str, Any]] = []
    denom_cores = max(1, cores)
    total_mb = max(1.0, total_mem_bytes / (1024 * 1024))
    for p in procs:
        try:
            raw_cpu = p.cpu_percent(interval=None)
            cpu_host_pct = round(raw_cpu / denom_cores, 2)
            mem_rss_mb = round(p.memory_info().rss / (1024 * 1024), 1)
            mem_pct = round((mem_rss_mb / total_mb) * 100.0, 2)
            if cpu_host_pct >= 0.05 or mem_rss_mb >= 10.0:
                rows.append(
                    {
                        "pid": p.pid,
                        "name": p.name() or f"pid-{p.pid}",
                        "cpu_percent": cpu_host_pct,
                        "memory_mb": mem_rss_mb,
                        "memory_percent": mem_pct,
                    }
                )
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            pass
    rows.sort(key=lambda r: (r["cpu_percent"], r["memory_percent"]), reverse=True)
    return rows[:15]


async def _take_metrics_sample() -> dict[str, Any]:
    # Sample host CPU first so Docker stats queries don't artificially inflate host CPU
    sys_metrics = await asyncio.to_thread(_system_metrics)
    containers = await asyncio.to_thread(docker_mod.list_containers, True)
    total_mem_mb = sys_metrics["memory"]["total_bytes"] / (1024 * 1024)
    c_rows = []
    for c in containers:
        mem_mb = c.memory_mb or 0.0
        denom_mb = c.memory_limit_mb or total_mem_mb or 1.0
        mem_pct = round((mem_mb / denom_mb) * 100.0, 2) if c.state == "running" else 0.0
        c_rows.append(
            {
                "id": c.id,
                "name": c.name,
                "image": c.image,
                "state": c.state,
                "cpu_percent": c.cpu_percent or 0.0,
                "memory_mb": mem_mb,
                "memory_limit_mb": round(denom_mb, 1),
                "memory_percent": mem_pct,
            }
        )
    metrics_history.record(
        cpu_percent=sys_metrics["cpu"]["percent"],
        memory_percent=sys_metrics["memory"]["percent"],
        containers=c_rows,
    )
    return sys_metrics


async def _history_sampler_loop() -> None:
    while True:
        try:
            await _take_metrics_sample()
        except asyncio.CancelledError:
            break
        except Exception:
            pass
        await asyncio.sleep(60.0)


async def _telemetry_loop() -> None:
    while True:
        try:
            if event_bus.client_count > 0:
                downloads, sys_metrics = await asyncio.gather(
                    downloads_mod.list_downloads(),
                    asyncio.to_thread(_system_metrics),
                )
                await event_bus.broadcast(
                    "telemetry.tick",
                    {
                        "downloads": [d.model_dump() for d in downloads],
                        "system": sys_metrics,
                    },
                )
        except asyncio.CancelledError:
            break
        except Exception:
            pass
        await asyncio.sleep(settings.ws_poll_interval)


async def _cache_warmer_loop() -> None:
    """Keep Docker container stats, drives, and diagnostic checks warm in the background
    so Dashboard, Apps, and Containers endpoints return cached snapshots in <50ms."""
    while True:
        try:
            await asyncio.gather(
                asyncio.to_thread(_system_metrics),
                asyncio.to_thread(docker_mod.list_containers, True, force_refresh=True),
                asyncio.to_thread(storage_mod.get_drives, force_refresh=True),
                diagnostics_mod.run_checks(force_refresh=True),
                return_exceptions=True,
            )
        except asyncio.CancelledError:
            break
        except Exception:
            pass
        await asyncio.sleep(10.0)


@asynccontextmanager
async def lifespan(_: FastAPI):
    persisted_ap = agent_db.get_kv("auto_pair")
    if persisted_ap is not None:
        settings.auto_pair = persisted_ap.lower() == "true"
    persisted_media = agent_db.get_kv("media_dirs")
    if persisted_media is not None:
        try:
            parsed_media = json.loads(persisted_media)
            if isinstance(parsed_media, list):
                settings.media_dirs = [str(x).strip() for x in parsed_media if str(x).strip()]
        except Exception:
            pass
    persisted_dl = agent_db.get_kv("downloads_dir")
    if persisted_dl is not None:
        settings.downloads_dir = persisted_dl.strip() or None
    print(f"[Power of Simple Agent] Server '{settings.server_name}' starting on {settings.host}:{settings.port}")
    if settings._first_boot:
        print_first_boot_banner(
            server_name=settings.server_name,
            api_key=settings.api_key,
            port=settings.port,
            config_path=settings.config_path,
            public_url=settings.public_url,
        )
    else:
        print(f"[Power of Simple Agent] Loaded config from {settings.config_path}")
    event_bus.record("agent.started", {"message": f"Agent '{settings.server_name}' started", "ok": True})
    task = asyncio.create_task(_telemetry_loop())
    sampler_task = asyncio.create_task(_history_sampler_loop())
    warmer_task = asyncio.create_task(_cache_warmer_loop())
    try:
        yield
    finally:
        task.cancel()
        sampler_task.cancel()
        warmer_task.cancel()
        for t in (task, sampler_task, warmer_task):
            try:
                await t
            except asyncio.CancelledError:
                pass


app = FastAPI(
    title="Power of Simple — Server Agent",
    version=AGENT_VERSION,
    lifespan=lifespan,
)

_raw_cors = [o.strip() for o in settings.cors_origins if o.strip()]
_has_wildcard_cors = "*" in _raw_cors
_explicit_cors_origins = [o for o in _raw_cors if o != "*"]
_cors_wildcard_only = _has_wildcard_cors and not _explicit_cors_origins
_DEFAULT_CORS_ORIGIN_REGEX = (
    r"^https?://(localhost|127\.0\.0\.1|\[::1\]|tauri\.localhost)(:\d+)?$"
    r"|^tauri://localhost$"
    r"|^capacitor://localhost$"
    r"|^https?://[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net(:\d+)?$"
    r"|^https?://[a-z0-9-]+(\.[a-z0-9-]+)*\.local(:\d+)?$"
    r"|^https?://192\.168\.\d{1,3}\.\d{1,3}(:\d+)?$"
    r"|^https?://10\.\d{1,3}\.\d{1,3}\.\d{1,3}(:\d+)?$"
    r"|^https?://172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}(:\d+)?$"
    r"|^https?://100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}(:\d+)?$"
)


class _PrivateNetworkAccessMiddleware:
    """Adds Access-Control-Allow-Private-Network for CORS-approved origins (Chromium/WebView2 PNA)."""

    def __init__(self, asgi_app: Any) -> None:
        self.asgi_app = asgi_app

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope.get("type") != "http":
            await self.asgi_app(scope, receive, send)
            return

        req_headers = {k.lower(): v for k, v in scope.get("headers", [])}
        wants_pna = req_headers.get(b"access-control-request-private-network", b"").lower() == b"true"
        if not wants_pna:
            await self.asgi_app(scope, receive, send)
            return

        async def send_with_pna(message: dict[str, Any]) -> None:
            if message.get("type") == "http.response.start":
                headers = list(message.get("headers", []))
                has_acao = any(k.lower() == b"access-control-allow-origin" for k, _ in headers)
                has_pna = any(k.lower() == b"access-control-allow-private-network" for k, _ in headers)
                if has_acao and not has_pna:
                    headers.append((b"access-control-allow-private-network", b"true"))
                    message = {**message, "headers": headers}
            await send(message)

        await self.asgi_app(scope, receive, send_with_pna)


app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"] if _cors_wildcard_only else _explicit_cors_origins,
    allow_origin_regex=None if _cors_wildcard_only else _DEFAULT_CORS_ORIGIN_REGEX,
    allow_credentials=not _cors_wildcard_only,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Content-Range", "Accept-Ranges", "Content-Length", "Content-Disposition"],
)
# Registered after CORSMiddleware so it wraps preflight OPTIONS responses on the way out.
app.add_middleware(_PrivateNetworkAccessMiddleware)

# Technitium DNS Server modular router
app.include_router(create_technitium_router(technitium_service, event_bus=event_bus))


def _is_https_request(request: Request) -> bool:
    forwarded_proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip().lower()
    if forwarded_proto == "https":
        return True
    forwarded_ssl = (request.headers.get("x-forwarded-ssl") or "").strip().lower()
    if forwarded_ssl == "on":
        return True
    return request.url.scheme == "https"


def _set_session_cookie(response: Response, request: Request, token: str) -> None:
    response.set_cookie(
        key="pos_session",
        value=token,
        httponly=True,
        samesite="lax",
        secure=_is_https_request(request),
        max_age=7 * 86400,
        path="/",
    )


@app.get("/version")
@app.get("/api/version")
async def version_info() -> dict[str, str]:
    return {
        "version": AGENT_VERSION,
        "min_app_version": MIN_APP_VERSION,
    }


@app.get("/health")
@app.get("/api/health")
async def health(cfg: Settings = Depends(get_settings)) -> dict[str, Any]:
    return {
        "ok": True,
        "server_name": cfg.server_name,
        "version": AGENT_VERSION,
        "min_app_version": MIN_APP_VERSION,
        "auto_pair": cfg.auto_pair,
    }


@app.get("/api/pair")
async def auto_pair(cfg: Settings = Depends(get_settings)) -> dict[str, Any]:
    if not cfg.auto_pair:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Auto-pairing is disabled on this agent. Enter the API key manually.",
        )
    return {
        "server_name": cfg.server_name,
        "api_key": cfg.api_key,
    }


@app.get("/api/auth/claim-status")
async def auth_claim_status(cfg: Settings = Depends(get_settings)) -> dict[str, Any]:
    owner_store = get_owner_store(cfg)
    return {
        "claimed": owner_store.is_claimed(cfg.allowed_owner_user_ids),
        "supabase_auth_enabled": is_supabase_auth_configured(cfg),
        "server_name": cfg.server_name,
    }


@app.post("/api/auth/claim")
async def auth_claim_server(
    identity: dict[str, Any] = Depends(require_supabase_identity),
    cfg: Settings = Depends(get_settings),
) -> dict[str, Any]:
    if not cfg.allow_unclaimed:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="First-run claiming is disabled (ALLOW_UNCLAIMED=false). Set ALLOWED_OWNER_USER_IDS instead.",
        )
    owner_store = get_owner_store(cfg)
    try:
        state = owner_store.claim(
            str(identity["id"]),
            email=identity.get("email"),
            env_allowlist=cfg.allowed_owner_user_ids,
        )
    except ServerAlreadyClaimedError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    event_bus.record(
        "auth.claimed",
        {"message": f"Home Server claimed by {identity.get('email') or identity['id']}", "ok": True},
    )
    return {
        "ok": True,
        "claimed": True,
        "owner_user_id": state["owner_user_id"],
        "server_name": cfg.server_name,
    }


@app.get("/api/auth/allowed-users", dependencies=[Depends(require_owner)])
async def auth_list_allowed_users(cfg: Settings = Depends(get_settings)) -> dict[str, Any]:
    return get_owner_store(cfg).list_allowed(cfg.allowed_owner_user_ids)


@app.post("/api/auth/allowed-users", dependencies=[Depends(require_owner)])
async def auth_add_allowed_user(
    body: dict[str, Any], cfg: Settings = Depends(get_settings)
) -> dict[str, Any]:
    user_id = str(body.get("user_id") or "").strip()
    if not user_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="user_id is required.")
    state = get_owner_store(cfg).add_allowed_user(user_id)
    event_bus.record("auth.allowed_user_added", {"message": f"Granted server access to {user_id}", "ok": True})
    return {"ok": True, **state}


@app.delete("/api/auth/allowed-users/{user_id}", dependencies=[Depends(require_owner)])
async def auth_remove_allowed_user(
    user_id: str, cfg: Settings = Depends(get_settings)
) -> dict[str, Any]:
    state = get_owner_store(cfg).remove_allowed_user(user_id)
    event_bus.record("auth.allowed_user_removed", {"message": f"Revoked server access for {user_id}", "ok": True})
    return {"ok": True, **state}


@app.get("/api/auth/status")
async def auth_status(request: Request, cfg: Settings = Depends(get_settings)) -> dict[str, Any]:
    user, access_denied, detail = inspect_session_user_from_request(request, cfg)
    owner_store = get_owner_store(cfg)
    return {
        "initialized": auth_manager.is_initialized(),
        "authenticated": user is not None,
        "user": user,
        "claimed": owner_store.is_claimed(cfg.allowed_owner_user_ids),
        "supabase_auth_enabled": is_supabase_auth_configured(cfg),
        "legacy_auth_enabled": is_legacy_auth_enabled(cfg),
        "access_denied": access_denied,
        "detail": detail,
    }


@app.post("/api/auth/setup")
async def auth_setup(body: dict[str, Any], request: Request, response: Response) -> dict[str, Any]:
    try:
        res = auth_manager.setup_admin(str(body.get("username", "")), str(body.get("password", "")))
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    _set_session_cookie(response, request, res["token"])
    event_bus.record("auth.setup", {"message": f"Admin account '{res['user']['username']}' created", "ok": True})
    return {"ok": True, "user": res["user"], "token": res["token"]}


@app.post("/api/auth/login")
async def auth_login(body: dict[str, Any], request: Request, response: Response) -> dict[str, Any]:
    client_ip = request.client.host if request.client else "unknown"
    try:
        res = auth_manager.login(str(body.get("username", "")), str(body.get("password", "")), client_ip)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=str(exc)) from exc
    _set_session_cookie(response, request, res["token"])
    event_bus.record("auth.login", {"message": f"User '{res['user']['username']}' signed in", "ok": True})
    return {"ok": True, "user": res["user"], "token": res["token"]}


@app.post("/api/auth/logout")
async def auth_logout(request: Request, response: Response) -> dict[str, Any]:
    raw = request.cookies.get("pos_session") or request.headers.get("X-Session-Token")
    auth_manager.logout(raw)
    response.delete_cookie("pos_session", path="/", secure=_is_https_request(request), samesite="lax")
    return {"ok": True}


@app.post("/api/auth/qr-token")
async def auth_qr_token(user: dict[str, Any] = Depends(require_auth)) -> dict[str, Any]:
    if user.get("id") == "api-key":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sign in with your username and password first to generate a QR sign-in code.",
        )
    return auth_manager.create_qr_login_token(str(user["id"]))


@app.post("/api/auth/qr-login")
async def auth_qr_login(body: dict[str, Any], request: Request, response: Response) -> dict[str, Any]:
    client_ip = request.client.host if request.client else "unknown"
    try:
        res = auth_manager.consume_qr_login_token(str(body.get("token", "")), client_ip)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=str(exc)) from exc
    _set_session_cookie(response, request, res["token"])
    event_bus.record("auth.qr_login", {"message": f"User '{res['user']['username']}' signed in via QR", "ok": True})
    return {"ok": True, "user": res["user"], "token": res["token"]}


@app.get("/api/auth/users", dependencies=[Depends(require_admin)])
async def auth_list_users() -> dict[str, Any]:
    return {"users": auth_manager.list_users()}


@app.post("/api/auth/users", dependencies=[Depends(require_admin)])
async def auth_create_user(body: dict[str, Any]) -> dict[str, Any]:
    try:
        user = auth_manager.create_user(
            str(body.get("username", "")),
            str(body.get("password", "")),
            str(body.get("role", "user")),
        )
        event_bus.record("auth.user_created", {"message": f"Created {user['role']} account '{user['username']}'", "ok": True})
        return {"ok": True, "user": user}
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@app.post("/api/auth/change-password")
async def auth_change_password(body: dict[str, Any], request: Request) -> dict[str, Any]:
    user = get_session_user_from_request(request)
    if not user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Sign in required.")
    raw = request.cookies.get("pos_session") or request.headers.get("X-Session-Token")
    try:
        updated = auth_manager.change_password(
            str(user["id"]),
            str(body.get("current_password", "")),
            str(body.get("new_password", "")),
            current_token=raw,
        )
        event_bus.record("auth.password_changed", {"message": f"User '{updated['username']}' changed password", "ok": True})
        return {"ok": True, "user": updated}
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@app.post("/api/auth/users/{user_id}/reset-password", dependencies=[Depends(require_admin)])
async def auth_admin_reset_password(user_id: str, body: dict[str, Any]) -> dict[str, Any]:
    try:
        updated = auth_manager.admin_reset_password(user_id, str(body.get("new_password", "")))
        event_bus.record("auth.password_reset", {"message": f"Admin reset password for '{updated['username']}'", "ok": True})
        return {"ok": True, "user": updated}
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@app.delete("/api/auth/users/{user_id}")
async def auth_delete_user(user_id: str, acting: dict[str, Any] = Depends(require_admin)) -> dict[str, Any]:
    try:
        deleted = auth_manager.delete_user(user_id, str(acting.get("id", "")))
        if not deleted:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
        return {"ok": True}
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@app.get("/api/capabilities", response_model=CapabilitiesResponse, dependencies=[Depends(require_auth)])
async def capabilities(cfg: Settings = Depends(get_settings)) -> CapabilitiesResponse:
    cached = _api_cache.get_fresh("capabilities", 10.0)
    if cached is not None:
        return cached
    items = list(await asyncio.gather(*(mod.capability() for mod in MODULES.values())))
    res = CapabilitiesResponse(server_name=cfg.server_name, modules=items)
    _api_cache.set("capabilities", res)
    return res


@app.get("/api/overview", dependencies=[Depends(require_auth)])
async def overview(cfg: Settings = Depends(get_settings)) -> dict[str, Any]:
    async def _safe_checks():
        try:
            return await asyncio.wait_for(diagnostics_mod.run_checks(), timeout=4.0)
        except Exception:
            return []

    sys_metrics, containers, drives, checks = await asyncio.gather(
        asyncio.to_thread(_system_metrics),
        asyncio.to_thread(docker_mod.list_containers, False),
        asyncio.to_thread(storage_mod.get_drives),
        _safe_checks(),
    )
    running = sum(1 for c in containers if c.state == "running")
    healthy_containers = sum(1 for c in containers if c.state == "running" and c.healthy)
    total_containers = len(containers)
    max_disk_pct = max((d.percent for d in drives), default=0.0)
    checks_ok = sum(1 for c in checks if c.ok)
    checks_total = len(checks)
    healthy = (
        (total_containers == 0 or healthy_containers == total_containers)
        and (checks_total == 0 or checks_ok == checks_total)
        and max_disk_pct < 90.0
    )
    return {
        "server_name": cfg.server_name,
        "cpu": sys_metrics["cpu"],
        "memory": sys_metrics["memory"],
        "health": {
            "status": "healthy" if healthy else "attention",
            "containers_running": running,
            "containers_total": total_containers,
            "max_disk_percent": max_disk_pct,
            "checks_ok": checks_ok,
            "checks_total": checks_total,
        },
        "recent_activity": event_bus.recent_events(limit=20),
    }


@app.get("/api/metrics/breakdown", dependencies=[Depends(require_auth)])
async def metrics_breakdown(window: WindowType = Query(default="live")) -> dict[str, Any]:
    if window == "live":
        sys_metrics = await _take_metrics_sample()
    else:
        sys_metrics = await asyncio.to_thread(_system_metrics)
    summary = metrics_history.summarize(window)
    drives, checks, processes = await asyncio.gather(
        asyncio.to_thread(storage_mod.get_drives),
        diagnostics_mod.run_checks(),
        asyncio.to_thread(
            _top_host_processes,
            sys_metrics["memory"]["total_bytes"],
            sys_metrics["cpu"]["cores"],
        ),
    )
    containers = summary["containers"]
    containers_cpu = round(sum(float(c.get("cpu_percent") or 0.0) for c in containers), 2)
    containers_mem_mb = round(sum(float(c.get("memory_mb") or 0.0) for c in containers), 1)
    total_mem_mb = max(1.0, sys_metrics["memory"]["total_bytes"] / (1024 * 1024))
    used_mem_mb = round(sys_metrics["memory"]["used_bytes"] / (1024 * 1024), 1)
    containers_mem_pct = round((containers_mem_mb / total_mem_mb) * 100.0, 2)

    system_cpu = float(summary["cpu_percent"])
    system_mem_pct = float(summary["memory_percent"])
    host_other_cpu = round(max(0.0, system_cpu - containers_cpu), 2)
    host_other_mem_mb = round(max(0.0, used_mem_mb - containers_mem_mb), 1)
    host_other_mem_pct = round(max(0.0, system_mem_pct - containers_mem_pct), 2)

    return {
        "window": window,
        "sample_count": summary["sample_count"],
        "system": {
            "cpu_percent": system_cpu,
            "memory_percent": system_mem_pct,
            "memory_total_bytes": sys_metrics["memory"]["total_bytes"],
            "memory_used_bytes": sys_metrics["memory"]["used_bytes"],
            "containers_cpu_percent": containers_cpu,
            "containers_memory_mb": containers_mem_mb,
            "containers_memory_percent": containers_mem_pct,
            "host_other_cpu_percent": host_other_cpu,
            "host_other_memory_mb": host_other_mem_mb,
            "host_other_memory_percent": host_other_mem_pct,
        },
        "containers": containers,
        "processes": processes,
        "drives": [d.model_dump() for d in drives],
        "checks": [c.model_dump() for c in checks],
    }


@app.get("/api/docker/containers")
async def list_containers(
    stats: bool = Query(default=True),
    user: dict[str, Any] = Depends(require_auth),
) -> dict[str, Any]:
    containers = await asyncio.to_thread(docker_mod.list_containers, stats)
    is_admin = user.get("role") == "admin"
    items = []
    for c in containers:
        d = c.model_dump()
        if not is_admin:
            d["env"] = []
        items.append(d)
    return {"containers": items}


@app.get("/api/docker/containers/{container_id}/logs", dependencies=[Depends(require_auth)])
async def container_logs(container_id: str, tail: int = Query(default=150, ge=1, le=2000)) -> dict[str, Any]:
    try:
        logs = await asyncio.to_thread(docker_mod.get_logs, container_id, tail)
        return {"id": container_id, "logs": logs}
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@app.get("/api/services/{service_id}/connections", dependencies=[Depends(require_admin)])
async def service_connections(service_id: str) -> dict[str, Any]:
    return await get_service_connections(service_id, docker_mod)


@app.post("/api/services/{service_id}/api-key/regenerate", dependencies=[Depends(require_admin)])
async def service_regenerate_api_key(service_id: str) -> dict[str, Any]:
    res = await asyncio.to_thread(regenerate_service_api_key, service_id, docker_mod)
    if res.get("ok"):
        event_bus.record(
            "module.action",
            {"module": "connections", "action": "regenerate_api_key", "message": res.get("message", ""), "ok": True},
        )
    return res


@app.post("/api/services/{service_id}/connections/update", dependencies=[Depends(require_admin)])
async def service_update_connection(service_id: str, body: dict[str, Any]) -> dict[str, Any]:
    res = await update_service_connection(
        service_id=service_id,
        conn_id=str(body.get("conn_id", "")),
        host=str(body.get("host", "")),
        port=int(body.get("port", 80)),
        use_ssl=bool(body.get("use_ssl", False)),
        api_key=body.get("api_key"),
        docker_mod=docker_mod,
    )
    if res.get("ok"):
        event_bus.record(
            "module.action",
            {"module": "connections", "action": "update_connection", "message": res.get("message", ""), "ok": True},
        )
    return res


@app.post("/api/services/{service_id}/connections/autowire", dependencies=[Depends(require_admin)])
async def service_autowire_connections(service_id: str, body: dict[str, Any]) -> dict[str, Any]:
    targets = body.get("target_ids") or []
    res = await autowire_targets(service_id, [str(t) for t in targets], docker_mod)
    if res.get("ok"):
        event_bus.record(
            "module.action",
            {"module": "connections", "action": "autowire", "message": res.get("message", ""), "ok": True},
        )
    return res


@app.post("/api/services/{service_id}/connections/delete", dependencies=[Depends(require_admin)])
async def service_delete_connection(service_id: str, body: dict[str, Any]) -> dict[str, Any]:
    res = await delete_service_connection(
        service_id=service_id,
        conn_id=str(body.get("conn_id", "")),
        docker_mod=docker_mod,
    )
    if res.get("ok"):
        event_bus.record(
            "module.action",
            {"module": "connections", "action": "delete_connection", "message": res.get("message", ""), "ok": True},
        )
    return res


@app.get("/api/storage/drives", dependencies=[Depends(require_auth)])
async def storage_drives() -> dict[str, Any]:
    drives = await asyncio.to_thread(storage_mod.get_drives)
    return {"drives": [d.model_dump() for d in drives]}


@app.get("/api/storage/breakdown", dependencies=[Depends(require_auth)])
async def storage_breakdown() -> dict[str, Any]:
    folders = await asyncio.to_thread(storage_mod.get_folder_breakdown, docker_mod)
    return {"folders": [f.model_dump() for f in folders]}


@app.get("/api/storage/files", dependencies=[Depends(require_auth)])
async def storage_files(
    path: str | None = Query(default=None),
    include_sizes: bool = Query(default=False),
) -> dict[str, Any]:
    try:
        return await asyncio.to_thread(storage_mod.list_directory, path, include_sizes)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@app.get("/api/storage/file", dependencies=[Depends(require_auth)])
async def storage_file_preview(path: str = Query(...)) -> dict[str, Any]:
    try:
        return await asyncio.to_thread(storage_mod.preview_file, path)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@app.get("/api/storage/raw", dependencies=[Depends(require_companion_media_auth)])
async def storage_file_raw(path: str = Query(...)) -> FileResponse:
    try:
        resolved = await asyncio.to_thread(storage_mod.resolve_file_path, path)
        return FileResponse(resolved, filename=resolved.name)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@app.get("/api/storage/downloads-cleanup-preview", dependencies=[Depends(require_auth)])
async def storage_downloads_cleanup_preview(path: str | None = Query(default=None)) -> dict[str, Any]:
    try:
        return await asyncio.to_thread(storage_mod.scan_downloads_cleanup, path)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@app.get("/api/storage/duplicates-preview", dependencies=[Depends(require_auth)])
async def storage_duplicates_preview(path: str | None = Query(default=None)) -> dict[str, Any]:
    try:
        return await asyncio.to_thread(storage_mod.scan_duplicate_files, path)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@app.get("/api/downloads", dependencies=[Depends(require_auth)])
async def downloads_list() -> dict[str, Any]:
    items = await downloads_mod.list_downloads()
    return {"downloads": [d.model_dump() for d in items]}


@app.get("/api/downloads/scan", dependencies=[Depends(require_auth)])
async def downloads_queue_scan(path: str | None = Query(default=None)) -> dict[str, Any]:
    try:
        return await downloads_mod.scan_queue_and_downloads(path)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@app.get("/api/settings/paths", dependencies=[Depends(require_auth)])
async def get_path_settings() -> dict[str, Any]:
    return {
        "media_dirs": settings.media_dirs,
        "downloads_dir": settings.downloads_dir,
        "storage_roots": settings.storage_roots,
    }


@app.put("/api/settings/paths", dependencies=[Depends(require_admin)])
async def update_path_settings(body: dict[str, Any]) -> dict[str, Any]:
    raw_media = body.get("media_dirs")
    if isinstance(raw_media, list):
        cleaned_media = [str(x).strip() for x in raw_media if str(x).strip()]
    elif isinstance(raw_media, str):
        cleaned_media = [line.strip() for line in raw_media.replace(",", "\n").splitlines() if line.strip()]
    else:
        cleaned_media = settings.media_dirs

    raw_dl = body.get("downloads_dir")
    cleaned_dl = str(raw_dl).strip() if isinstance(raw_dl, str) and str(raw_dl).strip() else None

    settings.media_dirs = cleaned_media
    settings.downloads_dir = cleaned_dl
    merged_roots = [r for r in settings.storage_roots if r.strip() and r.strip() != "/"]
    for extra in [*cleaned_media, *([cleaned_dl] if cleaned_dl else [])]:
        if extra and extra != "/" and extra not in merged_roots:
            merged_roots.insert(0, extra)
    settings.storage_roots = merged_roots
    agent_db.set_kv("media_dirs", json.dumps(cleaned_media))
    if cleaned_dl:
        agent_db.set_kv("downloads_dir", cleaned_dl)
    else:
        agent_db.delete_kv("downloads_dir")

    return {
        "ok": True,
        "media_dirs": settings.media_dirs,
        "downloads_dir": settings.downloads_dir,
        "storage_roots": settings.storage_roots,
    }


@app.get("/api/diagnostics", dependencies=[Depends(require_auth)])
async def diagnostics_run() -> dict[str, Any]:
    checks = await diagnostics_mod.run_checks()
    return {"checks": [c.model_dump() for c in checks]}


@app.get("/api/security/overview", dependencies=[Depends(require_admin)])
async def security_overview() -> dict[str, Any]:
    return await diagnostics_mod.security_overview()


@app.get("/api/custom-services")
async def custom_services_list(user: dict[str, Any] = Depends(require_auth)) -> dict[str, Any]:
    svcs = custom_mod.list_services()
    if user.get("role") != "admin":
        svcs = [{k: v for k, v in s.items() if k != "api_key"} for s in svcs]
    return {"services": svcs}


@app.get("/api/tools/{service_id}/dashboard", dependencies=[Depends(require_auth)])
async def tool_dashboard(service_id: str) -> dict[str, Any]:
    dash = await custom_mod.tool_dashboard(service_id)
    if not dash:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Tool '{service_id}' not found")
    return dash


@app.get("/api/tools/{service_id}/settings", dependencies=[Depends(require_admin)])
async def tool_settings_get(service_id: str) -> dict[str, Any]:
    res = await custom_mod.tool_settings(service_id)
    if not res:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Tool '{service_id}' not found")
    return res


@app.put("/api/tools/{service_id}/settings/{section_id}", dependencies=[Depends(require_admin)])
async def tool_settings_save(
    service_id: str, section_id: str, body: dict[str, Any]
) -> dict[str, Any]:
    return await custom_mod.save_tool_settings(service_id, section_id, body)


@app.post("/api/tools/{service_id}/settings/{section_id}/items", dependencies=[Depends(require_admin)])
async def tool_settings_item_create(
    service_id: str, section_id: str, body: dict[str, Any]
) -> dict[str, Any]:
    return await custom_mod.mutate_tool_item(service_id, section_id, "create", None, body)


@app.put("/api/tools/{service_id}/settings/{section_id}/items/{item_id}", dependencies=[Depends(require_admin)])
async def tool_settings_item_update(
    service_id: str, section_id: str, item_id: str, body: dict[str, Any]
) -> dict[str, Any]:
    return await custom_mod.mutate_tool_item(service_id, section_id, "update", item_id, body)


@app.delete("/api/tools/{service_id}/settings/{section_id}/items/{item_id}", dependencies=[Depends(require_admin)])
async def tool_settings_item_delete(
    service_id: str, section_id: str, item_id: str
) -> dict[str, Any]:
    return await custom_mod.mutate_tool_item(service_id, section_id, "delete", item_id)


@app.post("/api/tools/{service_id}/settings/{section_id}/items/{item_id}/test", dependencies=[Depends(require_admin)])
async def tool_settings_item_test(
    service_id: str, section_id: str, item_id: str, body: dict[str, Any] | None = None
) -> dict[str, Any]:
    return await custom_mod.mutate_tool_item(service_id, section_id, "test", item_id, body or {})


@app.get("/api/tools/{service_id}/system", dependencies=[Depends(require_auth)])
async def tool_system_get(service_id: str) -> dict[str, Any]:
    res = await custom_mod.tool_system(service_id)
    if not res:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Tool '{service_id}' not found")
    return res


@app.post("/api/tools/{service_id}/system/action", dependencies=[Depends(require_admin)])
async def tool_system_action_post(service_id: str, body: dict[str, Any]) -> dict[str, Any]:
    action = str(body.get("action") or "")
    payload = body.get("payload") if isinstance(body.get("payload"), dict) else {}
    return await custom_mod.tool_system_action(service_id, action, payload)


@app.get("/api/custom-services/deezer/search", dependencies=[Depends(require_auth)])
async def deezer_search(q: str = Query(..., min_length=1)) -> dict[str, Any]:
    results = await custom_mod.search_deezer(q)
    return {"results": results}


# ============================================================================
# Authenticated Companion App Proxy Endpoints (Nocturne, Music, etc.)
# All third-party API keys stay strictly server-side.
# ============================================================================


@app.get("/api/companion/services", dependencies=[Depends(require_auth)])
async def companion_services(cfg: Settings = Depends(get_settings)) -> dict[str, Any]:
    return {"services": list_companion_services(cfg)}


@app.get("/api/companion/storage/media", dependencies=[Depends(require_auth)])
async def companion_media_storage(cfg: Settings = Depends(get_settings)) -> dict[str, Any]:
    return await asyncio.to_thread(get_companion_media_storage, storage_mod, cfg)


@app.post("/api/companion/stream-token", dependencies=[Depends(require_auth)])
async def companion_stream_token(
    user: dict[str, Any] = Depends(require_auth),
    cfg: Settings = Depends(get_settings),
) -> dict[str, Any]:
    token, expires_at = create_companion_stream_token(user, cfg)
    return {"stream_token": token, "expires_at": expires_at}


@app.post("/api/companion/proxy/{service_id}", dependencies=[Depends(require_auth)])
async def companion_proxy(
    service_id: str,
    body: dict[str, Any],
    cfg: Settings = Depends(get_settings),
) -> dict[str, Any]:
    try:
        return await proxy_companion_request(
            service_id,
            method=str(body.get("method") or "GET"),
            path=str(body.get("path") or "/"),
            params=body.get("params") if isinstance(body.get("params"), dict) else None,
            body=body.get("body"),
            settings=cfg,
            content_type=str(body.get("content_type")) if body.get("content_type") else None,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc


@app.api_route(
    "/api/companion/proxy/{service_id}/{proxy_path:path}",
    methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    dependencies=[Depends(require_companion_media_auth)],
)
async def companion_proxy_stream(
    service_id: str,
    proxy_path: str,
    request: Request,
    cfg: Settings = Depends(get_settings),
):
    raw_body = await request.body() if request.method in {"POST", "PUT", "PATCH", "DELETE"} else None
    params = {
        k: v
        for k, v in request.query_params.items()
        if k not in {"token", "stream_token"}
    }
    incoming_headers = {k.lower(): v for k, v in request.headers.items()}
    try:
        return await stream_companion_request(
            service_id,
            method=request.method,
            path="/" + proxy_path,
            params=params or None,
            raw_body=raw_body,
            incoming_headers=incoming_headers,
            settings=cfg,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc


_USER_ALLOWED_ACTIONS = {
    ("storage", "list"),
    ("diagnostics", "run"),
    ("custom", "deemix_queue"),
}


@app.post("/api/modules/{module}/actions/{action}", response_model=ActionResult)
async def dispatch_action(
    module: str,
    action: str,
    body: ActionRequest,
    user: dict[str, Any] = Depends(require_auth),
) -> ActionResult:
    if user.get("role") != "admin" and (module, action) not in _USER_ALLOWED_ACTIONS:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin role required for this action.",
        )
    mod = MODULES.get(module)
    if not mod:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Unknown module: {module}")
    result = await mod.perform_action(action, body.payload)
    if module == "docker":
        docker_mod.invalidate_cache()
        diagnostics_mod.invalidate_cache()
        _api_cache.invalidate("capabilities")
    elif module == "diagnostics":
        diagnostics_mod.invalidate_cache()
    elif module == "storage":
        storage_mod.invalidate_cache()
    await event_bus.broadcast("module.action", result.model_dump())
    return result


@app.websocket("/api/events")
async def websocket_events(ws: WebSocket) -> None:
    client_ip = ws.client.host if ws.client else "unknown"
    auth_header = ws.headers.get("authorization") or ""
    bearer_token = auth_header[7:].strip() if auth_header.lower().startswith("bearer ") else None
    header_candidates = [
        ws.cookies.get("pos_session"),
        ws.headers.get("x-session-token"),
        ws.headers.get("x-api-key"),
        bearer_token,
    ]
    authed = any(header_candidates) and authenticate_websocket(client_ip, header_candidates, settings)
    if not authed:
        # Support first-frame authentication so browser WebSockets never put tokens in query strings
        await ws.accept()
        try:
            raw_first = await asyncio.wait_for(ws.receive_text(), timeout=5.0)
            frame = json.loads(raw_first)
            frame_token = (
                str(frame.get("token") or "").strip()
                if isinstance(frame, dict) and frame.get("type") == "auth"
                else None
            )
        except Exception:
            frame_token = None
        if not frame_token or not authenticate_websocket(client_ip, [frame_token], settings):
            await ws.close(code=status.WS_1008_POLICY_VIOLATION)
            return
        await event_bus.register(ws)
    else:
        await event_bus.connect(ws)
    try:
        await ws.send_json({"type": "connected", "data": {"server_name": settings.server_name}})
        while True:
            msg = await ws.receive_text()
            if msg == "ping":
                await ws.send_json({"type": "pong"})
    except WebSocketDisconnect:
        await event_bus.disconnect(ws)
    except Exception:
        await event_bus.disconnect(ws)


_WEB_DIR = Path("/srv/agent/web")
if _WEB_DIR.exists() and (_WEB_DIR / "index.html").exists():
    app.mount("/", StaticFiles(directory=str(_WEB_DIR), html=True), name="web")
