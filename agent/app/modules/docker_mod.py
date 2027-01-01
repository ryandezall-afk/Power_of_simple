from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FuturesTimeoutError
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import shutil
import threading
from typing import Any

import docker
from docker.errors import DockerException, NotFound
from docker.types import DeviceRequest
import yaml

from app.core.config import create_docker_client
from app.core.models import ActionResult, CapabilityItem, ContainerInfo
from app.core.ttl_cache import TTLCache
from app.modules.base import AgentModule

HOST_SERVER_DIR = Path("/host_server")
HOST_SERVER_REAL_PREFIX = os.environ.get("POS_HOST_SERVER_PATH", "/srv/server").rstrip("/")


def is_gluetun_container(container: Any) -> bool:
    """Return True if a Docker container is a Gluetun VPN container (by image or name)."""
    name = str(getattr(container, "name", "") or "").lower()
    attrs = getattr(container, "attrs", None) or {}
    cfg_image = str((attrs.get("Config") or {}).get("Image") or "").lower()
    tags = []
    try:
        tags = [str(t).lower() for t in (container.image.tags or [])]
    except Exception:
        tags = []
    if "gluetun" in cfg_image or any("gluetun" in t for t in tags):
        return True
    return "gluetun" in name


def find_gluetun_container(client: docker.DockerClient, containers: list[Any] | None = None) -> Any | None:
    """Dynamically locate the deployed Gluetun VPN container without hardcoding its name."""
    all_c = containers if containers is not None else client.containers.list(all=True)
    matches = [c for c in all_c if is_gluetun_container(c)]
    if not matches:
        return None
    # Prefer running containers, then exact name 'gluetun' if present
    matches.sort(key=lambda c: (c.status != "running", str(c.name or "").lower() != "gluetun", str(c.name or "").lower()))
    return matches[0]


def get_compose_service_name(container: Any, compose_path: Path | None = None) -> str:
    """Resolve the Docker Compose service name for a container dynamically."""
    attrs = getattr(container, "attrs", None) or {}
    labels = (attrs.get("Config") or {}).get("Labels") or {}
    label_svc = str(labels.get("com.docker.compose.service") or "").strip()
    if label_svc:
        return label_svc
    cpath = compose_path or (HOST_SERVER_DIR / "docker-compose.yml")
    cname = str(getattr(container, "name", "") or "").strip()
    if cpath.exists():
        try:
            parsed = yaml.safe_load(cpath.read_text(encoding="utf-8")) or {}
            services = parsed.get("services") or {}
            if isinstance(services, dict):
                if cname in services:
                    return cname
                for svc_name, svc_def in services.items():
                    if isinstance(svc_def, dict) and str(svc_def.get("container_name") or "").strip() == cname:
                        return str(svc_name)
                if is_gluetun_container(container):
                    for svc_name, svc_def in services.items():
                        if isinstance(svc_def, dict) and "gluetun" in str(svc_def.get("image") or "").lower():
                            return str(svc_name)
        except Exception:
            pass
    return cname


def _is_valid_port_number(value: str) -> bool:
    return value.isdigit() and 1 <= int(value) <= 65535


def _normalize_port_protocol(raw_proto: Any) -> str | None:
    if raw_proto is None:
        return "tcp"
    proto = str(raw_proto).strip().lower()
    if not proto:
        return "tcp"
    if proto in ("tcp", "udp"):
        return proto
    return None


def _is_valid_exposed_port_key(key: str) -> bool:
    port_part, sep, proto_part = str(key or "").strip().partition("/")
    if not _is_valid_port_number(port_part):
        return False
    if sep and _normalize_port_protocol(proto_part) is None:
        return False
    return True


def parse_port_mappings(
    raw_ports: list[Any],
) -> tuple[dict[str, list[dict[str, str]]], list[str], list[str]]:
    """Parse explicit host-to-container port mappings for Docker PortBindings.

    Only accepts entries with an explicit host mapping:
    - dict with valid `host_port` and `container_port` (1..65535), optional `host_ip`,
      and optional `protocol` ('tcp' or 'udp').
    - string in `[host_ip:]host_port:container_port[/proto]` or
      `[host_ip:]host_port->container_port[/proto]` form.

    Bare exposed ports (`443/tcp`, `80/tcp`, `5380`) and invalid `*/0` entries
    (`53/0`, `5380/0`, `0:53`, `53:0`) are ignored.
    """
    port_bindings: dict[str, list[dict[str, str]]] = {}
    exposed_ports: list[str] = []
    compose_ports: list[str] = []

    for item in raw_ports:
        bind_ip = ""
        hp = ""
        cp = ""
        proto: str | None = None

        if isinstance(item, dict):
            hp = str(item.get("host_port") or "").strip()
            cp = str(item.get("container_port") or "").strip()
            bind_ip = str(item.get("host_ip") or "").strip()
            proto = _normalize_port_protocol(item.get("protocol"))
        elif isinstance(item, str):
            raw = item.strip()
            if not raw:
                continue
            if "/" in raw:
                port_part, proto_part = raw.rsplit("/", 1)
                proto = _normalize_port_protocol(proto_part)
            else:
                port_part = raw
                proto = "tcp"
            if proto is None:
                continue
            if "->" in port_part:
                left, right = port_part.split("->", 1)
                cp = right.strip()
                left = left.strip()
                if ":" in left:
                    bind_ip, hp = left.rsplit(":", 1)
                    bind_ip = bind_ip.strip().strip("[]")
                    hp = hp.strip()
                else:
                    hp = left
            elif ":" in port_part:
                parts = port_part.rsplit(":", 2)
                if len(parts) == 3:
                    bind_ip = parts[0].strip().strip("[]")
                    hp = parts[1].strip()
                    cp = parts[2].strip()
                elif len(parts) == 2:
                    hp = parts[0].strip()
                    cp = parts[1].strip()
            else:
                # Bare exposed port (e.g. "443/tcp", "80") without explicit host mapping
                continue
        else:
            continue

        if proto is None or not _is_valid_port_number(hp) or not _is_valid_port_number(cp):
            continue

        key = f"{cp}/{proto}"
        binding = {"HostIp": bind_ip, "HostPort": hp}
        existing_bindings = port_bindings.setdefault(key, [])
        if binding not in existing_bindings:
            existing_bindings.append(binding)
        if key not in exposed_ports:
            exposed_ports.append(key)

        suffix = "/udp" if proto == "udp" else ""
        prefix = f"{bind_ip}:" if bind_ip and bind_ip != "0.0.0.0" else ""
        compose_entry = f"{prefix}{hp}:{cp}{suffix}"
        if compose_entry not in compose_ports:
            compose_ports.append(compose_entry)

    return port_bindings, exposed_ports, compose_ports


def detect_container_port(container: Any, default_port: int | None = None) -> int | None:
    """Detect a container's listening port from CLI --port, ExposedPorts, or PortBindings."""
    attrs = getattr(container, "attrs", None) or {}
    cfg = attrs.get("Config") or {}
    cmd = cfg.get("Cmd") or []
    if isinstance(cmd, list):
        for idx, tok in enumerate(cmd):
            t = str(tok)
            if t == "--port" and idx + 1 < len(cmd) and str(cmd[idx + 1]).isdigit():
                return int(cmd[idx + 1])
            if t.startswith("--port=") and t.split("=", 1)[1].isdigit():
                return int(t.split("=", 1)[1])
    exposed = list((cfg.get("ExposedPorts") or {}).keys())
    for ep in exposed:
        num = str(ep).split("/", 1)[0]
        if num.isdigit():
            return int(num)
    pb = ((attrs.get("HostConfig") or {}).get("PortBindings") or {})
    for ep in pb.keys():
        num = str(ep).split("/", 1)[0]
        if num.isdigit():
            return int(num)
    return default_port


def resolve_mapped_host_port(container: Any, container_port: int | None = None) -> int | None:
    """Resolve the host port bound to container_port (or first bound port) on a container."""
    attrs = getattr(container, "attrs", None) or {}
    pb = (attrs.get("HostConfig") or {}).get("PortBindings") or {}
    if container_port is not None:
        for key in (f"{container_port}/tcp", f"{container_port}/udp"):
            bindings = pb.get(key)
            if isinstance(bindings, list) and bindings:
                hp = str((bindings[0] or {}).get("HostPort") or "").strip()
                if hp.isdigit():
                    return int(hp)
    for bindings in pb.values():
        if isinstance(bindings, list) and bindings:
            hp = str((bindings[0] or {}).get("HostPort") or "").strip()
            if hp.isdigit():
                return int(hp)
    return None


def _detect_host_lan_ip() -> str | None:
    """Best-effort detection of a non-loopback LAN IP from the host/container route."""
    import socket

    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            ip = s.getsockname()[0]
            if ip and not ip.startswith("127.") and not ip.startswith("172."):
                return ip
    except Exception:
        pass
    return None


def _calc_cpu_percent(stats: dict[str, Any]) -> float | None:
    """Return container CPU usage as a percentage of total host CPU capacity (0-100%)."""
    try:
        cpu_stats = stats["cpu_stats"]
        precpu_stats = stats["precpu_stats"]
        cpu_delta = cpu_stats["cpu_usage"]["total_usage"] - precpu_stats["cpu_usage"]["total_usage"]
        system_delta = cpu_stats["system_cpu_usage"] - precpu_stats["system_cpu_usage"]
        if system_delta > 0 and cpu_delta >= 0:
            return round((cpu_delta / system_delta) * 100.0, 2)
    except (KeyError, TypeError, ZeroDivisionError):
        return None
    return None


def _calc_memory_mb(stats: dict[str, Any]) -> tuple[float | None, float | None]:
    try:
        mem = stats["memory_stats"]
        usage = mem.get("usage", 0)
        cache = mem.get("stats", {}).get("inactive_file", 0) or mem.get("stats", {}).get("cache", 0)
        used = max(0, usage - cache)
        limit = mem.get("limit", 0)
        return (
            round(used / (1024 * 1024), 1),
            round(limit / (1024 * 1024), 1) if limit else None,
        )
    except (KeyError, TypeError):
        return None, None


def _format_uptime(started_at: str | None) -> str | None:
    if not started_at or started_at.startswith("0001-01-01"):
        return None
    try:
        clean = started_at.split(".")[0].rstrip("Z")
        dt = datetime.fromisoformat(clean).replace(tzinfo=timezone.utc)
        delta = datetime.now(timezone.utc) - dt
        secs = int(max(0, delta.total_seconds()))
        days, rem = divmod(secs, 86400)
        hours, rem = divmod(rem, 3600)
        mins, _ = divmod(rem, 60)
        if days > 0:
            return f"{days}d {hours}h"
        if hours > 0:
            return f"{hours}h {mins}m"
        return f"{mins}m"
    except Exception:
        return None


class DockerModule(AgentModule):
    id = "docker"
    name = "Containers"
    description = "Monitor container stats, logs, and control Start/Stop/Restart."

    _STATS_CACHE_TTL_SEC = 8.0
    _META_CACHE_TTL_SEC = 5.0
    _MAX_STALE_SEC = 60.0
    _PER_CONTAINER_STATS_TIMEOUT_SEC = 3.5

    def __init__(self, settings: Any) -> None:
        super().__init__(settings)
        self._cache = TTLCache()
        self._refresh_lock = threading.Lock()
        self._refreshing_keys: set[str] = set()

    def invalidate_cache(self) -> None:
        self._cache.clear()

    def _client(self) -> docker.DockerClient | None:
        client = create_docker_client(self.settings, timeout=5)
        if not client:
            return None
        try:
            client.ping()
            return client
        except Exception:
            try:
                client.close()
            except Exception:
                pass
            return None

    def _capability_sync(self) -> CapabilityItem:
        cached_meta = self._cache.get_fresh("containers:meta", 15.0)
        if cached_meta is not None:
            running = sum(1 for c in cached_meta if c.state == "running")
            return CapabilityItem(
                id=self.id,
                name=self.name,
                description=self.description,
                enabled=True,
                configured=True,
                details={"total": len(cached_meta), "running": running},
            )
        client = self._client()
        if not client:
            return CapabilityItem(
                id=self.id,
                name=self.name,
                description=self.description,
                enabled=False,
                configured=False,
                details={"reason": "Docker socket not available"},
            )
        try:
            containers = client.containers.list(all=True)
            running = sum(1 for c in containers if c.status == "running")
            return CapabilityItem(
                id=self.id,
                name=self.name,
                description=self.description,
                enabled=True,
                configured=True,
                details={"total": len(containers), "running": running},
            )
        finally:
            client.close()

    async def capability(self) -> CapabilityItem:
        return await asyncio.to_thread(self._capability_sync)

    def _trigger_background_refresh(self, include_stats: bool) -> None:
        cache_key = "containers:stats" if include_stats else "containers:meta"
        with self._refresh_lock:
            if cache_key in self._refreshing_keys:
                return
            self._refreshing_keys.add(cache_key)

        def _worker() -> None:
            try:
                self._fetch_containers_uncached(include_stats=include_stats)
            except Exception:
                pass
            finally:
                with self._refresh_lock:
                    self._refreshing_keys.discard(cache_key)

        threading.Thread(target=_worker, daemon=True).start()

    def list_containers(self, include_stats: bool = True, *, force_refresh: bool = False) -> list[ContainerInfo]:
        cache_key = "containers:stats" if include_stats else "containers:meta"
        ttl = self._STATS_CACHE_TTL_SEC if include_stats else self._META_CACHE_TTL_SEC
        if not force_refresh:
            cached, is_fresh = self._cache.get(cache_key, ttl, max_stale_seconds=self._MAX_STALE_SEC)
            if cached is not None:
                if not is_fresh:
                    self._trigger_background_refresh(include_stats=include_stats)
                return cached
            if not include_stats:
                stats_cached, stats_fresh = self._cache.get(
                    "containers:stats", self._STATS_CACHE_TTL_SEC, max_stale_seconds=self._MAX_STALE_SEC
                )
                if stats_cached is not None:
                    if not stats_fresh:
                        self._trigger_background_refresh(include_stats=True)
                    return stats_cached
        return self._fetch_containers_uncached(include_stats=include_stats)

    def _fetch_containers_uncached(self, include_stats: bool = True) -> list[ContainerInfo]:
        client = self._client()
        if not client:
            return []
        result: list[ContainerInfo] = []
        try:
            containers = client.containers.list(all=True)
            gluetun_containers = [c for c in containers if is_gluetun_container(c)]
            gluetun_refs: set[str] = set()
            for gc in gluetun_containers:
                gluetun_refs.add(f"container:{gc.id}")
                gluetun_refs.add(f"container:{gc.short_id}")
                gluetun_refs.add(f"container:{gc.name}")
                gluetun_refs.add(f"service:{gc.name}")
                svc_n = get_compose_service_name(gc)
                if svc_n:
                    gluetun_refs.add(f"service:{svc_n}")
                    gluetun_refs.add(f"container:{svc_n}")

            def _fetch_stats(container: Any) -> tuple[float | None, float | None, float | None]:
                if not include_stats or container.status != "running":
                    return None, None, None
                try:
                    stats = container.stats(stream=False)
                    cpu_pct = _calc_cpu_percent(stats)
                    mem_mb, mem_lim = _calc_memory_mb(stats)
                    return cpu_pct, mem_mb, mem_lim
                except Exception:
                    return None, None, None

            stats_results: list[tuple[float | None, float | None, float | None]]
            if include_stats and containers:
                pool = ThreadPoolExecutor(max_workers=min(16, len(containers)))
                futures = [pool.submit(_fetch_stats, c) for c in containers]
                stats_results = []
                for fut in futures:
                    try:
                        stats_results.append(fut.result(timeout=self._PER_CONTAINER_STATS_TIMEOUT_SEC))
                    except (FuturesTimeoutError, Exception):
                        stats_results.append((None, None, None))
                pool.shutdown(wait=False, cancel_futures=True)
            else:
                stats_results = [(None, None, None)] * len(containers)

            for c, (cpu_pct, mem_mb, mem_lim) in zip(containers, stats_results):
                attrs = c.attrs or {}
                state_obj = attrs.get("State", {})
                started_at = state_obj.get("StartedAt")
                ports_map = attrs.get("NetworkSettings", {}).get("Ports") or {}
                mapped_ports: list[str] = []
                exposed_only_ports: list[str] = []
                seen_ports: set[str] = set()
                for container_port, bindings in ports_map.items():
                    cp_str = str(container_port or "").strip()
                    if not _is_valid_exposed_port_key(cp_str):
                        continue
                    if bindings:
                        for b in bindings:
                            host_port = str(b.get("HostPort") or "").strip()
                            if not _is_valid_port_number(host_port):
                                continue
                            host_ip = str(b.get("HostIp") or "").strip()
                            if host_ip and host_ip not in ("0.0.0.0", "::"):
                                entry = f"{host_ip}:{host_port}->{cp_str}"
                            else:
                                entry = f"{host_port}->{cp_str}"
                            if entry not in seen_ports:
                                seen_ports.add(entry)
                                mapped_ports.append(entry)
                    else:
                        if cp_str not in seen_ports:
                            seen_ports.add(cp_str)
                            exposed_only_ports.append(cp_str)
                ports = mapped_ports + exposed_only_ports

                mounts = [
                    {
                        "source": m.get("Source", ""),
                        "destination": m.get("Destination", ""),
                        "mode": m.get("Mode", ""),
                    }
                    for m in (attrs.get("Mounts") or [])
                ]

                cfg_image = str((attrs.get("Config") or {}).get("Image") or "").strip()
                if cfg_image:
                    image_name = cfg_image
                else:
                    try:
                        image_tags = c.image.tags if c.image and c.image.tags else ["unknown"]
                        image_name = image_tags[0]
                    except Exception:
                        image_name = "unknown"
                host_cfg = attrs.get("HostConfig") or {}
                nano_cpus = host_cfg.get("NanoCpus") or 0
                cpu_quota = host_cfg.get("CpuQuota") or 0
                cpu_period = host_cfg.get("CpuPeriod") or 100000
                effective_cpus = (
                    round(nano_cpus / 1_000_000_000, 2)
                    if nano_cpus > 0
                    else (round(cpu_quota / cpu_period, 2) if cpu_quota > 0 else None)
                )
                mem_cap = host_cfg.get("Memory") or 0
                restart_pol = (host_cfg.get("RestartPolicy") or {}).get("Name") or None
                net_mode = host_cfg.get("NetworkMode") or None
                is_vpn_routed = bool(
                    is_gluetun_container(c)
                    or (net_mode and net_mode in gluetun_refs)
                )
                env_list = (attrs.get("Config") or {}).get("Env") or []
                restart_count = int(attrs.get("RestartCount") or 0)
                oom_killed = bool(state_obj.get("OOMKilled", False))
                restarting = bool(state_obj.get("Restarting", False))
                health_obj = state_obj.get("Health") or {}
                health_status = str(health_obj.get("Status") or "").strip().lower() or None
                if c.status != "running":
                    c_healthy = False
                    c_health_detail = f"Container is {c.status}"
                elif restarting:
                    c_healthy = False
                    c_health_detail = f"Crash-looping (restarts: {restart_count})"
                elif oom_killed:
                    c_healthy = False
                    c_health_detail = "OOMKilled — increase memory limit"
                elif health_status == "unhealthy":
                    c_healthy = False
                    c_health_detail = "Docker healthcheck reported unhealthy"
                else:
                    c_healthy = True
                    c_health_detail = f"Running ({health_status})" if health_status else "Running"
                result.append(
                    ContainerInfo(
                        id=c.short_id,
                        name=c.name,
                        image=image_name,
                        state=c.status,
                        status=state_obj.get("Status", c.status),
                        uptime=_format_uptime(started_at) if c.status == "running" else None,
                        cpu_percent=cpu_pct,
                        memory_mb=mem_mb,
                        memory_limit_mb=mem_lim,
                        cpu_limit=effective_cpus,
                        memory_cap_mb=round(mem_cap / (1024 * 1024)) if mem_cap > 0 else None,
                        restart_policy=restart_pol,
                        network_mode=net_mode,
                        vpn_routed=is_vpn_routed,
                        env=env_list,
                        ports=ports,
                        mounts=mounts,
                        restart_count=restart_count,
                        oom_killed=oom_killed,
                        health_status=health_status,
                        healthy=c_healthy,
                        health_detail=c_health_detail,
                    )
                )
            result.sort(key=lambda item: (item.state != "running", item.name.lower()))
            if include_stats:
                self._cache.set("containers:stats", result)
            self._cache.set("containers:meta", result)
            return result
        finally:
            client.close()

    def get_logs(self, container_id: str, tail: int = 150) -> str:
        client = self._client()
        if not client:
            raise RuntimeError("Docker socket not available")
        try:
            container = client.containers.get(container_id)
            raw = container.logs(tail=tail, timestamps=True)
            return raw.decode("utf-8", errors="replace")
        finally:
            client.close()

    def _ensure_host_volume_dirs(self, volumes: list[str]) -> None:
        if not HOST_SERVER_DIR.exists():
            return
        for v in volumes:
            parts = v.split(":")
            if len(parts) < 2:
                continue
            host_path = parts[0].strip()
            if host_path.startswith(HOST_SERVER_REAL_PREFIX + "/"):
                rel = host_path[len(HOST_SERVER_REAL_PREFIX) + 1 :]
                mapped = (HOST_SERVER_DIR / rel).resolve()
                if mapped.is_relative_to(HOST_SERVER_DIR.resolve()):
                    mapped.mkdir(parents=True, exist_ok=True)
                    try:
                        os.chmod(mapped, 0o777)
                    except OSError:
                        pass

    def _append_to_compose(
        self,
        name: str,
        image: str,
        ports_list: list[str],
        volumes: list[str],
        env: list[str],
        restart_policy: str,
        route_via_vpn: bool,
        network_mode: str | None = None,
        cap_add: list[str] | None = None,
        devices: list[str] | None = None,
        command: str | list[str] | None = None,
        use_gpu: bool = False,
        gluetun_service_name: str | None = None,
    ) -> bool:
        compose_path = HOST_SERVER_DIR / "docker-compose.yml"
        if not compose_path.exists():
            return False
        raw = compose_path.read_text(encoding="utf-8")
        parsed = yaml.safe_load(raw) or {}
        services = parsed.get("services") or {}
        if name in services:
            return False
        shutil.copy2(compose_path, HOST_SERVER_DIR / "docker-compose.yml.bak")
        svc_def: dict[str, Any] = {
            "image": image,
            "container_name": name,
            "restart": restart_policy or "unless-stopped",
        }
        if route_via_vpn:
            gt_svc = (gluetun_service_name or "").strip() or "gluetun"
            svc_def["network_mode"] = f"service:{gt_svc}"
            svc_def["depends_on"] = {gt_svc: {"condition": "service_healthy"}}
        elif network_mode:
            svc_def["network_mode"] = network_mode
        elif ports_list:
            svc_def["ports"] = ports_list
        if command:
            svc_def["command"] = command
        if cap_add:
            svc_def["cap_add"] = cap_add
        if devices:
            svc_def["devices"] = devices
        if env:
            svc_def["environment"] = env
        if volumes:
            svc_def["volumes"] = volumes
        if use_gpu:
            svc_def["deploy"] = {
                "resources": {
                    "reservations": {
                        "devices": [{"driver": "nvidia", "count": "all", "capabilities": ["gpu"]}]
                    }
                }
            }
        block = yaml.safe_dump({name: svc_def}, sort_keys=False)
        indented = "\n".join(f"  {line}" if line else "" for line in block.splitlines())
        sep = "" if raw.endswith("\n") else "\n"
        compose_path.write_text(f"{raw}{sep}\n  # Deployed from Power of Simple Dashboard\n{indented}\n", encoding="utf-8")
        return True

    def _create_container_sync(self, payload: dict[str, Any]) -> ActionResult:
        name = str(payload.get("name") or "").strip().lower()
        image = str(payload.get("image") or "").strip()
        if not name or not re.match(r"^[a-z0-9][a-z0-9_.-]{0,63}$", name):
            return ActionResult(
                ok=False,
                module=self.id,
                action="create_container",
                message="Invalid container name (use lowercase letters, numbers, dashes, or underscores).",
            )
        if not image:
            return ActionResult(
                ok=False,
                module=self.id,
                action="create_container",
                message="Docker image is required (e.g. vaultwarden/server:latest).",
            )

        bind_localhost = bool(payload.get("bind_localhost", True))
        bind_ip = "127.0.0.1" if bind_localhost else "0.0.0.0"
        route_via_vpn = bool(payload.get("route_via_vpn", False))
        raw_net_mode = str(payload.get("network_mode") or "").strip()
        restart_policy = str(payload.get("restart_policy") or "unless-stopped")
        save_to_compose = bool(payload.get("save_to_compose", True))
        env = [str(x).strip() for x in (payload.get("env") or []) if "=" in str(x)]
        volumes = [str(x).strip() for x in (payload.get("volumes") or []) if ":" in str(x)]
        cap_add = [
            str(x).strip().upper()
            for x in (payload.get("cap_add") or [])
            if re.match(r"^[A-Za-z0-9_]+$", str(x).strip())
        ]
        devices = [str(x).strip() for x in (payload.get("devices") or []) if str(x).strip().startswith("/")]
        command = str(payload.get("command") or "").strip() or None
        use_gpu = bool(payload.get("use_gpu", False))
        raw_ports = payload.get("ports") or []

        # Host/none/container network modes do not publish ports on the container itself.
        # Note: route_via_vpn still parses raw_ports so they can be auto-exposed on Gluetun.
        skip_ports = raw_net_mode in ("host", "none") or raw_net_mode.startswith(("container:", "service:"))
        port_bindings: dict[str, Any] = {}
        exposed_ports: list[str] = []
        compose_ports: list[str] = []
        if not skip_ports:
            for item in raw_ports:
                if not isinstance(item, dict):
                    continue
                hp = str(item.get("host_port") or "").strip()
                cp = str(item.get("container_port") or hp).strip()
                proto = str(item.get("protocol") or "tcp").strip().lower()
                if proto not in ("tcp", "udp"):
                    proto = "tcp"
                if hp.isdigit() and cp.isdigit():
                    key = f"{cp}/{proto}"
                    exposed_ports.append(key)
                    port_bindings[key] = (bind_ip, int(hp))
                    suffix = f"/{proto}" if proto != "tcp" else ""
                    compose_ports.append(f"{bind_ip}:{hp}:{cp}{suffix}" if bind_localhost else f"{hp}:{cp}{suffix}")

        self._ensure_host_volume_dirs(volumes)

        client = self._client()
        if not client:
            return ActionResult(ok=False, module=self.id, action="create_container", message="Docker socket unavailable.")
        try:
            # Pull image first
            client.images.pull(image)

            network_mode: str | None = None
            attach_net: str | None = None
            gluetun_ports_added: list[str] = []
            gluetun_reattached: list[str] = []
            gluetun_svc_name: str | None = None
            if route_via_vpn:
                gluetun = find_gluetun_container(client)
                if gluetun is None:
                    return ActionResult(
                        ok=False,
                        module=self.id,
                        action="create_container",
                        message="No Gluetun VPN container found. Deploy Gluetun first before enabling VPN routing.",
                    )
                gluetun_svc_name = get_compose_service_name(gluetun)
                if port_bindings:
                    gluetun, gluetun_ports_added, gluetun_reattached = self._ensure_gluetun_ports(
                        client,
                        gluetun,
                        port_bindings=port_bindings,
                        exposed_ports=exposed_ports,
                        compose_ports=compose_ports,
                        save_to_compose=save_to_compose,
                        gluetun_service_name=gluetun_svc_name,
                    )
                network_mode = f"container:{gluetun.id}"
            elif raw_net_mode:
                network_mode = raw_net_mode
            else:
                # Attach to the same compose bridge network as pos-agent if present
                try:
                    agent_c = client.containers.get("power-of-simple-agent")
                    nets = list(((agent_c.attrs or {}).get("NetworkSettings") or {}).get("Networks", {}).keys())
                    if nets and nets[0] not in ("bridge", "host", "none"):
                        attach_net = nets[0]
                except Exception:
                    attach_net = None

            # Ensure live-sports always has an explicit BASE_URL (no trailing slash) so Docker's internal IP never leaks
            is_live_sports = "live-sports" in name or "live-sports" in image.lower()
            if is_live_sports:
                has_base_url = any(e.startswith("BASE_URL=") and e.split("=", 1)[1].strip() for e in env)
                if has_base_url:
                    env = [
                        f"BASE_URL={e.split('=', 1)[1].strip().rstrip('/')}" if e.startswith("BASE_URL=") else e
                        for e in env
                    ]
                else:
                    primary_hp = None
                    if raw_ports and isinstance(raw_ports[0], dict):
                        primary_hp = str(raw_ports[0].get("host_port") or raw_ports[0].get("container_port") or "").strip()
                    primary_port = primary_hp if (primary_hp and primary_hp.isdigit()) else "8765"
                    base_host = str(payload.get("base_url_host") or "").strip()
                    if not base_host:
                        base_host = _detect_host_lan_ip() or "localhost"
                    env = [e for e in env if not e.startswith("BASE_URL=")]
                    env.append(f"BASE_URL=http://{base_host}:{primary_port}")

            host_cfg_kwargs: dict[str, Any] = {
                "binds": volumes or None,
                "restart_policy": {"Name": restart_policy} if restart_policy != "no" else None,
            }
            if network_mode:
                host_cfg_kwargs["network_mode"] = network_mode
            elif port_bindings:
                host_cfg_kwargs["port_bindings"] = port_bindings
            if cap_add:
                host_cfg_kwargs["cap_add"] = cap_add
            if devices:
                host_cfg_kwargs["devices"] = devices
            if use_gpu:
                host_cfg_kwargs["device_requests"] = [
                    DeviceRequest(count=-1, capabilities=[["gpu"]])
                ]

            cpu_val = payload.get("cpu_limit")
            if cpu_val and float(cpu_val) > 0:
                host_cfg_kwargs["cpu_period"] = 100000
                host_cfg_kwargs["cpu_quota"] = int(float(cpu_val) * 100000)
            mem_val = payload.get("memory_cap_mb")
            if mem_val and int(mem_val) > 0:
                host_cfg_kwargs["mem_limit"] = f"{int(mem_val)}m"

            host_config = client.api.create_host_config(**host_cfg_kwargs)
            created = client.api.create_container(
                image=image,
                name=name,
                command=command,
                environment=env or None,
                ports=None if (route_via_vpn or network_mode) else (exposed_ports or None),
                host_config=host_config,
            )
            new_c = client.containers.get(created["Id"])
            if attach_net and not network_mode:
                try:
                    client.networks.get(attach_net).connect(new_c)
                except Exception:
                    pass
            new_c.start()
            new_c.reload()

            compose_saved = False
            compose_error = ""
            if save_to_compose:
                try:
                    compose_saved = self._append_to_compose(
                        name,
                        image,
                        compose_ports,
                        volumes,
                        env,
                        restart_policy,
                        route_via_vpn,
                        network_mode=None if route_via_vpn else network_mode,
                        cap_add=cap_add,
                        devices=devices,
                        command=command,
                        use_gpu=use_gpu,
                        gluetun_service_name=gluetun_svc_name,
                    )
                except Exception as exc:
                    compose_saved = False
                    compose_error = str(exc)

            msg = f"Deployed '{name}' ({new_c.status})."
            if gluetun_ports_added:
                msg += f" Exposed {', '.join(gluetun_ports_added)} on Gluetun."
            if gluetun_reattached:
                msg += f" Reattached {', '.join(gluetun_reattached)}."
            if compose_saved:
                msg += " Saved to docker-compose.yml."
            elif compose_error:
                msg += f" Warning: could not save to docker-compose.yml ({compose_error})."
            return ActionResult(
                ok=True,
                module=self.id,
                action="create_container",
                message=msg,
                data={"id": new_c.short_id, "name": name, "state": new_c.status, "compose_saved": compose_saved},
            )
        except DockerException as exc:
            return ActionResult(ok=False, module=self.id, action="create_container", message=f"Deploy failed: {exc}")
        finally:
            client.close()

    def _update_self_container_sync(self, payload: dict[str, Any]) -> ActionResult:
        client = self._client()
        if not client:
            return ActionResult(
                ok=False,
                module=self.id,
                action="update_self_container",
                message="Docker socket is not available.",
            )
        try:
            container = None
            for candidate in [os.environ.get("HOSTNAME", "").strip(), "power-of-simple-agent", "pos-agent"]:
                if not candidate:
                    continue
                try:
                    container = client.containers.get(candidate)
                    break
                except NotFound:
                    continue
            if not container:
                return ActionResult(
                    ok=False,
                    module=self.id,
                    action="update_self_container",
                    message="Could not locate the active Power of Simple agent container.",
                )

            attrs = container.attrs or {}
            cfg = attrs.get("Config") or {}
            cur_image = str(cfg.get("Image") or "").split("@")[0].strip()
            requested_image = str(payload.get("image") or "").strip()
            if requested_image:
                target_image = requested_image
            elif "/" in cur_image:
                repo = cur_image.rsplit(":", 1)[0] if ":" in cur_image.split("/")[-1] else cur_image
                target_image = f"{repo}:latest"
            else:
                target_image = "ghcr.io/ryandezall-afk/pos-agent:latest"

            client.images.pull(target_image)

            host_cfg = attrs.get("HostConfig") or {}
            recreate_host_cfg = {
                k: host_cfg[k]
                for k in (
                    "Binds", "Mounts", "PortBindings", "RestartPolicy", "NetworkMode", "Devices", "Privileged",
                    "ExtraHosts", "CapAdd", "CapDrop", "Memory", "MemorySwap", "CpuPeriod", "CpuQuota",
                    "NanoCpus", "Dns", "DeviceRequests", "GroupAdd", "SecurityOpt", "ShmSize", "Tmpfs", "Init",
                )
                if host_cfg.get(k) is not None
            }
            # Container Env includes values baked in by the OLD image (e.g. POS_AGENT_VERSION).
            # Re-applying them would override the new image's defaults and keep the old version.
            image_env: set[str] = set()
            try:
                old_img = client.images.get(attrs.get("Image") or cur_image)
                image_env = set((old_img.attrs.get("Config") or {}).get("Env") or [])
            except Exception:
                pass
            user_env = [
                e for e in (cfg.get("Env") or [])
                if e not in image_env and not str(e).startswith("POS_AGENT_VERSION=")
            ]
            exposed_ports = list((cfg.get("ExposedPorts") or {}).keys())
            networks_dict = (attrs.get("NetworkSettings") or {}).get("Networks") or {}
            networks = [
                {
                    "name": net_name,
                    "aliases": list((net_info or {}).get("Aliases") or []),
                }
                for net_name, net_info in networks_dict.items()
                if net_name
            ]
            spec = {
                "name": container.name,
                "image": target_image,
                "env": user_env,
                "labels": cfg.get("Labels") or {},
                "exposed_ports": exposed_ports,
                "host_config": recreate_host_cfg,
                "networks": networks,
            }
            helper_script = (
                "import json, os, time, docker\n"
                "time.sleep(1.5)\n"
                "spec = json.loads(os.environ['POS_RECREATE_SPEC'])\n"
                "c = docker.from_env()\n"
                "name = spec['name']\n"
                "backup_name = f'{name}-updating-backup'\n"
                "old = None\n"
                "try:\n"
                "    c.containers.get(backup_name).remove(force=True)\n"
                "except Exception:\n"
                "    pass\n"
                "try:\n"
                "    old = c.containers.get(name)\n"
                "    old.rename(backup_name)\n"
                "    old.stop(timeout=10)\n"
                "except Exception:\n"
                "    old = None\n"
                "try:\n"
                "    create_kwargs = {\n"
                "        'image': spec['image'],\n"
                "        'name': name,\n"
                "        'environment': spec['env'],\n"
                "        'labels': spec['labels'],\n"
                "        'host_config': spec['host_config'],\n"
                "    }\n"
                "    if spec.get('exposed_ports'):\n"
                "        create_kwargs['ports'] = spec['exposed_ports']\n"
                "    created = c.api.create_container(**create_kwargs)\n"
                "    cid = created['Id']\n"
                "    primary = (spec.get('host_config') or {}).get('NetworkMode')\n"
                "    for net_entry in spec.get('networks') or []:\n"
                "        net = net_entry.get('name') if isinstance(net_entry, dict) else net_entry\n"
                "        aliases = net_entry.get('aliases') if isinstance(net_entry, dict) else None\n"
                "        if net and net != primary and net not in ('bridge', 'host', 'none'):\n"
                "            try:\n"
                "                c.networks.get(net).connect(cid, aliases=aliases or None)\n"
                "            except Exception:\n"
                "                pass\n"
                "    c.api.start(cid)\n"
                "    if old is not None:\n"
                "        try:\n"
                "            old.remove(force=True)\n"
                "        except Exception:\n"
                "            pass\n"
                "except Exception:\n"
                "    if old is not None:\n"
                "        try:\n"
                "            old.rename(name)\n"
                "            old.start()\n"
                "        except Exception:\n"
                "            pass\n"
                "    raise\n"
            )
            client.containers.run(
                target_image,
                command=["python", "-c", helper_script],
                environment={"POS_RECREATE_SPEC": json.dumps(spec)},
                volumes={"/var/run/docker.sock": {"bind": "/var/run/docker.sock", "mode": "rw"}},
                detach=True,
                auto_remove=True,
            )
            return ActionResult(
                ok=True,
                module=self.id,
                action="update_self_container",
                message=f"Updating '{container.name}' to {target_image}. Reconnecting in a few seconds...",
                data={"container": container.name, "image": target_image},
            )
        except DockerException as exc:
            return ActionResult(
                ok=False,
                module=self.id,
                action="update_self_container",
                message=f"Server update failed: {exc}",
            )
        finally:
            client.close()

    def container_action(self, container_id: str, action: str) -> ActionResult:
        """Synchronous container lifecycle helper (start/stop/restart) for internal modules."""
        client = self._client()
        if not client:
            return ActionResult(
                ok=False,
                module=self.id,
                action=action,
                message="Docker socket is not available.",
            )
        try:
            container = client.containers.get(container_id)
            if action == "start":
                container.start()
            elif action == "stop":
                container.stop(timeout=10)
            elif action == "restart":
                container.restart(timeout=10)
            else:
                return ActionResult(
                    ok=False,
                    module=self.id,
                    action=action,
                    message=f"Unsupported container action: {action}",
                )
            container.reload()
            return ActionResult(
                ok=True,
                module=self.id,
                action=action,
                message=f"Container '{container.name}' {action}ed ({container.status}).",
                data={"id": container.short_id, "name": container.name, "state": container.status},
            )
        except NotFound:
            return ActionResult(
                ok=False,
                module=self.id,
                action=action,
                message=f"Container '{container_id}' not found.",
            )
        except DockerException as exc:
            return ActionResult(
                ok=False,
                module=self.id,
                action=action,
                message=f"Docker error: {exc}",
            )
        finally:
            client.close()

    def _add_ports_to_compose_service(self, service_name: str, compose_ports: list[str]) -> bool:
        compose_path = HOST_SERVER_DIR / "docker-compose.yml"
        if not compose_path.exists() or not compose_ports:
            return False
        raw = compose_path.read_text(encoding="utf-8")
        parsed = yaml.safe_load(raw) or {}
        services = parsed.get("services") or {}
        svc = services.get(service_name)
        if not isinstance(svc, dict):
            return False
        existing = [str(p) for p in (svc.get("ports") or [])]
        to_add = [p for p in compose_ports if p not in existing]
        if not to_add:
            return False
        shutil.copy2(compose_path, HOST_SERVER_DIR / "docker-compose.yml.bak")
        svc["ports"] = existing + to_add
        compose_path.write_text(yaml.safe_dump(parsed, sort_keys=False), encoding="utf-8")
        return True

    def _sync_compose_service(
        self,
        container_name: str,
        *,
        volumes: list[str] | None = None,
        ports: list[str] | None = None,
        env: list[str] | None = None,
        network_mode: str | None = None,
        clear_network_mode: bool = False,
        depends_on: dict[str, Any] | None = None,
        clear_depends_on: bool = False,
        command: list[str] | str | None = None,
        clear_command: bool = False,
    ) -> bool:
        compose_path = HOST_SERVER_DIR / "docker-compose.yml"
        if not compose_path.exists():
            return False
        raw = compose_path.read_text(encoding="utf-8")
        parsed = yaml.safe_load(raw) or {}
        services = parsed.get("services") or {}
        if not isinstance(services, dict):
            return False
        target_svc = services.get(container_name)
        if not isinstance(target_svc, dict):
            for svc_def in services.values():
                if isinstance(svc_def, dict) and str(svc_def.get("container_name") or "") == container_name:
                    target_svc = svc_def
                    break
        if not isinstance(target_svc, dict):
            return False
        changed = False
        if volumes is not None:
            target_svc["volumes"] = volumes
            changed = True
        if network_mode is not None:
            target_svc["network_mode"] = network_mode
            if network_mode.startswith(("service:", "container:")):
                target_svc.pop("ports", None)
            changed = True
        elif clear_network_mode:
            if "network_mode" in target_svc:
                target_svc.pop("network_mode", None)
                changed = True
        if depends_on is not None:
            target_svc["depends_on"] = depends_on
            changed = True
        elif clear_depends_on:
            if "depends_on" in target_svc:
                target_svc.pop("depends_on", None)
                changed = True
        if command is not None:
            target_svc["command"] = command
            changed = True
        elif clear_command:
            if "command" in target_svc:
                target_svc.pop("command", None)
                changed = True
        if ports is not None and not (network_mode and network_mode.startswith(("service:", "container:"))):
            if ports:
                target_svc["ports"] = ports
            else:
                target_svc.pop("ports", None)
            changed = True
        if env is not None:
            target_svc["environment"] = env
            changed = True
        if not changed:
            return False
        shutil.copy2(compose_path, HOST_SERVER_DIR / "docker-compose.yml.bak")
        compose_path.write_text(yaml.safe_dump(parsed, sort_keys=False), encoding="utf-8")
        return True

    def _find_network_dependents(self, client: docker.DockerClient, container: Any) -> list[Any]:
        old_id = container.id
        old_short_id = container.short_id
        cname = container.name
        dependents = []
        for other in client.containers.list(all=True):
            if other.id == old_id:
                continue
            other_nm = str(((other.attrs or {}).get("HostConfig") or {}).get("NetworkMode") or "")
            if other_nm in (f"container:{old_id}", f"container:{old_short_id}", f"container:{cname}", f"service:{cname}"):
                dependents.append(other)
        return dependents

    def _ensure_gluetun_ports(
        self,
        client: docker.DockerClient,
        gluetun: Any,
        *,
        port_bindings: dict[str, Any],
        exposed_ports: list[str],
        compose_ports: list[str],
        save_to_compose: bool,
        gluetun_service_name: str | None = None,
    ) -> tuple[Any, list[str], list[str]]:
        gluetun.reload()
        gt_svc = (gluetun_service_name or "").strip() or get_compose_service_name(gluetun)
        attrs = gluetun.attrs or {}
        hc = attrs.get("HostConfig") or {}
        cfg = attrs.get("Config") or {}
        cur_pb = dict(hc.get("PortBindings") or {})
        cur_ep = list((cfg.get("ExposedPorts") or {}).keys())

        added_keys: list[str] = []
        for key, binding in port_bindings.items():
            bind_ip, host_port = binding
            desired = [{"HostIp": str(bind_ip), "HostPort": str(host_port)}]
            if cur_pb.get(key) != desired:
                cur_pb[key] = desired
                added_keys.append(key)
            if key not in cur_ep:
                cur_ep.append(key)

        if not added_keys:
            if save_to_compose:
                try:
                    self._add_ports_to_compose_service(gt_svc, compose_ports)
                except Exception:
                    pass
            return gluetun, [], []

        dependents = self._find_network_dependents(client, gluetun)
        new_gluetun = self._recreate_container_with_overrides(
            client,
            gluetun,
            new_port_bindings=cur_pb,
            new_exposed_ports=cur_ep,
        )
        reattached: list[str] = []
        for dep in dependents:
            try:
                self._recreate_container_with_overrides(client, dep, new_network_mode=f"container:{new_gluetun.id}")
                reattached.append(dep.name)
            except Exception:
                pass
        if save_to_compose:
            try:
                self._add_ports_to_compose_service(gt_svc, compose_ports)
            except Exception:
                pass
        return new_gluetun, added_keys, reattached

    def _recreate_container_with_overrides(
        self,
        client: docker.DockerClient,
        container: Any,
        *,
        new_env: list[str] | None = None,
        new_network_mode: str | None = None,
        new_port_bindings: dict[str, Any] | None = None,
        new_exposed_ports: list[str] | None = None,
        new_binds: list[str] | None = None,
        new_command: list[str] | str | None = None,
        clear_command: bool = False,
        force_start: bool | None = None,
    ) -> Any:
        """Atomically recreate a container preserving full HostConfig & all networks with rollback."""
        attrs = container.attrs or {}
        cfg = attrs.get("Config") or {}
        hc = dict(attrs.get("HostConfig") or {})
        net_settings = attrs.get("NetworkSettings") or {}
        cname = container.name
        image = cfg.get("Image")
        was_running = force_start if force_start is not None else (container.status == "running")
        networks = list((net_settings.get("Networks") or {}).keys())
        effective_net_mode = new_network_mode if new_network_mode is not None else hc.get("NetworkMode")
        effective_env = new_env if new_env is not None else (cfg.get("Env") or [])
        effective_exposed_ports = (
            new_exposed_ports
            if new_exposed_ports is not None
            else [k for k in (cfg.get("ExposedPorts") or {}).keys() if _is_valid_exposed_port_key(k)]
        )

        recreate_hc = {
            k: hc[k]
            for k in (
                "Binds", "PortBindings", "RestartPolicy", "Devices", "Privileged",
                "ExtraHosts", "CapAdd", "CapDrop", "Memory", "MemorySwap", "CpuPeriod", "CpuQuota",
                "NanoCpus", "Dns", "DeviceRequests", "GroupAdd", "SecurityOpt", "ShmSize", "Tmpfs", "Init",
            )
            if hc.get(k) is not None
        }
        if new_binds is not None:
            recreate_hc["Binds"] = new_binds
        if new_port_bindings is not None:
            recreate_hc["PortBindings"] = new_port_bindings
        if effective_net_mode:
            recreate_hc["NetworkMode"] = effective_net_mode
        if str(effective_net_mode or "").startswith(("service:", "container:")):
            recreate_hc.pop("PortBindings", None)
            effective_exposed_ports = []

        backup_name = f"{cname}-pos-old"
        try:
            stale = client.containers.get(backup_name)
            stale.remove(force=True)
        except NotFound:
            pass

        container.stop(timeout=10)
        container.rename(backup_name)
        new_c = None
        try:
            created = client.api.create_container(
                image=image,
                name=cname,
                environment=effective_env,
                ports=effective_exposed_ports or None,
                volumes=list((cfg.get("Volumes") or {}).keys()) or None,
                command=(None if clear_command else (new_command if new_command is not None else cfg.get("Cmd"))),
                entrypoint=cfg.get("Entrypoint"),
                labels=cfg.get("Labels"),
                host_config=recreate_hc,
            )
            new_c = client.containers.get(created["Id"])
            net_mode_str = str(effective_net_mode or "")
            if not net_mode_str.startswith(("service:", "container:")) and net_mode_str not in ("host", "none"):
                for net_name in networks:
                    if net_name and net_name != net_mode_str and net_name not in ("bridge", "host", "none"):
                        try:
                            client.networks.get(net_name).connect(new_c)
                        except Exception:
                            pass
            if was_running:
                new_c.start()
                new_c.reload()
        except Exception:
            if new_c is not None:
                try:
                    new_c.remove(force=True)
                except Exception:
                    pass
            try:
                container.rename(cname)
                if was_running:
                    container.start()
            except Exception:
                pass
            raise

        container.remove(force=True)
        return new_c

    async def perform_action(self, action: str, payload: dict[str, Any]) -> ActionResult:
        if action == "create_container":
            return await asyncio.to_thread(self._create_container_sync, payload)
        if action == "update_self_container":
            return await asyncio.to_thread(self._update_self_container_sync, payload)

        client = self._client()
        if not client:
            return ActionResult(
                ok=False,
                module=self.id,
                action=action,
                message="Docker socket is not available.",
            )
        container_id = payload.get("container_id") or payload.get("id") or payload.get("name")
        if not container_id:
            client.close()
            return ActionResult(
                ok=False,
                module=self.id,
                action=action,
                message="Missing container_id in payload.",
            )
        try:
            container = client.containers.get(container_id)
            if action == "start":
                container.start()
            elif action == "stop":
                container.stop(timeout=10)
            elif action == "restart":
                container.restart(timeout=10)
            elif action == "update_limits":
                update_kwargs: dict[str, Any] = {}
                if "cpu_limit" in payload:
                    cpu_val = payload.get("cpu_limit")
                    if cpu_val and float(cpu_val) > 0:
                        update_kwargs["cpu_period"] = 100000
                        update_kwargs["cpu_quota"] = int(float(cpu_val) * 100000)
                    else:
                        update_kwargs["cpu_quota"] = 0
                if "memory_cap_mb" in payload:
                    mem_val = payload.get("memory_cap_mb")
                    if mem_val and int(mem_val) > 0:
                        update_kwargs["mem_limit"] = f"{int(mem_val)}m"
                        update_kwargs["memswap_limit"] = -1
                    else:
                        update_kwargs["mem_limit"] = 0
                        update_kwargs["memswap_limit"] = 0
                if payload.get("restart_policy"):
                    pol = str(payload["restart_policy"])
                    update_kwargs["restart_policy"] = (
                        {"Name": pol, "MaximumRetryCount": 5} if pol == "on-failure" else {"Name": pol}
                    )
                if update_kwargs:
                    container.update(**update_kwargs)
            elif action == "update_env":
                new_env = payload.get("env")
                if not isinstance(new_env, list):
                    return ActionResult(ok=False, module=self.id, action=action, message="Invalid env list.")
                cname = container.name
                old_id = container.id
                old_short_id = container.short_id
                # Find any containers sharing this container's network namespace (e.g. qbittorrent -> gluetun)
                dependents = []
                for other in client.containers.list(all=True):
                    if other.id == old_id:
                        continue
                    other_nm = str(((other.attrs or {}).get("HostConfig") or {}).get("NetworkMode") or "")
                    if other_nm in (f"container:{old_id}", f"container:{old_short_id}", f"container:{cname}", f"service:{cname}"):
                        dependents.append(other)

                new_c = self._recreate_container_with_overrides(client, container, new_env=new_env)
                try:
                    self._sync_compose_service(cname, env=new_env)
                except Exception:
                    pass
                reattached: list[str] = []
                reattach_errors: list[str] = []
                for dep in dependents:
                    try:
                        self._recreate_container_with_overrides(client, dep, new_network_mode=f"container:{new_c.id}")
                        reattached.append(dep.name)
                    except Exception as exc:
                        reattach_errors.append(f"{dep.name}: {exc}")

                msg = f"Recreated '{cname}' with updated environment."
                if reattached:
                    msg += f" Reattached dependent container(s): {', '.join(reattached)}."
                if reattach_errors:
                    msg += f" Warning: failed to reattach {', '.join(reattach_errors)}."
                return ActionResult(
                    ok=True,
                    module=self.id,
                    action=action,
                    message=msg,
                    data={"id": new_c.short_id, "name": cname, "reattached": reattached},
                )
            elif action == "update_config":
                cname = container.name
                raw_volumes = payload.get("volumes")
                raw_ports = payload.get("ports")
                raw_env = payload.get("env")
                raw_vpn = payload.get("route_via_vpn")
                raw_command = payload.get("command")
                clear_command_flag = bool(payload.get("clear_command", False))
                new_command: list[str] | str | None = None
                if isinstance(raw_command, list):
                    new_command = [str(x) for x in raw_command if str(x).strip()]
                elif isinstance(raw_command, str) and raw_command.strip():
                    new_command = raw_command.strip()

                new_binds: list[str] | None = None
                if isinstance(raw_volumes, list):
                    new_binds = [str(v).strip() for v in raw_volumes if ":" in str(v)]
                    self._ensure_host_volume_dirs(new_binds)

                new_pb: dict[str, Any] | None = None
                new_ep: list[str] | None = None
                compose_ports_sync: list[str] | None = None
                if isinstance(raw_ports, list):
                    new_pb, new_ep, compose_ports_sync = parse_port_mappings(raw_ports)

                new_env_list: list[str] | None = None
                if isinstance(raw_env, list):
                    new_env_list = [str(x).strip() for x in raw_env if "=" in str(x)]

                new_net_mode: str | None = None
                compose_net_mode: str | None = None
                clear_compose_net_mode = False
                compose_depends_on: dict[str, Any] | None = None
                clear_compose_depends_on = False
                gluetun_ports_added: list[str] = []
                pre_stop_was_running: bool | None = None

                cur_net_mode = str(((container.attrs or {}).get("HostConfig") or {}).get("NetworkMode") or "")
                gluetun_c = find_gluetun_container(client)
                currently_vpn = False
                if gluetun_c is not None and not is_gluetun_container(container):
                    gt_svc_cur = get_compose_service_name(gluetun_c)
                    currently_vpn = cur_net_mode in (
                        f"container:{gluetun_c.id}",
                        f"container:{gluetun_c.short_id}",
                        f"container:{gluetun_c.name}",
                        f"service:{gluetun_c.name}",
                        f"service:{gt_svc_cur}",
                    )

                if isinstance(raw_vpn, bool):
                    if is_gluetun_container(container):
                        return ActionResult(
                            ok=False,
                            module=self.id,
                            action=action,
                            message="Cannot route Gluetun through itself.",
                        )
                    if raw_vpn:
                        if gluetun_c is None:
                            return ActionResult(
                                ok=False,
                                module=self.id,
                                action=action,
                                message="No Gluetun VPN container found. Deploy Gluetun first.",
                            )
                        gluetun = gluetun_c
                        gt_svc = get_compose_service_name(gluetun)
                        # Carry over requested or existing container port bindings onto Gluetun so Web UIs remain reachable
                        carry_pb: dict[str, tuple[str, str]] = {}
                        carry_ep: list[str] = []
                        carry_compose: list[str] = []
                        if new_pb:
                            for pkey, bindings in new_pb.items():
                                first = bindings[0] or {}
                                hp = str(first.get("HostPort") or "").strip()
                                bip = str(first.get("HostIp") or "").strip()
                                if hp.isdigit():
                                    cp_str, _, proto_str = str(pkey).partition("/")
                                    proto_str = proto_str.lower() or "tcp"
                                    carry_pb[str(pkey)] = (bip, hp)
                                    carry_ep.append(str(pkey))
                                    suffix = "/udp" if proto_str == "udp" else ""
                                    prefix = f"{bip}:" if bip and bip != "0.0.0.0" else ""
                                    carry_compose.append(f"{prefix}{hp}:{cp_str}{suffix}")
                        else:
                            existing_pb = ((container.attrs or {}).get("HostConfig") or {}).get("PortBindings") or {}
                            for pkey, bindings in existing_pb.items():
                                if not bindings or not isinstance(bindings, list):
                                    continue
                                first = bindings[0] or {}
                                hp = str(first.get("HostPort") or "").strip()
                                bip = str(first.get("HostIp") or "").strip()
                                if not hp.isdigit():
                                    continue
                                cp_str, _, proto_str = str(pkey).partition("/")
                                proto_str = proto_str.lower() or "tcp"
                                carry_pb[str(pkey)] = (bip, hp)
                                carry_ep.append(str(pkey))
                                suffix = "/udp" if proto_str == "udp" else ""
                                prefix = f"{bip}:" if bip and bip != "0.0.0.0" else ""
                                carry_compose.append(f"{prefix}{hp}:{cp_str}{suffix}")
                        if carry_pb:
                            # Stop the target container first so its host ports are released before Gluetun binds them
                            pre_stop_was_running = container.status == "running"
                            if pre_stop_was_running:
                                container.stop(timeout=10)
                            try:
                                gluetun, gluetun_ports_added, _ = self._ensure_gluetun_ports(
                                    client,
                                    gluetun,
                                    port_bindings=carry_pb,
                                    exposed_ports=carry_ep,
                                    compose_ports=carry_compose,
                                    save_to_compose=True,
                                    gluetun_service_name=gt_svc,
                                )
                            except Exception:
                                if pre_stop_was_running:
                                    try:
                                        container.start()
                                    except Exception:
                                        pass
                                raise
                        new_net_mode = f"container:{gluetun.id}"
                        compose_net_mode = f"service:{gt_svc}"
                        compose_depends_on = {gt_svc: {"condition": "service_healthy"}}
                        new_pb = None
                        new_ep = None
                        compose_ports_sync = None
                    else:
                        # Restore container onto the default stack bridge network
                        stack_net = "bridge"
                        ref_candidates: list[Any] = []
                        if gluetun_c is not None:
                            ref_candidates.append(gluetun_c)
                        for ref_name in ("power-of-simple-agent", "pos-agent"):
                            try:
                                ref_candidates.append(client.containers.get(ref_name))
                            except Exception:
                                continue
                        for ref_c in ref_candidates:
                            try:
                                ref_nets = list(((ref_c.attrs or {}).get("NetworkSettings") or {}).get("Networks", {}).keys())
                                non_default = [n for n in ref_nets if n not in ("bridge", "host", "none")]
                                if non_default:
                                    stack_net = non_default[0]
                                    break
                            except Exception:
                                continue
                        new_net_mode = stack_net
                        clear_compose_net_mode = True
                        clear_compose_depends_on = True
                elif currently_vpn and new_pb and gluetun_c is not None:
                    # Container is already VPN-routed: move updated port bindings onto the Gluetun container
                    gt_svc = get_compose_service_name(gluetun_c)
                    carry_pb = {}
                    carry_ep = []
                    carry_compose = []
                    for pkey, bindings in new_pb.items():
                        first = bindings[0] or {}
                        hp = str(first.get("HostPort") or "").strip()
                        bip = str(first.get("HostIp") or "").strip()
                        if hp.isdigit():
                            cp_str, _, proto_str = str(pkey).partition("/")
                            proto_str = proto_str.lower() or "tcp"
                            carry_pb[str(pkey)] = (bip, hp)
                            carry_ep.append(str(pkey))
                            suffix = "/udp" if proto_str == "udp" else ""
                            prefix = f"{bip}:" if bip and bip != "0.0.0.0" else ""
                            carry_compose.append(f"{prefix}{hp}:{cp_str}{suffix}")
                    if carry_pb:
                        gluetun_c, gluetun_ports_added, _ = self._ensure_gluetun_ports(
                            client,
                            gluetun_c,
                            port_bindings=carry_pb,
                            exposed_ports=carry_ep,
                            compose_ports=carry_compose,
                            save_to_compose=True,
                            gluetun_service_name=gt_svc,
                        )
                        new_net_mode = f"container:{gluetun_c.id}"
                    new_pb = None
                    new_ep = None
                    compose_ports_sync = None

                dependents = self._find_network_dependents(client, container)
                new_c = self._recreate_container_with_overrides(
                    client,
                    container,
                    new_env=new_env_list,
                    new_network_mode=new_net_mode,
                    new_binds=new_binds,
                    new_port_bindings=new_pb,
                    new_exposed_ports=new_ep,
                    new_command=new_command,
                    clear_command=clear_command_flag,
                    force_start=pre_stop_was_running,
                )
                try:
                    self._sync_compose_service(
                        cname,
                        volumes=new_binds,
                        ports=compose_ports_sync,
                        env=new_env_list,
                        network_mode=compose_net_mode,
                        clear_network_mode=clear_compose_net_mode,
                        depends_on=compose_depends_on,
                        clear_depends_on=clear_compose_depends_on,
                        command=new_command,
                        clear_command=clear_command_flag,
                    )
                except Exception:
                    pass
                reattached = []
                reattach_errors = []
                for dep in dependents:
                    try:
                        self._recreate_container_with_overrides(client, dep, new_network_mode=f"container:{new_c.id}")
                        reattached.append(dep.name)
                    except Exception as exc:
                        reattach_errors.append(f"{dep.name}: {exc}")

                updated_parts = [
                    label
                    for label, val in (
                        ("VPN routing", raw_vpn if isinstance(raw_vpn, bool) else None),
                        ("environment", new_env_list),
                        ("volumes", new_binds),
                        ("ports", new_pb),
                    )
                    if val is not None
                ]
                what = "/".join(updated_parts) if updated_parts else "configuration"
                msg = f"Recreated '{cname}' with updated {what}."
                if gluetun_ports_added:
                    msg += f" Exposed {', '.join(gluetun_ports_added)} on Gluetun."
                if reattached:
                    msg += f" Reattached dependent container(s): {', '.join(reattached)}."
                if reattach_errors:
                    msg += f" Warning: failed to reattach {', '.join(reattach_errors)}."
                return ActionResult(
                    ok=True,
                    module=self.id,
                    action=action,
                    message=msg,
                    data={"id": new_c.short_id, "name": cname, "reattached": reattached},
                )
            elif action == "remove_container":
                if container.name == "power-of-simple-agent":
                    return ActionResult(
                        ok=False,
                        module=self.id,
                        action=action,
                        message="Cannot delete the active Power of Simple agent container.",
                    )
                cname = container.name
                container.remove(force=True)
                if payload.get("remove_service", True):
                    try:
                        from app.core.config import load_custom_services, save_custom_services

                        svcs = load_custom_services(self.settings.custom_services_path)
                        filtered = [
                            s for s in svcs
                            if str(s.get("id", "")).lower() != cname.lower()
                            and str(s.get("id", "")).lower() != str(payload.get("service_id", "")).lower()
                        ]
                        if len(filtered) != len(svcs):
                            save_custom_services(filtered, self.settings.custom_services_path)
                    except Exception:
                        pass
                return ActionResult(
                    ok=True,
                    module=self.id,
                    action=action,
                    message=f"Deleted container '{cname}'.",
                    data={"name": cname},
                )
            else:
                return ActionResult(
                    ok=False,
                    module=self.id,
                    action=action,
                    message=f"Unsupported docker action: {action}",
                )
            container.reload()
            return ActionResult(
                ok=True,
                module=self.id,
                action=action,
                message=f"Container '{container.name}' {action}ed ({container.status}).",
                data={"id": container.short_id, "name": container.name, "state": container.status},
            )
        except NotFound:
            return ActionResult(
                ok=False,
                module=self.id,
                action=action,
                message=f"Container '{container_id}' not found.",
            )
        except DockerException as exc:
            return ActionResult(
                ok=False,
                module=self.id,
                action=action,
                message=f"Docker error: {exc}",
            )
        finally:
            client.close()
