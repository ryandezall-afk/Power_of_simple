from __future__ import annotations

import asyncio
import csv
import io
import json
from typing import Any

from fastapi import APIRouter, Body, Depends, File, Form, Query, UploadFile
from fastapi.responses import JSONResponse, Response

from app.core.auth import require_admin, require_auth
from app.core.events import EventBus
from app.modules.technitium_mod import TechnitiumService


def create_technitium_router(
    service: TechnitiumService,
    event_bus: EventBus | None = None,
) -> APIRouter:
    router = APIRouter(prefix="/api/technitium", tags=["technitium"])

    def _record(action: str, message: str, ok: bool = True) -> None:
        if event_bus is not None:
            event_bus.record(
                "technitium.action",
                {"module": "technitium", "action": action, "message": message, "ok": ok},
            )

    # ========================================================================
    # 0. Config & Combined Status (never touches global app settings)
    # ========================================================================
    @router.get("/config", dependencies=[Depends(require_auth)])
    async def get_config() -> dict[str, Any]:
        return {"ok": True, **service.public_config()}

    @router.put("/config", dependencies=[Depends(require_admin)])
    async def update_config(body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
        updated = service.update_config(
            url=body.get("url") if "url" in body else None,
            api_token=body.get("api_token") if "api_token" in body else None,
            clear_token=bool(body.get("clear_token", False)),
            default_node=body.get("default_node") if "default_node" in body else None,
        )
        _record("config_updated", f"Updated Technitium DNS connection ({updated['url']})", ok=True)
        return {"ok": True, **updated}

    @router.get("/status", dependencies=[Depends(require_auth)])
    async def get_status(node: str | None = Query(default=None)) -> dict[str, Any]:
        container, preflight, tailscale = await asyncio.gather(
            asyncio.to_thread(service.get_container_status),
            asyncio.to_thread(service.check_port_53_preflight),
            asyncio.to_thread(service.detect_tailscale_info),
        )
        cfg = service.public_config()
        api_state: dict[str, Any]
        if cfg["token_configured"]:
            probe = await service.api_call("/api/dashboard/stats/get", params={"type": "LastHour"}, node=node, timeout=6.0)
            api_state = {
                "ok": probe["ok"],
                "status": probe["status"],
                "online": probe["online"],
                "error": probe.get("error"),
                "server": probe.get("server"),
            }
        else:
            api_state = {
                "ok": False,
                "status": "unconfigured",
                "online": False,
                "error": "TECHNITIUM_API_TOKEN is not configured.",
            }
        return {
            "ok": True,
            "config": cfg,
            "container": container,
            "preflight": preflight,
            "tailscale": tailscale,
            "api": api_state,
        }

    # ========================================================================
    # a. Lifecycle & Pre-flight
    # ========================================================================
    @router.get("/preflight", dependencies=[Depends(require_auth)])
    async def preflight_check() -> dict[str, Any]:
        return await asyncio.to_thread(service.check_port_53_preflight)

    @router.post("/lifecycle/{action}", dependencies=[Depends(require_admin)])
    async def docker_lifecycle(
        action: str,
        body: dict[str, Any] | None = Body(default=None),
    ) -> dict[str, Any]:
        res = await service.docker_lifecycle(action, body or {})
        _record(f"docker_{action}", res.get("message") or res.get("error") or f"Technitium {action}", ok=bool(res.get("ok")))
        return res

    # ========================================================================
    # b. Dashboard (/api/dashboard/...)
    # ========================================================================
    @router.get("/dashboard/stats", dependencies=[Depends(require_auth)])
    async def dashboard_stats(
        type: str = Query(default="LastHour"),
        utc: bool = Query(default=True),
        start: str | None = Query(default=None),
        end: str | None = Query(default=None),
        node: str | None = Query(default=None),
    ) -> dict[str, Any]:
        params: dict[str, Any] = {"type": type, "utc": utc}
        if start:
            params["start"] = start
        if end:
            params["end"] = end
        return await service.api_call("/api/dashboard/stats/get", params=params, node=node)

    @router.get("/dashboard/top", dependencies=[Depends(require_auth)])
    async def dashboard_top(
        type: str = Query(default="LastHour"),
        statsType: str = Query(default="TopDomains"),
        limit: int = Query(default=15, ge=1, le=1000),
        node: str | None = Query(default=None),
    ) -> dict[str, Any]:
        return await service.api_call(
            "/api/dashboard/stats/getTop",
            params={"type": type, "statsType": statsType, "limit": limit},
            node=node,
        )

    @router.get("/dashboard/metrics", dependencies=[Depends(require_auth)])
    async def dashboard_metrics(
        type: str = Query(default="LastHour"),
        node: str | None = Query(default=None),
    ) -> dict[str, Any]:
        stats_res = await service.api_call("/api/dashboard/stats/get", params={"type": type, "utc": True}, node=node)
        if not stats_res["ok"]:
            return stats_res
        raw = stats_res.get("response") or {}
        summary = raw.get("stats") or {}
        effective_type = type
        used_fallback = False

        # Technitium's LastDay/LastWeek rollups exclude the current in-progress hour until
        # an hourly boundary is flushed to disk. If a wider window reports 0 queries, fall
        # back to LastHour so live traffic is immediately visible on the overview dashboard.
        if type != "LastHour" and int(summary.get("totalQueries") or 0) == 0:
            fallback_res = await service.api_call(
                "/api/dashboard/stats/get",
                params={"type": "LastHour", "utc": True},
                node=node,
            )
            if fallback_res.get("ok"):
                fb_raw = fallback_res.get("response") or {}
                fb_summary = fb_raw.get("stats") or {}
                if int(fb_summary.get("totalQueries") or 0) > 0:
                    raw = fb_raw
                    summary = fb_summary
                    effective_type = "LastHour"
                    used_fallback = True

        return {
            "ok": True,
            "status": "ok",
            "configured": True,
            "online": True,
            "error": None,
            "response": {
                "type": effective_type,
                "requested_type": type,
                "fallback": used_fallback,
                "stats": summary,
                "query_types": raw.get("queryTypeChartData"),
                "protocols": raw.get("protocolTypeChartData"),
                "top_clients": raw.get("topClients", []),
                "top_domains": raw.get("topDomains", []),
                "top_blocked_domains": raw.get("topBlockedDomains", []),
                "main_chart": raw.get("mainChartData"),
            },
        }

    # ========================================================================
    # c. Blocking, Allowed & Blocked Zones
    # ========================================================================
    @router.post("/blocking/toggle", dependencies=[Depends(require_admin)])
    async def blocking_toggle(
        body: dict[str, Any] = Body(...),
        node: str | None = Query(default=None),
    ) -> dict[str, Any]:
        enable = bool(body.get("enable", True))
        res = await service.api_call(
            "/api/settings/set",
            method="POST",
            params={"enableBlocking": enable},
            node=node,
        )
        if res["ok"]:
            _record("blocking_toggle", f"DNS blocking {'enabled' if enable else 'disabled'}")
        return res

    @router.post("/blocking/pause", dependencies=[Depends(require_admin)])
    async def blocking_pause(
        body: dict[str, Any] = Body(...),
        node: str | None = Query(default=None),
    ) -> dict[str, Any]:
        minutes = int(body.get("minutes", 15))
        res = await service.api_call(
            "/api/settings/temporaryDisableBlocking",
            method="POST",
            params={"minutes": max(1, minutes)},
            node=node,
        )
        if res["ok"]:
            _record("blocking_pause", f"Paused DNS blocking for {minutes}m")
        return res

    @router.post("/blocking/force-update", dependencies=[Depends(require_admin)])
    async def blocking_force_update(node: str | None = Query(default=None)) -> dict[str, Any]:
        res = await service.api_call("/api/settings/forceUpdateBlockLists", method="POST", node=node, timeout=30.0)
        if res["ok"]:
            _record("blocking_force_update", "Triggered Technitium blocklist force update")
        return res

    @router.post("/blocking/lists", dependencies=[Depends(require_admin)])
    async def blocking_lists_update(
        body: dict[str, Any] = Body(...),
        node: str | None = Query(default=None),
    ) -> dict[str, Any]:
        params: dict[str, Any] = {}
        if "blockListUrls" in body:
            urls = body["blockListUrls"]
            if isinstance(urls, list):
                params["blockListUrls"] = ",".join(str(u).strip() for u in urls if str(u).strip())
            else:
                params["blockListUrls"] = str(urls)
        for key in (
            "blockListUpdateIntervalHours",
            "enableBlocking",
            "allowTxtBlockingReport",
            "blockingType",
            "blockingAnswerTtl",
            "customBlockingAddresses",
        ):
            if key in body and body[key] is not None:
                params[key] = body[key]
        res = await service.api_call("/api/settings/set", method="POST", data=params, node=node)
        if res["ok"]:
            _record("blocking_lists_update", "Updated Technitium blocklist settings")
        return res

    # Allowed zones
    @router.get("/allowed", dependencies=[Depends(require_auth)])
    async def allowed_list(
        domain: str = Query(default=""),
        direction: str = Query(default="down"),
        node: str | None = Query(default=None),
    ) -> dict[str, Any]:
        params: dict[str, Any] = {"direction": direction}
        if domain:
            params["domain"] = domain
        return await service.api_call("/api/allowed/list", params=params, node=node)

    @router.post("/allowed/add", dependencies=[Depends(require_admin)])
    async def allowed_add(body: dict[str, Any] = Body(...), node: str | None = Query(default=None)) -> dict[str, Any]:
        domain = str(body.get("domain") or "").strip()
        res = await service.api_call("/api/allowed/add", method="POST", params={"domain": domain}, node=node)
        if res["ok"]:
            _record("allowed_add", f"Allowed domain {domain}")
        return res

    @router.post("/allowed/delete", dependencies=[Depends(require_admin)])
    async def allowed_delete(body: dict[str, Any] = Body(...), node: str | None = Query(default=None)) -> dict[str, Any]:
        domain = str(body.get("domain") or "").strip()
        res = await service.api_call("/api/allowed/delete", method="POST", params={"domain": domain}, node=node)
        if res["ok"]:
            _record("allowed_delete", f"Removed {domain} from allowed list")
        return res

    @router.post("/allowed/flush", dependencies=[Depends(require_admin)])
    async def allowed_flush(node: str | None = Query(default=None)) -> dict[str, Any]:
        res = await service.api_call("/api/allowed/flush", method="POST", node=node)
        if res["ok"]:
            _record("allowed_flush", "Flushed Technitium allowed zone")
        return res

    @router.post("/allowed/import", dependencies=[Depends(require_admin)])
    async def allowed_import(body: dict[str, Any] = Body(...), node: str | None = Query(default=None)) -> dict[str, Any]:
        raw = body.get("allowedZones") or body.get("domains") or ""
        if isinstance(raw, list):
            raw = ",".join(str(x).strip() for x in raw if str(x).strip())
        return await service.api_call("/api/allowed/import", method="POST", data={"allowedZones": str(raw)}, node=node)

    @router.get("/allowed/export", dependencies=[Depends(require_auth)])
    async def allowed_export(node: str | None = Query(default=None)):
        content, ctype, cd, err = await service.api_binary("/api/allowed/export", node=node)
        if err is not None:
            return JSONResponse(content=err, status_code=200)
        headers = {"Content-Disposition": cd or 'attachment; filename="allowed-zones.txt"'}
        return Response(content=content or b"", media_type=ctype or "text/plain", headers=headers)

    # Blocked zones
    @router.get("/blocked", dependencies=[Depends(require_auth)])
    async def blocked_list(
        domain: str = Query(default=""),
        direction: str = Query(default="down"),
        node: str | None = Query(default=None),
    ) -> dict[str, Any]:
        params: dict[str, Any] = {"direction": direction}
        if domain:
            params["domain"] = domain
        return await service.api_call("/api/blocked/list", params=params, node=node)

    @router.post("/blocked/add", dependencies=[Depends(require_admin)])
    async def blocked_add(body: dict[str, Any] = Body(...), node: str | None = Query(default=None)) -> dict[str, Any]:
        domain = str(body.get("domain") or "").strip()
        res = await service.api_call("/api/blocked/add", method="POST", params={"domain": domain}, node=node)
        if res["ok"]:
            _record("blocked_add", f"Blocked domain {domain}")
        return res

    @router.post("/blocked/delete", dependencies=[Depends(require_admin)])
    async def blocked_delete(body: dict[str, Any] = Body(...), node: str | None = Query(default=None)) -> dict[str, Any]:
        domain = str(body.get("domain") or "").strip()
        res = await service.api_call("/api/blocked/delete", method="POST", params={"domain": domain}, node=node)
        if res["ok"]:
            _record("blocked_delete", f"Removed {domain} from blocked list")
        return res

    @router.post("/blocked/flush", dependencies=[Depends(require_admin)])
    async def blocked_flush(node: str | None = Query(default=None)) -> dict[str, Any]:
        res = await service.api_call("/api/blocked/flush", method="POST", node=node)
        if res["ok"]:
            _record("blocked_flush", "Flushed Technitium blocked zone")
        return res

    @router.post("/blocked/import", dependencies=[Depends(require_admin)])
    async def blocked_import(body: dict[str, Any] = Body(...), node: str | None = Query(default=None)) -> dict[str, Any]:
        raw = body.get("blockedZones") or body.get("domains") or ""
        if isinstance(raw, list):
            raw = ",".join(str(x).strip() for x in raw if str(x).strip())
        return await service.api_call("/api/blocked/import", method="POST", data={"blockedZones": str(raw)}, node=node)

    @router.get("/blocked/export", dependencies=[Depends(require_auth)])
    async def blocked_export(node: str | None = Query(default=None)):
        content, ctype, cd, err = await service.api_binary("/api/blocked/export", node=node)
        if err is not None:
            return JSONResponse(content=err, status_code=200)
        headers = {"Content-Disposition": cd or 'attachment; filename="blocked-zones.txt"'}
        return Response(content=content or b"", media_type=ctype or "text/plain", headers=headers)

    # ========================================================================
    # d. Zones & Records (/api/zones/...)
    # ========================================================================
    @router.get("/zones", dependencies=[Depends(require_auth)])
    async def zones_list(
        pageNumber: int = Query(default=1, ge=1),
        zonesPerPage: int = Query(default=100, ge=1, le=500),
        node: str | None = Query(default=None),
    ) -> dict[str, Any]:
        return await service.api_call(
            "/api/zones/list",
            params={"pageNumber": pageNumber, "zonesPerPage": zonesPerPage},
            node=node,
        )

    @router.post("/zones", dependencies=[Depends(require_admin)])
    async def zones_create(body: dict[str, Any] = Body(...), node: str | None = Query(default=None)) -> dict[str, Any]:
        res = await service.api_call("/api/zones/create", method="POST", data=body, node=node)
        if res["ok"]:
            _record("zone_create", f"Created DNS zone '{body.get('zone', '')}'")
        return res

    @router.delete("/zones/{zone}", dependencies=[Depends(require_admin)])
    async def zones_delete(zone: str, node: str | None = Query(default=None)) -> dict[str, Any]:
        res = await service.api_call("/api/zones/delete", method="POST", params={"zone": zone}, node=node)
        if res["ok"]:
            _record("zone_delete", f"Deleted DNS zone '{zone}'")
        return res

    @router.post("/zones/{zone}/enable", dependencies=[Depends(require_admin)])
    async def zones_enable(zone: str, node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call("/api/zones/enable", method="POST", params={"zone": zone}, node=node)

    @router.post("/zones/{zone}/disable", dependencies=[Depends(require_admin)])
    async def zones_disable(zone: str, node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call("/api/zones/disable", method="POST", params={"zone": zone}, node=node)

    @router.get("/zones/{zone}/options", dependencies=[Depends(require_auth)])
    async def zones_options_get(zone: str, node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call("/api/zones/options/get", params={"zone": zone}, node=node)

    @router.post("/zones/{zone}/options", dependencies=[Depends(require_admin)])
    async def zones_options_set(
        zone: str,
        body: dict[str, Any] = Body(...),
        node: str | None = Query(default=None),
    ) -> dict[str, Any]:
        payload = {"zone": zone, **body}
        return await service.api_call("/api/zones/options/set", method="POST", data=payload, node=node)

    @router.get("/zones/{zone}/records", dependencies=[Depends(require_auth)])
    async def zones_records_get(
        zone: str,
        domain: str | None = Query(default=None),
        listZone: bool = Query(default=True),
        node: str | None = Query(default=None),
    ) -> dict[str, Any]:
        return await service.api_call(
            "/api/zones/records/get",
            params={"zone": zone, "domain": domain or zone, "listZone": listZone},
            node=node,
        )

    @router.post("/zones/{zone}/records", dependencies=[Depends(require_admin)])
    async def zones_records_add(
        zone: str,
        body: dict[str, Any] = Body(...),
        node: str | None = Query(default=None),
    ) -> dict[str, Any]:
        payload = {"zone": zone, **body}
        res = await service.api_call("/api/zones/records/add", method="POST", data=payload, node=node)
        if res["ok"]:
            _record("record_add", f"Added {body.get('type', '')} record for {body.get('domain', zone)}")
        return res

    @router.put("/zones/{zone}/records", dependencies=[Depends(require_admin)])
    async def zones_records_update(
        zone: str,
        body: dict[str, Any] = Body(...),
        node: str | None = Query(default=None),
    ) -> dict[str, Any]:
        payload = {"zone": zone, **body}
        res = await service.api_call("/api/zones/records/update", method="POST", data=payload, node=node)
        if res["ok"]:
            _record("record_update", f"Updated {body.get('type', '')} record for {body.get('domain', zone)}")
        return res

    @router.delete("/zones/{zone}/records", dependencies=[Depends(require_admin)])
    async def zones_records_delete(
        zone: str,
        body: dict[str, Any] = Body(...),
        node: str | None = Query(default=None),
    ) -> dict[str, Any]:
        payload = {"zone": zone, **body}
        res = await service.api_call("/api/zones/records/delete", method="POST", data=payload, node=node)
        if res["ok"]:
            _record("record_delete", f"Deleted {body.get('type', '')} record for {body.get('domain', zone)}")
        return res

    @router.get("/zones/{zone}/dnssec/properties", dependencies=[Depends(require_auth)])
    async def zones_dnssec_properties(zone: str, node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call("/api/zones/dnssec/properties/get", params={"zone": zone}, node=node)

    @router.post("/zones/{zone}/dnssec/sign", dependencies=[Depends(require_admin)])
    async def zones_dnssec_sign(
        zone: str,
        body: dict[str, Any] = Body(default_factory=dict),
        node: str | None = Query(default=None),
    ) -> dict[str, Any]:
        payload = {
            "zone": zone,
            "algorithm": body.get("algorithm", "ECDSA"),
            "curve": body.get("curve", "P256"),
            "nxProof": body.get("nxProof", "NSEC3"),
            **body,
        }
        res = await service.api_call("/api/zones/dnssec/sign", method="POST", data=payload, node=node)
        if res["ok"]:
            _record("dnssec_sign", f"Signed zone '{zone}' with DNSSEC")
        return res

    @router.post("/zones/{zone}/dnssec/unsign", dependencies=[Depends(require_admin)])
    async def zones_dnssec_unsign(zone: str, node: str | None = Query(default=None)) -> dict[str, Any]:
        res = await service.api_call("/api/zones/dnssec/unsign", method="POST", params={"zone": zone}, node=node)
        if res["ok"]:
            _record("dnssec_unsign", f"Unsigned DNSSEC for zone '{zone}'")
        return res

    @router.post("/zones/{zone}/import", dependencies=[Depends(require_admin)])
    async def zones_import(
        zone: str,
        body: dict[str, Any] = Body(...),
        node: str | None = Query(default=None),
    ) -> dict[str, Any]:
        payload = {"zone": zone, "overwrite": bool(body.get("overwrite", False))}
        zone_file = str(body.get("zoneFile") or body.get("content") or "")
        return await service.api_call(
            "/api/zones/import",
            method="POST",
            params=payload,
            files={"zoneFile": (f"{zone}.zone", zone_file.encode("utf-8"), "text/plain")},
            node=node,
        )

    @router.get("/zones/{zone}/export", dependencies=[Depends(require_auth)])
    async def zones_export(zone: str, node: str | None = Query(default=None)):
        content, ctype, cd, err = await service.api_binary("/api/zones/export", params={"zone": zone}, node=node)
        if err is not None:
            return JSONResponse(content=err, status_code=200)
        headers = {"Content-Disposition": cd or f'attachment; filename="{zone}.zone"'}
        return Response(content=content or b"", media_type=ctype or "text/plain", headers=headers)

    # ========================================================================
    # e. Cache (/api/cache/...)
    # ========================================================================
    @router.get("/cache", dependencies=[Depends(require_auth)])
    async def cache_list(
        domain: str = Query(default=""),
        direction: str = Query(default="down"),
        node: str | None = Query(default=None),
    ) -> dict[str, Any]:
        params: dict[str, Any] = {"direction": direction}
        if domain:
            params["domain"] = domain
        return await service.api_call("/api/cache/list", params=params, node=node)

    @router.post("/cache/delete", dependencies=[Depends(require_admin)])
    @router.delete("/cache/entry", dependencies=[Depends(require_admin)])
    async def cache_delete(
        domain: str | None = Query(default=None),
        body: dict[str, Any] | None = Body(default=None),
        node: str | None = Query(default=None),
    ) -> dict[str, Any]:
        target = (domain or (body or {}).get("domain") or "").strip()
        res = await service.api_call("/api/cache/delete", method="POST", params={"domain": target}, node=node)
        if res["ok"]:
            _record("cache_delete", f"Deleted cache entry for {target}")
        return res

    @router.post("/cache/flush", dependencies=[Depends(require_admin)])
    async def cache_flush(node: str | None = Query(default=None)) -> dict[str, Any]:
        res = await service.api_call("/api/cache/flush", method="POST", node=node)
        if res["ok"]:
            _record("cache_flush", "Flushed Technitium DNS cache")
        return res

    # ========================================================================
    # f. Logs & Query Inspector (/api/logs/...)
    # ========================================================================
    @router.get("/logs/files", dependencies=[Depends(require_auth)])
    async def logs_list(node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call("/api/logs/list", node=node)

    @router.delete("/logs/files/{file_name}", dependencies=[Depends(require_admin)])
    async def logs_delete(file_name: str, node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call("/api/logs/delete", method="POST", params={"log": file_name}, node=node)

    @router.post("/logs/delete-all", dependencies=[Depends(require_admin)])
    async def logs_delete_all(node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call("/api/logs/deleteAll", method="POST", node=node)

    @router.get("/logs/download/{file_name}", dependencies=[Depends(require_auth)])
    async def logs_download(
        file_name: str,
        limit: int | None = Query(default=None),
        node: str | None = Query(default=None),
    ):
        params: dict[str, Any] = {"fileName": file_name}
        if limit is not None:
            params["limit"] = limit
        content, ctype, cd, err = await service.api_binary("/api/logs/download", params=params, node=node)
        if err is not None:
            return JSONResponse(content=err, status_code=200)
        headers = {"Content-Disposition": cd or f'attachment; filename="{file_name}.log"'}
        return Response(content=content or b"", media_type=ctype or "text/plain", headers=headers)

    @router.get("/logs/query", dependencies=[Depends(require_auth)])
    async def logs_query(
        name: str | None = Query(default=None),
        classPath: str | None = Query(default=None),
        pageNumber: int = Query(default=1, ge=1),
        entriesPerPage: int = Query(default=50, ge=1, le=500),
        descendingOrder: bool = Query(default=True),
        start: str | None = Query(default=None),
        end: str | None = Query(default=None),
        clientIpAddress: str | None = Query(default=None),
        protocol: str | None = Query(default=None),
        responseType: str | None = Query(default=None),
        rcode: str | None = Query(default=None),
        qname: str | None = Query(default=None),
        qtype: str | None = Query(default=None),
        qclass: str | None = Query(default=None),
        node: str | None = Query(default=None),
    ) -> dict[str, Any]:
        eff_name = name
        eff_class = classPath
        if not eff_name or not eff_class:
            # Auto-discover the first installed query logger app when not explicitly passed
            loggers_res = await service.api_call("/api/apps/listLoggers", node=node)
            if not loggers_res["ok"]:
                return loggers_res
            loggers = (loggers_res.get("response") or {}).get("loggers") or []
            if loggers:
                first = loggers[0]
                eff_name = eff_name or first.get("name")
                eff_class = eff_class or first.get("classPath")
            else:
                return {
                    "ok": True,
                    "status": "no-logger",
                    "configured": True,
                    "online": True,
                    "error": "No Query Logs DNS App is installed (install 'Query Logs (Sqlite)' from DNS Apps).",
                    "response": {"pageNumber": 1, "totalPages": 0, "totalEntries": 0, "entries": []},
                }
        params: dict[str, Any] = {
            "name": eff_name,
            "classPath": eff_class,
            "pageNumber": pageNumber,
            "entriesPerPage": entriesPerPage,
            "descendingOrder": descendingOrder,
            "start": start,
            "end": end,
            "clientIpAddress": clientIpAddress,
            "protocol": protocol,
            "responseType": responseType,
            "rcode": rcode,
            "qname": qname,
            "qtype": qtype,
            "qclass": qclass,
        }
        return await service.api_call("/api/logs/query", params=params, node=node)

    @router.get("/logs/export", dependencies=[Depends(require_auth)])
    async def logs_export(
        format: str = Query(default="csv"),
        name: str | None = Query(default=None),
        classPath: str | None = Query(default=None),
        entriesPerPage: int = Query(default=500, ge=1, le=5000),
        qname: str | None = Query(default=None),
        clientIpAddress: str | None = Query(default=None),
        responseType: str | None = Query(default=None),
        node: str | None = Query(default=None),
    ):
        res = await logs_query(
            name=name,
            classPath=classPath,
            pageNumber=1,
            entriesPerPage=entriesPerPage,
            descendingOrder=True,
            qname=qname,
            clientIpAddress=clientIpAddress,
            responseType=responseType,
            node=node,
        )
        if not res.get("ok"):
            return JSONResponse(content=res, status_code=200)
        entries = (res.get("response") or {}).get("entries") or []
        if format.lower() == "json":
            return Response(
                content=json.dumps(entries, indent=2),
                media_type="application/json",
                headers={"Content-Disposition": 'attachment; filename="technitium-query-logs.json"'},
            )
        buf = io.StringIO()
        fields = ["timestamp", "clientIpAddress", "protocol", "responseType", "rcode", "qname", "qtype", "answer"]
        writer = csv.DictWriter(buf, fieldnames=fields, extrasaction="ignore")
        writer.writeheader()
        for entry in entries:
            if isinstance(entry, dict):
                writer.writerow(entry)
        return Response(
            content=buf.getvalue(),
            media_type="text/csv",
            headers={"Content-Disposition": 'attachment; filename="technitium-query-logs.csv"'},
        )

    # ========================================================================
    # g. Server Settings & Backup (/api/settings/...)
    # ========================================================================
    @router.get("/settings", dependencies=[Depends(require_auth)])
    async def settings_get(node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call("/api/settings/get", node=node)

    @router.post("/settings", dependencies=[Depends(require_admin)])
    async def settings_set(
        body: dict[str, Any] = Body(...),
        node: str | None = Query(default=None),
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {}
        for k, v in body.items():
            if v is None:
                continue
            if isinstance(v, dict):
                payload[k] = json.dumps(v)
            elif isinstance(v, list):
                # TSIG keys or structured lists use pipe/JSON depending on Technitium parameter;
                # simple string lists use comma-separated values per Technitium API spec.
                if all(not isinstance(item, (dict, list)) for item in v):
                    payload[k] = ",".join(str(item) for item in v)
                else:
                    payload[k] = json.dumps(v)
            else:
                payload[k] = v
        res = await service.api_call("/api/settings/set", method="POST", data=payload, node=node, timeout=20.0)
        if res["ok"]:
            _record("settings_set", "Updated Technitium DNS server settings")
        return res

    @router.get("/settings/backup", dependencies=[Depends(require_admin)])
    async def settings_backup(
        blockLists: bool = Query(default=True),
        logs: bool = Query(default=False),
        scopes: bool = Query(default=True),
        apps: bool = Query(default=True),
        stats: bool = Query(default=True),
        zones: bool = Query(default=True),
        allowedZones: bool = Query(default=True),
        blockedZones: bool = Query(default=True),
        dnsSettings: bool = Query(default=True),
        authConfig: bool = Query(default=True),
        logSettings: bool = Query(default=True),
        node: str | None = Query(default=None),
    ):
        params = {
            "blockLists": blockLists,
            "logs": logs,
            "scopes": scopes,
            "apps": apps,
            "stats": stats,
            "zones": zones,
            "allowedZones": allowedZones,
            "blockedZones": blockedZones,
            "dnsSettings": dnsSettings,
            "authConfig": authConfig,
            "logSettings": logSettings,
        }
        content, ctype, cd, err = await service.api_binary("/api/settings/backup", params=params, node=node, timeout=60.0)
        if err is not None:
            return JSONResponse(content=err, status_code=200)
        headers = {"Content-Disposition": cd or 'attachment; filename="technitium-dns-backup.zip"'}
        return Response(content=content or b"", media_type=ctype or "application/zip", headers=headers)

    @router.post("/settings/restore", dependencies=[Depends(require_admin)])
    async def settings_restore(
        file: UploadFile = File(...),
        blockLists: bool = Form(default=True),
        logs: bool = Form(default=False),
        scopes: bool = Form(default=True),
        apps: bool = Form(default=True),
        stats: bool = Form(default=True),
        zones: bool = Form(default=True),
        allowedZones: bool = Form(default=True),
        blockedZones: bool = Form(default=True),
        dnsSettings: bool = Form(default=True),
        authConfig: bool = Form(default=True),
        logSettings: bool = Form(default=True),
        deleteExistingFiles: bool = Form(default=False),
        node: str | None = Query(default=None),
    ) -> dict[str, Any]:
        raw_bytes = await file.read()
        params = {
            "blockLists": blockLists,
            "logs": logs,
            "scopes": scopes,
            "apps": apps,
            "stats": stats,
            "zones": zones,
            "allowedZones": allowedZones,
            "blockedZones": blockedZones,
            "dnsSettings": dnsSettings,
            "authConfig": authConfig,
            "logSettings": logSettings,
            "deleteExistingFiles": deleteExistingFiles,
        }
        res = await service.api_call(
            "/api/settings/restore",
            method="POST",
            params=params,
            files={"file": (file.filename or "backup.zip", raw_bytes, "application/zip")},
            node=node,
            timeout=60.0,
        )
        if res["ok"]:
            _record("settings_restore", f"Restored Technitium backup ({file.filename or 'backup.zip'})")
        return res

    # ========================================================================
    # h. DNS Apps (/api/apps/...)
    # ========================================================================
    @router.get("/apps", dependencies=[Depends(require_auth)])
    async def apps_list(node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call("/api/apps/list", node=node)

    @router.get("/apps/store", dependencies=[Depends(require_auth)])
    async def apps_store(node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call("/api/apps/listStoreApps", node=node, timeout=20.0)

    @router.post("/apps/install", dependencies=[Depends(require_admin)])
    async def apps_install(body: dict[str, Any] = Body(...), node: str | None = Query(default=None)) -> dict[str, Any]:
        res = await service.api_call(
            "/api/apps/downloadAndInstall",
            method="POST",
            params={"name": body.get("name"), "url": body.get("url")},
            node=node,
            timeout=45.0,
        )
        if res["ok"]:
            _record("app_install", f"Installed DNS App '{body.get('name', '')}'")
        return res

    @router.post("/apps/update", dependencies=[Depends(require_admin)])
    async def apps_update(body: dict[str, Any] = Body(...), node: str | None = Query(default=None)) -> dict[str, Any]:
        res = await service.api_call(
            "/api/apps/downloadAndUpdate",
            method="POST",
            params={"name": body.get("name"), "url": body.get("url")},
            node=node,
            timeout=45.0,
        )
        if res["ok"]:
            _record("app_update", f"Updated DNS App '{body.get('name', '')}'")
        return res

    @router.post("/apps/uninstall", dependencies=[Depends(require_admin)])
    async def apps_uninstall(body: dict[str, Any] = Body(...), node: str | None = Query(default=None)) -> dict[str, Any]:
        res = await service.api_call(
            "/api/apps/uninstall",
            method="POST",
            params={"name": body.get("name")},
            node=node,
        )
        if res["ok"]:
            _record("app_uninstall", f"Uninstalled DNS App '{body.get('name', '')}'")
        return res

    @router.get("/apps/config", dependencies=[Depends(require_auth)])
    async def apps_config_get(name: str = Query(...), node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call("/api/apps/config/get", params={"name": name}, node=node)

    @router.post("/apps/config", dependencies=[Depends(require_admin)])
    async def apps_config_set(body: dict[str, Any] = Body(...), node: str | None = Query(default=None)) -> dict[str, Any]:
        name = str(body.get("name") or "").strip()
        config_val = body.get("config")
        if isinstance(config_val, (dict, list)):
            config_str = json.dumps(config_val, indent=2)
        else:
            config_str = str(config_val or "")
        res = await service.api_call(
            "/api/apps/config/set",
            method="POST",
            params={"name": name},
            data={"config": config_str},
            node=node,
        )
        if res["ok"]:
            _record("app_config_set", f"Saved configuration for DNS App '{name}'")
        return res

    @router.get("/apps/loggers", dependencies=[Depends(require_auth)])
    async def apps_loggers(node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call("/api/apps/listLoggers", node=node)

    # ========================================================================
    # i. DHCP (/api/dhcp/...)
    # ========================================================================
    @router.get("/dhcp/scopes", dependencies=[Depends(require_auth)])
    async def dhcp_scopes_list(node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call("/api/dhcp/scopes/list", node=node)

    @router.get("/dhcp/scopes/{name}", dependencies=[Depends(require_auth)])
    async def dhcp_scopes_get(name: str, node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call("/api/dhcp/scopes/get", params={"name": name}, node=node)

    @router.post("/dhcp/scopes", dependencies=[Depends(require_admin)])
    async def dhcp_scopes_set(body: dict[str, Any] = Body(...), node: str | None = Query(default=None)) -> dict[str, Any]:
        res = await service.api_call("/api/dhcp/scopes/set", method="POST", data=body, node=node)
        if res["ok"]:
            _record("dhcp_scope_set", f"Saved DHCP scope '{body.get('name', '')}'")
        return res

    @router.post("/dhcp/scopes/{name}/enable", dependencies=[Depends(require_admin)])
    async def dhcp_scopes_enable(name: str, node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call("/api/dhcp/scopes/enable", method="POST", params={"name": name}, node=node)

    @router.post("/dhcp/scopes/{name}/disable", dependencies=[Depends(require_admin)])
    async def dhcp_scopes_disable(name: str, node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call("/api/dhcp/scopes/disable", method="POST", params={"name": name}, node=node)

    @router.delete("/dhcp/scopes/{name}", dependencies=[Depends(require_admin)])
    async def dhcp_scopes_delete(name: str, node: str | None = Query(default=None)) -> dict[str, Any]:
        res = await service.api_call("/api/dhcp/scopes/delete", method="POST", params={"name": name}, node=node)
        if res["ok"]:
            _record("dhcp_scope_delete", f"Deleted DHCP scope '{name}'")
        return res

    @router.get("/dhcp/leases", dependencies=[Depends(require_auth)])
    async def dhcp_leases_list(node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call("/api/dhcp/leases/list", node=node)

    @router.post("/dhcp/leases/remove", dependencies=[Depends(require_admin)])
    async def dhcp_leases_remove(body: dict[str, Any] = Body(...), node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call(
            "/api/dhcp/leases/remove",
            method="POST",
            params={
                "name": body.get("name") or body.get("scope"),
                "hardwareAddress": body.get("hardwareAddress"),
                "clientIdentifier": body.get("clientIdentifier"),
            },
            node=node,
        )

    @router.post("/dhcp/leases/convert-to-reserved", dependencies=[Depends(require_admin)])
    async def dhcp_leases_convert_reserved(body: dict[str, Any] = Body(...), node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call(
            "/api/dhcp/leases/convertToReserved",
            method="POST",
            params={
                "name": body.get("name") or body.get("scope"),
                "hardwareAddress": body.get("hardwareAddress"),
                "clientIdentifier": body.get("clientIdentifier"),
            },
            node=node,
        )

    @router.post("/dhcp/leases/convert-to-dynamic", dependencies=[Depends(require_admin)])
    async def dhcp_leases_convert_dynamic(body: dict[str, Any] = Body(...), node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call(
            "/api/dhcp/leases/convertToDynamic",
            method="POST",
            params={
                "name": body.get("name") or body.get("scope"),
                "hardwareAddress": body.get("hardwareAddress"),
                "clientIdentifier": body.get("clientIdentifier"),
            },
            node=node,
        )

    # ========================================================================
    # j. DNS Client (/api/dnsClient/resolve)
    # ========================================================================
    @router.post("/dns-client/resolve", dependencies=[Depends(require_auth)])
    async def dns_client_resolve(body: dict[str, Any] = Body(...), node: str | None = Query(default=None)) -> dict[str, Any]:
        params = {
            "server": body.get("server") or "this-server",
            "domain": body.get("domain") or "",
            "type": body.get("type") or "A",
            "protocol": body.get("protocol") or "Udp",
            "dnssec": body.get("dnssec", False),
            "eDnsClientSubnet": body.get("eDnsClientSubnet"),
            "import": body.get("import", False),
        }
        return await service.api_call("/api/dnsClient/resolve", params=params, node=node, timeout=20.0)

    # ========================================================================
    # k. Admin & Clustering (/api/admin/..., /api/user/...)
    # ========================================================================
    @router.get("/admin/users", dependencies=[Depends(require_admin)])
    async def admin_users_list(node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call("/api/admin/users/list", node=node)

    @router.post("/admin/users", dependencies=[Depends(require_admin)])
    async def admin_users_create(body: dict[str, Any] = Body(...), node: str | None = Query(default=None)) -> dict[str, Any]:
        res = await service.api_call("/api/admin/users/create", method="POST", data=body, node=node)
        if res["ok"]:
            _record("admin_user_create", f"Created Technitium user '{body.get('user', '')}'")
        return res

    @router.delete("/admin/users/{username}", dependencies=[Depends(require_admin)])
    async def admin_users_delete(username: str, node: str | None = Query(default=None)) -> dict[str, Any]:
        res = await service.api_call("/api/admin/users/delete", method="POST", params={"user": username}, node=node)
        if res["ok"]:
            _record("admin_user_delete", f"Deleted Technitium user '{username}'")
        return res

    @router.get("/admin/groups", dependencies=[Depends(require_admin)])
    async def admin_groups_list(node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call("/api/admin/groups/list", node=node)

    @router.post("/admin/groups", dependencies=[Depends(require_admin)])
    async def admin_groups_create(body: dict[str, Any] = Body(...), node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call("/api/admin/groups/create", method="POST", data=body, node=node)

    @router.delete("/admin/groups/{group}", dependencies=[Depends(require_admin)])
    async def admin_groups_delete(group: str, node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call("/api/admin/groups/delete", method="POST", params={"group": group}, node=node)

    @router.get("/admin/sessions", dependencies=[Depends(require_admin)])
    async def admin_sessions_list(node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call("/api/admin/sessions/list", node=node)

    @router.post("/admin/sessions/delete", dependencies=[Depends(require_admin)])
    async def admin_sessions_delete(body: dict[str, Any] = Body(...), node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call(
            "/api/admin/sessions/delete",
            method="POST",
            params={"partialToken": body.get("partialToken")},
            node=node,
        )

    @router.post("/admin/tokens/create", dependencies=[Depends(require_admin)])
    async def admin_tokens_create(body: dict[str, Any] = Body(...), node: str | None = Query(default=None)) -> dict[str, Any]:
        params = {
            "user": body.get("user") or "admin",
            "tokenName": body.get("tokenName") or "pos-agent",
        }
        return await service.api_call("/api/admin/sessions/createToken", method="POST", params=params, node=node)

    @router.get("/user/check-update", dependencies=[Depends(require_auth)])
    async def user_check_update(node: str | None = Query(default=None)) -> dict[str, Any]:
        return await service.api_call("/api/user/checkForUpdate", node=node)

    @router.get("/admin/cluster", dependencies=[Depends(require_auth)])
    async def admin_cluster_state(node: str | None = Query(default=None)) -> dict[str, Any]:
        res = await service.api_call("/api/admin/cluster/state", node=node)
        if not res["ok"] and res.get("status") == "error":
            # Standalone servers or pre-clustering versions may return an error; surface cleanly
            return {
                **res,
                "response": {"clusterInitialized": False, "nodes": []},
            }
        return res

    return router
