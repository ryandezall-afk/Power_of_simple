from __future__ import annotations

import secrets
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Any

import yaml
from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="POS_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    server_name: str = "My Home Server"
    host: str = "0.0.0.0"
    port: int = 8420
    api_key: str = Field(default_factory=lambda: secrets.token_urlsafe(24))
    auto_pair: bool = True
    cors_origins: Annotated[list[str], NoDecode] = Field(default_factory=lambda: ["*"])

    # Docker
    docker_socket: str = "/var/run/docker.sock"

    # Storage
    storage_roots: Annotated[list[str], NoDecode] = Field(default_factory=lambda: ["/mnt/media", "/data", "/"])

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
    diagnostic_targets: Annotated[list[str], NoDecode] = Field(default_factory=list)

    # Custom services YAML path
    custom_services_path: str = "/config/custom_services.yaml"

    # Persistent SQLite database path
    db_path: str = "/data/agent.db"

    # WebSocket polling interval (seconds)
    ws_poll_interval: float = 3.0

    @field_validator("cors_origins", "storage_roots", "diagnostic_targets", mode="before")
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
    return Settings()


def load_custom_services(path_str: str) -> list[dict[str, Any]]:
    for candidate in (Path("/data/custom_services.yaml"), Path(path_str), Path("custom_services.yaml")):
        if candidate.exists():
            try:
                raw = yaml.safe_load(candidate.read_text(encoding="utf-8")) or {}
                services = raw.get("services", [])
                if isinstance(services, list):
                    return services
            except Exception:
                continue
    return []


def save_custom_services(services: list[dict[str, Any]], path_str: str = "/data/custom_services.yaml") -> Path:
    target = Path(path_str)
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(yaml.safe_dump({"services": services}, sort_keys=False), encoding="utf-8")
        return target
    except Exception:
        fallback = Path("custom_services.yaml")
        fallback.write_text(yaml.safe_dump({"services": services}, sort_keys=False), encoding="utf-8")
        return fallback
