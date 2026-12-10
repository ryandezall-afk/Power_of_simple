# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in **Power of Simple**, please **do not** open a public GitHub Issue.

Instead, report it privately via [GitHub Security Advisories](https://github.com/ryandezall-afk/Power_of_simple/security/advisories/new) with:
- A clear description of the issue and affected component (`app/` or `agent/`).
- Steps to reproduce or a proof of concept.
- Any suggested remediation.

We will acknowledge reports as quickly as possible and work on a fix before any public disclosure.

## Server Hardening Checklist

When self-hosting `pos-agent`:
1. Always set a strong random `POS_API_KEY` (`openssl rand -base64 24`) and set `POS_AUTO_PAIR=false`.
2. Never expose port `8420` directly to the public internet over plain HTTP — place it behind **Tailscale**, **WireGuard**, or a **TLS reverse proxy** (Caddy, Nginx, Traefik).
3. Keep `/var/run/docker.sock` mounted only inside `pos-agent` and never expose the Docker daemon over TCP.
4. Restrict `POS_CORS_ORIGINS` if you only access the web UI from specific origins.
