from __future__ import annotations

import asyncio
import os
import shutil
import socket
import subprocess
from pathlib import Path
from typing import Any

import httpx
import psutil

from app.core.config import Settings, create_docker_client
from app.core.db import AgentDB


DEFAULT_TECHNITIUM_URL = "http://localhost:5380"
TECHNITIUM_CONTAINER_NAME = "technitium"
TECHNITIUM_IMAGE = "technitium/dns-server:latest"
TECHNITIUM_CONFIG_VOLUME = "/home/serverfloor/server/configs/technitium:/etc/dns"
TECHNITIUM_DEFAULT_ENV = {
    "DNS_SERVER_RECURSION": "AllowOnlyForPrivateNetworks",
    "TZ": os.getenv("TZ", "America/Edmonton"),
}


class TechnitiumService:
    """Async client + Docker lifecycle + pre-flight helper for Technitium DNS Server v15+."""

    def __init__(self, settings: Settings, db: AgentDB | None = None) -> None:
        self.settings = settings
        self.db = db

    # ------------------------------------------------------------------
    # Configuration helpers (env + optional persisted KV overrides)
    # ------------------------------------------------------------------
    def get_url(self) -> str:
        if self.db is not None:
            saved = self.db.get_kv("technitium_url")
            if saved and saved.strip():
                return saved.strip().rstrip("/")
        return (self.settings.technitium_url or DEFAULT_TECHNITIUM_URL).strip().rstrip("/")

    def get_token(self) -> str | None:
        if self.db is not None:
            saved = self.db.get_kv("technitium_api_token")
            if saved and saved.strip():
                return saved.strip()
        tok = (self.settings.technitium_api_token or "").strip()
        return tok or None

    def get_default_node(self) -> str | None:
        if self.db is not None:
            saved = self.db.get_kv("technitium_default_node")
            if saved is not None:
                return saved.strip() or None
        node = (self.settings.technitium_default_node or "").strip()
        return node or None

    def update_config(
        self,
        *,
        url: str | None = None,
        api_token: str | None = None,
        clear_token: bool = False,
        default_node: str | None = None,
    ) -> dict[str, Any]:
        if url is not None:
            cleaned_url = url.strip().rstrip("/") or DEFAULT_TECHNITIUM_URL
            self.settings.technitium_url = cleaned_url
            if self.db is not None:
                self.db.set_kv("technitium_url", cleaned_url)
        if clear_token:
            self.settings.technitium_api_token = None
            if self.db is not None:
                self.db.delete_kv("technitium_api_token")
        elif api_token is not None and api_token.strip():
            cleaned_tok = api_token.strip()
            self.settings.technitium_api_token = cleaned_tok
            if self.db is not None:
                self.db.set_kv("technitium_api_token", cleaned_tok)
        if default_node is not None:
            cleaned_node = default_node.strip() or None
            self.settings.technitium_default_node = cleaned_node
            if self.db is not None:
                if cleaned_node:
                    self.db.set_kv("technitium_default_node", cleaned_node)
                else:
                    self.db.delete_kv("technitium_default_node")
        return self.public_config()

    def public_config(self) -> dict[str, Any]:
        token = self.get_token()
        return {
            "url": self.get_url(),
            "token_configured": bool(token),
            "token_preview": f"••••{token[-4:]}" if token and len(token) >= 4 else ("••••" if token else None),
            "default_node": self.get_default_node(),
        }

    # ------------------------------------------------------------------
    # HTTP envelope handling (Bearer header + ?token= fallback)
    # ------------------------------------------------------------------
    def _error_envelope(
        self,
        *,
        status: str,
        error: str,
        online: bool = False,
        configured: bool | None = None,
        http_status: int | None = None,
        details: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        return {
            "ok": False,
            "status": status,
            "configured": bool(self.get_token()) if configured is None else configured,
            "online": online,
            "error": error,
            "http_status": http_status,
            "response": None,
            "details": details or {},
        }

    def _clean_params(
        self,
        params: dict[str, Any] | None,
        node: str | None = None,
    ) -> dict[str, str]:
        cleaned: dict[str, str] = {}
        if params:
            for key, value in params.items():
                if value is None:
                    continue
                if isinstance(value, bool):
                    cleaned[key] = "true" if value else "false"
                elif isinstance(value, (list, tuple)):
                    cleaned[key] = ",".join(str(item) for item in value if item is not None)
                else:
                    cleaned[key] = str(value)
        effective_node = (node or "").strip() or self.get_default_node()
        if effective_node and "node" not in cleaned:
            cleaned["node"] = effective_node
        return cleaned

    def _parse_json_envelope(
        self,
        data: Any,
        *,
        http_status: int,
    ) -> dict[str, Any]:
        if not isinstance(data, dict):
            return {
                "ok": True,
                "status": "ok",
                "configured": True,
                "online": True,
                "error": None,
                "http_status": http_status,
                "response": data,
            }

        raw_status = str(data.get("status") or "").strip().lower()
        if raw_status == "ok":
            return {
                "ok": True,
                "status": "ok",
                "configured": True,
                "online": True,
                "error": None,
                "http_status": http_status,
                "response": data.get("response", {}),
                "server": data.get("server"),
            }
        if raw_status == "invalid-token":
            msg = str(data.get("errorMessage") or "Technitium API token is invalid or expired.")
            return self._error_envelope(
                status="invalid-token",
                error=msg,
                online=True,
                configured=True,
                http_status=http_status,
            )
        if raw_status == "2fa-required":
            msg = str(data.get("errorMessage") or "Technitium requires 2FA verification. Use a non-expiring API token.")
            return self._error_envelope(
                status="2fa-required",
                error=msg,
                online=True,
                configured=True,
                http_status=http_status,
            )
        if raw_status == "error":
            err_msg = str(data.get("errorMessage") or "Technitium returned an error.")
            inner = data.get("innerErrorMessage")
            if inner:
                err_msg = f"{err_msg} ({inner})"
            return self._error_envelope(
                status="error",
                error=err_msg,
                online=True,
                configured=True,
                http_status=http_status,
                details={"stackTrace": data.get("stackTrace")} if data.get("stackTrace") else {},
            )

        # Unwrap {"response": {...}} even if a Technitium payload omits the top-level "status" key
        if not raw_status and isinstance(data.get("response"), dict):
            return {
                "ok": True,
                "status": "ok",
                "configured": True,
                "online": True,
                "error": None,
                "http_status": http_status,
                "response": data["response"],
                "server": data.get("server"),
            }

        # Some endpoints (e.g., Prometheus/JSON metrics) may not wrap in {status, response}
        return {
            "ok": True,
            "status": "ok",
            "configured": True,
            "online": True,
            "error": None,
            "http_status": http_status,
            "response": data,
        }

    async def api_call(
        self,
        endpoint: str,
        *,
        method: str = "GET",
        params: dict[str, Any] | None = None,
        data: dict[str, Any] | None = None,
        files: dict[str, Any] | None = None,
        node: str | None = None,
        timeout: float = 15.0,
        require_token: bool = True,
    ) -> dict[str, Any]:
        token = self.get_token()
        if require_token and not token:
            return self._error_envelope(
                status="unconfigured",
                error="TECHNITIUM_API_TOKEN is not configured. Set TECHNITIUM_API_TOKEN or enter an API token in the Technitium DNS panel.",
                online=False,
                configured=False,
            )

        base_url = self.get_url()
        rel = endpoint if endpoint.startswith("/") else f"/{endpoint}"
        url = f"{base_url}{rel}"
        query = self._clean_params(params, node=node)
        form_data = self._clean_params(data, node=None) if data is not None else None

        async def _send(use_query_token: bool) -> httpx.Response:
            headers: dict[str, str] = {"Accept": "application/json"}
            req_query = dict(query)
            if token:
                if use_query_token:
                    req_query["token"] = token
                else:
                    headers["Authorization"] = f"Bearer {token}"
            async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
                return await client.request(
                    method=method.upper(),
                    url=url,
                    params=req_query or None,
                    data=form_data,
                    files=files,
                    headers=headers,
                )

        try:
            resp = await _send(use_query_token=False)
            parsed_body: Any = None
            content_type = (resp.headers.get("content-type") or "").lower()
            if "json" in content_type or resp.text.lstrip().startswith(("{", "[")):
                try:
                    parsed_body = resp.json()
                except Exception:
                    parsed_body = None

            # Automatic ?token= fallback when Bearer auth is rejected with invalid-token or 401/403
            needs_fallback = token and (
                resp.status_code in (401, 403)
                or (
                    isinstance(parsed_body, dict)
                    and str(parsed_body.get("status") or "").strip().lower() == "invalid-token"
                )
            )
            if needs_fallback:
                resp = await _send(use_query_token=True)
                content_type = (resp.headers.get("content-type") or "").lower()
                parsed_body = None
                if "json" in content_type or resp.text.lstrip().startswith(("{", "[")):
                    try:
                        parsed_body = resp.json()
                    except Exception:
                        parsed_body = None

            if parsed_body is not None:
                return self._parse_json_envelope(parsed_body, http_status=resp.status_code)

            if resp.status_code >= 400:
                return self._error_envelope(
                    status="http-error",
                    error=f"Technitium returned HTTP {resp.status_code}: {resp.text[:300]}",
                    online=True,
                    configured=bool(token),
                    http_status=resp.status_code,
                )

            return {
                "ok": True,
                "status": "ok",
                "configured": bool(token),
                "online": True,
                "error": None,
                "http_status": resp.status_code,
                "response": {"text": resp.text, "content_type": content_type},
            }
        except httpx.TimeoutException:
            return self._error_envelope(
                status="timeout",
                error=f"Timed out connecting to Technitium DNS at {base_url}.",
                online=False,
            )
        except httpx.ConnectError:
            return self._error_envelope(
                status="offline",
                error=f"Technitium DNS is offline or unreachable at {base_url}.",
                online=False,
            )
        except httpx.HTTPError as exc:
            return self._error_envelope(
                status="offline",
                error=f"Failed to contact Technitium DNS at {base_url}: {exc}",
                online=False,
            )
        except Exception as exc:
            return self._error_envelope(
                status="error",
                error=f"Unexpected Technitium client error: {exc}",
                online=False,
            )

    async def api_binary(
        self,
        endpoint: str,
        *,
        params: dict[str, Any] | None = None,
        node: str | None = None,
        timeout: float = 30.0,
    ) -> tuple[bytes | None, str | None, str | None, dict[str, Any] | None]:
        """Fetch raw binary/text export (backup zip, zone export, log download) with Bearer + ?token= fallback."""
        token = self.get_token()
        if not token:
            return (
                None,
                None,
                None,
                self._error_envelope(
                    status="unconfigured",
                    error="TECHNITIUM_API_TOKEN is not configured.",
                    online=False,
                    configured=False,
                ),
            )

        base_url = self.get_url()
        rel = endpoint if endpoint.startswith("/") else f"/{endpoint}"
        url = f"{base_url}{rel}"
        query = self._clean_params(params, node=node)

        async def _send(use_query_token: bool) -> httpx.Response:
            headers: dict[str, str] = {}
            req_query = dict(query)
            if use_query_token:
                req_query["token"] = token
            else:
                headers["Authorization"] = f"Bearer {token}"
            async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
                return await client.get(url, params=req_query or None, headers=headers)

        try:
            resp = await _send(use_query_token=False)
            ctype = (resp.headers.get("content-type") or "").lower()
            is_json_err = False
            if "json" in ctype:
                try:
                    j = resp.json()
                    if isinstance(j, dict) and str(j.get("status") or "").lower() in {"invalid-token", "2fa-required", "error"}:
                        is_json_err = True
                        if str(j.get("status") or "").lower() == "invalid-token":
                            resp = await _send(use_query_token=True)
                            ctype = (resp.headers.get("content-type") or "").lower()
                            is_json_err = False
                except Exception:
                    pass
            elif resp.status_code in (401, 403):
                resp = await _send(use_query_token=True)
                ctype = (resp.headers.get("content-type") or "").lower()

            if "json" in ctype:
                try:
                    j = resp.json()
                    if isinstance(j, dict) and str(j.get("status") or "").lower() in {"invalid-token", "2fa-required", "error"}:
                        return None, None, None, self._parse_json_envelope(j, http_status=resp.status_code)
                except Exception:
                    pass

            if resp.status_code >= 400 or is_json_err:
                return (
                    None,
                    None,
                    None,
                    self._error_envelope(
                        status="http-error",
                        error=f"Technitium returned HTTP {resp.status_code} for {endpoint}.",
                        online=True,
                        http_status=resp.status_code,
                    ),
                )

            cd = resp.headers.get("content-disposition")
            return resp.content, ctype or "application/octet-stream", cd, None
        except httpx.TimeoutException:
            return (
                None,
                None,
                None,
                self._error_envelope(status="timeout", error=f"Timed out downloading from {base_url}.", online=False),
            )
        except httpx.HTTPError as exc:
            return (
                None,
                None,
                None,
                self._error_envelope(status="offline", error=f"Technitium DNS is offline: {exc}", online=False),
            )

    # ------------------------------------------------------------------
    # Pre-flight: Host port 53 & systemd-resolved check
    # ------------------------------------------------------------------
    def check_port_53_preflight(self) -> dict[str, Any]:
        listeners: list[dict[str, Any]] = []
        systemd_resolved_active = False
        port_53_in_use = False
        technitium_owns_53 = False

        # 1. Inspect systemd-resolved status if systemctl exists
        if shutil.which("systemctl"):
            try:
                proc = subprocess.run(
                    ["systemctl", "is-active", "systemd-resolved"],
                    capture_output=True,
                    text=True,
                    timeout=3,
                )
                if proc.returncode == 0 and proc.stdout.strip() == "active":
                    systemd_resolved_active = True
            except Exception:
                pass

        # 2. Check /etc/resolv.conf for 127.0.0.53 stub listener
        resolv_stub = False
        try:
            resolv = Path("/etc/resolv.conf")
            if resolv.exists():
                text = resolv.read_text(encoding="utf-8", errors="ignore")
                if "127.0.0.53" in text:
                    resolv_stub = True
        except Exception:
            pass

        # 3. Inspect port 53 bindings via ss (Linux) or psutil
        if shutil.which("ss"):
            try:
                proc = subprocess.run(
                    ["ss", "-tulpn", "sport = :53"],
                    capture_output=True,
                    text=True,
                    timeout=3,
                )
                if proc.returncode == 0:
                    for line in proc.stdout.splitlines()[1:]:
                        stripped = line.strip()
                        if not stripped:
                            continue
                        parts = stripped.split()
                        proto = parts[0] if len(parts) > 0 else "unknown"
                        local_addr = parts[4] if len(parts) > 4 else ""
                        proc_info = " ".join(parts[6:]) if len(parts) > 6 else ""
                        lower_proc = proc_info.lower()
                        if "systemd-resolve" in lower_proc or "127.0.0.53" in local_addr:
                            systemd_resolved_active = True
                        if "docker-proxy" in lower_proc or "technitium" in lower_proc:
                            technitium_owns_53 = True
                        listeners.append(
                            {
                                "protocol": proto,
                                "address": local_addr,
                                "process": proc_info or "unknown",
                            }
                        )
            except Exception:
                pass

        if not listeners:
            try:
                for conn in psutil.net_connections(kind="inet"):
                    if conn.laddr and conn.laddr.port == 53:
                        proc_name = "unknown"
                        if conn.pid:
                            try:
                                proc_name = psutil.Process(conn.pid).name()
                            except Exception:
                                proc_name = f"pid:{conn.pid}"
                        if "systemd-resolve" in proc_name.lower() or conn.laddr.ip == "127.0.0.53":
                            systemd_resolved_active = True
                        if "docker" in proc_name.lower() or "technitium" in proc_name.lower():
                            technitium_owns_53 = True
                        listeners.append(
                            {
                                "protocol": "tcp" if conn.type == socket.SOCK_STREAM else "udp",
                                "address": f"{conn.laddr.ip}:{conn.laddr.port}",
                                "process": proc_name,
                            }
                        )
            except Exception:
                pass

        if listeners or resolv_stub:
            port_53_in_use = True

        # Check if Technitium container is already running and owns port 53
        container_info = self.get_container_status()
        if container_info.get("running") and any("53" in str(p) for p in container_info.get("ports", [])):
            technitium_owns_53 = True

        conflict = systemd_resolved_active and not technitium_owns_53
        warning: str | None = None
        remediation: list[str] = []
        if conflict or (systemd_resolved_active and resolv_stub):
            warning = (
                "Host port 53 appears to be bound by systemd-resolved (stub listener 127.0.0.53). "
                "Technitium DNS cannot bind 0.0.0.0:53 until DNSStubListener is disabled."
            )
            remediation = [
                "sudo mkdir -p /etc/systemd/resolved.conf.d",
                "printf '[Resolve]\\nDNSStubListener=no\\n' | sudo tee /etc/systemd/resolved.conf.d/disable-stub.conf",
                "sudo ln -sf /run/systemd/resolve/resolv.conf /etc/resolv.conf",
                "sudo systemctl restart systemd-resolved",
            ]
        elif port_53_in_use and not technitium_owns_53:
            warning = "Host port 53 is currently in use by another process. Check listeners before deploying Technitium DNS."

        return {
            "ok": True,
            "port_53_in_use": port_53_in_use,
            "systemd_resolved_active": systemd_resolved_active,
            "resolv_stub_detected": resolv_stub,
            "technitium_owns_53": technitium_owns_53,
            "conflict": conflict,
            "listeners": listeners,
            "warning": warning,
            "remediation": remediation,
        }

    # ------------------------------------------------------------------
    # Tailscale IP helper (read-only; never modifies Tailscale Serve)
    # ------------------------------------------------------------------
    def detect_tailscale_info(self) -> dict[str, Any]:
        ts_ip: str | None = None
        hostname = socket.gethostname()
        if shutil.which("tailscale"):
            try:
                proc = subprocess.run(
                    ["tailscale", "ip", "-4"],
                    capture_output=True,
                    text=True,
                    timeout=3,
                )
                if proc.returncode == 0:
                    first = proc.stdout.strip().splitlines()[0].strip() if proc.stdout.strip() else ""
                    if first:
                        ts_ip = first
            except Exception:
                pass
        if not ts_ip:
            try:
                for iface, addrs in psutil.net_if_addrs().items():
                    for addr in addrs:
                        if addr.family == socket.AF_INET and addr.address.startswith("100."):
                            parts = addr.address.split(".")
                            if len(parts) == 4 and parts[1].isdigit() and 64 <= int(parts[1]) <= 127:
                                ts_ip = addr.address
                                break
                    if ts_ip:
                        break
            except Exception:
                pass
        return {
            "hostname": hostname or "nighthawk",
            "tailscale_ip": ts_ip,
            "note": (
                f"Add {ts_ip} as a Global Nameserver in the Tailscale Admin Console (DNS tab) "
                "and enable 'Override local DNS' to route all Tailnet devices through Technitium on nighthawk."
                if ts_ip
                else "Run `tailscale ip -4` on nighthawk and add that 100.x.y.z address under Tailscale Admin Console → DNS → Global Nameservers."
            ),
        }

    # ------------------------------------------------------------------
    # Docker lifecycle (deploy / start / stop / restart / status)
    # ------------------------------------------------------------------
    def _find_container(self, client: Any) -> Any | None:
        containers = client.containers.list(all=True)
        for c in containers:
            if str(c.name or "").lower() == TECHNITIUM_CONTAINER_NAME:
                return c
        for c in containers:
            attrs = getattr(c, "attrs", None) or {}
            img = str((attrs.get("Config") or {}).get("Image") or "").lower()
            if "technitium/dns-server" in img or "technitium" in str(c.name or "").lower():
                return c
        return None

    def get_container_status(self) -> dict[str, Any]:
        client = create_docker_client(self.settings, timeout=5)
        if not client:
            return {
                "docker_available": False,
                "exists": False,
                "running": False,
                "state": "unknown",
                "name": TECHNITIUM_CONTAINER_NAME,
                "image": TECHNITIUM_IMAGE,
                "ports": [],
            }
        try:
            c = self._find_container(client)
            if not c:
                return {
                    "docker_available": True,
                    "exists": False,
                    "running": False,
                    "state": "not_deployed",
                    "name": TECHNITIUM_CONTAINER_NAME,
                    "image": TECHNITIUM_IMAGE,
                    "ports": [],
                }
            attrs = c.attrs or {}
            state_obj = attrs.get("State") or {}
            pb = (attrs.get("HostConfig") or {}).get("PortBindings") or {}
            ports: list[str] = []
            for cport, bindings in pb.items():
                if isinstance(bindings, list) and bindings:
                    hp = (bindings[0] or {}).get("HostPort")
                    ports.append(f"{hp}->{cport}" if hp else str(cport))
                else:
                    ports.append(str(cport))
            return {
                "docker_available": True,
                "exists": True,
                "running": c.status == "running",
                "state": str(c.status or "unknown"),
                "status": str(state_obj.get("Status") or c.status or "unknown"),
                "id": c.short_id,
                "name": c.name,
                "image": str((attrs.get("Config") or {}).get("Image") or TECHNITIUM_IMAGE),
                "ports": ports,
            }
        except Exception as exc:
            return {
                "docker_available": False,
                "exists": False,
                "running": False,
                "state": "error",
                "error": str(exc),
                "name": TECHNITIUM_CONTAINER_NAME,
                "image": TECHNITIUM_IMAGE,
                "ports": [],
            }
        finally:
            try:
                client.close()
            except Exception:
                pass

    def docker_lifecycle_sync(self, action: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        action_clean = action.strip().lower()
        if action_clean not in {"start", "stop", "restart", "deploy"}:
            return {
                "ok": False,
                "status": "error",
                "error": f"Unsupported lifecycle action '{action}'. Use start, stop, restart, or deploy.",
            }

        client = create_docker_client(self.settings, timeout=60)
        if not client:
            return {
                "ok": False,
                "status": "docker_unavailable",
                "error": "Docker socket is not available on this host.",
            }

        try:
            existing = self._find_container(client)
            if action_clean in {"start", "stop", "restart"}:
                if not existing:
                    return {
                        "ok": False,
                        "status": "not_found",
                        "error": f"Container '{TECHNITIUM_CONTAINER_NAME}' is not deployed yet. Use Deploy first.",
                    }
                if action_clean == "start":
                    existing.start()
                elif action_clean == "stop":
                    existing.stop(timeout=15)
                elif action_clean == "restart":
                    existing.restart(timeout=15)
                existing.reload()
                return {
                    "ok": True,
                    "status": "ok",
                    "action": action_clean,
                    "message": f"Technitium DNS container {action_clean}ed successfully.",
                    "container": self.get_container_status(),
                }

            # action == "deploy"
            preflight = self.check_port_53_preflight()
            opts = payload or {}
            image = str(opts.get("image") or TECHNITIUM_IMAGE).strip()
            config_host_dir = str(opts.get("config_dir") or "/home/serverfloor/server/configs/technitium").strip()
            recursion = str(opts.get("recursion") or "AllowOnlyForPrivateNetworks").strip()
            web_port = int(opts.get("web_port") or 5380)
            dns_port = int(opts.get("dns_port") or 53)

            if existing:
                if existing.status != "running":
                    existing.start()
                    existing.reload()
                return {
                    "ok": True,
                    "status": "ok",
                    "action": "deploy",
                    "message": f"Technitium container '{existing.name}' already exists and is {existing.status}.",
                    "container": self.get_container_status(),
                    "preflight": preflight,
                }

            try:
                Path(config_host_dir).mkdir(parents=True, exist_ok=True)
            except Exception:
                pass

            client.images.pull(image)
            env_map = {
                **TECHNITIUM_DEFAULT_ENV,
                "DNS_SERVER_RECURSION": recursion,
            }
            created = client.containers.run(
                image=image,
                name=TECHNITIUM_CONTAINER_NAME,
                detach=True,
                restart_policy={"Name": "unless-stopped"},
                ports={
                    "5380/tcp": web_port,
                    "53/tcp": dns_port,
                    "53/udp": dns_port,
                },
                volumes={config_host_dir: {"bind": "/etc/dns", "mode": "rw"}},
                environment=env_map,
            )
            return {
                "ok": True,
                "status": "ok",
                "action": "deploy",
                "message": f"Deployed Technitium DNS container '{created.name}' ({image}).",
                "container": self.get_container_status(),
                "preflight": preflight,
            }
        except Exception as exc:
            return {
                "ok": False,
                "status": "docker_error",
                "error": f"Docker {action_clean} failed for technitium: {exc}",
                "container": self.get_container_status(),
            }
        finally:
            try:
                client.close()
            except Exception:
                pass

    async def docker_lifecycle(self, action: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        return await asyncio.to_thread(self.docker_lifecycle_sync, action, payload)
