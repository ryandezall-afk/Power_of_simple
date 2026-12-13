from __future__ import annotations

from typing import Any

import httpx

from app.core.config import load_custom_services, save_custom_services
from app.core.models import ActionResult, CapabilityItem
from app.modules.base import AgentModule
from app.modules.connections_mod import KNOWN_ENDPOINTS
from app.modules.tool_adapters import _is_external_browser_url, get_tool_dashboard, run_tool_adapter_action
from app.modules.tool_suite import (
    get_tool_settings,
    get_tool_system,
    mutate_tool_setting_item,
    run_tool_system_action,
    save_tool_setting_section,
)


class CustomServicesModule(AgentModule):
    id = "custom"
    name = "Tools & Services"
    description = "Connect and manage Jellyfin, Deemix, Deezer, and custom self-hosted tools."

    def list_services(self) -> list[dict[str, Any]]:
        return load_custom_services(self.settings.custom_services_path)

    def _find_service(self, service_id: str) -> dict[str, Any] | None:
        sid = (service_id or "").strip().lower()
        existing = next((s for s in self.list_services() if str(s.get("id", "")).lower() == sid), None)
        if existing:
            return existing
        ep = KNOWN_ENDPOINTS.get(sid)
        if ep:
            return {
                "id": sid,
                "name": ep["name"],
                "category": "Container",
                "internal_url": f"{ep['scheme']}://{ep['host']}:{ep['port']}",
                "url": "",
            }
        # Synthesize virtual service entry for any live Docker container so App Settings/System never 404
        try:
            from app.modules.docker_mod import DockerModule

            dm = DockerModule(self.settings)
            for c in dm.list_containers(include_stats=False):
                if c.name.lower() == sid or c.id == service_id:
                    port = ""
                    for p in c.ports:
                        rhs = p.split("->")[-1].split("/")[0]
                        if rhs.isdigit():
                            port = rhs
                            break
                    internal_url = f"http://{c.name}:{port}" if port else f"http://{c.name}"
                    return {
                        "id": c.name.lower(),
                        "name": c.name.replace("-", " ").title(),
                        "category": "Container",
                        "internal_url": internal_url,
                        "url": "",
                    }
        except Exception:
            pass
        return None

    async def tool_dashboard(self, service_id: str) -> dict[str, Any] | None:
        svc = self._find_service(service_id)
        if not svc:
            return None
        return await get_tool_dashboard(svc)

    async def tool_settings(self, service_id: str) -> dict[str, Any] | None:
        svc = self._find_service(service_id)
        if not svc:
            return None
        return await get_tool_settings(svc)

    async def save_tool_settings(self, service_id: str, section_id: str, values: dict[str, Any]) -> dict[str, Any]:
        svc = self._find_service(service_id)
        if not svc:
            return {"ok": False, "message": f"Tool '{service_id}' not found"}
        return await save_tool_setting_section(svc, section_id, values)

    async def mutate_tool_item(
        self,
        service_id: str,
        section_id: str,
        op: str,
        item_id: str | None = None,
        payload: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        svc = self._find_service(service_id)
        if not svc:
            return {"ok": False, "message": f"Tool '{service_id}' not found"}
        return await mutate_tool_setting_item(svc, section_id, op, item_id, payload)

    async def tool_system(self, service_id: str) -> dict[str, Any] | None:
        svc = self._find_service(service_id)
        if not svc:
            return None
        return await get_tool_system(svc)

    async def tool_system_action(
        self, service_id: str, action: str, payload: dict[str, Any]
    ) -> dict[str, Any]:
        svc = self._find_service(service_id)
        if not svc:
            return {"ok": False, "message": f"Tool '{service_id}' not found"}
        return await run_tool_system_action(svc, action, payload)

    async def capability(self) -> CapabilityItem:
        services = self.list_services()
        return CapabilityItem(
            id=self.id,
            name=self.name,
            description=self.description,
            enabled=True,
            configured=True,
            details={"count": len(services)},
        )

    async def search_deezer(self, query: str, limit: int = 12) -> list[dict[str, Any]]:
        if not query.strip():
            return []
        async with httpx.AsyncClient(timeout=8.0) as client:
            resp = await client.get(
                "https://api.deezer.com/search",
                params={"q": query.strip(), "limit": limit},
            )
            if resp.status_code != 200:
                return []
            rows = resp.json().get("data", [])
            return [
                {
                    "id": str(r.get("id", "")),
                    "title": r.get("title", ""),
                    "artist": (r.get("artist") or {}).get("name", ""),
                    "album": (r.get("album") or {}).get("title", ""),
                    "cover": (r.get("album") or {}).get("cover_medium", ""),
                    "duration": r.get("duration", 0),
                    "link": r.get("link", ""),
                    "preview": r.get("preview", ""),
                }
                for r in rows
            ]

    async def perform_action(self, action: str, payload: dict[str, Any]) -> ActionResult:
        services = self.list_services()

        if action == "save_service":
            svc = payload.get("service")
            if not isinstance(svc, dict) or not svc.get("id") or not svc.get("name"):
                return ActionResult(
                    ok=False,
                    module=self.id,
                    action=action,
                    message="Service must include 'id' and 'name'.",
                )
            svc = dict(svc)
            sid = str(svc["id"]).lower()
            internal_url = str(svc.get("internal_url") or "").strip()
            ep = KNOWN_ENDPOINTS.get(sid)
            if _is_external_browser_url(internal_url):
                internal_url = ""
            if not internal_url and ep:
                internal_url = f"{ep['scheme']}://{ep['host']}:{ep['port']}"
            svc["internal_url"] = internal_url
            updated = [s for s in services if s.get("id") != svc["id"]]
            updated.append(svc)
            save_custom_services(updated, self.settings.custom_services_path)
            return ActionResult(
                ok=True,
                module=self.id,
                action=action,
                message=f"Saved tool '{svc['name']}'.",
                data={"services": updated},
            )

        if action == "set_service_api_key":
            service_id = str(payload.get("service_id") or "").strip()
            api_key = str(payload.get("api_key") or "").strip()
            if not service_id or not api_key:
                return ActionResult(
                    ok=False,
                    module=self.id,
                    action=action,
                    message="Both service_id and api_key are required.",
                )
            updated: list[dict[str, Any]] = []
            found = False
            for s in services:
                if s.get("id") == service_id:
                    updated.append({**s, "api_key": api_key})
                    found = True
                else:
                    updated.append(s)
            if not found:
                updated.append({"id": service_id, "name": service_id.title(), "api_key": api_key})
            save_custom_services(updated, self.settings.custom_services_path)
            return ActionResult(
                ok=True,
                module=self.id,
                action=action,
                message=f"Saved API key for '{service_id}'.",
                data={"services": updated},
            )

        if action == "delete_service":
            service_id = payload.get("service_id")
            updated = [s for s in services if s.get("id") != service_id]
            save_custom_services(updated, self.settings.custom_services_path)
            return ActionResult(
                ok=True,
                module=self.id,
                action=action,
                message=f"Removed tool '{service_id}'.",
                data={"services": updated},
            )

        if action == "deemix_queue":
            deemix_url = str(payload.get("deemix_url") or "").rstrip("/")
            if not deemix_url:
                deemix_svc = next((s for s in services if "deemix" in str(s.get("id", "")).lower()), None)
                deemix_url = str((deemix_svc or {}).get("internal_url") or (deemix_svc or {}).get("url") or "http://deemix:6595").rstrip("/")
            link = str(payload.get("link") or "").strip()
            if not link:
                return ActionResult(
                    ok=False,
                    module=self.id,
                    action=action,
                    message="Missing Deezer track/album link.",
                )
            try:
                async with httpx.AsyncClient(timeout=8.0) as client:
                    resp = await client.post(
                        f"{deemix_url}/api/addToQueue",
                        json={"url": link, "bitrate": payload.get("bitrate")},
                    )
                    ok = resp.status_code < 400
                    return ActionResult(
                        ok=ok,
                        module=self.id,
                        action=action,
                        message="Queued in Deemix!" if ok else f"Deemix returned HTTP {resp.status_code}",
                        data={"status_code": resp.status_code, "body": resp.text[:300]},
                    )
            except Exception as exc:
                return ActionResult(
                    ok=False,
                    module=self.id,
                    action=action,
                    message=f"Deemix request failed: {exc}",
                )

        service_id = payload.get("service_id")
        target_service = next((s for s in services if s.get("id") == service_id), None)
        if not target_service:
            return ActionResult(
                ok=False,
                module=self.id,
                action=action,
                message=f"Tool '{service_id}' not found.",
            )

        adapter_res = await run_tool_adapter_action(target_service, action, payload)
        if adapter_res is not None:
            return adapter_res

        actions = target_service.get("actions") or []
        act_cfg = next((a for a in actions if a.get("id") == action), None)
        if not act_cfg:
            return ActionResult(
                ok=False,
                module=self.id,
                action=action,
                message=f"Action '{action}' not defined for tool '{service_id}'.",
            )

        method = str(act_cfg.get("method", "POST")).upper()
        url = str(act_cfg.get("url", ""))
        headers = dict(act_cfg.get("headers") or {})
        if target_service.get("api_key") and "Authorization" not in headers and "X-Api-Key" not in headers:
            k = str(target_service["api_key"]).strip()
            headers["Authorization"] = f'MediaBrowser Token="{k}"'
            headers["X-Api-Key"] = k
        body = act_cfg.get("body") or payload.get("body")
        if not url:
            return ActionResult(
                ok=False,
                module=self.id,
                action=action,
                message="Action URL is missing.",
            )

        try:
            async with httpx.AsyncClient(timeout=8.0) as client:
                resp = await client.request(method, url, headers=headers, json=body)
                ok = resp.status_code < 400
                return ActionResult(
                    ok=ok,
                    module=self.id,
                    action=action,
                    message=f"{target_service.get('name', service_id)}: HTTP {resp.status_code}",
                    data={"status_code": resp.status_code, "body": resp.text[:500]},
                )
        except Exception as exc:
            return ActionResult(
                ok=False,
                module=self.id,
                action=action,
                message=f"Request failed: {exc}",
            )
