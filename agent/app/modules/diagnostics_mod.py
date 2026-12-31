from __future__ import annotations

import asyncio
import json
from pathlib import Path
import time
from typing import Any
from urllib.parse import urlparse

import docker
import httpx

from app.core.config import Settings, create_docker_client, load_custom_services, save_custom_services
from app.core.models import ActionResult, CapabilityItem, DiagnosticCheck
from app.core.ttl_cache import TTLCache
from app.modules.base import AgentModule
from app.modules.connections_mod import KNOWN_ENDPOINTS, _infer_target_id, _test_endpoint

TAILSCALE_SOCK = "/var/run/tailscale/tailscaled.sock"


class DiagnosticsModule(AgentModule):
    id = "diagnostics"
    name = "VPN & Security"
    description = "ProtonVPN (Gluetun), Tailscale, exposed ports audit, and service health checks."

    _CHECKS_CACHE_TTL_SEC = 15.0
    _SECURITY_CACHE_TTL_SEC = 15.0
    _MAX_STALE_SEC = 90.0

    def __init__(self, settings: Settings, db: Any = None) -> None:
        super().__init__(settings)
        self.db = db
        self._cache = TTLCache()
        self._bg_tasks: set[asyncio.Task[Any]] = set()

    def invalidate_cache(self) -> None:
        self._cache.clear()

    async def capability(self) -> CapabilityItem:
        targets = self._collect_targets()
        return CapabilityItem(
            id=self.id,
            name=self.name,
            description=self.description,
            enabled=True,
            configured=True,
            details={
                "gluetun": bool(self.settings.gluetun_url),
                "targets_count": len(targets),
            },
        )

    def _docker_client(self) -> docker.DockerClient | None:
        return create_docker_client(self.settings, timeout=5)

    def _collect_targets(self) -> list[tuple[str, str]]:
        targets: list[tuple[str, str]] = []
        for raw in self.settings.diagnostic_targets:
            if "=" in raw:
                name, url = raw.split("=", 1)
                targets.append((name.strip(), url.strip()))
            else:
                targets.append((raw.strip(), raw.strip()))

        for name, url in [
            ("qBittorrent", self.settings.qbittorrent_url),
            ("Sonarr", self.settings.sonarr_url),
            ("Radarr", self.settings.radarr_url),
        ]:
            if url:
                targets.append((name, url))
        return targets

    async def _check_tcp(self, host: str, port: int, timeout: float = 2.5) -> tuple[bool, float, str]:
        start = time.perf_counter()
        try:
            conn = asyncio.open_connection(host, port)
            _reader, writer = await asyncio.wait_for(conn, timeout=timeout)
            writer.close()
            await writer.wait_closed()
            ms = round((time.perf_counter() - start) * 1000, 1)
            return True, ms, f"TCP {host}:{port} reachable"
        except Exception as exc:
            ms = round((time.perf_counter() - start) * 1000, 1)
            return False, ms, f"TCP {host}:{port} failed: {exc}"

    def _gluetun_ip_via_docker(self) -> dict[str, Any] | None:
        client = self._docker_client()
        if not client:
            return None
        try:
            container = client.containers.get("gluetun")
            res = container.exec_run("wget -qO- https://ipinfo.io/json")
            if res.exit_code == 0 and res.output:
                data = json.loads(res.output.decode("utf-8", errors="replace"))
                return {
                    "public_ip": data.get("ip", "unknown"),
                    "country": data.get("country", ""),
                    "city": data.get("city", ""),
                }
        except Exception:
            return None
        finally:
            client.close()
        return None

    def _inspect_protonvpn_and_ports(self) -> dict[str, Any]:
        client = self._docker_client()
        proton: dict[str, Any] = {
            "found": False,
            "state": "unknown",
            "routed_containers": [],
            "settings": {},
        }
        exposed_ports: list[dict[str, Any]] = []
        if not client:
            return {"protonvpn": proton, "exposed_ports": exposed_ports}

        try:
            containers = client.containers.list(all=True)
            from app.modules.docker_mod import detect_container_port, get_compose_service_name, is_gluetun_container

            gluetun_refs: set[str] = set()
            gluetun_name: str | None = None
            routed_port_owners: dict[str, str] = {}
            for c in containers:
                if is_gluetun_container(c):
                    gluetun_id = c.id
                    gluetun_name = c.name
                    gt_svc = get_compose_service_name(c)
                    gluetun_refs.update({
                        f"container:{c.id}",
                        f"container:{c.short_id}",
                        f"container:{c.name}",
                        f"service:{c.name}",
                        f"service:{gt_svc}",
                    })
                    attrs = c.attrs or {}
                    env_list = (attrs.get("Config") or {}).get("Env") or []
                    env_map: dict[str, str] = {}
                    for item in env_list:
                        if "=" in item:
                            k, v = item.split("=", 1)
                            env_map[k] = v
                    proton["found"] = True
                    proton["state"] = c.status
                    proton["settings"] = {
                        "VPN_SERVICE_PROVIDER": env_map.get("VPN_SERVICE_PROVIDER", "custom"),
                        "VPN_TYPE": env_map.get("VPN_TYPE", "wireguard"),
                        "WIREGUARD_ENDPOINT_IP": env_map.get("WIREGUARD_ENDPOINT_IP", ""),
                        "WIREGUARD_ENDPOINT_PORT": env_map.get("WIREGUARD_ENDPOINT_PORT", "51820"),
                        "WIREGUARD_ADDRESSES": env_map.get("WIREGUARD_ADDRESSES", ""),
                        "FIREWALL_OUTBOUND_SUBNETS": env_map.get("FIREWALL_OUTBOUND_SUBNETS", "192.168.1.0/24"),
                        "VPN_PORT_FORWARDING": env_map.get("VPN_PORT_FORWARDING", "on"),
                        "VPN_PORT_FORWARDING_PROVIDER": env_map.get("VPN_PORT_FORWARDING_PROVIDER", "protonvpn"),
                        "DOT": env_map.get("DOT", "on"),
                        "SERVER_COUNTRIES": env_map.get("SERVER_COUNTRIES", ""),
                        "SERVER_CITIES": env_map.get("SERVER_CITIES", ""),
                    }

            for c in containers:
                attrs = c.attrs or {}
                hc = attrs.get("HostConfig") or {}
                nm = str(hc.get("NetworkMode") or "")
                if not is_gluetun_container(c) and nm in gluetun_refs:
                    proton["routed_containers"].append({"name": c.name, "state": c.status})
                    c_port = detect_container_port(c)
                    if c_port is not None:
                        routed_port_owners[str(c_port)] = c.name

            for c in containers:
                attrs = c.attrs or {}
                is_gt = is_gluetun_container(c)
                ports_map = (attrs.get("NetworkSettings") or {}).get("Ports") or {}
                for cport, bindings in ports_map.items():
                    if not bindings:
                        continue
                    cport_num = str(cport).split("/", 1)[0]
                    for b in bindings:
                        host_ip = b.get("HostIp") or "0.0.0.0"
                        host_port = b.get("HostPort") or ""
                        if host_port:
                            label = c.name
                            if is_gt and cport_num in routed_port_owners:
                                label = f"{c.name} ({routed_port_owners[cport_num]})"
                            exposed_ports.append(
                                {
                                    "container": label,
                                    "state": c.status,
                                    "host_ip": host_ip,
                                    "host_port": host_port,
                                    "container_port": cport,
                                    "via_vpn": is_gt,
                                }
                            )
            exposed_ports.sort(key=lambda x: (x["container"], int(x["host_port"]) if x["host_port"].isdigit() else 0))
            return {"protonvpn": proton, "exposed_ports": exposed_ports}
        finally:
            client.close()

    async def _inspect_tailscale(
        self,
        exposed_ports: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        sock_path = Path(TAILSCALE_SOCK)
        if not sock_path.exists():
            return {
                "available": False,
                "reason": "Mount /var/run/tailscale/tailscaled.sock:/var/run/tailscale/tailscaled.sock into pos-agent to view & manage Tailscale settings.",
            }
        try:
            transport = httpx.AsyncHTTPTransport(uds=str(sock_path))
            async with httpx.AsyncClient(transport=transport, base_url="http://local-tailscaled.sock", timeout=4.0) as client:
                st_r, pr_r, sc_r = await asyncio.gather(
                    client.get("/localapi/v0/status"),
                    client.get("/localapi/v0/prefs"),
                    client.get("/localapi/v0/serve-config"),
                )
                st = st_r.json() if st_r.status_code == 200 else {}
                pr = pr_r.json() if pr_r.status_code == 200 else {}
                sc = (sc_r.json() or {}) if sc_r.status_code == 200 else {}
                self_node = st.get("Self") or {}
                users_map = st.get("User") or {}
                peers_map = st.get("Peer") or {}
                peers_list = []
                owners_map: dict[str, dict[str, Any]] = {}
                if isinstance(peers_map, dict):
                    for p in peers_map.values():
                        ips = p.get("TailscaleIPs") or []
                        dns_full = str(p.get("DNSName", "")).rstrip(".")
                        dns_short = dns_full.split(".")[0] if dns_full else ""
                        raw_host = str(p.get("HostName", "") or "")
                        display_name = dns_short if (not raw_host or raw_host.lower() == "localhost") and dns_short else (raw_host or "Unknown")
                        uid = str(p.get("UserID", ""))
                        user_info = users_map.get(uid) or {}
                        login_name = str(user_info.get("LoginName") or "").strip()
                        display_owner = str(user_info.get("DisplayName") or login_name or "").strip()
                        if login_name:
                            entry = owners_map.setdefault(
                                login_name,
                                {"login_name": login_name, "display_name": display_owner or login_name, "devices": []},
                            )
                            entry["devices"].append(display_name)
                        peers_list.append(
                            {
                                "hostname": display_name,
                                "dns_name": dns_full,
                                "ip": ips[0] if ips else "",
                                "os": p.get("OS", ""),
                                "owner": display_owner,
                                "owner_login": login_name,
                                "online": bool(p.get("Online", False)),
                                "exit_node": bool(p.get("ExitNode", False)),
                            }
                        )
                peers_list.sort(key=lambda x: (not x["online"], x["hostname"].lower()))
                self_ips = self_node.get("TailscaleIPs") or []
                self_uid = str(self_node.get("UserID", ""))
                self_user = users_map.get(self_uid) or {}
                self_login = str(self_user.get("LoginName") or "").strip()
                self_owner = str(self_user.get("DisplayName") or self_login or "").strip()
                if self_login:
                    entry = owners_map.setdefault(
                        self_login,
                        {"login_name": self_login, "display_name": self_owner or self_login, "devices": []},
                    )
                    self_host_label = self_node.get("HostName") or "my-server"
                    if self_host_label not in entry["devices"]:
                        entry["devices"].insert(0, self_host_label)
                if self_node:
                    peers_list.insert(
                        0,
                        {
                            "hostname": self_node.get("HostName") or "This Server",
                            "dns_name": str(self_node.get("DNSName", "")).rstrip("."),
                            "ip": self_ips[0] if self_ips else "",
                            "os": self_node.get("OS", "linux"),
                            "owner": self_owner,
                            "online": bool(self_node.get("Online", True)),
                            "exit_node": bool(self_node.get("ExitNode", False)),
                            "is_self": True,
                        },
                    )
                dns_clean = str(self_node.get("DNSName", "")).rstrip(".")
                node_id = str((pr.get("Config") or {}).get("NodeID", "") or "")
                https_url = f"https://{dns_clean}" if dns_clean else ""
                enable_serve_url = (
                    f"https://login.tailscale.com/f/serve?node={node_id}"
                    if node_id
                    else "https://login.tailscale.com/admin/dns"
                )
                adv_routes = pr.get("AdvertiseRoutes") or []
                adv_exit_node = ("0.0.0.0/0" in adv_routes) or ("::/0" in adv_routes)
                subnet_routes = [r for r in adv_routes if r not in ("0.0.0.0/0", "::/0")]
                auto_upd = pr.get("AutoUpdate") or {}

                # Autonomous port -> friendly name registry from custom_services + exposed Docker ports + agent
                port_to_name: dict[str, str] = {str(self.settings.port): "Dashboard"}
                discoverable_by_port: dict[str, dict[str, Any]] = {
                    str(self.settings.port): {
                        "id": "pos-agent",
                        "name": "Dashboard",
                        "local_port": int(self.settings.port),
                        "suggested_https_port": 443,
                    }
                }
                for svc in load_custom_services(self.settings.custom_services_path):
                    svc_name = str(svc.get("name") or svc.get("id") or "").strip()
                    svc_id = str(svc.get("id") or svc_name.lower()).strip()
                    if svc_id == "gluetun":
                        continue
                    for u_field in ("url", "internal_url"):
                        raw_u = str(svc.get(u_field) or "").strip()
                        if not raw_u:
                            continue
                        try:
                            parsed_u = urlparse(raw_u)
                            if parsed_u.port:
                                p_str = str(parsed_u.port)
                                port_to_name[p_str] = svc_name
                                discoverable_by_port.setdefault(
                                    p_str,
                                    {
                                        "id": svc_id,
                                        "name": svc_name,
                                        "local_port": int(parsed_u.port),
                                        "suggested_https_port": 443 if int(parsed_u.port) == self.settings.port else (10000 + int(parsed_u.port) if int(parsed_u.port) < 10000 else int(parsed_u.port)),
                                    },
                                )
                        except Exception:
                            pass

                for ep in exposed_ports or []:
                    hp = str(ep.get("host_port") or "").strip()
                    cname = str(ep.get("container") or "").strip()
                    if not hp.isdigit() or cname.lower() in ("gluetun", "flaresolverr", "power-of-simple-agent"):
                        continue
                    if "(" in cname and cname.endswith(")"):
                        cname = cname.split("(", 1)[1][:-1].strip()
                    elif cname.islower():
                        cname = cname.replace("-", " ").title()
                    port_to_name.setdefault(hp, cname)
                    if hp not in discoverable_by_port:
                        p_int = int(hp)
                        discoverable_by_port[hp] = {
                            "id": cname.lower().replace(" ", "-"),
                            "name": cname,
                            "local_port": p_int,
                            "suggested_https_port": 10000 + p_int if p_int < 10000 else p_int,
                        }

                serve_routes: list[dict[str, Any]] = []
                active_by_local_port: dict[str, dict[str, Any]] = {}
                dashboard_https = False
                web_cfg = sc.get("Web") or {}
                if isinstance(web_cfg, dict):
                    for hp, cfg_obj in web_cfg.items():
                        hp_str = str(hp)
                        ext_port = hp_str.rsplit(":", 1)[-1] if ":" in hp_str else "443"
                        handlers = (cfg_obj or {}).get("Handlers") or {}
                        for path_k, h_obj in handlers.items():
                            target = str((h_obj or {}).get("Proxy") or (h_obj or {}).get("Path") or (h_obj or {}).get("Text") or "")
                            local_port = target.rsplit(":", 1)[-1] if ":" in target else ""
                            route_url = f"https://{dns_clean}" if ext_port == "443" else f"https://{dns_clean}:{ext_port}"
                            if str(path_k) not in ("", "/"):
                                route_url += str(path_k)
                            svc_label = port_to_name.get(local_port, "")
                            route_entry = {
                                "host_port": hp_str,
                                "https_port": ext_port,
                                "local_port": local_port,
                                "service_name": svc_label,
                                "path": str(path_k),
                                "target": target,
                                "url": route_url,
                            }
                            serve_routes.append(route_entry)
                            if local_port:
                                active_by_local_port[local_port] = route_entry
                            if ext_port == "443" and str(path_k) == "/" and str(self.settings.port) in target:
                                dashboard_https = True
                serve_routes.sort(key=lambda r: int(r["https_port"]) if str(r["https_port"]).isdigit() else 99999)

                discoverable_services = []
                for p_str, info in discoverable_by_port.items():
                    active_route = active_by_local_port.get(p_str)
                    discoverable_services.append({
                        **info,
                        "active": active_route is not None,
                        "active_https_port": int(active_route["https_port"]) if active_route and str(active_route["https_port"]).isdigit() else info["suggested_https_port"],
                        "https_url": active_route["url"] if active_route else None,
                    })
                discoverable_services.sort(key=lambda x: (0 if x["local_port"] == self.settings.port else 1, x["name"].lower()))

                self_ipv4 = next((ip for ip in self_ips if "." in str(ip)), self_ips[0] if self_ips else "")
                owners_list = sorted(
                    owners_map.values(),
                    key=lambda o: (0 if o["login_name"] == self_login else 1, o["display_name"].lower()),
                )
                return {
                    "available": True,
                    "backend_state": st.get("BackendState", "Unknown"),
                    "hostname": self_node.get("HostName", ""),
                    "dns_name": dns_clean,
                    "node_id": node_id,
                    "tailscale_ips": self_node.get("TailscaleIPs") or [],
                    "online": bool(self_node.get("Online", False)),
                    "peer_count": len(peers_list),
                    "peers": peers_list,
                    "discoverable_services": discoverable_services,
                    "acl_info": {
                        "api_key_configured": bool(self.db and self.db.get_kv("tailscale_api_key")),
                        "admin_login": self_login,
                        "server_ip": self_ipv4,
                        "owners": owners_list,
                        "acl_console_url": "https://login.tailscale.com/admin/acls/file",
                        "keys_console_url": "https://login.tailscale.com/admin/settings/keys",
                    },
                    "serve": {
                        "enabled": len(serve_routes) > 0,
                        "dashboard_https": dashboard_https,
                        "https_url": https_url,
                        "enable_url": enable_serve_url,
                        "routes": serve_routes,
                    },
                    "prefs": {
                        "WantRunning": bool(pr.get("WantRunning", True)),
                        "RunSSH": bool(pr.get("RunSSH", False)),
                        "RunWebClient": bool(pr.get("RunWebClient", False)),
                        "ShieldsUp": bool(pr.get("ShieldsUp", False)),
                        "CorpDNS": bool(pr.get("CorpDNS", True)),
                        "RouteAll": bool(pr.get("RouteAll", False)),
                        "ExitNodeAllowLANAccess": bool(pr.get("ExitNodeAllowLANAccess", False)),
                        "NoSNAT": bool(pr.get("NoSNAT", False)),
                        "AutoUpdateApply": bool(auto_upd.get("Apply", False)),
                        "Hostname": str(pr.get("Hostname") or ""),
                        "AdvertiseExitNode": adv_exit_node,
                        "SubnetRoutes": subnet_routes,
                    },
                }
        except Exception as exc:
            return {"available": False, "reason": f"Tailscale socket error: {exc}"}

    def _spawn_bg_refresh(self, coro: Any) -> None:
        task = asyncio.create_task(coro)
        self._bg_tasks.add(task)
        task.add_done_callback(self._bg_tasks.discard)

    async def _run_single_target_check(self, idx: int, name: str, target: str) -> DiagnosticCheck | None:
        if target.startswith(("http://", "https://")):
            start = time.perf_counter()
            parsed_t = urlparse(target)
            tid = _infer_target_id(name, target, parsed_t.port or 0)
            known_tid = tid if tid in KNOWN_ENDPOINTS else None
            api_key: str | None = None
            if known_tid == "sonarr" and self.settings.sonarr_api_key:
                api_key = self.settings.sonarr_api_key
            elif known_tid == "radarr" and self.settings.radarr_api_key:
                api_key = self.settings.radarr_api_key
            try:
                res = await asyncio.wait_for(
                    _test_endpoint(target, api_key=api_key, target_id=known_tid),
                    timeout=3.5,
                )
            except asyncio.TimeoutError:
                res = {"ok": False, "detail": "Timed out", "status_code": None}
            except Exception as exc:
                res = {"ok": False, "detail": str(exc), "status_code": None}
            ms = round((time.perf_counter() - start) * 1000, 1)
            return DiagnosticCheck(
                id=f"target-{idx}",
                name=name,
                kind="http",
                ok=bool(res.get("ok")),
                latency_ms=ms,
                detail=f"{res.get('detail', 'Unknown')} ({target})",
                meta={"status_code": res.get("status_code"), "target_id": known_tid or tid},
            )
        if ":" in target:
            parsed = urlparse(f"tcp://{target}")
            host = parsed.hostname or target.split(":")[0]
            port = parsed.port or 80
            ok, ms, detail = await self._check_tcp(host, port, timeout=2.5)
            return DiagnosticCheck(
                id=f"target-{idx}",
                name=name,
                kind="port",
                ok=ok,
                latency_ms=ms,
                detail=detail,
            )
        return None

    async def _run_gluetun_check(self, client: httpx.AsyncClient) -> DiagnosticCheck:
        base = self.settings.gluetun_url.rstrip("/")
        gluetun_headers = (
            {"X-API-Key": self.settings.gluetun_api_key.strip()}
            if (self.settings.gluetun_api_key or "").strip()
            else {}
        )
        start = time.perf_counter()
        try:
            resp = await client.get(f"{base}/v1/publicip/ip", headers=gluetun_headers)
            ms = round((time.perf_counter() - start) * 1000, 1)
            if resp.status_code == 200:
                data = resp.json()
                ip = data.get("public_ip", "unknown")
                loc = ", ".join(p for p in [data.get("city", ""), data.get("country", "")] if p)
                return DiagnosticCheck(
                    id="gluetun-vpn",
                    name="ProtonVPN (Gluetun)",
                    kind="vpn",
                    ok=True,
                    latency_ms=ms,
                    detail=f"VPN IP: {ip}" + (f" ({loc})" if loc else ""),
                    meta=data,
                )
            if resp.status_code == 401:
                try:
                    fallback = await asyncio.wait_for(asyncio.to_thread(self._gluetun_ip_via_docker), timeout=3.5)
                except asyncio.TimeoutError:
                    fallback = None
                ms = round((time.perf_counter() - start) * 1000, 1)
                if fallback:
                    ip = fallback.get("public_ip", "unknown")
                    loc = ", ".join(p for p in [fallback.get("city", ""), fallback.get("country", "")] if p)
                    return DiagnosticCheck(
                        id="gluetun-vpn",
                        name="ProtonVPN (Gluetun)",
                        kind="vpn",
                        ok=True,
                        latency_ms=ms,
                        detail=f"VPN IP: {ip}" + (f" ({loc})" if loc else ""),
                        meta=fallback,
                    )
                return DiagnosticCheck(
                    id="gluetun-vpn",
                    name="ProtonVPN (Gluetun)",
                    kind="vpn",
                    ok=False,
                    latency_ms=ms,
                    detail='Gluetun control server requires auth (HTTP 401) — set POS_GLUETUN_API_KEY or configure HTTP_CONTROL_SERVER_AUTH_DEFAULT_ROLE={"auth":"none"} on Gluetun',
                )
            return DiagnosticCheck(
                id="gluetun-vpn",
                name="ProtonVPN (Gluetun)",
                kind="vpn",
                ok=False,
                latency_ms=ms,
                detail=f"Gluetun returned HTTP {resp.status_code}",
            )
        except Exception as exc:
            ms = round((time.perf_counter() - start) * 1000, 1)
            return DiagnosticCheck(
                id="gluetun-vpn",
                name="ProtonVPN (Gluetun)",
                kind="vpn",
                ok=False,
                latency_ms=ms,
                detail=f"Gluetun unreachable: {exc}",
            )

    async def _run_checks_uncached(self) -> list[DiagnosticCheck]:
        async with httpx.AsyncClient(timeout=3.0) as client:
            tasks: list[Any] = []
            if self.settings.gluetun_url:
                tasks.append(self._run_gluetun_check(client))
            for idx, (name, target) in enumerate(self._collect_targets()):
                tasks.append(self._run_single_target_check(idx, name, target))
            results = await asyncio.gather(*tasks, return_exceptions=True)
        checks = [r for r in results if isinstance(r, DiagnosticCheck)]
        self._cache.set("checks", checks)
        return checks

    async def run_checks(self, *, force_refresh: bool = False) -> list[DiagnosticCheck]:
        if not force_refresh:
            cached, is_fresh = self._cache.get(
                "checks", self._CHECKS_CACHE_TTL_SEC, max_stale_seconds=self._MAX_STALE_SEC
            )
            if cached is not None:
                if not is_fresh:
                    self._spawn_bg_refresh(self._run_checks_uncached())
                return cached
        return await self._run_checks_uncached()

    async def _security_overview_uncached(self) -> dict[str, Any]:
        docker_sec = await asyncio.to_thread(self._inspect_protonvpn_and_ports)
        tailscale, checks = await asyncio.gather(
            self._inspect_tailscale(docker_sec["exposed_ports"]),
            self.run_checks(),
        )
        vpn_check = next((c for c in checks if c.id == "gluetun-vpn"), None)
        proton = docker_sec["protonvpn"]
        if vpn_check:
            proton["connected"] = vpn_check.ok
            proton["detail"] = vpn_check.detail
            proton["public_ip"] = (vpn_check.meta or {}).get("public_ip")
            proton["city"] = (vpn_check.meta or {}).get("city")
            proton["country"] = (vpn_check.meta or {}).get("country")

        res = {
            "protonvpn": proton,
            "tailscale": tailscale,
            "agent_security": {
                "auto_pair": self.settings.auto_pair,
                "api_key_configured": bool(self.settings.api_key),
            },
            "exposed_ports": docker_sec["exposed_ports"],
            "checks": [c.model_dump() for c in checks],
        }
        self._cache.set("security_overview", res)
        return res

    async def security_overview(self, *, force_refresh: bool = False) -> dict[str, Any]:
        if not force_refresh:
            cached, is_fresh = self._cache.get(
                "security_overview", self._SECURITY_CACHE_TTL_SEC, max_stale_seconds=self._MAX_STALE_SEC
            )
            if cached is not None:
                if not is_fresh:
                    self._spawn_bg_refresh(self._security_overview_uncached())
                return cached
        return await self._security_overview_uncached()

    async def perform_action(self, action: str, payload: dict[str, Any]) -> ActionResult:
        if action == "run":
            checks = await self.run_checks()
            return ActionResult(
                ok=all(c.ok for c in checks) if checks else True,
                module=self.id,
                action=action,
                message=f"Completed {len(checks)} diagnostic check(s).",
                data={"checks": [c.model_dump() for c in checks]},
            )

        if action == "set_auto_pair":
            enabled = bool(payload.get("enabled", True))
            self.settings.auto_pair = enabled
            if self.db:
                self.db.set_kv("auto_pair", "true" if enabled else "false")
            return ActionResult(
                ok=True,
                module=self.id,
                action=action,
                message=f"Agent auto-pairing {'enabled' if enabled else 'disabled'}.",
                data={"auto_pair": enabled},
            )

        if action == "update_tailscale_prefs":
            sock_path = Path(TAILSCALE_SOCK)
            if not sock_path.exists():
                return ActionResult(ok=False, module=self.id, action=action, message="Tailscale socket not mounted.")
            updates = dict(payload.get("prefs") or {})
            masked: dict[str, Any] = {}
            adv_exit = updates.pop("AdvertiseExitNode", None)
            subnet_routes = updates.pop("SubnetRoutes", None)
            auto_upd = updates.pop("AutoUpdateApply", None)

            for k, v in updates.items():
                masked[k] = v
                masked[f"{k}Set"] = True

            if auto_upd is not None:
                masked["AutoUpdate"] = {"Check": True, "Apply": bool(auto_upd)}
                masked["AutoUpdateSet"] = True

            if adv_exit is not None or subnet_routes is not None:
                routes: list[str] = []
                if isinstance(subnet_routes, list):
                    routes.extend([str(r).strip() for r in subnet_routes if str(r).strip()])
                elif isinstance(subnet_routes, str):
                    routes.extend([r.strip() for r in subnet_routes.split(",") if r.strip()])
                if adv_exit:
                    if "0.0.0.0/0" not in routes:
                        routes.append("0.0.0.0/0")
                    if "::/0" not in routes:
                        routes.append("::/0")
                masked["AdvertiseRoutes"] = routes
                masked["AdvertiseRoutesSet"] = True

            try:
                transport = httpx.AsyncHTTPTransport(uds=str(sock_path))
                async with httpx.AsyncClient(transport=transport, base_url="http://local-tailscaled.sock", timeout=5.0) as client:
                    r = await client.patch("/localapi/v0/prefs", json=masked)
                    ok = r.status_code < 400
                    return ActionResult(
                        ok=ok,
                        module=self.id,
                        action=action,
                        message="Tailscale preferences updated." if ok else f"Tailscale error (HTTP {r.status_code}): {r.text[:200]}",
                    )
            except Exception as exc:
                return ActionResult(ok=False, module=self.id, action=action, message=f"Tailscale update failed: {exc}")

        if action == "set_tailscale_serve":
            sock_path = Path(TAILSCALE_SOCK)
            if not sock_path.exists():
                return ActionResult(ok=False, module=self.id, action=action, message="Tailscale socket not mounted.")
            enabled = bool(payload.get("enabled", True))
            target_port = int(payload.get("port", 8420))
            https_port = int(payload.get("https_port", 443 if target_port == 8420 else target_port))
            clear_all = bool(payload.get("clear_all", False))
            try:
                transport = httpx.AsyncHTTPTransport(uds=str(sock_path))
                async with httpx.AsyncClient(transport=transport, base_url="http://local-tailscaled.sock", timeout=5.0) as client:
                    if clear_all:
                        r = await client.post("/localapi/v0/serve-config", json={})
                        ok = r.status_code < 400
                        updated_ids = self._sync_service_urls_for_https(0, 0, None, enabled=False, clear_all=True) if ok else []
                        return ActionResult(
                            ok=ok,
                            module=self.id,
                            action=action,
                            message="All Tailscale HTTPS Serve routes cleared." if ok else f"Tailscale serve error (HTTP {r.status_code}): {r.text[:200]}",
                            data={"updated_service_ids": updated_ids},
                        )

                    st_r = await client.get("/localapi/v0/status")
                    st = st_r.json() if st_r.status_code == 200 else {}
                    dns_clean = str((st.get("Self") or {}).get("DNSName", "")).rstrip(".")
                    if not dns_clean:
                        return ActionResult(ok=False, module=self.id, action=action, message="Tailscale MagicDNS name not found.")

                    cur_r = await client.get("/localapi/v0/serve-config")
                    cur_cfg = (cur_r.json() or {}) if cur_r.status_code == 200 else {}
                    tcp_map = dict(cur_cfg.get("TCP") or {})
                    web_map = dict(cur_cfg.get("Web") or {})
                    hp_key = f"{dns_clean}:{https_port}"

                    if enabled:
                        tcp_map[str(https_port)] = {"HTTPS": True}
                        web_map[hp_key] = {
                            "Handlers": {
                                "/": {"Proxy": f"http://127.0.0.1:{target_port}"}
                            }
                        }
                    else:
                        tcp_map.pop(str(https_port), None)
                        web_map.pop(hp_key, None)

                    new_cfg: dict[str, Any] = {}
                    if tcp_map:
                        new_cfg["TCP"] = tcp_map
                    if web_map:
                        new_cfg["Web"] = web_map

                    r = await client.post("/localapi/v0/serve-config", json=new_cfg)
                    ok = r.status_code < 400
                    url = f"https://{dns_clean}" if https_port == 443 else f"https://{dns_clean}:{https_port}"
                    updated_ids = (
                        self._sync_service_urls_for_https(target_port, https_port, url, enabled=enabled)
                        if ok
                        else []
                    )
                    return ActionResult(
                        ok=ok,
                        module=self.id,
                        action=action,
                        message=(
                            (f"Tailscale HTTPS enabled at {url} → localhost:{target_port}" if enabled else f"Removed Tailscale HTTPS route on port {https_port}.")
                            if ok
                            else f"Tailscale serve error (HTTP {r.status_code}): {r.text[:200]}"
                        ),
                        data={"https_url": url if enabled else None, "updated_service_ids": updated_ids},
                    )
            except Exception as exc:
                return ActionResult(ok=False, module=self.id, action=action, message=f"Tailscale serve failed: {exc}")

        if action == "save_tailscale_api_key":
            if not self.db:
                return ActionResult(ok=False, module=self.id, action=action, message="Database unavailable.")
            api_key = str(payload.get("api_key") or "").strip()
            if not api_key:
                self.db.delete_kv("tailscale_api_key")
                return ActionResult(ok=True, module=self.id, action=action, message="Tailscale API key removed.")
            self.db.set_kv("tailscale_api_key", api_key)
            return ActionResult(ok=True, module=self.id, action=action, message="Tailscale API key saved securely.")

        if action == "fetch_tailscale_acl":
            if not self.db:
                return ActionResult(ok=False, module=self.id, action=action, message="Database unavailable.")
            api_key = self.db.get_kv("tailscale_api_key")
            if not api_key:
                return ActionResult(ok=False, module=self.id, action=action, message="Save a Tailscale API key first.")
            try:
                async with httpx.AsyncClient(timeout=10.0) as client:
                    r = await client.get(
                        "https://api.tailscale.com/api/v2/tailnet/-/acl",
                        headers={"Authorization": f"Bearer {api_key}", "Accept": "application/hujson"},
                    )
                    if r.status_code >= 400:
                        return ActionResult(
                            ok=False,
                            module=self.id,
                            action=action,
                            message=f"Tailscale API error (HTTP {r.status_code}): {r.text[:200]}",
                        )
                    return ActionResult(
                        ok=True,
                        module=self.id,
                        action=action,
                        message="Fetched live Tailscale ACL policy.",
                        data={"policy": r.text},
                    )
            except Exception as exc:
                return ActionResult(ok=False, module=self.id, action=action, message=f"Tailscale API request failed: {exc}")

        if action == "apply_tailscale_acl":
            if not self.db:
                return ActionResult(ok=False, module=self.id, action=action, message="Database unavailable.")
            api_key = self.db.get_kv("tailscale_api_key")
            if not api_key:
                return ActionResult(ok=False, module=self.id, action=action, message="Save a Tailscale API key first.")
            policy_text = str(payload.get("policy") or "").strip()
            if not policy_text:
                return ActionResult(ok=False, module=self.id, action=action, message="ACL policy cannot be empty.")
            try:
                async with httpx.AsyncClient(timeout=12.0) as client:
                    r = await client.post(
                        "https://api.tailscale.com/api/v2/tailnet/-/acl",
                        headers={
                            "Authorization": f"Bearer {api_key}",
                            "Content-Type": "application/hujson",
                            "Accept": "application/hujson",
                        },
                        content=policy_text.encode("utf-8"),
                    )
                    if r.status_code >= 400:
                        return ActionResult(
                            ok=False,
                            module=self.id,
                            action=action,
                            message=f"Tailscale rejected ACL policy (HTTP {r.status_code}): {r.text[:260]}",
                        )
                    return ActionResult(
                        ok=True,
                        module=self.id,
                        action=action,
                        message="Tailscale ACL policy applied to your Tailnet!",
                        data={"policy": r.text},
                    )
            except Exception as exc:
                return ActionResult(ok=False, module=self.id, action=action, message=f"Failed to apply ACL policy: {exc}")

        if action == "restart_vpn":
            client = self._docker_client()
            if not client:
                return ActionResult(ok=False, module=self.id, action=action, message="Docker socket unavailable.")
            try:
                c = client.containers.get("gluetun")
                c.restart(timeout=15)
                return ActionResult(ok=True, module=self.id, action=action, message="ProtonVPN (Gluetun) restarted.")
            except Exception as exc:
                return ActionResult(ok=False, module=self.id, action=action, message=f"Failed to restart Gluetun: {exc}")
            finally:
                client.close()

        return ActionResult(
            ok=False,
            module=self.id,
            action=action,
            message=f"Unsupported security action: {action}",
        )

    def _sync_service_urls_for_https(
        self,
        target_port: int,
        https_port: int,
        https_url: str | None,
        enabled: bool,
        clear_all: bool = False,
    ) -> list[str]:
        """Automatically update/populate custom_services.yaml external URLs when Tailscale HTTPS is toggled."""
        services = load_custom_services(self.settings.custom_services_path)
        updated_ids: list[str] = []
        changed = False

        def _url_port(raw_url: str | None) -> int | None:
            raw = str(raw_url or "").strip()
            if not raw:
                return None
            try:
                p = urlparse(raw)
                if p.port:
                    return int(p.port)
                if p.scheme == "https":
                    return 443
                if p.scheme == "http":
                    return 80
            except Exception:
                pass
            return None

        if clear_all:
            for svc in services:
                ext = str(svc.get("url") or "").strip()
                if ext.lower().startswith("https://") and ".ts.net" in ext.lower():
                    svc["url"] = ""
                    updated_ids.append(str(svc.get("id", "")))
                    changed = True
            if changed:
                save_custom_services(services, self.settings.custom_services_path)
            return updated_ids

        if target_port == self.settings.port:
            return []

        if not enabled:
            for svc in services:
                ext = str(svc.get("url") or "").strip()
                if not ext:
                    continue
                if ".ts.net" in ext.lower() and (_url_port(ext) == https_port or (https_url and ext == https_url)):
                    svc["url"] = ""
                    updated_ids.append(str(svc.get("id", "")))
                    changed = True
            if changed:
                save_custom_services(services, self.settings.custom_services_path)
            return updated_ids

        if not https_url:
            return []

        matched = False
        for svc in services:
            sid = str(svc.get("id") or "").lower()
            ep = KNOWN_ENDPOINTS.get(sid)
            ext_port = _url_port(svc.get("url"))
            int_port = _url_port(svc.get("internal_url"))
            ep_port = int(ep["port"]) if ep and ep.get("port") else None
            if target_port in (ext_port, int_port, ep_port):
                matched = True
                svc["url"] = https_url
                cur_internal = str(svc.get("internal_url") or "").strip()
                if (not cur_internal or ".ts.net" in cur_internal.lower()) and ep:
                    svc["internal_url"] = f"{ep['scheme']}://{ep['host']}:{ep['port']}"
                updated_ids.append(str(svc.get("id", sid)))
                changed = True

        if not matched:
            ep_match = next(
                ((k, v) for k, v in KNOWN_ENDPOINTS.items() if int(v.get("port", 0)) == target_port),
                None,
            )
            if ep_match:
                sid, ep = ep_match
                services.append({
                    "id": sid,
                    "name": ep["name"],
                    "category": "Container",
                    "url": https_url,
                    "internal_url": f"{ep['scheme']}://{ep['host']}:{ep['port']}",
                })
                updated_ids.append(sid)
                changed = True
            else:
                client = self._docker_client()
                if client is not None:
                    try:
                        for c in client.containers.list(all=True):
                            ports_map = (c.attrs.get("NetworkSettings") or {}).get("Ports") or {}
                            for cport_key, bindings in ports_map.items():
                                if not bindings:
                                    continue
                                for b in bindings:
                                    if str(b.get("HostPort") or "") == str(target_port):
                                        cport = str(cport_key).split("/")[0]
                                        cname = c.name
                                        services.append({
                                            "id": cname.lower(),
                                            "name": cname,
                                            "category": "Container",
                                            "url": https_url,
                                            "internal_url": f"http://{cname}:{cport}",
                                        })
                                        updated_ids.append(cname.lower())
                                        changed = True
                                        break
                                if changed:
                                    break
                            if changed:
                                break
                    except Exception:
                        pass
                    finally:
                        try:
                            client.close()
                        except Exception:
                            pass

        if changed:
            save_custom_services(services, self.settings.custom_services_path)
        return updated_ids
