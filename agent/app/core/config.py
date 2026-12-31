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
    "https://localhost",
    "http://127.0.0.1",
    "https://127.0.0.1",
    "http://localhost:1420",
    "http://localhost:5173",
    "http://localhost:8420",
    "http://127.0.0.1:8420",
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "capacitor://localhost",
]


def _default_db_path() -> str:
    legacy = Path("/data/agent.db")
    modern = Path("/config/agent.db")
    if legacy.exists() and not modern.exists():
        return str(legacy)
    return str(modern)


def _default_owner_state_path() -> str:
    legacy_dir = Path("/data")
    modern_dir = Path("/config")
    legacy_file = legacy_dir / "server_owner.json"
    modern_file = modern_dir / "server_owner.json"

    if legacy_file.exists() and not modern_file.exists():
        return str(legacy_file)
    if modern_file.exists():
        return str(modern_file)

    # Prefer /data when it is the mounted persistent volume (e.g. legacy docker-compose)
    # so server_owner.json survives container recreates/updates instead of being lost in ephemeral /config.
    if legacy_dir.exists() and os.access(legacy_dir, os.W_OK):
        data_is_persistent = (
            (legacy_dir / "agent.db").exists()
            or (os.path.ismount(str(legacy_dir)) and not os.path.ismount(str(modern_dir)))
        )
        if data_is_persistent:
            return str(legacy_file)

    if modern_dir.exists() and os.access(modern_dir, os.W_OK):
        return str(modern_file)
    return str(Path("data") / "server_owner.json")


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

    # Supabase Ecosystem Auth (JWKS via SUPABASE_URL preferred; HS256 SUPABASE_JWT_SECRET optional fallback)
    supabase_url: str | None = None
    supabase_jwt_secret: str | None = None
    # Optional admin override; leave blank to use automatic First-Run Server Claiming (data/server_owner.json)
    allowed_owner_user_ids: Annotated[list[str], NoDecode] = Field(default_factory=list)
    allow_unclaimed: bool = True
    owner_state_path: str = Field(default_factory=_default_owner_state_path)
    # When Supabase auth is configured, legacy API-key / local-session fallback is
    # disabled by default unless explicitly enabled via ENABLE_LEGACY_AUTH=true.
    enable_legacy_auth: bool | None = None

    # Downloads & Companion Media Integrations (strictly server-side secrets)
    qbittorrent_url: str | None = None
    qbittorrent_username: str | None = None
    qbittorrent_password: str | None = None

    sonarr_url: str | None = None
    sonarr_api_key: str | None = None

    radarr_url: str | None = None
    radarr_api_key: str | None = None

    readarr_url: str | None = None
    readarr_api_key: str | None = None

    shelfmark_url: str | None = None
    shelfmark_api_key: str | None = None

    prowlarr_url: str | None = None
    prowlarr_api_key: str | None = None

    audiobookshelf_url: str | None = None
    audiobookshelf_api_key: str | None = None

    kavita_url: str | None = None
    kavita_api_key: str | None = None

    komga_url: str | None = None
    komga_api_key: str | None = None

    suwayomi_url: str | None = None

    lidarr_url: str | None = None
    lidarr_api_key: str | None = None

    deemix_url: str | None = None
    deemix_arl: str | None = None

    jellyfin_url: str | None = None
    jellyfin_api_key: str | None = None

    # VPN / Diagnostics
    gluetun_url: str | None = None
    gluetun_api_key: str | None = None
    diagnostic_targets: Annotated[list[str], NoDecode] = Field(default_factory=list)

    # Technitium DNS Server (v15+ REST API)
    technitium_url: str = "http://localhost:5380"
    technitium_api_token: str | None = None
    technitium_default_node: str | None = None

    # Custom services YAML path
    custom_services_path: str = "/config/custom_services.yaml"

    # Persistent SQLite database path
    db_path: str = Field(default_factory=_default_db_path)

    # WebSocket polling interval (seconds)
    ws_poll_interval: float = 3.0

    @field_validator("cors_origins", "storage_roots", "media_dirs", "diagnostic_targets", "allowed_owner_user_ids", mode="before")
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

    # Support standard unprefixed ecosystem env vars in addition to POS_* prefixed ones
    if "POS_SUPABASE_URL" not in os.environ:
        unprefixed_url = os.getenv("SUPABASE_URL", "").strip()
        if unprefixed_url:
            cfg.supabase_url = unprefixed_url
    if cfg.supabase_url is not None:
        cfg.supabase_url = cfg.supabase_url.strip() or None

    if not cfg.supabase_jwt_secret:
        unprefixed_secret = os.getenv("SUPABASE_JWT_SECRET", "").strip()
        if unprefixed_secret:
            cfg.supabase_jwt_secret = unprefixed_secret

    if not cfg.allowed_owner_user_ids:
        unprefixed_owners = os.getenv("ALLOWED_OWNER_USER_IDS", "").strip()
        if unprefixed_owners:
            cfg.allowed_owner_user_ids = Settings._parse_list_env(unprefixed_owners)

    unprefixed_owner_path = os.getenv("OWNER_STATE_PATH", "").strip()
    if unprefixed_owner_path and "POS_OWNER_STATE_PATH" not in os.environ:
        cfg.owner_state_path = unprefixed_owner_path

    if "POS_ALLOW_UNCLAIMED" not in os.environ:
        raw_allow_unclaimed = os.getenv("ALLOW_UNCLAIMED", "").strip().lower()
        if raw_allow_unclaimed in {"1", "true", "yes", "on"}:
            cfg.allow_unclaimed = True
        elif raw_allow_unclaimed in {"0", "false", "no", "off"}:
            cfg.allow_unclaimed = False

    if cfg.enable_legacy_auth is None:
        raw_legacy = os.getenv("ENABLE_LEGACY_AUTH", "").strip().lower()
        if raw_legacy in {"1", "true", "yes", "on"}:
            cfg.enable_legacy_auth = True
        elif raw_legacy in {"0", "false", "no", "off"}:
            cfg.enable_legacy_auth = False

    # Support unprefixed TECHNITIUM_* env vars in addition to POS_TECHNITIUM_*
    if "POS_TECHNITIUM_URL" not in os.environ:
        unprefixed_tech_url = os.getenv("TECHNITIUM_URL", "").strip()
        if unprefixed_tech_url:
            cfg.technitium_url = unprefixed_tech_url
    cfg.technitium_url = (cfg.technitium_url or "http://localhost:5380").strip().rstrip("/") or "http://localhost:5380"

    if not cfg.technitium_api_token:
        unprefixed_tech_token = os.getenv("TECHNITIUM_API_TOKEN", "").strip()
        if unprefixed_tech_token:
            cfg.technitium_api_token = unprefixed_tech_token
    if cfg.technitium_api_token is not None:
        cfg.technitium_api_token = cfg.technitium_api_token.strip() or None

    if not cfg.technitium_default_node:
        unprefixed_tech_node = os.getenv("TECHNITIUM_DEFAULT_NODE", "").strip()
        if unprefixed_tech_node:
            cfg.technitium_default_node = unprefixed_tech_node
    if cfg.technitium_default_node is not None:
        cfg.technitium_default_node = cfg.technitium_default_node.strip() or None

    return cfg


def is_supabase_auth_configured(settings: Settings) -> bool:
    return bool(
        (settings.supabase_url and settings.supabase_url.strip())
        or (settings.supabase_jwt_secret and settings.supabase_jwt_secret.strip())
    )


def is_legacy_auth_enabled(settings: Settings) -> bool:
    """
    When SUPABASE_URL or SUPABASE_JWT_SECRET is configured, legacy auth (API key / local session)
    is only enabled if explicitly opted in via ENABLE_LEGACY_AUTH=true.
    When neither is configured, legacy auth remains active so existing deployments and tests
    continue to work without interruption.
    """
    if settings.enable_legacy_auth is not None:
        return settings.enable_legacy_auth
    return not is_supabase_auth_configured(settings)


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
