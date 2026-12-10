from __future__ import annotations

import io
import json
import os
import secrets
import socket
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

import qrcode

AGENT_VERSION = os.getenv("POS_AGENT_VERSION", "0.1.22")
MIN_APP_VERSION = os.getenv("POS_MIN_APP_VERSION", "0.1.0")


def detect_local_ip() -> str:
    """Best-effort detection of a non-loopback local IPv4 address."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.settimeout(0.2)
            sock.connect(("1.1.1.1", 80))
            ip = sock.getsockname()[0]
            if ip and not ip.startswith("127."):
                return ip
    except OSError:
        pass
    try:
        ip = socket.gethostbyname(socket.gethostname())
        if ip and not ip.startswith("127."):
            return ip
    except OSError:
        pass
    return "localhost"


def build_pairing_payload(server_name: str, url: str, api_key: str) -> str:
    """Build a pos://pair URI compatible with the Power of Simple mobile/desktop app."""
    query = urlencode(
        {
            "name": server_name,
            "url": url,
            "apiKey": api_key,
        }
    )
    return f"pos://pair?{query}"


def render_ascii_qr(payload: str) -> str:
    """Render a compact, scannable ASCII/Unicode QR code string."""
    qr = qrcode.QRCode(
        version=None,
        error_correction=qrcode.constants.ERROR_CORRECT_L,
        box_size=1,
        border=2,
    )
    qr.add_data(payload)
    qr.make(fit=True)

    encoding = (getattr(sys.stdout, "encoding", None) or "").lower()
    if "utf" in encoding:
        buf = io.StringIO()
        qr.print_ascii(out=buf, invert=True)
        return buf.getvalue().rstrip("\n")

    # Fallback pure-ASCII rendering for non-UTF8 terminals
    matrix = qr.get_matrix()
    lines: list[str] = []
    for row in matrix:
        lines.append("".join("  " if cell else "##" for cell in row))
    return "\n".join(lines)


def bootstrap_config(
    config_path: str | Path,
    *,
    server_name: str,
    auto_pair: bool,
    explicit_api_key: str | None = None,
) -> tuple[dict[str, Any], bool]:
    """
    Load config.json if it exists, or generate a new API key and persist it on first boot.
    Returns (config_dict, is_first_boot).
    """
    path = Path(config_path)
    if path.exists():
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(raw, dict) and isinstance(raw.get("api_key"), str) and raw["api_key"].strip():
                return raw, False
        except Exception:
            pass

    api_key = (explicit_api_key or "").strip() or secrets.token_urlsafe(32)
    data: dict[str, Any] = {
        "api_key": api_key,
        "server_name": server_name,
        "auto_pair": auto_pair,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }

    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass
    except OSError as exc:
        print(f"[Power of Simple Agent] Warning: could not persist {path}: {exc}", flush=True)

    return data, True


def print_first_boot_banner(
    *,
    server_name: str,
    api_key: str,
    port: int,
    config_path: str,
    public_url: str | None = None,
) -> None:
    """Print the first-boot ASCII QR code and manual pairing code to container logs."""
    resolved_url = (public_url or "").strip().rstrip("/")
    if not resolved_url:
        resolved_url = f"http://{detect_local_ip()}:{port}"

    payload = build_pairing_payload(server_name, resolved_url, api_key)
    qr_art = render_ascii_qr(payload)

    border = "=" * 64
    lines = [
        "",
        border,
        "  POWER OF SIMPLE AGENT — FIRST-BOOT PAIRING",
        border,
        f"  Config saved : {config_path}",
        f"  Server Name  : {server_name}",
        f"  Agent URL    : {resolved_url}",
        f"  Manual Key   : {api_key}",
        f"  Pairing URI  : {payload}",
        "",
        "  Scan this QR code in the Power of Simple app:",
        "",
        qr_art,
        "",
        "  Tip: If scanning from another device on your LAN or Tailscale,",
        f"  replace the host in Agent URL with your server IP/domain on port {port}.",
        border,
        "",
    ]
    print("\n".join(lines), flush=True)
