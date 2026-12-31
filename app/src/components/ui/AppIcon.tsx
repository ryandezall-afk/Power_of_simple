import { useState } from 'react';
import { Box, Sparkles } from 'lucide-react';

const SLUG_ALIASES: Record<string, string> = {
  'power-of-simple-agent': 'docker',
  'pos-agent': 'docker',
  dashboard: 'homepage',
  seerr: 'jellyseerr',
  homeassistant: 'home-assistant',
  'home assistant': 'home-assistant',
  'home-assistant': 'home-assistant',
  qbittorrent: 'qbittorrent',
  pihole: 'pi-hole',
  'pi-hole': 'pi-hole',
  adguardhome: 'adguard-home',
  'adguard-home': 'adguard-home',
  technitium: 'technitium',
  'technitium-dns': 'technitium',
  'uptime-kuma': 'uptime-kuma',
  'paperless-ngx': 'paperless-ngx',
  'open-webui': 'open-webui',
  'stirling-pdf': 'stirling-pdf',
  'actual-budget': 'actual-budget',
  jellyfin: 'jellyfin',
  sonarr: 'sonarr',
  radarr: 'radarr',
  prowlarr: 'prowlarr',
  bazarr: 'bazarr',
  lidarr: 'lidarr',
  readarr: 'readarr',
  deemix: 'deemix',
  portainer: 'portainer',
  homarr: 'homarr',
  gluetun: 'gluetun',
  flaresolverr: 'flaresolverr',
  vaultwarden: 'vaultwarden',
  tautulli: 'tautulli',
  jellystat: 'jellystat',
  audiobookshelf: 'audiobookshelf',
  immich: 'immich',
  nextcloud: 'nextcloud',
  syncthing: 'syncthing',
  n8n: 'n8n',
  mealie: 'mealie',
  watchtower: 'watchtower',
  grafana: 'grafana',
  sabnzbd: 'sabnzbd',
  beszel: 'beszel',
  dispatcharr: 'dispatcharr',
  'live-sports': 'tvheadend',
  plex: 'plex',
  ollama: 'ollama',
  cloudflared: 'cloudflare',
  'calibre-web-automated': 'calibre-web',
  'nginx-proxy-manager': 'nginx-proxy-manager',
  tailscale: 'tailscale',
  authelia: 'authelia',
  dozzle: 'dozzle',
  homepage: 'homepage',
  'speedtest-tracker': 'speedtest-tracker',
  scrutiny: 'scrutiny',
  glances: 'glances',
  'it-tools': 'it-tools',
  forgejo: 'forgejo',
  gitea: 'gitea',
  vikunja: 'vikunja',
  memos: 'memos',
  duplicati: 'duplicati',
  kopia: 'kopia',
  mosquitto: 'mosquitto',
  'node-red': 'node-red',
  overseerr: 'overseerr',
  unpackerr: 'unpackerr',
  recyclarr: 'recyclarr',
  maintainerr: 'maintainerr',
  navidrome: 'navidrome',
};

export function resolveAppIconUrl(nameOrId: string): string {
  const key = nameOrId.trim().toLowerCase();
  const slug =
    SLUG_ALIASES[key] ||
    key.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!slug) return '';
  return `https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/png/${encodeURIComponent(slug)}.png`;
}

interface AppIconProps {
  name: string;
  size?: 'sm' | 'md' | 'lg';
  isContainer?: boolean;
  className?: string;
}

export function AppIcon({ name, size = 'md', isContainer = true, className = '' }: AppIconProps) {
  const [failed, setFailed] = useState(false);
  const url = resolveAppIconUrl(name);

  const imgSize =
    size === 'sm' ? 'h-4 w-4' : size === 'lg' ? 'h-7 w-7' : 'h-5 w-5';

  if (!url || failed) {
    return isContainer ? (
      <Box className={`${imgSize} ${className}`} />
    ) : (
      <Sparkles className={`${imgSize} ${className}`} />
    );
  }

  return (
    <img
      src={url}
      alt={name}
      loading="lazy"
      onError={() => setFailed(true)}
      className={`${imgSize} shrink-0 rounded object-contain ${className}`}
    />
  );
}
