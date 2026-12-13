# Power of Simple

**Power of Simple** is a self-hosted homelab & media-stack management client for **Android, Linux, Windows, macOS, iOS/iPadOS, and the Web**, powered by a single lightweight Docker agent (`pos-agent`).

Monitor live host telemetry, manage Docker containers, explore storage drives, clean up completed downloads, and wire self-hosted apps together—without exposing your Docker socket or individual service ports to the internet.

---

## Table of Contents

- [Screenshots](#screenshots)
- [Features](#features)
- [Architecture](#architecture)
- [Security Model & Hardening](#security-model--hardening)
- [Client Downloads & Platforms](#client-downloads--platforms)
- [2-Minute Server Quick Start](#2-minute-server-quick-start)
- [`pos-agent` Environment Variables & Volumes](#pos-agent-environment-variables--volumes)
- [Remote Access & Platform Guides](#remote-access--platform-guides)
- [Troubleshooting](#troubleshooting)
- [Demo Mode, Privacy & Bug Reports](#demo-mode-privacy--bug-reports)
- [License](#license)

---

## Screenshots

<p align="center">
  <img src="docs/screenshots/dashboard.jpg" width="23%" alt="Dashboard with live CPU, RAM and health" />
  <img src="docs/screenshots/apps.jpg" width="23%" alt="Apps and containers manager" />
  <img src="docs/screenshots/deploy.jpg" width="23%" alt="1-click container deploy wizard" />
  <img src="docs/screenshots/storage.jpg" width="23%" alt="Storage explorer" />
</p>

---

## Features

- **Live System Telemetry:** Real-time CPU, RAM, disk, network throughput, thermals, and per-container resource attribution over WebSockets (`/api/events`).
- **Docker Manager & Deploy Wizard:** Start, stop, restart, view logs, adjust CPU/RAM limits & restart policies, and deploy curated homelab containers.
- **Container Connections & API Keys:** Auto-discovers container API keys, tests container-to-container reachability, fixes LAN-IP mismatches to Docker hostnames, and wires services together (e.g. Seerr ↔ Radarr/Sonarr/Jellyfin, Prowlarr ↔ Radarr/Sonarr/FlareSolverr).
- **Integrated Service Dashboards:** Built-in controls for **Sonarr, Radarr, Prowlarr, qBittorrent, Seerr, Jellyfin, Home Assistant**, and custom YAML-defined HTTP services.
- **Storage Explorer & Downloads Cleanup:** Drive capacity breakdown, interactive file browser, and one-tap cleanup for completed or phantom downloads already imported into your library.
- **VPN & Network Diagnostics:** Health checks for Gluetun VPN exit IP, DNS/port reachability, and service endpoints.
- **Multi-Server & Adaptive UI:** Switch between multiple paired servers (LAN, Tailscale, or custom HTTPS domain) with System/Light/Dark Neon Glassmorphic theming.

---

## Architecture

```text
┌─────────────────────────┐        HTTPS / WSS         ┌──────────────────────────────┐
│   Client App            │ ◄────────────────────────► │   pos-agent (Port 8420)      │
│   Android / Linux /     │   Bearer Token + Session   │   FastAPI + WebSockets       │
│   Windows / macOS / iOS │                            │   Embedded Web UI            │
└─────────────────────────┘                            └──────────────┬───────────────┘
                                                                      │ Local Unix Socket
                                                                      │ & Mounted Volumes
                                                                      ▼
                                                       ┌──────────────────────────────┐
                                                       │   Docker & Media Stack       │
                                                       │   Containers, Host Metrics,  │
                                                       │   /media, /downloads         │
                                                       └──────────────────────────────┘
```

- **Zero Cloud Relay:** Your app talks directly to your `pos-agent` container over LAN, Tailscale/WireGuard, or your own reverse proxy.
- **Safe by Design:** `/var/run/docker.sock` stays inside `pos-agent` on the server and is never exposed over TCP.

---

## Security Model & Hardening

> [!WARNING]
> `pos-agent` needs access to the Docker socket (`/var/run/docker.sock`). Anyone who can control the Docker daemon can effectively gain **root on the host**. Treat your `POS_API_KEY` like a root password.

**How it works**
- **Authentication:** Every API and WebSocket request requires your Bearer API key (auto-generated on first boot and stored in `/config/config.json`). Pairing is done via a first-boot QR code.
- **No cloud, no telemetry:** The app connects directly to your server. There are no developer-run relays, analytics, or ads (see the [Privacy Policy](./PRIVACY_POLICY.md)).
- **Docker socket stays local:** The socket is only mounted into the `pos-agent` container and is never exposed over TCP; clients only talk to the agent's authenticated HTTP/WebSocket API on port `8420`.
- **Sanitized diagnostics:** Support Diagnostics redacts API keys, tokens, URLs, IPs, and hostnames.

**Recommended hardening**
1. **Never expose port `8420` directly to the public internet over plain HTTP.** Use **Tailscale / WireGuard**, or a reverse proxy with valid HTTPS (see [Remote Access](#remote-access--platform-guides)).
2. **Keep it on a trusted network:** Bind or firewall port `8420` to your LAN/VPN interface only.
3. **Protect your API key:** Don't commit it to git, share it in screenshots, or paste it in public issues. Rotate it by setting a new `POS_API_KEY` (or deleting `/config/config.json`) and running `docker compose up -d`.
4. **Mount only what you need:** Keep `/media` read-only (`:ro`) and only mount the folders the agent actually needs.
5. **Keep updated:** Pull the latest `pos-agent` image and app releases regularly.

**Reporting vulnerabilities:** Please do **not** open a public issue. Follow [SECURITY.md](./SECURITY.md) and use GitHub Security Advisories.

---

## Client Downloads & Platforms

Pre-built binaries are published on the [**GitHub Releases**](https://github.com/ryandezall-afk/Power_of_simple/releases/latest) page.

### Android (Phone & Tablet)
- **Google Play:** Play Store distribution is configured via multi-ABI `.aab` builds (`arm64-v8a` + `armeabi-v7a`) *(coming soon to Google Play; Play Store builds use Play-managed updates)*.
- **GitHub APK (Direct Install):**
  1. Download `PowerOfSimple-android-arm64.apk` from [**GitHub Releases**](https://github.com/ryandezall-afk/Power_of_simple/releases/latest) on your device.
  2. Tap the `.apk` file to install (enable **Install unknown apps** for your browser or Files app if prompted).
  3. Open **Power of Simple** and scan your server's QR code to pair.

### Linux Desktop
Download either package from [**GitHub Releases**](https://github.com/ryandezall-afk/Power_of_simple/releases/latest):
- **`.AppImage` (Portable, any distro):**
  ```bash
  chmod +x Power*.AppImage
  ./Power*.AppImage
  ```
- **`.deb` (Ubuntu / Debian):**
  ```bash
  sudo apt install ./power-of-simple_*.deb
  ```

### iOS & iPadOS (Universal App)
- **TestFlight / App Store Status:** App Store & TestFlight distribution is pending Apple Developer signing. In the meantime, an unsigned Universal `.ipa` (`PowerOfSimple-iOS-iPadOS-unsigned.ipa`) is published on [**GitHub Releases**](https://github.com/ryandezall-afk/Power_of_simple/releases/latest) for sideloading via **AltStore**, **SideStore**, or **Sideloadly**.
- **Local Xcode Build (Sign with your own Apple ID / Team):**
  ```bash
  cd app
  npm install
  npm run tauri -- ios init
  node scripts/configure-mobile.mjs ios
  npm run build
  npm run tauri -- ios build
  ```
  Open the generated Xcode project under `app/src-tauri/gen/apple/`, select your Apple Team under **Signing & Capabilities**, and build to your iPhone/iPad or archive for TestFlight.

### Windows, macOS & Built-in Web UI
- **Windows (64-bit):** Download `Power of Simple_<version>_x64-setup.exe` (if SmartScreen prompts on an unsigned build, click **More info → Run anyway**).
- **macOS (Apple Silicon):** Download `Power of Simple_<version>_aarch64.dmg`, drag to **Applications**, and right-click → **Open** on first launch.
- **Web Browser:** Included inside `pos-agent`—just open `http://<your-server-ip>:8420` (or your HTTPS URL) in any browser.

---

## 2-Minute Server Quick Start

### 1. Create `docker-compose.yml`

Save the following as `docker-compose.yml` (or download [`agent/docker-compose.yml`](./agent/docker-compose.yml)):

```yaml
services:
  pos-agent:
    image: ghcr.io/ryandezall-afk/pos-agent:latest
    container_name: pos-agent
    restart: unless-stopped
    ports:
      - "${POS_PORT:-8420}:${POS_PORT:-8420}"
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - ${POS_CONFIG_DIR:-./config}:/config
      - ${POS_MEDIA_DIRS:-./media}:/media:ro
      - ${POS_DOWNLOADS_DIR:-./downloads}:/downloads
    environment:
      - POS_PORT=${POS_PORT:-8420}
      - POS_SERVER_NAME=${POS_SERVER_NAME:-Home Server}
      - POS_MEDIA_DIRS=/media
      - POS_DOWNLOADS_DIR=/downloads
      # Optional: public URL (LAN IP, Tailscale, or domain) embedded in the first-boot QR code
      # - POS_PUBLIC_URL=http://192.168.1.50:8420
```

### 2. Start `pos-agent`

```bash
docker compose up -d
```

### 3. Pair Your Device via QR Code

Check the container logs to see your auto-generated API key and first-boot QR code:

```bash
docker logs pos-agent
```

1. Open **Power of Simple** on your phone, tablet, or desktop.
2. Tap **Pair Server → Scan QR Code** and scan the QR code printed in `docker logs pos-agent` (or enter your server URL and API key manually).
3. *(Recommended after pairing)* Set `POS_AUTO_PAIR=false` in your environment so unauthenticated pairing requests are disabled.

---

## `pos-agent` Environment Variables & Volumes

### Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `POS_SERVER_NAME` | `My Home Server` | Display name for your server in the client app. |
| `POS_HOST` | `0.0.0.0` | Bind address inside the container. |
| `POS_PORT` | `8420` | HTTP & WebSocket listening port. |
| `POS_API_KEY` | *(auto-generated)* | Bearer API key. If omitted, a random secret is generated on first boot and saved to `/config/config.json`. |
| `POS_AUTO_PAIR` | `true` | Allows `/api/pair` on first setup. Set to `false` after pairing in production. |
| `POS_PUBLIC_URL` | *(unset)* | Optional URL (e.g. `https://server.tailnet.ts.net` or `http://192.168.1.50:8420`) embedded in the first-boot QR code. |
| `POS_CORS_ORIGINS` | `["*"]` | Allowed CORS origins (comma-separated or JSON array). |
| `POS_CONFIG_PATH` | `/config/config.json` | Path to persistent agent bootstrap config. |
| `POS_DB_PATH` | `/config/agent.db` | Path to SQLite database for users, sessions, and metrics history (falls back to `/data/agent.db` if migrating). |
| `POS_CUSTOM_SERVICES_PATH` | `/config/custom_services.yaml` | Path to custom HTTP service definitions (see [`agent/custom_services.example.yaml`](./agent/custom_services.example.yaml)). |
| `POS_DOCKER_SOCKET` | `/var/run/docker.sock` | Path to the Docker daemon socket. |
| `POS_STORAGE_ROOTS` | `/media,/downloads,/data,/` | Comma-separated roots shown in Storage Explorer. |
| `POS_MEDIA_DIRS` | `/media` | Comma-separated media library directories used for media matching. |
| `POS_DOWNLOADS_DIR` | `/downloads` | Downloads directory scanned by Downloads Cleanup. |
| `POS_QBITTORRENT_URL` | *(unset)* | Optional qBittorrent WebUI URL (e.g. `http://gluetun:8080`). |
| `POS_QBITTORRENT_USERNAME` | *(unset)* | Optional qBittorrent username. |
| `POS_QBITTORRENT_PASSWORD` | *(unset)* | Optional qBittorrent password. |
| `POS_SONARR_URL` | *(unset)* | Optional Sonarr URL (e.g. `http://sonarr:8989`). |
| `POS_SONARR_API_KEY` | *(unset)* | Optional Sonarr API key. |
| `POS_RADARR_URL` | *(unset)* | Optional Radarr URL (e.g. `http://radarr:7878`). |
| `POS_RADARR_API_KEY` | *(unset)* | Optional Radarr API key. |
| `POS_GLUETUN_URL` | *(unset)* | Optional Gluetun control server URL (e.g. `http://gluetun:8050`). |
| `POS_GLUETUN_API_KEY` | *(unset)* | Optional Gluetun HTTP control server API key sent as `X-API-Key`. Required on newer `qmcgaw/gluetun:latest` images unless Gluetun sets `HTTP_CONTROL_SERVER_AUTH_DEFAULT_ROLE={"auth":"none"}`. |
| `POS_DIAGNOSTIC_TARGETS` | *(empty)* | Comma-separated extra host/port targets for network diagnostics. |
| `POS_WS_POLL_INTERVAL` | `3.0` | WebSocket telemetry push interval in seconds. |

### Volume Mounts

| Container Path | Mode | Required | Purpose |
| --- | --- | --- | --- |
| `/var/run/docker.sock` | `ro` or `rw` | **Yes** | Inspects containers, logs, stats, and performs start/stop/restart/deploy actions. |
| `/config` | `rw` | **Yes** | Persists `config.json`, `agent.db`, and `custom_services.yaml` across container updates. |
| `/media` | `ro` | Optional | Enables Storage Explorer and media-library matching for your movies/TV/music. |
| `/downloads` | `rw` | Optional | Enables Downloads Cleanup to scan and remove completed or orphaned downloads. |

---

## Remote Access & Platform Guides

### Tailscale / WireGuard Remote Access
Do **not** port-forward `8420` directly to the public internet over plain HTTP.
- **Tailscale (Recommended):**
  1. Connect your server and client devices to the same Tailnet.
  2. Expose `pos-agent` over automatic HTTPS with Tailscale Serve:
     ```bash
     tailscale serve --bg http://127.0.0.1:8420
     ```
  3. Set `POS_PUBLIC_URL=https://<your-node>.<your-tailnet>.ts.net` and pair using that HTTPS URL.
- **WireGuard:** Connect your client to your WireGuard tunnel and pair using your server's private LAN or WireGuard IP (`http://10.x.x.x:8420`).

### HTTPS Reverse Proxies (Caddy / Nginx / Traefik)
`pos-agent` uses WebSockets (`/api/events`) for live telemetry. Ensure your reverse proxy forwards `Upgrade` and `Connection` headers:
- **Caddy:**
  ```caddyfile
  pos.yourdomain.com {
      reverse_proxy 127.0.0.1:8420
  }
  ```
- **Nginx / Nginx Proxy Manager:** Enable **WebSockets Support** in the proxy host settings and forward to `http://<server-ip>:8420`.

### Portainer / Unraid / TrueNAS Scale
- **Portainer:** Go to **Stacks → Add stack**, paste the `docker-compose.yml` above, adjust host paths (`/media`, `/downloads`, `./config`), and click **Deploy the stack**.
- **Unraid:** Add a custom Docker container using `ghcr.io/ryandezall-afk/pos-agent:latest`, map port `8420:8420`, map `/var/run/docker.sock`, `/mnt/user/appdata/pos-agent:/config`, and optionally `/mnt/user/data/media:/media:ro` and `/mnt/user/data/downloads:/downloads`.
- **TrueNAS Scale:** Deploy as a **Custom App** (or Docker Compose via Dockge/Portainer) with host path mounts for `/config`, `/var/run/docker.sock`, and your dataset paths.

---

## Troubleshooting

- **App says server is unreachable:**
  - Verify `pos-agent` is running (`docker ps`) and healthy (`curl http://localhost:8420/version`).
  - Check host firewall rules for port `8420/tcp` on your LAN/Tailscale interface.
  - On iOS/macOS, ensure **Local Network** permission is granted in System Settings.
- **Containers or logs don't appear:**
  - Confirm `/var/run/docker.sock:/var/run/docker.sock` is mounted in `docker-compose.yml`.
- **Live telemetry doesn't update behind a reverse proxy:**
  - Enable WebSocket support (`Upgrade` / `Connection` headers) for `/api/events`.
- **Need to reset your API key or re-enable pairing:**
  - Set a new `POS_API_KEY` in `docker-compose.yml` (or delete `/config/config.json` to regenerate on next boot) and run `docker compose up -d`.

---

## Demo Mode, Privacy & Bug Reports

- **Try Demo Mode:** Don't have a server ready yet? Launch the app and tap **Try Demo Mode** on the setup screen to explore the full UI offline with realistic sample data—zero network requests are made.
- **Privacy Policy:** Power of Simple collects **zero analytics, ads, or telemetry**, and never routes your traffic through developer servers. Read the full [**Privacy Policy**](./PRIVACY_POLICY.md).
- **Reporting Bugs (Support Diagnostics):** Before opening an issue on [**GitHub Issues**](https://github.com/ryandezall-afk/Power_of_simple/issues), go to **Settings → Support Diagnostics → Copy Support Diagnostics** in the app. It generates a sanitized diagnostic bundle with API keys, tokens, URLs, IP addresses, and hostnames automatically redacted.

---

## License

Power of Simple is licensed under the [**GNU Affero General Public License v3.0 (AGPL-3.0)**](./LICENSE).
