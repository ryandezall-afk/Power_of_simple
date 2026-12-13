from __future__ import annotations

import os
import secrets
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Any

from urllib.parse import urlparse

import yaml
from pydantic import Field, PrivateAttr, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

from app.core.bootstrap import bootstrap_config


DEFAULT_CORS_ORIGINS: list[str] = [
    "http://localhost",
    "http://127.0.0.1",
    "http://localhost:1420",
    "http://localhost:5173",
    "http://localhost:8420",
    "http://127.0.0.1:8420",
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
]


def _default_db_path() -> str:
    legacy = Path("/data/agent.db")
    modern = Path("/config/agent.db")
    if legacy.exists() and not modern.exists():
        return str(legacy)
    return str(modern)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="POS_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    _first_boot: bool = PrivateAttr(default=False)

    server_name: str = "My Home Server"
    host: str = "0.0.0.0"
    port: int = 8420
    api_key: str = Field(default_factory=lambda: secrets.token_urlsafe(24))
    auto_pair: bool = False
    public_url: str | None = None
    cors_origins: Annotated[list[str], NoDecode] = Field(default_factory=lambda: list(DEFAULT_CORS_ORIGINS))

    # Persistent config file (auto-generated on first boot if missing)
    config_path: str = "/config/config.json"

    # Docker
    docker_socket: str = "/var/run/docker.sock"

    # Storage & Media Paths
    storage_roots: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: ["/media", "/downloads", "/data"]
    )
    media_dirs: Annotated[list[str], NoDecode] = Field(default_factory=lambda: ["/media"])
    downloads_dir: str | None = "/downloads"

    # Downloads integrations (optional)
    qbittorrent_url: str | None = None
    qbittorrent_username: str | None = None
    qbittorrent_password: str | None = None

    sonarr_url: str | None = None
    sonarr_api_key: str | None = None

    radarr_url: str | None = None
    radarr_api_key: str | None = None

    # VPN / Diagnostics
    gluetun_url: str | None = None
    gluetun_api_key: str | None = None
    diagnostic_targets: Annotated[list[str], NoDecode] = Field(default_factory=list)

    # Custom services YAML path
    custom_services_path: str = "/config/custom_services.yaml"

    # Persistent SQLite database path
    db_path: str = Field(default_factory=_default_db_path)

    # WebSocket polling interval (seconds)
    ws_poll_interval: float = 3.0

    @field_validator("cors_origins", "storage_roots", "media_dirs", "diagnostic_targets", mode="before")
    @classmethod
    def _parse_list_env(cls, v: Any) -> list[str]:
        if isinstance(v, list):
            return [str(x).strip() for x in v if str(x).strip()]
        if isinstance(v, str):
            s = v.strip()
            if not s:
                return []
            if s.startswith("["):
                import json
                try:
                    parsed = json.loads(s)
                    if isinstance(parsed, list):
                        return [str(x).strip() for x in parsed if str(x).strip()]
                except Exception:
                    s = s.strip("[]")
            return [part.strip().strip("\"'") for part in s.split(",") if part.strip().strip("\"'")]
        return []


@lru_cache
def get_settings() -> Settings:
    cfg = Settings()

    # Merge POS_MEDIA_DIRS and POS_DOWNLOADS_DIR into storage_roots if not already present
    merged_roots = [r for r in cfg.storage_roots if r.strip() and r.strip() != "/"]
    extra_paths = [*cfg.media_dirs]
    if cfg.downloads_dir:
        extra_paths.append(cfg.downloads_dir)
    for extra in extra_paths:
        if extra and extra != "/" and extra not in merged_roots:
            merged_roots.insert(0, extra)
    cfg.storage_roots = merged_roots

    # Respect an explicit POS_API_KEY env var (ignoring placeholder value), otherwise
    # load from /config/config.json or auto-generate & persist on first boot.
    env_api_key = os.getenv("POS_API_KEY", "").strip()
    explicit_key = env_api_key if env_api_key and env_api_key != "change-me-to-a-strong-key" else None

    loaded_cfg, is_first_boot = bootstrap_config(
        cfg.config_path,
        server_name=cfg.server_name,
        auto_pair=cfg.auto_pair,
        explicit_api_key=explicit_key,
    )
    cfg.api_key = explicit_key or str(loaded_cfg["api_key"])
    if "POS_SERVER_NAME" not in os.environ and isinstance(loaded_cfg.get("server_name"), str):
        cfg.server_name = loaded_cfg["server_name"]
    if cfg.public_url:
        parsed_pub = urlparse(cfg.public_url.strip())
        if parsed_pub.scheme and parsed_pub.netloc:
            pub_origin = f"{parsed_pub.scheme}://{parsed_pub.netloc}"
            if "*" not in cfg.cors_origins and pub_origin not in cfg.cors_origins:
                cfg.cors_origins.append(pub_origin)
    cfg._first_boot = is_first_boot
    return cfg


def create_docker_client(settings: Settings, timeout: int = 5) -> Any | None:
    """Create a DockerClient honoring DOCKER_HOST (e.g. docker-socket-proxy) or POS_DOCKER_SOCKET."""
    import docker

    raw_host = os.getenv("DOCKER_HOST", "").strip() or (settings.docker_socket or "").strip()
    if not raw_host:
        return None
    if raw_host.startswith(("tcp://", "http://", "https://", "ssh://")):
        base_url = raw_host
    else:
        sock_path = raw_host[len("unix://"):] if raw_host.startswith("unix://") else raw_host
        if not Path(sock_path).exists():
            return None
        base_url = f"unix://{sock_path}"
    try:
        return docker.DockerClient(base_url=base_url, timeout=timeout)
    except Exception:
        return None


def load_custom_services(path_str: str) -> list[dict[str, Any]]:
    candidates: list[Path] = []
    for p in (Path(path_str), Path("/data/custom_services.yaml"), Path("custom_services.yaml")):
        if p not in candidates:
            candidates.append(p)
    for candidate in candidates:
        if candidate.exists():
            try:
                raw = yaml.safe_load(candidate.read_text(encoding="utf-8")) or {}
                services = raw.get("services", [])
                if isinstance(services, list):
                    return services
            except Exception:
                continue
    return []


def save_custom_services(services: list[dict[str, Any]], path_str: str | None = None) -> Path:
    effective_path = path_str or get_settings().custom_services_path
    target = Path(effective_path)
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(yaml.safe_dump({"services": services}, sort_keys=False), encoding="utf-8")
        return target
    except Exception:
        fallback = Path("custom_services.yaml")
        fallback.write_text(yaml.safe_dump({"services": services}, sort_keys=False), encoding="utf-8")
        return fallback
