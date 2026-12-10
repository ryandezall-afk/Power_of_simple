from __future__ import annotations

import asyncio
import os
from contextlib import asynccontextmanager
from typing import Any

import psutil
from pathlib import Path
from fastapi import Depends, FastAPI, HTTPException, Query, Request, WebSocket, WebSocketDisconnect, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from app.auth import get_session_user_from_request, require_admin, require_auth, set_auth_manager, verify_token
from app.auth_users import AuthManager
from app.config import Settings, get_settings
from app.db import AgentDB
from app.events import EventBus
from app.metrics_history import MetricsHistory, WindowType
from app.models import ActionRequest, ActionResult, CapabilitiesResponse
from app.modules.base import AgentModule
from app.modules.connections_mod import (
    autowire_targets,
    get_service_connections,
    regenerate_service_api_key,
    update_service_connection,
)
from app.modules.custom_mod import CustomServicesModule
from app.modules.diagnostics_mod import DiagnosticsModule
from app.modules.docker_mod import DockerModule
from app.modules.downloads_mod import DownloadsModule
from app.modules.storage_mod import StorageModule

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

MODULES: dict[str, AgentModule] = {
    docker_mod.id: docker_mod,
    storage_mod.id: storage_mod,
    downloads_mod.id: downloads_mod,
    diagnostics_mod.id: diagnostics_mod,
    custom_mod.id: custom_mod,
}


def _system_metrics() -> dict[str, Any]:
    cpu_pct = round(psutil.cpu_percent(interval=0.25), 1)
    cores = psutil.cpu_count(logical=True) or 1
    try:
        l1, l5, l15 = os.getloadavg()
        load_avg = [round(l1, 2), round(l5, 2), round(l15, 2)]
    except (AttributeError, OSError):
        load_avg = []
    vm = psutil.virtual_memory()
    return {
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


@asynccontextmanager
async def lifespan(_: FastAPI):
    persisted_ap = agent_db.get_kv("auto_pair")
    if persisted_ap is not None:
        settings.auto_pair = persisted_ap.lower() == "true"
    print(f"[Power of Simple Agent] Server '{settings.server_name}' starting on {settings.host}:{settings.port}")
    print(f"[Power of Simple Agent] API Key: {settings.api_key}")
    event_bus.record("agent.started", {"message": f"Agent '{settings.server_name}' started", "ok": True})
    task = asyncio.create_task(_telemetry_loop())
    sampler_task = asyncio.create_task(_history_sampler_loop())
    try:
        yield
    finally:
        task.cancel()
        sampler_task.cancel()
        for t in (task, sampler_task):
            try:
                await t
            except asyncio.CancelledError:
                pass


app = FastAPI(
    title="Power of Simple — Server Agent",
    version="0.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
async def health(cfg: Settings = Depends(get_settings)) -> dict[str, Any]:
    return {
        "ok": True,
        "server_name": cfg.server_name,
        "version": "0.1.0",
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


@app.get("/api/auth/status")
async def auth_status(request: Request) -> dict[str, Any]:
    user = get_session_user_from_request(request)
    return {
        "initialized": auth_manager.is_initialized(),
        "authenticated": user is not None,
        "user": user,
    }


@app.post("/api/auth/setup")
async def auth_setup(body: dict[str, Any], response: Response) -> dict[str, Any]:
    try:
        res = auth_manager.setup_admin(str(body.get("username", "")), str(body.get("password", "")))
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    response.set_cookie(
        key="pos_session",
        value=res["token"],
        httponly=True,
        samesite="lax",
        max_age=7 * 86400,
        path="/",
    )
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
    response.set_cookie(
        key="pos_session",
        value=res["token"],
        httponly=True,
        samesite="lax",
        max_age=7 * 86400,
        path="/",
    )
    event_bus.record("auth.login", {"message": f"User '{res['user']['username']}' signed in", "ok": True})
    return {"ok": True, "user": res["user"], "token": res["token"]}


@app.post("/api/auth/logout")
async def auth_logout(request: Request, response: Response) -> dict[str, Any]:
    raw = request.cookies.get("pos_session") or request.headers.get("X-Session-Token")
    auth_manager.logout(raw)
    response.delete_cookie("pos_session", path="/")
    return {"ok": True}


@app.post("/api/auth/qr-token")
async def auth_qr_token(user: dict[str, Any] = Depends(require_auth)) -> dict[str, Any]:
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
    response.set_cookie(
        key="pos_session",
        value=res["token"],
        httponly=True,
        samesite="lax",
        max_age=7 * 86400,
        path="/",
    )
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
    items = [await mod.capability() for mod in MODULES.values()]
    return CapabilitiesResponse(server_name=cfg.server_name, modules=items)


@app.get("/api/overview", dependencies=[Depends(require_auth)])
async def overview(cfg: Settings = Depends(get_settings)) -> dict[str, Any]:
    sys_metrics, containers, drives, checks = await asyncio.gather(
        asyncio.to_thread(_system_metrics),
        asyncio.to_thread(docker_mod.list_containers, False),
        asyncio.to_thread(storage_mod.get_drives),
        diagnostics_mod.run_checks(),
    )
    running = sum(1 for c in containers if c.state == "running")
    total_containers = len(containers)
    max_disk_pct = max((d.percent for d in drives), default=0.0)
    checks_ok = sum(1 for c in checks if c.ok)
    checks_total = len(checks)
    healthy = (
        (total_containers == 0 or running == total_containers)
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


@app.get("/api/storage/drives", dependencies=[Depends(require_auth)])
async def storage_drives() -> dict[str, Any]:
    drives = await asyncio.to_thread(storage_mod.get_drives)
    return {"drives": [d.model_dump() for d in drives]}


@app.get("/api/storage/breakdown", dependencies=[Depends(require_auth)])
async def storage_breakdown() -> dict[str, Any]:
    folders = await asyncio.to_thread(storage_mod.get_folder_breakdown, docker_mod)
    return {"folders": [f.model_dump() for f in folders]}


@app.get("/api/storage/files", dependencies=[Depends(require_auth)])
async def storage_files(path: str | None = Query(default=None)) -> dict[str, Any]:
    try:
        return await asyncio.to_thread(storage_mod.list_directory, path)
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


@app.get("/api/storage/raw", dependencies=[Depends(require_auth)])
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
    return await asyncio.to_thread(storage_mod.scan_downloads_cleanup, path)


@app.get("/api/storage/duplicates-preview", dependencies=[Depends(require_auth)])
async def storage_duplicates_preview(path: str | None = Query(default=None)) -> dict[str, Any]:
    return await asyncio.to_thread(storage_mod.scan_duplicate_files, path)


@app.get("/api/downloads", dependencies=[Depends(require_auth)])
async def downloads_list() -> dict[str, Any]:
    items = await downloads_mod.list_downloads()
    return {"downloads": [d.model_dump() for d in items]}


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
    await event_bus.broadcast("module.action", result.model_dump())
    return result


@app.websocket("/api/events")
async def websocket_events(ws: WebSocket, token: str | None = Query(default=None)) -> None:
    session_cookie = ws.cookies.get("pos_session")
    if not (verify_token(session_cookie, settings) or verify_token(token, settings)):
        await ws.close(code=status.WS_1008_POLICY_VIOLATION)
        return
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
