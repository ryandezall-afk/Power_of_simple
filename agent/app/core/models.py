from __future__ import annotations

from typing import Any, Literal
from pydantic import BaseModel, Field


class CapabilityItem(BaseModel):
    id: str
    name: str
    description: str
    enabled: bool
    configured: bool
    details: dict[str, Any] = Field(default_factory=dict)


class CapabilitiesResponse(BaseModel):
    server_name: str
    version: str = "0.1.0"
    modules: list[CapabilityItem]


class ActionRequest(BaseModel):
    payload: dict[str, Any] = Field(default_factory=dict)


class ActionResult(BaseModel):
    ok: bool
    module: str
    action: str
    message: str
    data: dict[str, Any] = Field(default_factory=dict)


class ContainerInfo(BaseModel):
    id: str
    name: str
    image: str
    state: str
    status: str
    uptime: str | None = None
    cpu_percent: float | None = None
    memory_mb: float | None = None
    memory_limit_mb: float | None = None
    cpu_limit: float | None = None
    memory_cap_mb: int | None = None
    restart_policy: str | None = None
    network_mode: str | None = None
    vpn_routed: bool = False
    env: list[str] = Field(default_factory=list)
    ports: list[str] = Field(default_factory=list)
    mounts: list[dict[str, str]] = Field(default_factory=list)
    restart_count: int = 0
    oom_killed: bool = False
    health_status: str | None = None
    healthy: bool = True
    health_detail: str | None = None


class DriveInfo(BaseModel):
    path: str
    device: str
    fstype: str
    total_bytes: int
    used_bytes: int
    free_bytes: int
    percent: float


class FolderBreakdown(BaseModel):
    name: str
    path: str
    size_bytes: int
    containers: list[str] = Field(default_factory=list)


class FileEntry(BaseModel):
    name: str
    path: str
    is_dir: bool
    size_bytes: int
    modified_at: float


class DownloadItem(BaseModel):
    id: str
    source: Literal["qbittorrent", "sonarr", "radarr", "seerr"]
    title: str
    status: str
    progress: float
    size_bytes: int
    downloaded_bytes: int
    download_speed_bps: int
    upload_speed_bps: int = 0
    eta_seconds: int | None = None
    category: str | None = None
    media_label: str | None = None
    reason: str | None = None
    diagnosis: str | None = None
    release_stage: str | None = None
    bucket: Literal["downloading", "queued", "requested"] = "downloading"
    fix_action: dict[str, Any] | None = None
    added_at: int | None = None
    in_library: bool = False
    is_phantom: bool = False
    seeds: int | None = None
    ratio: float | None = None
    matched_library_path: str | None = None
    match_kind: str | None = None
    folder_status: Literal["ok", "wrong_folder", "missing", "unknown"] | None = None
    folder_detail: str | None = None
    safe_to_delete: bool = False
    save_path: str | None = None


class DiagnosticCheck(BaseModel):
    id: str
    name: str
    kind: Literal["vpn", "port", "http"]
    ok: bool
    latency_ms: float | None = None
    detail: str
    meta: dict[str, Any] = Field(default_factory=dict)
