# Power of Simple

**Power of Simple** is a cross-platform native server management app for **Windows, macOS, Android, iOS/iPadOS, and the Web**, paired with a lightweight **Docker Server Agent** (`pos-agent`). Monitor live system telemetry, manage Docker containers, inspect storage, clean up downloads, and wire self-hosted media/utility apps together from a single Neon Glassmorphic interface.

---

## Table of Contents

1. [Features](#features)
2. [How to Download & Install the App](#how-to-download--install-the-app)
3. [Server Setup (What Must Run on Your Server)](#server-setup-what-must-run-on-your-server)
4. [Pairing Your Device](#pairing-your-device)
5. [Security Architecture & Best Practices](#security-architecture--best-practices)
6. [Why a Lightweight Server Agent Is Required](#why-a-lightweight-server-agent-is-required)
7. [Development](#development)

---

## Features

- **Live Telemetry & Resource Breakdown:** Real-time CPU load, RAM usage, disk capacity, network throughput, system thermals, and per-container/process CPU & RAM attribution over WebSockets (`WS /api/events`).
- **Docker Container Manager & Deploy Wizard:** Start, stop, restart, inspect logs, adjust CPU/RAM limits & restart policies, and deploy new containers from curated templates.
- **Container Connections & API Key Manager:** View each container's auto-discovered API key, regenerate keys safely, test live container-to-container connectivity, fix LAN-IP mismatches to internal Docker hostnames, and auto-connect compatible services (e.g., Seerr ↔ Radarr/Sonarr/Jellyfin, Prowlarr ↔ Radarr/Sonarr/FlareSolverr).
- **Service Dashboards & Controls:** Integrated API dashboards for **Sonarr, Radarr, Prowlarr, qBittorrent, Seerr, Jellyfin, Home Assistant**, and custom HTTP services.
- **Storage Explorer & Downloads Cleanup:** Drive breakdown, interactive folder/file browser, and one-tap cleanup for completed or phantom downloads already in your library.
- **VPN & Network Diagnostics:** Health checks for Gluetun VPN exit IP, DNS/port reachability, and service endpoints.
- **Multi-Server & Demo Mode:** Switch between multiple paired servers (LAN, Tailscale, or custom domain) or explore the UI immediately with built-in Demo Mode (automatically removed once you pair a real server).
- **In-App Updates & Adaptive Theme:** Check for and install new GitHub releases directly from **Settings → App Updates**, with automatic System/Light/Dark Neon Glassmorphic theming and mobile safe-area support.

---

## How to Download & Install the App

Pre-built installers for every platform are published on the [**GitHub Releases**](https://github.com/ryandezall-afk/Power_of_simple/releases/latest) page:

| Platform | File to Download | Installation Notes |
| --- | --- | --- |
| **Windows (64-bit)** | `Power of Simple_<version>_x64-setup.exe` (or `.msi`) | Run the installer. If Windows SmartScreen warns on an unsigned build, click **More info → Run anyway**. |
| **macOS (Apple Silicon)** | `Power of Simple_<version>_aarch64.dmg` | Open the `.dmg` and drag **Power of Simple** to **Applications**. On first launch, right-click → **Open** if Gatekeeper prompts. |
| **Android (Phone & Tablet)** | `PowerOfSimple-android-arm64.apk` | Download on your device and tap to install (enable **Install unknown apps** for your browser/Files app if prompted). |
| **iOS & iPadOS** | `PowerOfSimple-iOS-iPadOS-unsigned.ipa` | Unsigned IPA — sideload onto your iPhone or iPad using **AltStore**, **SideStore**, or **Sideloadly**. |
| **Web Browser** | Included in `pos-agent` | Open `http://<your-server-ip>:8420` (or your HTTPS Tailscale/reverse-proxy URL) from any browser. |

---

## Server Setup (What Must Run on Your Server)

To manage your server, you must run the lightweight **Power of Simple Agent (`pos-agent`)** container on the host machine alongside Docker.

### Prerequisites on the Server
- **Linux host** (Ubuntu, Debian, Unraid, TrueNAS Scale, etc.) with **Docker** and **Docker Compose** installed.
- Port **`8420`** reachable over your LAN, Tailscale, or a TLS reverse proxy.

### 1. Clone the Agent & Configure `.env`

```bash
git clone https://github.com/ryandezall-afk/Power_of_simple.git
cd Power_of_simple/agent
```

Create a `.env` file (or pass environment variables in `docker-compose.yml`):

```env
POS_SERVER_NAME="My Home Server"
POS_API_KEY="replace-with-a-long-random-secret"
POS_AUTO_PAIR=false
POS_HOST_SERVER_PATH="/srv/server"
```

> Generate a strong `POS_API_KEY` with:
> `openssl rand -base64 24`

### 2. Add `pos-agent` to `docker-compose.yml`

```yaml
services:
  pos-agent:
    build: ./agent
    container_name: power-of-simple-agent
    restart: unless-stopped
    ports:
      - "8420:8420"
    environment:
      - POS_SERVER_NAME=${POS_SERVER_NAME:-My Home Server}
      - POS_API_KEY=${POS_API_KEY}
      - POS_AUTO_PAIR=${POS_AUTO_PAIR:-false}
      - POS_HOST_SERVER_PATH=${POS_HOST_SERVER_PATH:-/srv/server}
      - POS_STORAGE_ROOTS=/mnt/media,/data,/
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - ./data:/data
      - /srv/server:/host_server
      # Optional: mount your media drives for Storage Explorer
      # - /mnt/media:/mnt/media
```

Start the agent:

```bash
docker compose up -d --build pos-agent
```

Check the logs to confirm it is running and verify your API key:

```bash
docker logs power-of-simple-agent
```

---

## Pairing Your Device

1. Open **Power of Simple** on your phone, tablet, or computer.
2. Tap **Pair Server**.
3. Enter:
   - **Server URL:** `http://<your-server-ip>:8420` (LAN) or `https://<your-node>.ts.net` (Tailscale / reverse proxy)
   - **API Key:** Your `POS_API_KEY` (or scan the QR pairing payload from an already-paired device).
4. Tap **Test Connection → Save**.

---

## Security Architecture & Best Practices

Power of Simple is designed with **zero hardcoded credentials or server addresses** in the client or agent codebase:

- **Per-Server API Key (`POS_API_KEY`):** Every API request and WebSocket connection requires a Bearer token (`Authorization: Bearer <POS_API_KEY>`) or authenticated session token. If `POS_API_KEY` is omitted, the agent generates a cryptographically random token on startup (`secrets.token_urlsafe(24)`).
- **User Accounts & Role-Based Access:** Supports local admin/viewer accounts in the persistent SQLite database (`/data/agent.db`), restricting destructive or sensitive actions (API key regeneration, container configuration, security overview) to admins.
- **No Exposed Docker TCP Socket:** The Docker socket (`/var/run/docker.sock`) stays strictly local inside `pos-agent` and is never exposed over TCP.
- **LAN / VPN / TLS First:**
  - Do **not** port-forward port `8420` directly to the public internet over plain HTTP.
  - Use **Tailscale** (`tailscale serve` / HTTPS), WireGuard, or a TLS reverse proxy (Caddy, Nginx Proxy Manager, Traefik) for remote access.
  - Set `POS_AUTO_PAIR=false` in production so `/api/pair` never leaks credentials without authentication.
  - Lock down `POS_CORS_ORIGINS` if you only access the Web UI from specific origins.

---

## Why a Lightweight Server Agent Is Required

You should **not** remove `pos-agent` from the server. Mobile and desktop apps cannot safely inspect host CPU/RAM/thermals, browse host storage drives, read container `config.xml`/`settings.json` files, or manage Docker containers without an agent on the server. Removing the agent would force you to expose the raw Docker daemon TCP socket and every individual service port directly—creating severe security risks and losing host telemetry, storage management, and unified connection wiring. Keeping `pos-agent` as a single lightweight container is the safest and cleanest architecture.

---

## Development

### Frontend (`app/`)
```bash
cd app
npm install
npm run dev      # Web dev server
npm run build    # TypeScript check + Vite production bundle
```

### Agent (`agent/`)
```bash
cd agent
pip install -r requirements.txt
uvicorn app.main:app --host 0.0.0.0 --port 8420 --reload
```
