# Power of Simple

A cross-platform downloadable native app (**Phone, Tablet, PC, Mac**) paired with a lightweight **Docker Server Agent** so anyone can monitor and control their self-hosted server from anywhere.

## Architecture

- **`app/`** — React + TypeScript + Tailwind CSS + Tauri v2 (single codebase for iOS, Android, Windows, macOS, Linux)
- **`agent/`** — Python (FastAPI) Docker container with a modular capability registry & action bus

## Locked-In v1 Features

1. **Server Pairing & Multi-Server Support:** Connect via LAN, Tailscale, or domain using an API key or QR code; switch between multiple servers.
2. **Capability Auto-Discovery (`GET /api/capabilities`):** Detects what the server has and cleanly hides unconfigured modules.
3. **Containers (`docker`):** Live status, uptime, CPU/RAM, logs, and 1-tap **Start / Stop / Restart** via `/var/run/docker.sock`.
4. **Storage & File Map (`storage`):** Drive capacity, folder size breakdown, interactive file explorer, and container-to-folder mapping.
5. **Active Downloads (`downloads`):** Live speeds, progress, ETA, and pause/resume for qBittorrent + Sonarr/Radarr queues.
6. **Connection & VPN Diagnostics (`diagnostics`):** 1-tap health checks for Gluetun VPN IP and service ports.
7. **Extensible Action Bus & Custom Services:** `POST /api/modules/{module}/actions/{action}` + `WS /api/events` + `custom_services.yaml` for unsupported apps and future modules (such as a custom Music Library + Deemix Request player).
