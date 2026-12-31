import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  ExternalLink,
  Eye,
  EyeOff,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type { AgentClient } from '../../lib/api';
import { applyStorageRootsToVolumes, useStoragePaths } from '../../lib/storagePaths';
import { useBackHandler, useEscapeKey } from '../../lib/useEscapeKey';
import {
  getSessionCache,
  getSessionCacheEntry,
  loadWarmState,
  patchWarmState,
  setSessionCache,
} from '../../lib/viewCache';
import type { ActionResult, ContainerInfo, CustomService } from '../../types';
import { AppIcon } from '../ui/AppIcon';
import { ConfirmModal } from '../ui/ConfirmModal';
const ToolDashboardView = lazy(() =>
  import('./ToolDashboardView').then((m) => ({ default: m.ToolDashboardView }))
);

interface AppsViewProps {
  client: AgentClient;
  serverUrl?: string;
  onActionResult: (res: ActionResult) => void;
  refreshKey?: number;
  isActive?: boolean;
}

interface ToolPreset {
  id: string;
  name: string;
  category: string;
  description: string;
  port: number;
  internal_url: string;
}

const TOOL_PRESETS: ToolPreset[] = [
  { id: 'jellyfin', name: 'Jellyfin', category: 'Media', description: 'Movies, TV, anime & music streaming', port: 8096, internal_url: 'http://jellyfin:8096' },
  { id: 'deemix', name: 'Deemix', category: 'Music', description: 'High-quality Deezer music downloader', port: 6595, internal_url: 'http://deemix:6595' },
  { id: 'qbittorrent', name: 'qBittorrent', category: 'Downloads', description: 'Torrent client routed through ProtonVPN', port: 8080, internal_url: 'http://gluetun:8080' },
  { id: 'sonarr', name: 'Sonarr', category: 'Media', description: 'TV & anime automation', port: 8989, internal_url: 'http://sonarr:8989' },
  { id: 'radarr', name: 'Radarr', category: 'Media', description: 'Movie automation', port: 7878, internal_url: 'http://radarr:7878' },
  { id: 'prowlarr', name: 'Prowlarr', category: 'Indexers', description: 'Indexer manager', port: 9696, internal_url: 'http://prowlarr:9696' },
  { id: 'seerr', name: 'Seerr', category: 'Media', description: 'Media request manager', port: 5055, internal_url: 'http://seerr:5055' },
  { id: 'dispatcharr', name: 'Dispatcharr', category: 'Live TV', description: 'Live TV & IPTV hub', port: 9191, internal_url: 'http://dispatcharr:9191' },
  { id: 'live-sports', name: 'Live Sports', category: 'Live TV', description: 'Multi-source live sports M3U & HLS proxy', port: 8765, internal_url: '' },
  { id: 'jellyball', name: 'Jellyball', category: 'Live TV', description: 'Live sports tuner', port: 8000, internal_url: 'http://gluetun:8000' },
  { id: 'portainer', name: 'Portainer', category: 'System', description: 'Docker web manager', port: 9000, internal_url: 'http://portainer:9000' },
  { id: 'homarr', name: 'Homarr', category: 'Dashboard', description: 'Service dashboard', port: 7575, internal_url: 'http://homarr:7575' },
  { id: 'homeassistant', name: 'Home Assistant', category: 'Smart Home', description: 'Smart home automation', port: 8123, internal_url: 'http://127.0.0.1:8123' },
  { id: 'flaresolverr', name: 'FlareSolverr', category: 'Indexers', description: 'Cloudflare proxy', port: 8191, internal_url: 'http://flaresolverr:8191' },
  { id: 'shelfmark', name: 'Shelfmark', category: 'Media', description: 'Book & audiobook downloader', port: 8084, internal_url: 'http://shelfmark:8084' },
  { id: 'slskd', name: 'Soulseek (slskd)', category: 'Downloads', description: 'Soulseek P2P music & book client', port: 5030, internal_url: 'http://slskd:5030' },
  { id: 'technitium', name: 'Technitium DNS', category: 'Networking', description: 'Authoritative & recursive DNS server with ad-blocking', port: 5380, internal_url: 'http://localhost:5380' },
];

interface UnifiedApp {
  key: string;
  name: string;
  container?: ContainerInfo;
  service?: CustomService;
  preset?: ToolPreset;
}

export function AppsView({ client, serverUrl, onActionResult, refreshKey = 0, isActive = true }: AppsViewProps) {
  const cacheKey = 'getBaseUrl' in client && typeof client.getBaseUrl === 'function' ? client.getBaseUrl() : null;
  const readCachedContainers = () =>
    getSessionCache<ContainerInfo[]>(cacheKey, 'containers') ?? loadWarmState(cacheKey)?.containers ?? [];
  const readCachedServices = () =>
    getSessionCache<CustomService[]>(cacheKey, 'customServices') ?? loadWarmState(cacheKey)?.customServices ?? [];
  const readCachedHttpsByPort = () =>
    getSessionCache<Record<string, string>>(cacheKey, 'httpsByPort') ?? loadWarmState(cacheKey)?.httpsByPort ?? {};

  const [containers, setContainers] = useState<ContainerInfo[]>(() => readCachedContainers());
  const [services, setServices] = useState<CustomService[]>(() => readCachedServices());
  const [httpsByPort, setHttpsByPort] = useState<Record<string, string>>(() => readCachedHttpsByPort());
  const hasDataRef = useRef(containers.length > 0 || services.length > 0);
  hasDataRef.current = containers.length > 0 || services.length > 0;
  const [loading, setLoading] = useState(() => !hasDataRef.current);
  const [loadError, setLoadError] = useState<string | null>(null);
  const lastFetchedAtRef = useRef<number>(
    getSessionCacheEntry<ContainerInfo[]>(cacheKey, 'containers')?.updatedAt ?? 0
  );
  const inFlightRef = useRef(false);
  const [search, setSearch] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [savingTool, setSavingTool] = useState(false);

  // Selected Service API Dashboard
  const [selectedServiceId, setSelectedServiceId] = useState<string | null>(null);
  const [confirmStopContainer, setConfirmStopContainer] = useState<ContainerInfo | null>(null);
  const [confirmDeleteService, setConfirmDeleteService] = useState<CustomService | null>(null);

  // Logs Modal
  const [logsModal, setLogsModal] = useState<{ name: string; logs: string } | null>(null);

  // Container Settings Modal (Limits / Env / Mounts)
  const [settingsContainer, setSettingsContainer] = useState<ContainerInfo | null>(null);
  const [settingsTab, setSettingsTab] = useState<'limits' | 'env' | 'mounts'>('limits');
  const [cpuLimitInput, setCpuLimitInput] = useState('');
  const [memCapInput, setMemCapInput] = useState('');
  const [restartPolicyInput, setRestartPolicyInput] = useState('unless-stopped');
  const [envText, setEnvText] = useState('');
  const [mountsText, setMountsText] = useState('');
  const [portsText, setPortsText] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);
  const [storagePaths, setStoragePaths] = useStoragePaths();

  // Tool / API Key Modal
  const [toolModalOpen, setToolModalOpen] = useState(false);
  const [toolId, setToolId] = useState('');
  const [toolName, setToolName] = useState('');
  const [toolCategory, setToolCategory] = useState('Media');
  const [toolDesc, setToolDesc] = useState('');
  const [toolUrl, setToolUrl] = useState('');
  const [toolInternalUrl, setToolInternalUrl] = useState('');
  const [toolAdapter, setToolAdapter] = useState('auto');
  const [toolApiKey, setToolApiKey] = useState('');
  const [showToolApiKey, setShowToolApiKey] = useState(false);
  const [toolApiKeyStatus, setToolApiKeyStatus] = useState<string | null>(null);
  const [toolApiKeyReason, setToolApiKeyReason] = useState<string | null>(null);

  // Deploy New Container Wizard
  const [deployOpen, setDeployOpen] = useState(false);
  const [deploying, setDeploying] = useState(false);
  const [depName, setDepName] = useState('');
  const [depImage, setDepImage] = useState('');
  const [depHostPort, setDepHostPort] = useState('');
  const [depContainerPort, setDepContainerPort] = useState('');
  const [depExtraPortsText, setDepExtraPortsText] = useState('');
  const [depBindLocalhost, setDepBindLocalhost] = useState(true);
  const [depAutoHttps, setDepAutoHttps] = useState(true);
  const [depRouteVpn, setDepRouteVpn] = useState(false);
  const [depSaveCompose, setDepSaveCompose] = useState(true);
  const [depVolumesText, setDepVolumesText] = useState('');
  const [depEnvText, setDepEnvText] = useState('TZ=America/Edmonton\nPUID=1000\nPGID=1000');
  const [depCpuLimit, setDepCpuLimit] = useState('');
  const [depMemCap, setDepMemCap] = useState('');
  const [depNetworkMode, setDepNetworkMode] = useState('');
  const [depCapAddText, setDepCapAddText] = useState('');
  const [depDevicesText, setDepDevicesText] = useState('');
  const [depCommand, setDepCommand] = useState('');
  const [depUseGpu, setDepUseGpu] = useState(false);
  const [depAdvancedOpen, setDepAdvancedOpen] = useState(false);
  const [templateQuery, setTemplateQuery] = useState('');

  const serverHost = useMemo(() => {
    const fallbackHost =
      typeof window !== 'undefined' && window.location.hostname && window.location.hostname !== 'localhost'
        ? window.location.hostname
        : 'localhost';
    if (!serverUrl || serverUrl.startsWith('demo://')) return fallbackHost;
    try {
      return new URL(serverUrl).hostname || fallbackHost;
    } catch {
      return fallbackHost;
    }
  }, [serverUrl]);

  const loadAll = async (background = false) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    if (!background || !hasDataRef.current) {
      setLoading(true);
    }
    if (!hasDataRef.current) {
      setLoadError(null);
    }
    // Fetch Tailscale HTTPS route map asynchronously without blocking container/service render
    void client
      .securityOverview()
      .then((sec) => {
        const map: Record<string, string> = {};
        for (const r of sec?.tailscale?.serve?.routes ?? []) {
          const localPort = r.target.split(':').pop() || '';
          if (localPort && r.url) {
            map[localPort] = r.url;
          }
        }
        setHttpsByPort(map);
        if (cacheKey) {
          setSessionCache(cacheKey, 'httpsByPort', map);
          patchWarmState(cacheKey, { httpsByPort: map });
        }
      })
      .catch(() => {
        // Non-critical for displaying apps/containers
      });

    try {
      const [cRes, sRes] = await Promise.all([
        client.containers(true).then((v) => ({ ok: true as const, v })).catch((e) => ({ ok: false as const, e })),
        client.customServices().then((v) => ({ ok: true as const, v })).catch((e) => ({ ok: false as const, e })),
      ]);
      const now = Date.now();
      if (cRes.ok) {
        setContainers(cRes.v);
        if (cacheKey) {
          setSessionCache(cacheKey, 'containers', cRes.v, now);
          patchWarmState(cacheKey, { containers: cRes.v });
        }
      }
      if (sRes.ok) {
        setServices(sRes.v);
        if (cacheKey) {
          setSessionCache(cacheKey, 'customServices', sRes.v, now);
          patchWarmState(cacheKey, { customServices: sRes.v });
        }
      }
      if (cRes.ok || sRes.ok) {
        setLoadError(null);
        lastFetchedAtRef.current = now;
      } else {
        const msg =
          cRes.e instanceof Error
            ? cRes.e.message
            : sRes.e instanceof Error
              ? sRes.e.message
              : 'Unable to load apps & containers.';
        setLoadError(msg);
      }
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  };

  const getContainerPorts = (c?: ContainerInfo): { hostPort?: number; containerPort?: number } => {
    if (!c?.ports?.length) return {};
    for (const p of c.ports) {
      const arrowMatch = p.match(/^(\d+)->(\d+)/);
      if (arrowMatch) {
        return { hostPort: Number(arrowMatch[1]), containerPort: Number(arrowMatch[2]) };
      }
      const singleMatch = p.match(/^(\d+)/);
      if (singleMatch) {
        return { containerPort: Number(singleMatch[1]) };
      }
    }
    return {};
  };

  const isInternalDockerUrl = (rawUrl?: string): boolean => {
    if (!rawUrl) return false;
    try {
      const host = new URL(rawUrl).hostname.toLowerCase();
      if (!host) return false;
      if (host === '127.0.0.1' || host === '::1') return true;
      if (host === 'localhost' && serverHost !== 'localhost') return true;
      if (!host.includes('.') && !host.includes(':')) return true;
      return false;
    } catch {
      return false;
    }
  };

  const resolveExternalUrl = (
    rawUrl?: string,
    presetPort?: number,
    container?: ContainerInfo
  ): string => {
    const { hostPort } = getContainerPorts(container);
    let portStr = presetPort ? String(presetPort) : hostPort ? String(hostPort) : '';
    if (!portStr && rawUrl) {
      try {
        portStr = new URL(rawUrl).port;
      } catch {
        // ignore invalid URL
      }
    }
    if (portStr && httpsByPort[portStr]) {
      return httpsByPort[portStr];
    }
    if (rawUrl && !isInternalDockerUrl(rawUrl)) {
      return rawUrl;
    }
    return portStr ? `http://${serverHost}:${portStr}` : '';
  };

  useBackHandler(isActive && Boolean(selectedServiceId), () => setSelectedServiceId(null), {
    escape: false,
    isOverlay: false,
  });

  useEscapeKey(
    isActive && Boolean(settingsContainer || logsModal || deployOpen || toolModalOpen),
    () => {
      if (logsModal) setLogsModal(null);
      else if (settingsContainer) setSettingsContainer(null);
      else if (deployOpen) setDeployOpen(false);
      else if (toolModalOpen) setToolModalOpen(false);
    }
  );

  useEffect(() => {
    const cachedC = readCachedContainers();
    const cachedS = readCachedServices();
    if (cachedC.length > 0) setContainers((prev) => (prev.length > 0 ? prev : cachedC));
    if (cachedS.length > 0) setServices((prev) => (prev.length > 0 ? prev : cachedS));
    void loadAll(cachedC.length > 0 || cachedS.length > 0 || hasDataRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, refreshKey]);

  useEffect(() => {
    if (!isActive) return;
    if (Date.now() - lastFetchedAtRef.current > 10_000) {
      void loadAll(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive]);

  const unifiedApps = useMemo<UnifiedApp[]>(() => {
    const map = new Map<string, UnifiedApp>();
    const presetMap = new Map(TOOL_PRESETS.map((p) => [p.id, p]));

    for (const c of containers) {
      const key = c.name.toLowerCase();
      map.set(key, {
        key,
        name: presetMap.get(key)?.name ?? c.name,
        container: c,
        preset: presetMap.get(key),
      });
    }

    for (const s of services) {
      const key = s.id.toLowerCase();
      const existing = map.get(key);
      if (existing) {
        existing.service = s;
        existing.name = s.name;
      } else {
        map.set(key, {
          key,
          name: s.name,
          service: s,
          preset: presetMap.get(key),
        });
      }
    }

    const list = Array.from(map.values());
    const q = search.trim().toLowerCase();
    return list
      .filter((app) => {
        if (!q) return true;
        return (
          app.name.toLowerCase().includes(q) ||
          (app.container?.image.toLowerCase().includes(q) ?? false) ||
          (app.service?.category?.toLowerCase().includes(q) ?? false)
        );
      })
      .sort((a, b) => {
        const aRun = a.container?.state === 'running' ? 0 : 1;
        const bRun = b.container?.state === 'running' ? 0 : 1;
        if (aRun !== bRun) return aRun - bRun;
        return a.name.localeCompare(b.name);
      });
  }, [containers, services, search]);

  const openManageService = async (app: UnifiedApp) => {
    if (app.service) {
      setSelectedServiceId(app.service.id);
      return;
    }
    // Auto-create a service profile for a known preset or container so user can configure API right away
    const preset = app.preset;
    const { containerPort, hostPort } = getContainerPorts(app.container);
    const resolvedExt = resolveExternalUrl(undefined, preset?.port, app.container);
    const resolvedInt =
      preset?.internal_url ||
      (app.container && (containerPort || hostPort)
        ? `http://${app.key}:${containerPort ?? hostPort}`
        : '');
    const newSvc: CustomService = {
      id: app.key,
      name: app.name,
      category: preset?.category ?? 'Container',
      description: preset?.description ?? app.container?.image ?? '',
      url: resolvedExt,
      internal_url: resolvedInt,
    };
    try {
      const res = await client.dispatchAction('custom', 'save_service', { service: newSvc });
      if (res.ok) {
        await loadAll();
        setSelectedServiceId(newSvc.id);
      } else {
        onActionResult(res);
      }
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'custom',
        action: 'save_service',
        message: err instanceof Error ? err.message : `Unable to open ${app.name} dashboard.`,
        data: {},
      });
    }
  };

  const openToolEdit = (svc?: CustomService, preset?: ToolPreset, container?: ContainerInfo) => {
    const id = (svc?.id ?? preset?.id ?? '').toLowerCase();
    const matchedPreset = preset ?? TOOL_PRESETS.find((p) => p.id === id);
    const matchedContainer =
      container ?? (id ? containers.find((c) => c.name.toLowerCase() === id) : undefined);
    const { containerPort, hostPort } = getContainerPorts(matchedContainer);
    const resolvedExternal = resolveExternalUrl(svc?.url, matchedPreset?.port, matchedContainer);
    const cleanExistingInternal =
      svc?.internal_url && !svc.internal_url.toLowerCase().includes('.ts.net')
        ? svc.internal_url
        : '';
    const fallbackContainerInternal =
      matchedContainer && (containerPort || hostPort)
        ? `http://${matchedContainer.name}:${containerPort ?? hostPort}`
        : '';
    setToolId(svc?.id ?? preset?.id ?? '');
    setToolName(svc?.name ?? preset?.name ?? '');
    setToolCategory(svc?.category ?? preset?.category ?? 'Media');
    setToolDesc(svc?.description ?? preset?.description ?? '');
    setToolUrl(resolvedExternal);
    setToolInternalUrl(cleanExistingInternal || matchedPreset?.internal_url || fallbackContainerInternal);
    setToolAdapter(svc?.adapter ?? 'auto');
    setToolApiKey(svc?.api_key ?? '');
    setToolApiKeyStatus(null);
    setToolApiKeyReason(null);
    setToolModalOpen(true);

    // Auto-detect API key from container config if not yet saved in custom_services.yaml
    if (id) {
      client
        .serviceConnections(id)
        .then((res) => {
          if (res.api_key && !svc?.api_key) {
            setToolApiKey((prev) => prev || res.api_key || '');
          }
          setToolApiKeyStatus(res.api_key_status ?? null);
          setToolApiKeyReason(res.api_key_reason ?? null);
        })
        .catch(() => {
          // ignore if unavailable
        });
    }
  };

  const handleSaveTool = async (e: React.FormEvent) => {
    e.preventDefault();
    const id = (toolId || toolName).trim().toLowerCase().replace(/[^a-z0-9-_]+/g, '-');
    if (!id || !toolName.trim()) {
      onActionResult({
        ok: false,
        module: 'custom',
        action: 'save_service',
        message: 'Service name is required.',
        data: {},
      });
      return;
    }
    setSavingTool(true);
    try {
      const svc: CustomService = {
        id,
        name: toolName.trim(),
        category: toolCategory.trim() || 'Custom',
        description: toolDesc.trim(),
        adapter: toolAdapter !== 'auto' ? toolAdapter : undefined,
        url: toolUrl.trim().replace(/\/+$/, ''),
        internal_url: toolInternalUrl.trim().replace(/\/+$/, ''),
        api_key: toolApiKey.trim() || undefined,
      };
      const res = await client.dispatchAction('custom', 'save_service', { service: svc });
      onActionResult(res);
      if (res.ok) {
        setToolModalOpen(false);
        await loadAll();
      }
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'custom',
        action: 'save_service',
        message: err instanceof Error ? err.message : 'Failed to save service configuration.',
        data: {},
      });
    } finally {
      setSavingTool(false);
    }
  };

  interface DeployTemplate {
    label: string;
    name: string;
    image: string;
    hostPort: string;
    containerPort: string;
    volumes: string;
    env: string;
    extraPorts?: string;
    networkMode?: string;
    capAdd?: string;
    devices?: string;
    command?: string;
    useGpu?: boolean;
    routeViaVpn?: boolean;
  }

  const DEPLOY_TEMPLATES: DeployTemplate[] = [
    // Security, VPN & Networking
    {
      label: 'Gluetun (VPN Client)',
      name: 'gluetun',
      image: 'qmcgaw/gluetun:latest',
      hostPort: '8080',
      containerPort: '8080',
      extraPorts: '8888:8888',
      volumes: '/data/configs/gluetun:/gluetun',
      env: 'VPN_SERVICE_PROVIDER=protonvpn\nVPN_TYPE=wireguard\nWIREGUARD_PRIVATE_KEY=REPLACE_ME\nSERVER_COUNTRIES=Canada\nTZ=America/Edmonton',
      capAdd: 'NET_ADMIN',
      devices: '/dev/net/tun:/dev/net/tun',
    },
    {
      label: 'Nginx Proxy Manager',
      name: 'nginx-proxy-manager',
      image: 'jc21/nginx-proxy-manager:latest',
      hostPort: '81',
      containerPort: '81',
      extraPorts: '80:80\n443:443',
      volumes: '/data/configs/npm/data:/data\n/data/configs/npm/letsencrypt:/etc/letsencrypt',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Tailscale (VPN Mesh)',
      name: 'tailscale',
      image: 'tailscale/tailscale:latest',
      hostPort: '',
      containerPort: '',
      networkMode: 'host',
      capAdd: 'NET_ADMIN\nSYS_MODULE',
      devices: '/dev/net/tun:/dev/net/tun',
      volumes: '/data/configs/tailscale:/var/lib/tailscale',
      env: 'TS_AUTHKEY=tskey-auth-REPLACE_ME\nTS_STATE_DIR=/var/lib/tailscale\nTS_USERSPACE=false',
    },
    {
      label: 'Cloudflared (Tunnel)',
      name: 'cloudflared',
      image: 'cloudflare/cloudflared:latest',
      hostPort: '',
      containerPort: '',
      command: 'tunnel --no-autoupdate run',
      volumes: '',
      env: 'TUNNEL_TOKEN=REPLACE_ME\nTZ=America/Edmonton',
    },
    {
      label: 'Authelia (SSO & 2FA)',
      name: 'authelia',
      image: 'authelia/authelia:latest',
      hostPort: '9091',
      containerPort: '9091',
      volumes: '/data/configs/authelia:/config',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Vaultwarden (Passwords)',
      name: 'vaultwarden',
      image: 'vaultwarden/server:latest',
      hostPort: '8222',
      containerPort: '80',
      volumes: '/data/configs/vaultwarden:/data',
      env: 'SIGNUPS_ALLOWED=true\nTZ=America/Edmonton',
    },
    {
      label: 'AdGuard Home (DNS Adblock)',
      name: 'adguardhome',
      image: 'adguard/adguardhome:latest',
      hostPort: '3000',
      containerPort: '3000',
      volumes: '/data/configs/adguardhome/work:/opt/adguardhome/work\n/data/configs/adguardhome/conf:/opt/adguardhome/conf',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Pi-hole (DNS Adblock)',
      name: 'pihole',
      image: 'pihole/pihole:latest',
      hostPort: '8088',
      containerPort: '80',
      volumes: '/data/configs/pihole/etc-pihole:/etc/pihole',
      env: 'TZ=America/Edmonton',
    },
    // Media & *arr Stack
    {
      label: 'Live Sports (M3U & HLS Proxy)',
      name: 'live-sports',
      image: 'ghcr.io/yowmamasita/live-sports:latest',
      hostPort: '8765',
      containerPort: '8765',
      volumes: '/data/configs/live-sports:/data',
      env: 'STATE_FILE=/data/state.json\nDL_STARTS_PER_WINDOW=4',
      routeViaVpn: true,
    },
    {
      label: 'Jellyfin (Media Server)',
      name: 'jellyfin',
      image: 'jellyfin/jellyfin:latest',
      hostPort: '8096',
      containerPort: '8096',
      volumes: '/data/configs/jellyfin:/config\n/data/media:/media',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Seerr (Media Requests)',
      name: 'seerr',
      image: 'fallenbagel/jellyseerr:latest',
      hostPort: '5055',
      containerPort: '5055',
      volumes: '/data/configs/seerr:/app/config',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Sonarr (TV Shows)',
      name: 'sonarr',
      image: 'lscr.io/linuxserver/sonarr:latest',
      hostPort: '8989',
      containerPort: '8989',
      volumes: '/data/configs/sonarr:/config\n/data/media:/media',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton',
    },
    {
      label: 'Radarr (Movies)',
      name: 'radarr',
      image: 'lscr.io/linuxserver/radarr:latest',
      hostPort: '7878',
      containerPort: '7878',
      volumes: '/data/configs/radarr:/config\n/data/media:/media',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton',
    },
    {
      label: 'Prowlarr (Indexers)',
      name: 'prowlarr',
      image: 'lscr.io/linuxserver/prowlarr:latest',
      hostPort: '9696',
      containerPort: '9696',
      volumes: '/data/configs/prowlarr:/config',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton',
    },
    {
      label: 'Bazarr (Subtitles)',
      name: 'bazarr',
      image: 'lscr.io/linuxserver/bazarr:latest',
      hostPort: '6767',
      containerPort: '6767',
      volumes: '/data/configs/bazarr:/config\n/data/media:/media',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton',
    },
    {
      label: 'Lidarr (Music)',
      name: 'lidarr',
      image: 'lscr.io/linuxserver/lidarr:latest',
      hostPort: '8686',
      containerPort: '8686',
      volumes: '/data/configs/lidarr:/config\n/data/media:/media',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton',
    },
    {
      label: 'Readarr (Books)',
      name: 'readarr',
      image: 'ghcr.io/pennydreadful/bookshelf:hardcover',
      hostPort: '8787',
      containerPort: '8787',
      volumes: '/data/configs/readarr:/config\n/data/media:/media',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton',
    },
    {
      label: 'Audiobookshelf (Audiobooks)',
      name: 'audiobookshelf',
      image: 'ghcr.io/advplyr/audiobookshelf:latest',
      hostPort: '13378',
      containerPort: '80',
      volumes: '/data/configs/audiobookshelf:/config\n/data/configs/audiobookshelf/metadata:/metadata\n/data/media/Audiobooks:/audiobooks',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton',
    },
    {
      label: 'Kavita (Manga & Books)',
      name: 'kavita',
      image: 'lscr.io/linuxserver/kavita:latest',
      hostPort: '5000',
      containerPort: '5000',
      volumes: '/data/configs/kavita:/config\n/data/media/Manga:/manga\n/data/media/Books:/books',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton',
    },
    {
      label: 'Shelfmark (Book Downloader)',
      name: 'shelfmark',
      image: 'ghcr.io/calibrain/shelfmark:latest',
      hostPort: '8084',
      containerPort: '8084',
      volumes: '/data/configs/shelfmark:/config\n/data/media/Books:/books\n/data/media/Audiobooks:/audiobooks\n/data/media/Downloads:/downloads',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton\nINGEST_DIR=/books\nDESTINATION_AUDIOBOOK=/audiobooks\nFLASK_PORT=8084',
    },
    {
      label: 'Suwayomi (Manga Downloader)',
      name: 'suwayomi',
      image: 'ghcr.io/suwayomi/suwayomi-server:latest',
      hostPort: '4567',
      containerPort: '4567',
      volumes: '/data/configs/suwayomi:/home/suwayomi/.local/share/Tachidesk\n/data/media/Manga:/downloads',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton\nDOWNLOADS_PATH=/downloads\nDOWNLOAD_AS_CBZ=true',
    },
    {
      label: 'qBittorrent (Downloads)',
      name: 'qbittorrent',
      image: 'lscr.io/linuxserver/qbittorrent:latest',
      hostPort: '8080',
      containerPort: '8080',
      volumes: '/data/configs/qbittorrent:/config\n/data/media/Downloads:/downloads',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton',
    },
    {
      label: 'SABnzbd (Usenet)',
      name: 'sabnzbd',
      image: 'lscr.io/linuxserver/sabnzbd:latest',
      hostPort: '8085',
      containerPort: '8080',
      volumes: '/data/configs/sabnzbd:/config\n/data/media/Downloads:/downloads',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton',
    },
    {
      label: 'Deemix (Deezer Music)',
      name: 'deemix',
      image: 'registry.gitlab.com/bockiii/deemix-docker:latest',
      hostPort: '6595',
      containerPort: '6595',
      volumes: '/data/configs/deemix:/config\n/data/media/Music:/downloads',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton',
    },
    {
      label: 'Soulseek / slskd (P2P Music & Books)',
      name: 'slskd',
      image: 'slskd/slskd:latest',
      hostPort: '5030',
      containerPort: '5030',
      extraPorts: '50300:50300\n50300:50300/udp',
      volumes: '/data/configs/slskd:/app\n/data/media/Downloads:/downloads\n/data/media/Music:/music',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton\nSLSKD_REMOTE_CONFIGURATION=true\nSLSKD_USERNAME=admin\nSLSKD_PASSWORD=changeme',
    },
    {
      label: 'Soularr (Lidarr + Soulseek)',
      name: 'soularr',
      image: 'mrusse08/soularr:latest',
      hostPort: '',
      containerPort: '',
      volumes: '/data/configs/soularr:/data\n/data/media/Downloads:/downloads',
      env: 'TZ=America/Edmonton\nSCRIPT_INTERVAL=300',
    },
    {
      label: 'Pinchflat (YouTube Archiver)',
      name: 'pinchflat',
      image: 'ghcr.io/kieraneglin/pinchflat:latest',
      hostPort: '8945',
      containerPort: '8945',
      volumes: '/data/configs/pinchflat:/config\n/data/media/YouTube:/downloads',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'MeTube (Video Downloader)',
      name: 'metube',
      image: 'ghcr.io/alexta69/metube:latest',
      hostPort: '8081',
      containerPort: '8081',
      volumes: '/data/media/Downloads:/downloads',
      env: 'UID=1000\nGID=1000\nTZ=America/Edmonton',
    },
    {
      label: 'Jellystat (Jellyfin Stats)',
      name: 'jellystat',
      image: 'cyfershepard/jellystat:latest',
      hostPort: '3002',
      containerPort: '3000',
      volumes: '/data/configs/jellystat:/app/backend/backup-data',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Tautulli (Stats)',
      name: 'tautulli',
      image: 'lscr.io/linuxserver/tautulli:latest',
      hostPort: '8181',
      containerPort: '8181',
      volumes: '/data/configs/tautulli:/config',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton',
    },
    // Productivity, AI & Smart Home
    {
      label: 'Home Assistant',
      name: 'homeassistant',
      image: 'ghcr.io/home-assistant/home-assistant:stable',
      hostPort: '8123',
      containerPort: '8123',
      volumes: '/data/configs/homeassistant:/config',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Uptime Kuma (Monitoring)',
      name: 'uptime-kuma',
      image: 'louislam/uptime-kuma:1',
      hostPort: '3001',
      containerPort: '3001',
      volumes: '/data/configs/uptime-kuma:/app/data',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Beszel (Server Metrics)',
      name: 'beszel',
      image: 'henrygd/beszel:latest',
      hostPort: '8090',
      containerPort: '8090',
      volumes: '/data/configs/beszel:/beszel_data',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Grafana (Dashboards)',
      name: 'grafana',
      image: 'grafana/grafana-oss:latest',
      hostPort: '3003',
      containerPort: '3000',
      volumes: '/data/configs/grafana:/var/lib/grafana',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Syncthing (File Sync)',
      name: 'syncthing',
      image: 'lscr.io/linuxserver/syncthing:latest',
      hostPort: '8384',
      containerPort: '8384',
      volumes: '/data/configs/syncthing:/config\n/data/media:/data',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton',
    },
    {
      label: 'Nextcloud (Personal Cloud)',
      name: 'nextcloud',
      image: 'lscr.io/linuxserver/nextcloud:latest',
      hostPort: '8443',
      containerPort: '443',
      volumes: '/data/configs/nextcloud:/config\n/data/nextcloud:/data',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton',
    },
    {
      label: 'Paperless-ngx (Documents)',
      name: 'paperless-ngx',
      image: 'ghcr.io/paperless-ngx/paperless-ngx:latest',
      hostPort: '8010',
      containerPort: '8000',
      volumes: '/data/configs/paperless:/usr/src/paperless/data',
      env: 'PAPERLESS_TIME_ZONE=America/Edmonton',
    },
    {
      label: 'Stirling-PDF (PDF Tools)',
      name: 'stirling-pdf',
      image: 'frooodle/s-pdf:latest',
      hostPort: '8082',
      containerPort: '8080',
      volumes: '/data/configs/stirling-pdf:/configs',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Mealie (Recipes)',
      name: 'mealie',
      image: 'ghcr.io/mealie-recipes/mealie:latest',
      hostPort: '9925',
      containerPort: '9000',
      volumes: '/data/configs/mealie:/app/data',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'n8n (Workflow Automation)',
      name: 'n8n',
      image: 'n8nio/n8n:latest',
      hostPort: '5678',
      containerPort: '5678',
      volumes: '/data/configs/n8n:/home/node/.n8n',
      env: 'GENERIC_TIMEZONE=America/Edmonton',
    },
    {
      label: 'Open WebUI (Local AI)',
      name: 'open-webui',
      image: 'ghcr.io/open-webui/open-webui:main',
      hostPort: '3005',
      containerPort: '8080',
      volumes: '/data/configs/open-webui:/app/backend/data',
      env: 'OLLAMA_BASE_URL=http://ollama:11434\nTZ=America/Edmonton',
    },
    {
      label: 'Ollama (Local AI)',
      name: 'ollama',
      image: 'ollama/ollama:latest',
      hostPort: '11434',
      containerPort: '11434',
      volumes: '/data/configs/ollama:/root/.ollama',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Watchtower (Auto-Updates)',
      name: 'watchtower',
      image: 'containrrr/watchtower:latest',
      hostPort: '',
      containerPort: '',
      volumes: '/var/run/docker.sock:/var/run/docker.sock',
      env: 'WATCHTOWER_CLEANUP=true\nTZ=America/Edmonton',
    },
    {
      label: 'Portainer (Docker UI)',
      name: 'portainer',
      image: 'portainer/portainer-ce:latest',
      hostPort: '9000',
      containerPort: '9000',
      volumes: '/var/run/docker.sock:/var/run/docker.sock\n/data/configs/portainer:/data',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Homarr (App Dashboard)',
      name: 'homarr',
      image: 'ghcr.io/ajnart/homarr:latest',
      hostPort: '7575',
      containerPort: '7575',
      volumes: '/data/configs/homarr:/app/data/configs',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Homepage (App Dashboard)',
      name: 'homepage',
      image: 'ghcr.io/gethomepage/homepage:latest',
      hostPort: '3001',
      containerPort: '3000',
      volumes: '/data/configs/homepage:/app/config\n/var/run/docker.sock:/var/run/docker.sock:ro',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton',
    },
    // Media & *arr Extras
    {
      label: 'Plex (Media Server)',
      name: 'plex',
      image: 'lscr.io/linuxserver/plex:latest',
      hostPort: '32400',
      containerPort: '32400',
      volumes: '/data/configs/plex:/config\n/data/media:/media',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton\nVERSION=docker',
    },
    {
      label: 'Overseerr (Plex Requests)',
      name: 'overseerr',
      image: 'lscr.io/linuxserver/overseerr:latest',
      hostPort: '5055',
      containerPort: '5055',
      volumes: '/data/configs/overseerr:/config',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton',
    },
    {
      label: 'FlareSolverr (Indexer Proxy)',
      name: 'flaresolverr',
      image: 'ghcr.io/flaresolverr/flaresolverr:latest',
      hostPort: '8191',
      containerPort: '8191',
      volumes: '',
      env: 'LOG_LEVEL=info\nTZ=America/Edmonton',
    },
    {
      label: 'Unpackerr (Archive Extractor)',
      name: 'unpackerr',
      image: 'golift/unpackerr:latest',
      hostPort: '',
      containerPort: '',
      volumes: '/data/media/Downloads:/downloads',
      env: 'TZ=America/Edmonton\nUN_SONARR_0_URL=http://sonarr:8989\nUN_SONARR_0_API_KEY=REPLACE_ME\nUN_RADARR_0_URL=http://radarr:7878\nUN_RADARR_0_API_KEY=REPLACE_ME',
    },
    {
      label: 'Recyclarr (TRaSH Sync)',
      name: 'recyclarr',
      image: 'ghcr.io/recyclarr/recyclarr:latest',
      hostPort: '',
      containerPort: '',
      volumes: '/data/configs/recyclarr:/config',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Maintainerr (Media Cleanup)',
      name: 'maintainerr',
      image: 'ghcr.io/jorenn92/maintainerr:latest',
      hostPort: '6246',
      containerPort: '6246',
      volumes: '/data/configs/maintainerr:/opt/data',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Navidrome (Music Streaming)',
      name: 'navidrome',
      image: 'deluan/navidrome:latest',
      hostPort: '4533',
      containerPort: '4533',
      volumes: '/data/configs/navidrome:/data\n/data/media/Music:/music:ro',
      env: 'ND_SCANSCHEDULE=1h\nTZ=America/Edmonton',
    },
    {
      label: 'Calibre-Web Automated (Books)',
      name: 'calibre-web-automated',
      image: 'crocodilestick/calibre-web-automated:latest',
      hostPort: '8083',
      containerPort: '8083',
      volumes: '/data/configs/calibre-web:/config\n/data/media/Books:/calibre-library',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton',
    },
    {
      label: 'Komga (Comics & Manga)',
      name: 'komga',
      image: 'gotson/komga:latest',
      hostPort: '25600',
      containerPort: '25600',
      volumes: '/data/configs/komga:/config\n/data/media:/data',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Wizarr (Media Invites)',
      name: 'wizarr',
      image: 'ghcr.io/wizarrrr/wizarr:latest',
      hostPort: '5690',
      containerPort: '5690',
      volumes: '/data/configs/wizarr:/data/database',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Huntarr (Missing Media)',
      name: 'huntarr',
      image: 'huntarr/huntarr:latest',
      hostPort: '9705',
      containerPort: '9705',
      volumes: '/data/configs/huntarr:/config',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Transmission (Torrents)',
      name: 'transmission',
      image: 'lscr.io/linuxserver/transmission:latest',
      hostPort: '9092',
      containerPort: '9091',
      extraPorts: '51413:51413\n51413:51413/udp',
      volumes: '/data/configs/transmission:/config\n/data/media/Downloads:/downloads',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton',
    },
    {
      label: 'NZBGet (Usenet)',
      name: 'nzbget',
      image: 'lscr.io/linuxserver/nzbget:latest',
      hostPort: '6789',
      containerPort: '6789',
      volumes: '/data/configs/nzbget:/config\n/data/media/Downloads:/downloads',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton',
    },
    // Utilities, Monitoring, Backups & Smart Home
    {
      label: 'Dozzle (Container Logs)',
      name: 'dozzle',
      image: 'amir20/dozzle:latest',
      hostPort: '8090',
      containerPort: '8080',
      volumes: '/var/run/docker.sock:/var/run/docker.sock:ro',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Speedtest Tracker',
      name: 'speedtest-tracker',
      image: 'lscr.io/linuxserver/speedtest-tracker:latest',
      hostPort: '8765',
      containerPort: '80',
      volumes: '/data/configs/speedtest-tracker:/config',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton\nAPP_KEY=base64:REPLACE_WITH_32_BYTE_KEY',
    },
    {
      label: 'Scrutiny (Disk SMART)',
      name: 'scrutiny',
      image: 'ghcr.io/analogj/scrutiny:master-omnibus',
      hostPort: '8086',
      containerPort: '8080',
      extraPorts: '8087:8086',
      volumes: '/data/configs/scrutiny:/opt/scrutiny/config\n/data/configs/scrutiny/influxdb:/opt/scrutiny/influxdb\n/run/udev:/run/udev:ro',
      capAdd: 'SYS_RAWIO\nSYS_ADMIN',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Glances (System Monitor)',
      name: 'glances',
      image: 'nicolargo/glances:latest',
      hostPort: '61208',
      containerPort: '61208',
      volumes: '/var/run/docker.sock:/var/run/docker.sock:ro',
      env: 'GLANCES_OPT=-w\nTZ=America/Edmonton',
    },
    {
      label: 'IT-Tools (Dev Utilities)',
      name: 'it-tools',
      image: 'corentinth/it-tools:latest',
      hostPort: '8380',
      containerPort: '80',
      volumes: '',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Forgejo (Git Server)',
      name: 'forgejo',
      image: 'codeberg.org/forgejo/forgejo:latest',
      hostPort: '3002',
      containerPort: '3000',
      extraPorts: '2222:22',
      volumes: '/data/configs/forgejo:/data',
      env: 'USER_UID=1000\nUSER_GID=1000\nTZ=America/Edmonton',
    },
    {
      label: 'Gitea (Git Server)',
      name: 'gitea',
      image: 'gitea/gitea:latest',
      hostPort: '3003',
      containerPort: '3000',
      extraPorts: '2223:22',
      volumes: '/data/configs/gitea:/data',
      env: 'USER_UID=1000\nUSER_GID=1000\nTZ=America/Edmonton',
    },
    {
      label: 'Vikunja (Tasks)',
      name: 'vikunja',
      image: 'vikunja/vikunja:latest',
      hostPort: '3456',
      containerPort: '3456',
      volumes: '/data/configs/vikunja/files:/app/vikunja/files\n/data/configs/vikunja/db:/db',
      env: 'VIKUNJA_DATABASE_TYPE=sqlite\nVIKUNJA_DATABASE_PATH=/db/vikunja.db\nTZ=America/Edmonton',
    },
    {
      label: 'Actual Budget (Finance)',
      name: 'actual-budget',
      image: 'actualbudget/actual-server:latest',
      hostPort: '5006',
      containerPort: '5006',
      volumes: '/data/configs/actual-budget:/data',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Memos (Notes)',
      name: 'memos',
      image: 'neosmemo/memos:stable',
      hostPort: '5230',
      containerPort: '5230',
      volumes: '/data/configs/memos:/var/opt/memos',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Duplicati (Backups)',
      name: 'duplicati',
      image: 'lscr.io/linuxserver/duplicati:latest',
      hostPort: '8200',
      containerPort: '8200',
      volumes: '/data/configs/duplicati:/config\n/data:/source:ro',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton',
    },
    {
      label: 'Kopia (Fast Backups)',
      name: 'kopia',
      image: 'kopia/kopia:latest',
      hostPort: '51515',
      containerPort: '51515',
      command: 'server start --insecure --address=0.0.0.0:51515 --server-username=admin --server-password=changeme',
      volumes: '/data/configs/kopia/config:/app/config\n/data/configs/kopia/cache:/app/cache\n/data:/data:ro',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Mosquitto (MQTT Broker)',
      name: 'mosquitto',
      image: 'eclipse-mosquitto:latest',
      hostPort: '1883',
      containerPort: '1883',
      extraPorts: '9001:9001',
      volumes: '/data/configs/mosquitto/config:/mosquitto/config\n/data/configs/mosquitto/data:/mosquitto/data\n/data/configs/mosquitto/log:/mosquitto/log',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Node-RED (Automation)',
      name: 'node-red',
      image: 'nodered/node-red:latest',
      hostPort: '1880',
      containerPort: '1880',
      volumes: '/data/configs/node-red:/data',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'FileBrowser (File Manager)',
      name: 'filebrowser',
      image: 'filebrowser/filebrowser:latest',
      hostPort: '8095',
      containerPort: '80',
      volumes: '/data:/srv\n/data/configs/filebrowser/database:/database\n/data/configs/filebrowser/config:/config',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton',
    },
    {
      label: 'FreshRSS (RSS Reader)',
      name: 'freshrss',
      image: 'lscr.io/linuxserver/freshrss:latest',
      hostPort: '8092',
      containerPort: '80',
      volumes: '/data/configs/freshrss:/config',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton',
    },
    {
      label: 'Linkding (Bookmarks)',
      name: 'linkding',
      image: 'sissbruecker/linkding:latest',
      hostPort: '9090',
      containerPort: '9090',
      volumes: '/data/configs/linkding:/etc/linkding/data',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'PairDrop (Local File Share)',
      name: 'pairdrop',
      image: 'lscr.io/linuxserver/pairdrop:latest',
      hostPort: '3004',
      containerPort: '3000',
      volumes: '/data/configs/pairdrop:/config',
      env: 'PUID=1000\nPGID=1000\nTZ=America/Edmonton',
    },
    {
      label: 'ConvertX (File Converter)',
      name: 'convertx',
      image: 'ghcr.io/c4illin/convertx:latest',
      hostPort: '3006',
      containerPort: '3000',
      volumes: '/data/configs/convertx:/app/data',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Dockge (Compose Manager)',
      name: 'dockge',
      image: 'louislam/dockge:1',
      hostPort: '5001',
      containerPort: '5001',
      volumes: '/var/run/docker.sock:/var/run/docker.sock\n/data/configs/dockge:/app/data\n/data/configs/stacks:/opt/stacks',
      env: 'DOCKGE_STACKS_DIR=/opt/stacks\nTZ=America/Edmonton',
    },
    {
      label: 'WireGuard Easy (VPN Server)',
      name: 'wg-easy',
      image: 'ghcr.io/wg-easy/wg-easy:latest',
      hostPort: '51821',
      containerPort: '51821',
      extraPorts: '51820:51820/udp',
      capAdd: 'NET_ADMIN\nSYS_MODULE',
      volumes: '/data/configs/wg-easy:/etc/wireguard',
      env: 'TZ=America/Edmonton',
    },
    {
      label: 'Technitium DNS Server',
      name: 'technitium',
      image: 'technitium/dns-server:latest',
      hostPort: '5380',
      containerPort: '5380',
      extraPorts: '53:53/tcp\n53:53/udp',
      volumes: '/home/serverfloor/server/configs/technitium:/etc/dns',
      env: 'DNS_SERVER_RECURSION=AllowOnlyForPrivateNetworks\nTZ=America/Edmonton',
    },
  ];

  const installedContainerNames = useMemo(
    () => new Set(containers.map((c) => c.name.toLowerCase())),
    [containers]
  );

  const detectedGluetun = useMemo(
    () =>
      containers.find(
        (c) =>
          c.image.toLowerCase().includes('gluetun') ||
          c.name.toLowerCase().includes('gluetun')
      ) ?? null,
    [containers]
  );

  const gluetunHasDeployPort = useMemo(() => {
    const hp = depHostPort.trim();
    if (!detectedGluetun || !hp || !/^\d+$/.test(hp)) return false;
    return (detectedGluetun.ports ?? []).some((p) => p.startsWith(`${hp}->`) || p === hp);
  }, [detectedGluetun, depHostPort]);

  const availableDeployTemplates = useMemo(
    () => {
      const notInstalled = DEPLOY_TEMPLATES.filter((t) => !installedContainerNames.has(t.name.toLowerCase()));
      const q = templateQuery.trim().toLowerCase();
      if (!q) return notInstalled;
      return notInstalled.filter(
        (t) =>
          t.label.toLowerCase().includes(q) ||
          t.name.toLowerCase().includes(q) ||
          t.image.toLowerCase().includes(q)
      );
    },
    [installedContainerNames, templateQuery]
  );

  const configuredServiceIds = useMemo(
    () => new Set(services.map((s) => s.id.toLowerCase())),
    [services]
  );

  const availableToolPresets = useMemo(
    () => TOOL_PRESETS.filter((p) => !configuredServiceIds.has(p.id.toLowerCase())),
    [configuredServiceIds]
  );

  const applyDeployTemplate = (tpl: DeployTemplate) => {
    setDepName(tpl.name);
    setDepImage(tpl.image);
    setDepHostPort(tpl.hostPort);
    setDepContainerPort(tpl.containerPort);
    setDepVolumesText(applyStorageRootsToVolumes(tpl.volumes, storagePaths));
    let resolvedEnv = tpl.env;
    if (tpl.name === 'live-sports') {
      const port = tpl.hostPort || '8765';
      const dynamicBase = `BASE_URL=http://${serverHost}:${port}`;
      resolvedEnv = resolvedEnv ? `${dynamicBase}\n${resolvedEnv}` : dynamicBase;
    }
    setDepEnvText(resolvedEnv);
    setDepExtraPortsText(tpl.extraPorts ?? '');
    setDepNetworkMode(tpl.networkMode ?? '');
    setDepCapAddText(tpl.capAdd ?? '');
    setDepDevicesText(tpl.devices ?? '');
    setDepCommand(tpl.command ?? '');
    setDepUseGpu(Boolean(tpl.useGpu));
    setDepRouteVpn(Boolean(tpl.routeViaVpn));
    if (tpl.extraPorts || tpl.networkMode || tpl.capAdd || tpl.devices || tpl.command || tpl.useGpu) {
      setDepAdvancedOpen(true);
    }
  };

  const handleDeployContainer = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = depName.trim().toLowerCase();
    const cleanImage = depImage.trim();
    if (!cleanName || !/^[a-z0-9][a-z0-9_.-]{0,63}$/.test(cleanName)) {
      onActionResult({
        ok: false,
        module: 'docker',
        action: 'create_container',
        message: 'Container name must start with a letter/number and contain only lowercase letters, numbers, dashes, dots, or underscores.',
        data: {},
      });
      return;
    }
    if (!cleanImage) {
      onActionResult({
        ok: false,
        module: 'docker',
        action: 'create_container',
        message: 'Docker image is required.',
        data: {},
      });
      return;
    }
    const hp = depHostPort.trim();
    const cp = depContainerPort.trim() || hp;
    if (hp && (!/^\d+$/.test(hp) || Number(hp) < 1 || Number(hp) > 65535)) {
      onActionResult({
        ok: false,
        module: 'docker',
        action: 'create_container',
        message: 'Host port must be a number between 1 and 65535.',
        data: {},
      });
      return;
    }
    if (cp && (!/^\d+$/.test(cp) || Number(cp) < 1 || Number(cp) > 65535)) {
      onActionResult({
        ok: false,
        module: 'docker',
        action: 'create_container',
        message: 'Container port must be a number between 1 and 65535.',
        data: {},
      });
      return;
    }
    setDeploying(true);
    try {
      const ports: Array<{ host_port: string; container_port: string; protocol: string }> =
        hp && cp ? [{ host_port: hp, container_port: cp, protocol: 'tcp' }] : [];
      for (const line of depExtraPortsText.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const [portPart, protoPart] = trimmed.split('/');
        const [ehp, ecp] = portPart.split(':').map((s) => s.trim());
        const proto = (protoPart || 'tcp').trim().toLowerCase() === 'udp' ? 'udp' : 'tcp';
        if (ehp && /^\d+$/.test(ehp)) {
          ports.push({ host_port: ehp, container_port: ecp && /^\d+$/.test(ecp) ? ecp : ehp, protocol: proto });
        }
      }
      const volumes = depVolumesText
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.includes(':'));
      const env = depEnvText
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.includes('='));
      const capAdd = depCapAddText
        .split(/[\n,]/)
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      const devices = depDevicesText
        .split('\n')
        .map((s) => s.trim())
        .filter((s) => s.startsWith('/'));

      const res = await client.dispatchAction('docker', 'create_container', {
        name: cleanName,
        image: cleanImage,
        ports,
        bind_localhost: depBindLocalhost,
        route_via_vpn: depRouteVpn,
        base_url_host: serverHost,
        network_mode: depNetworkMode.trim() || null,
        cap_add: capAdd,
        devices,
        command: depCommand.trim() || null,
        use_gpu: depUseGpu,
        save_to_compose: depSaveCompose,
        restart_policy: 'unless-stopped',
        volumes,
        env,
        cpu_limit: depCpuLimit.trim() ? Number(depCpuLimit) : null,
        memory_cap_mb: depMemCap.trim() ? Number(depMemCap) : null,
      });
      onActionResult(res);

      if (res.ok) {
        if (
          depAutoHttps &&
          depNetworkMode !== 'host' &&
          depNetworkMode !== 'none' &&
          hp &&
          /^\d+$/.test(hp)
        ) {
          const pNum = Number(hp);
          const httpsPort = pNum < 10000 ? 10000 + pNum : pNum;
          try {
            await client.dispatchAction('diagnostics', 'set_tailscale_serve', {
              enabled: true,
              port: pNum,
              https_port: httpsPort,
            });
          } catch {
            // Non-fatal: container deployed successfully even if Tailscale Serve is unavailable
          }
        }
        setDeployOpen(false);
        setDepName('');
        setDepImage('');
        setDepHostPort('');
        setDepContainerPort('');
        setDepExtraPortsText('');
        setDepVolumesText('');
        setDepNetworkMode('');
        setDepCapAddText('');
        setDepDevicesText('');
        setDepCommand('');
        setDepUseGpu(false);
        setDepAdvancedOpen(false);
        setTemplateQuery('');
        await loadAll();
      }
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'docker',
        action: 'create_container',
        message: err instanceof Error ? err.message : 'Container deployment failed.',
        data: {},
      });
    } finally {
      setDeploying(false);
    }
  };

  const handleContainerAction = async (c: ContainerInfo, action: 'start' | 'stop' | 'restart') => {
    setBusyKey(`${c.id}:${action}`);
    try {
      const res = await client.dispatchAction('docker', action, { container_id: c.id });
      onActionResult(res);
      await loadAll();
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'docker',
        action,
        message: err instanceof Error ? err.message : `Failed to ${action} ${c.name}.`,
        data: {},
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleOpenLogs = async (c: ContainerInfo) => {
    setBusyKey(`${c.id}:logs`);
    try {
      const logs = await client.containerLogs(c.id, 200);
      setLogsModal({ name: c.name, logs });
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'docker',
        action: 'logs',
        message: err instanceof Error ? err.message : `Unable to load logs for ${c.name}.`,
        data: {},
      });
    } finally {
      setBusyKey(null);
    }
  };

  const openContainerSettings = (c: ContainerInfo) => {
    setSettingsContainer(c);
    setSettingsTab('limits');
    setCpuLimitInput(c.cpu_limit ? String(c.cpu_limit) : '');
    setMemCapInput(c.memory_cap_mb ? String(c.memory_cap_mb) : '');
    setRestartPolicyInput(c.restart_policy || 'unless-stopped');
    setEnvText((c.env ?? []).join('\n'));
    setMountsText(
      (c.mounts ?? [])
        .map((m) => `${m.source}:${m.destination}${m.mode && m.mode !== 'rw' ? `:${m.mode}` : ''}`)
        .join('\n')
    );
    setPortsText(
      (c.ports ?? [])
        .map((p) => {
          const arrow = p.match(/^(\d+)->(\d+)(?:\/(tcp|udp))?/i);
          if (arrow) {
            return `${arrow[1]}:${arrow[2]}${arrow[3] && arrow[3].toLowerCase() === 'udp' ? '/udp' : ''}`;
          }
          return p;
        })
        .join('\n')
    );
  };

  const handleSaveMountsAndPorts = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settingsContainer) return;
    setSavingSettings(true);
    try {
      const volumes = mountsText
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.includes(':'));
      const ports: Array<{ host_port: string; container_port: string; protocol: string; host_ip?: string }> = [];
      for (const line of portsText.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const [portPart, protoPart] = trimmed.split('/');
        const parts = portPart.split(':').map((s) => s.trim());
        const proto = (protoPart || 'tcp').trim().toLowerCase() === 'udp' ? 'udp' : 'tcp';
        if (parts.length === 3 && /^\d+$/.test(parts[1]) && /^\d+$/.test(parts[2])) {
          ports.push({ host_ip: parts[0], host_port: parts[1], container_port: parts[2], protocol: proto });
        } else if (parts.length >= 2 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1])) {
          ports.push({ host_port: parts[0], container_port: parts[1], protocol: proto });
        } else if (parts.length === 1 && /^\d+$/.test(parts[0])) {
          ports.push({ host_port: parts[0], container_port: parts[0], protocol: proto });
        }
      }
      const res = await client.dispatchAction('docker', 'update_config', {
        container_id: settingsContainer.id,
        volumes,
        ports,
      });
      onActionResult(res);
      if (res.ok) {
        setSettingsContainer(null);
        await loadAll();
      }
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'docker',
        action: 'update_config',
        message: err instanceof Error ? err.message : 'Failed to update volumes & ports.',
        data: {},
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveLimits = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settingsContainer) return;
    setSavingSettings(true);
    try {
      const cpuVal = cpuLimitInput.trim() ? Number(cpuLimitInput) : null;
      const memVal = memCapInput.trim() ? Number(memCapInput) : null;
      const res = await client.dispatchAction('docker', 'update_limits', {
        container_id: settingsContainer.id,
        cpu_limit: cpuVal && cpuVal > 0 ? cpuVal : null,
        memory_cap_mb: memVal && memVal > 0 ? memVal : null,
        restart_policy: restartPolicyInput,
      });
      onActionResult(res);
      if (res.ok) {
        setSettingsContainer(null);
        await loadAll();
      }
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'docker',
        action: 'update_limits',
        message: err instanceof Error ? err.message : 'Failed to update container limits.',
        data: {},
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveEnv = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settingsContainer) return;
    setSavingSettings(true);
    try {
      const envList = envText
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.includes('='));
      const res = await client.dispatchAction('docker', 'update_env', {
        container_id: settingsContainer.id,
        env: envList,
      });
      onActionResult(res);
      if (res.ok) {
        setSettingsContainer(null);
        await loadAll();
      }
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'docker',
        action: 'update_env',
        message: err instanceof Error ? err.message : 'Failed to update container environment.',
        data: {},
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const selectedService = selectedServiceId
    ? services.find((s) => s.id === selectedServiceId) ??
      (selectedServiceId === 'technitium'
        ? {
            id: 'technitium',
            name: 'Technitium DNS',
            category: 'Networking',
            description: 'Authoritative & recursive DNS server with ad-blocking',
            url: resolveExternalUrl(undefined, 5380, containers.find((c) => c.name.toLowerCase() === 'technitium')),
            internal_url: 'http://localhost:5380',
          }
        : null)
    : null;
  const selectedContainer = selectedServiceId
    ? containers.find((c) => c.name.toLowerCase() === selectedServiceId.toLowerCase())
    : undefined;

  if (selectedService && !toolModalOpen) {
    return (
      <Suspense fallback={<div className="py-12 text-center text-sm text-[#94A3B8]">Loading app dashboard...</div>}>
        <ToolDashboardView
          client={client}
          service={selectedService}
          container={selectedContainer}
          externalUrl={resolveExternalUrl(
            selectedService.url,
            TOOL_PRESETS.find((p) => p.id === selectedService.id)?.port,
            selectedContainer
          )}
          onBack={() => setSelectedServiceId(null)}
          onEdit={() => openToolEdit(selectedService, undefined, selectedContainer)}
          onRefreshParent={loadAll}
          onActionResult={onActionResult}
        />
      </Suspense>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-xl font-bold tracking-tight text-ng-primary">Apps & Containers</h2>
          <p className="text-xs text-ng-secondary">
            <span className="font-mono font-semibold text-emerald-500 dark:text-emerald-400">
              {containers.filter((c) => c.state === 'running').length}
            </span>{' '}
            of {containers.length} running · Manage Docker resources, logs, and service API settings
          </p>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:justify-end">
          <div className="relative w-full sm:w-52">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-ng-muted" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter apps..."
              className="glass-input w-full rounded-xl py-2 pl-8 pr-3 text-xs"
            />
          </div>
          <button
            onClick={() => setSelectedServiceId('technitium')}
            className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF]" /> Technitium DNS
          </button>
          <button
            onClick={() => setDeployOpen(true)}
            className="btn-neon-emerald inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold"
          >
            <Box className="h-3.5 w-3.5" /> Deploy
          </button>
          <button
            onClick={() => openToolEdit()}
            className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold"
          >
            <Plus className="h-3.5 w-3.5" /> Add Service
          </button>
          <button
            onClick={() => void loadAll(false)}
            disabled={loading}
            className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF] ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {loadError && (
        <div className="glass-panel flex items-center justify-between gap-3 rounded-2xl border-amber-500/35 px-4 py-3 text-xs">
          <span className="text-ng-secondary">{loadError}</span>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="btn-glass shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold"
          >
            Retry
          </button>
        </div>
      )}

      {/* Unified Grid */}
      {loading && unifiedApps.length === 0 ? (
        <div className="glass-panel rounded-2xl p-10 text-center text-sm text-ng-secondary">
          Loading apps &amp; containers...
        </div>
      ) : unifiedApps.length === 0 ? (
        <div className="glass-panel flex flex-col items-center justify-center gap-3 rounded-2xl p-10 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#8B5CF6]/15 text-[#8B5CF6] dark:text-[#00F0FF]">
            <Box className="h-6 w-6" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-ng-primary">
              {search.trim() ? 'No matching apps or containers' : 'No apps or containers discovered yet'}
            </h3>
            <p className="mt-1 max-w-md text-xs text-ng-secondary">
              {search.trim()
                ? `Nothing matched "${search.trim()}". Try clearing the filter.`
                : 'Start a Docker container (like Jellyfin) or add a custom service to manage it here.'}
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-2 pt-1">
            {search.trim() ? (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="btn-glass rounded-xl px-4 py-2 text-xs font-semibold"
              >
                Clear Search
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setDeployOpen(true)}
                className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
              >
                <Plus className="h-3.5 w-3.5" /> Deploy Container
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-3">
          {unifiedApps.map((app) => {
            const c = app.container;
            const s = app.service;
            const running = c?.state === 'running';
            const externalUrl = resolveExternalUrl(s?.url, app.preset?.port, c);

            return (
              <div
                key={app.key}
                onClick={() => openManageService(app)}
                className="glass-panel glass-panel-hover flex cursor-pointer flex-col justify-between overflow-hidden rounded-2xl p-4"
              >
                <div className="min-w-0">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <div
                        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${
                          running
                            ? 'border-emerald-500/30 bg-emerald-500/12 text-emerald-500 dark:text-emerald-400'
                            : c
                              ? 'border-ng-subtle glass-well text-ng-muted'
                              : 'border-[#8B5CF6]/30 bg-[#8B5CF6]/15 text-[#8B5CF6] dark:text-[#00F0FF]'
                        }`}
                      >
                        <AppIcon name={app.key || app.name} isContainer={Boolean(c)} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <h3 className="truncate text-sm font-semibold text-ng-primary">{app.name}</h3>
                        <p className="truncate text-xs text-ng-muted">
                          {s?.category || c?.image || 'Service'}
                        </p>
                      </div>
                    </div>

                    <div
                      className="flex shrink-0 items-center gap-1.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {c && (
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                            running
                              ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                              : 'border-ng-subtle glass-well text-ng-muted'
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              running ? 'bg-emerald-400 shadow-[0_0_6px_#10B981]' : 'bg-slate-400'
                            }`}
                          />
                          {c.state}
                          {c.uptime ? ` · ${c.uptime}` : ''}
                        </span>
                      )}
                      {externalUrl && (
                        <a
                          href={externalUrl}
                          target="_blank"
                          rel="noreferrer"
                          title="Open in external browser tab"
                          className="btn-glass rounded-lg p-1.5 text-ng-secondary hover:text-[#8B5CF6] dark:hover:text-[#00F0FF]"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </div>
                  </div>

                  {running && c && (
                    <div className="glass-well mt-3 grid grid-cols-2 gap-2 rounded-xl p-2.5 text-xs">
                      <div>
                        <span className="text-[10px] uppercase tracking-wider text-ng-muted">CPU</span>
                        <p className="font-mono font-semibold text-ng-primary">
                          {c.cpu_percent !== null ? `${c.cpu_percent}%` : '—'}
                        </p>
                      </div>
                      <div>
                        <span className="text-[10px] uppercase tracking-wider text-ng-muted">RAM</span>
                        <p className="font-mono font-semibold text-ng-primary">
                          {c.memory_mb !== null ? `${c.memory_mb} MB` : '—'}
                        </p>
                      </div>
                    </div>
                  )}

                  {c && (
                    <div className="mt-2.5 flex flex-wrap gap-1.5 text-[10px]">
                      {c.vpn_routed ? (
                        <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/12 px-2 py-0.5 font-semibold text-emerald-600 dark:text-emerald-300">
                          <ShieldCheck className="h-3 w-3" /> ProtonVPN
                        </span>
                      ) : (
                        <span className="glass-well rounded-md px-2 py-0.5 font-mono text-ng-muted">
                          LAN
                        </span>
                      )}
                      {c.cpu_limit && (
                        <span className="rounded-md bg-[#8B5CF6]/15 px-2 py-0.5 font-mono font-medium text-[#8B5CF6] dark:text-violet-300">
                          Max {c.cpu_limit} CPU
                        </span>
                      )}
                      {c.memory_cap_mb && (
                        <span className="rounded-md bg-[#00F0FF]/15 px-2 py-0.5 font-mono font-medium text-sky-700 dark:text-[#00F0FF]">
                          Max {c.memory_cap_mb} MB
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* Actions Footer */}
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="mt-4 flex flex-wrap items-center gap-1.5 border-t border-ng-subtle pt-3"
                >
                  {c && (
                    !running ? (
                      <button
                        disabled={busyKey !== null}
                        onClick={() => handleContainerAction(c, 'start')}
                        className="btn-neon-emerald inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold disabled:opacity-50"
                      >
                        <Play className="h-3 w-3" /> Start
                      </button>
                    ) : (
                      <>
                        <button
                          disabled={busyKey !== null}
                          onClick={() => handleContainerAction(c, 'restart')}
                          title="Restart container"
                          className="btn-glass inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium disabled:opacity-50"
                        >
                          <RotateCw className="h-3 w-3" />
                        </button>
                        <button
                          disabled={busyKey !== null}
                          onClick={() => setConfirmStopContainer(c)}
                          title="Stop container"
                          className="inline-flex items-center gap-1 rounded-lg border border-[#FF2A85]/35 bg-[#FF2A85]/12 px-2.5 py-1.5 text-xs font-medium text-[#FF2A85] transition hover:bg-[#FF2A85]/20 disabled:opacity-50"
                        >
                          <Square className="h-3 w-3" />
                        </button>
                      </>
                    )
                  )}

                  <button
                    onClick={() => openManageService(app)}
                    className="btn-neon inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold"
                  >
                    <Settings className="h-3 w-3" /> Manage API
                  </button>

                  {c && (
                    <div className="ml-auto flex items-center gap-1">
                      <button
                        onClick={() => openContainerSettings(c)}
                        title="Container Limits & Env"
                        className="btn-glass rounded-lg p-1.5 text-ng-secondary hover:text-[#8B5CF6] dark:hover:text-[#00F0FF]"
                      >
                        <SlidersHorizontal className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={() => handleOpenLogs(c)}
                        title="Container Logs"
                        className="btn-glass rounded-lg p-1.5 text-ng-secondary hover:text-[#8B5CF6] dark:hover:text-[#00F0FF]"
                      >
                        <Terminal className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}

                  {!c && s && (
                    <div className="ml-auto flex items-center gap-1">
                      <button
                        onClick={() => openToolEdit(s)}
                        className="btn-glass rounded-lg p-1.5 text-ng-secondary hover:text-ng-primary"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        disabled={busyKey !== null}
                        onClick={() => setConfirmDeleteService(s)}
                        title={`Delete ${s.name}`}
                        className="rounded-lg p-1.5 text-ng-muted transition hover:bg-[#FF2A85]/15 hover:text-[#FF2A85] disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Container Settings Modal */}
      {settingsContainer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-md">
          <div className="glass-modal max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl p-6">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-ng-primary">{settingsContainer.name} — Container Settings</h3>
                <p className="font-mono text-xs text-ng-muted">
                  {settingsContainer.image} · network: {settingsContainer.network_mode || 'default'}
                </p>
              </div>
              <button onClick={() => setSettingsContainer(null)} className="btn-glass rounded-lg p-1.5 text-ng-muted hover:text-ng-primary">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="glass-well mb-4 flex gap-1.5 rounded-xl p-1">
              {[
                { id: 'limits', label: 'CPU / RAM / Restart' },
                { id: 'env', label: `Env Vars (${(settingsContainer.env ?? []).length})` },
                { id: 'mounts', label: `Volumes & Ports (${settingsContainer.mounts.length})` },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSettingsTab(t.id as 'limits' | 'env' | 'mounts')}
                  className={`flex-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                    settingsTab === t.id ? 'btn-neon' : 'text-ng-muted hover:text-ng-primary'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {settingsTab === 'limits' && (
              <form onSubmit={handleSaveLimits} className="space-y-4">
                <div>
                  <label className="mb-1 block text-xs font-medium text-ng-secondary">CPU Limit (cores, blank = unlimited)</label>
                  <input
                    type="number"
                    step="0.25"
                    min="0"
                    value={cpuLimitInput}
                    onChange={(e) => setCpuLimitInput(e.target.value)}
                    placeholder="Unlimited (e.g. 2.0)"
                    className="glass-input w-full rounded-xl px-3 py-2 text-xs"
                  />
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {['', '0.5', '1', '2', '4'].map((val) => (
                      <button key={val || 'unlim'} type="button" onClick={() => setCpuLimitInput(val)} className="btn-glass rounded-lg px-2.5 py-1 text-[11px] font-medium">
                        {val ? `${val} CPU` : 'Unlimited'}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-ng-secondary">RAM Limit (MB, blank = unlimited)</label>
                  <input
                    type="number"
                    step="128"
                    min="0"
                    value={memCapInput}
                    onChange={(e) => setMemCapInput(e.target.value)}
                    placeholder="Unlimited (e.g. 2048)"
                    className="glass-input w-full rounded-xl px-3 py-2 text-xs"
                  />
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {[
                      { label: 'Unlimited', val: '' },
                      { label: '512 MB', val: '512' },
                      { label: '1 GB', val: '1024' },
                      { label: '2 GB', val: '2048' },
                      { label: '4 GB', val: '4096' },
                    ].map((p) => (
                      <button key={p.label} type="button" onClick={() => setMemCapInput(p.val)} className="btn-glass rounded-lg px-2.5 py-1 text-[11px] font-medium">
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-ng-secondary">Restart Policy</label>
                  <select
                    value={restartPolicyInput}
                    onChange={(e) => setRestartPolicyInput(e.target.value)}
                    className="glass-input w-full rounded-xl px-3 py-2 text-xs"
                  >
                    <option value="unless-stopped">unless-stopped</option>
                    <option value="always">always</option>
                    <option value="on-failure">on-failure</option>
                    <option value="no">no</option>
                  </select>
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <button type="button" onClick={() => setSettingsContainer(null)} className="btn-glass rounded-xl px-3.5 py-2 text-xs font-semibold">
                    Cancel
                  </button>
                  <button type="submit" disabled={savingSettings} className="btn-neon rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50">
                    {savingSettings ? 'Applying...' : 'Apply Limits'}
                  </button>
                </div>
              </form>
            )}

            {settingsTab === 'env' && (
              <form onSubmit={handleSaveEnv} className="space-y-3">
                <p className="text-[11px] font-medium text-amber-600 dark:text-amber-300">Saving environment variables recreates the container with the updated config.</p>
                <textarea
                  rows={10}
                  value={envText}
                  onChange={(e) => setEnvText(e.target.value)}
                  className="glass-input w-full rounded-xl p-3 font-mono text-xs"
                />
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setSettingsContainer(null)} className="btn-glass rounded-xl px-3.5 py-2 text-xs font-semibold">
                    Cancel
                  </button>
                  <button type="submit" disabled={savingSettings} className="btn-neon rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50">
                    {savingSettings ? 'Recreating...' : 'Save & Recreate'}
                  </button>
                </div>
              </form>
            )}

            {settingsTab === 'mounts' && (
              <form onSubmit={handleSaveMountsAndPorts} className="space-y-3 text-xs">
                <p className="text-[11px] font-medium text-amber-600 dark:text-amber-300">
                  Saving volume mounts or ports recreates the container (and reattaches any VPN-routed dependents).
                </p>
                <div>
                  <label className="mb-1 block font-semibold text-ng-primary">
                    Volume Mounts (one per line: <span className="font-mono font-normal text-ng-muted">host:container[:ro]</span>)
                  </label>
                  <textarea
                    rows={6}
                    value={mountsText}
                    onChange={(e) => setMountsText(e.target.value)}
                    placeholder="/mnt/media/Media/Books:/books"
                    className="glass-input w-full rounded-xl p-3 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-ng-primary">
                    Exposed Ports (one per line: <span className="font-mono font-normal text-ng-muted">host:container[/udp]</span> or <span className="font-mono font-normal text-ng-muted">127.0.0.1:host:container</span>)
                  </label>
                  <textarea
                    rows={3}
                    value={portsText}
                    onChange={(e) => setPortsText(e.target.value)}
                    placeholder="8084:8084"
                    className="glass-input w-full rounded-xl p-3 font-mono text-xs"
                  />
                </div>
                <div className="flex justify-end gap-2 pt-1">
                  <button type="button" onClick={() => setSettingsContainer(null)} className="btn-glass rounded-xl px-3.5 py-2 text-xs font-semibold">
                    Cancel
                  </button>
                  <button type="submit" disabled={savingSettings} className="btn-neon rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50">
                    {savingSettings ? 'Recreating...' : 'Save & Recreate'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Terminal Logs Modal */}
      {logsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-md">
          <div className="glass-modal flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl">
            <div className="flex items-center justify-between border-b border-ng-subtle px-4 py-3">
              <div className="flex items-center gap-2.5">
                <div className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#FF2A85]" />
                  <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" />
                </div>
                <Terminal className="ml-1 h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
                <span className="font-mono text-xs font-semibold text-ng-primary">{logsModal.name} — Live Logs</span>
              </div>
              <button onClick={() => setLogsModal(null)} className="btn-glass rounded-lg p-1 text-ng-muted hover:text-ng-primary">
                <X className="h-4 w-4" />
              </button>
            </div>
            <pre className="terminal-glass flex-1 overflow-auto border-0 p-4 text-xs leading-relaxed">
              {logsModal.logs || '(No log output)'}
            </pre>
          </div>
        </div>
      )}

      {/* Deploy New Container Wizard Modal */}
      {deployOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-md">
          <div className="glass-modal max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl p-6">
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-500 dark:text-emerald-400">
                  <Box className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-ng-primary">Deploy New Container</h3>
                  <p className="text-xs text-ng-secondary">
                    Pulls image, creates folders, saves to docker-compose.yml, and wires Tailscale HTTPS
                  </p>
                </div>
              </div>
              <button onClick={() => setDeployOpen(false)} className="btn-glass rounded-lg p-1.5 text-ng-muted hover:text-ng-primary">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mb-3 grid grid-cols-1 gap-2 rounded-xl border border-ng/60 bg-white/5 p-2.5 text-[11px] sm:grid-cols-2">
              <div>
                <label className="mb-0.5 block font-semibold text-ng-muted">Media Root (for templates)</label>
                <input
                  type="text"
                  value={storagePaths.mediaRoot}
                  onChange={(e) => setStoragePaths({ mediaRoot: e.target.value })}
                  className="glass-input w-full rounded-lg px-2.5 py-1 font-mono text-[11px]"
                />
              </div>
              <div>
                <label className="mb-0.5 block font-semibold text-ng-muted">Config Root (for templates)</label>
                <input
                  type="text"
                  value={storagePaths.configRoot}
                  onChange={(e) => setStoragePaths({ configRoot: e.target.value })}
                  className="glass-input w-full rounded-lg px-2.5 py-1 font-mono text-[11px]"
                />
              </div>
            </div>

            <div className="mb-4">
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-ng-muted">
                  1-Click App Templates ({availableDeployTemplates.length} available)
                </p>
                <div className="flex items-center gap-2">
                  {DEPLOY_TEMPLATES.length - availableDeployTemplates.length > 0 && !templateQuery.trim() && (
                    <span className="text-[11px] text-ng-muted">
                      Hiding {DEPLOY_TEMPLATES.length - availableDeployTemplates.length} installed
                    </span>
                  )}
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-ng-muted" />
                    <input
                      type="text"
                      value={templateQuery}
                      onChange={(e) => setTemplateQuery(e.target.value)}
                      placeholder="Filter templates..."
                      className="glass-input w-36 rounded-lg py-1 pl-6 pr-2 text-[11px]"
                    />
                  </div>
                </div>
              </div>
              <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto pr-1">
                {availableDeployTemplates.map((tpl) => (
                  <button
                    key={tpl.name}
                    type="button"
                    onClick={() => applyDeployTemplate(tpl)}
                    className="btn-glass inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium"
                  >
                    <AppIcon name={tpl.name} size="sm" />
                    {tpl.label}
                  </button>
                ))}
                {availableDeployTemplates.length === 0 && (
                  <p className="py-2 text-[11px] text-ng-muted">No matching templates available.</p>
                )}
              </div>
            </div>

            <form onSubmit={handleDeployContainer} className="space-y-3 text-xs">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-medium text-ng-secondary">Container Name *</label>
                  <input
                    required
                    value={depName}
                    onChange={(e) => setDepName(e.target.value)}
                    placeholder="vaultwarden"
                    className="glass-input w-full rounded-xl px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-ng-secondary">Docker Image *</label>
                  <input
                    required
                    value={depImage}
                    onChange={(e) => setDepImage(e.target.value)}
                    placeholder="vaultwarden/server:latest"
                    className="glass-input w-full rounded-xl px-3 py-2 font-mono"
                  />
                </div>
              </div>

              {depNetworkMode !== 'host' && depNetworkMode !== 'none' && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1 block font-medium text-ng-secondary">
                      Host Port {depRouteVpn ? `(auto-exposed on ${detectedGluetun?.name ?? 'Gluetun'})` : '(optional)'}
                    </label>
                    <input
                      type="number"
                      value={depHostPort}
                      onChange={(e) => {
                        const nextPort = e.target.value;
                        setDepHostPort(nextPort);
                        if (
                          (depName.trim().toLowerCase().includes('live-sports') ||
                            depImage.trim().toLowerCase().includes('live-sports')) &&
                          /^\d+$/.test(nextPort.trim())
                        ) {
                          setDepEnvText((prev) => {
                            const lines = prev.split('\n');
                            const idx = lines.findIndex((l) => l.trim().startsWith('BASE_URL='));
                            if (idx >= 0) {
                              const cur = lines[idx].trim().slice('BASE_URL='.length);
                              if (cur.startsWith(`http://${serverHost}:`) || !cur) {
                                lines[idx] = `BASE_URL=http://${serverHost}:${nextPort.trim()}`;
                                return lines.join('\n');
                              }
                            }
                            return prev;
                          });
                        }
                      }}
                      placeholder="8222"
                      className="glass-input w-full rounded-xl px-3 py-2 font-mono"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-ng-secondary">Container Port</label>
                    <input
                      type="number"
                      value={depContainerPort}
                      onChange={(e) => setDepContainerPort(e.target.value)}
                      placeholder="80"
                      className="glass-input w-full rounded-xl px-3 py-2 font-mono"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {[
                  { label: 'Tailscale-Only (127.0.0.1)', checked: depBindLocalhost, set: setDepBindLocalhost },
                  { label: 'Auto-Enable Tailscale HTTPS', checked: depAutoHttps, set: setDepAutoHttps },
                  {
                    label: `Route through ProtonVPN (${detectedGluetun ? detectedGluetun.name : 'Gluetun'})`,
                    checked: depRouteVpn,
                    set: setDepRouteVpn,
                  },
                  { label: 'Save to docker-compose.yml', checked: depSaveCompose, set: setDepSaveCompose },
                ].map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() => opt.set(!opt.checked)}
                    className="glass-well flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left"
                  >
                    <span className="min-w-0 flex-1 font-medium text-ng-primary">{opt.label}</span>
                    <span className="neon-switch" data-checked={opt.checked}>
                      <span className="neon-switch-thumb" />
                    </span>
                  </button>
                ))}
              </div>

              {depRouteVpn && (!detectedGluetun || detectedGluetun.state !== 'running') && (
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-[11px] text-amber-700 dark:text-amber-300">
                  <span className="font-semibold">Gluetun not ready:</span>{' '}
                  {!detectedGluetun
                    ? 'No Gluetun VPN container is deployed yet. Deploy Gluetun first or toggle VPN routing off to deploy in Direct mode.'
                    : `Detected VPN container "${detectedGluetun.name}" is currently ${detectedGluetun.state}. Start it first or switch to Direct mode.`}
                </div>
              )}

              {depRouteVpn && detectedGluetun && detectedGluetun.state === 'running' && depHostPort.trim() && !gluetunHasDeployPort && (
                <div className="rounded-xl border border-[#8B5CF6]/35 bg-[#8B5CF6]/10 px-3 py-2.5 text-[11px] text-ng-secondary">
                  <span className="font-semibold text-ng-primary">Gluetun port wiring:</span>{' '}
                  Port <code className="font-mono">{depHostPort.trim()}:{depContainerPort.trim() || depHostPort.trim()}</code> is not yet published on{' '}
                  <code className="font-mono">{detectedGluetun.name}</code>. Deploying will move this port mapping onto{' '}
                  <code className="font-mono">{detectedGluetun.name}</code> and write{' '}
                  <code className="font-mono">network_mode: service:{detectedGluetun.name}</code> with{' '}
                  <code className="font-mono">depends_on: service_healthy</code>.
                </div>
              )}

              <div>
                <label className="mb-1 block font-medium text-ng-secondary">
                  Volumes (one per line — host folders under /data/configs are created automatically)
                </label>
                <textarea
                  rows={2}
                  value={depVolumesText}
                  onChange={(e) => setDepVolumesText(e.target.value)}
                  placeholder="/data/configs/myapp:/config"
                  className="glass-input w-full rounded-xl p-2.5 font-mono"
                />
              </div>

              <div>
                <label className="mb-1 block font-medium text-ng-secondary">Environment Variables (KEY=VALUE, one per line)</label>
                <textarea
                  rows={3}
                  value={depEnvText}
                  onChange={(e) => setDepEnvText(e.target.value)}
                  className="glass-input w-full rounded-xl p-2.5 font-mono"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium text-ng-secondary">CPU Limit (cores, optional)</label>
                  <input
                    type="number"
                    step="0.5"
                    min="0.5"
                    value={depCpuLimit}
                    onChange={(e) => setDepCpuLimit(e.target.value)}
                    placeholder="e.g. 2"
                    className="glass-input w-full rounded-xl px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-ng-secondary">Memory Cap (MB, optional)</label>
                  <input
                    type="number"
                    min="64"
                    value={depMemCap}
                    onChange={(e) => setDepMemCap(e.target.value)}
                    placeholder="e.g. 512"
                    className="glass-input w-full rounded-xl px-3 py-2 font-mono"
                  />
                </div>
              </div>

              <div className="glass-well rounded-xl p-3">
                <button
                  type="button"
                  onClick={() => setDepAdvancedOpen(!depAdvancedOpen)}
                  className="flex w-full items-center justify-between text-left font-medium text-ng-primary"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <SlidersHorizontal className="h-3.5 w-3.5 text-ng-muted" />
                    Advanced Options (Extra Ports, Network, Capabilities, Devices, GPU)
                  </span>
                  <span className="text-[11px] text-ng-muted">{depAdvancedOpen ? 'Hide' : 'Show'}</span>
                </button>
                {depAdvancedOpen && (
                  <div className="mt-3 space-y-3 border-t border-white/10 pt-3">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block font-medium text-ng-secondary">Network Mode</label>
                        <select
                          value={depNetworkMode}
                          onChange={(e) => setDepNetworkMode(e.target.value)}
                          disabled={depRouteVpn}
                          className="glass-input w-full rounded-xl px-3 py-2 font-mono disabled:opacity-50"
                        >
                          <option value="">Default (Bridge)</option>
                          <option value="host">host</option>
                          <option value="none">none</option>
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block font-medium text-ng-secondary">Command Override (optional)</label>
                        <input
                          value={depCommand}
                          onChange={(e) => setDepCommand(e.target.value)}
                          placeholder="e.g. tunnel --no-autoupdate run"
                          className="glass-input w-full rounded-xl px-3 py-2 font-mono"
                        />
                      </div>
                    </div>

                    {!depRouteVpn && depNetworkMode !== 'host' && depNetworkMode !== 'none' && (
                      <div>
                        <label className="mb-1 block font-medium text-ng-secondary">
                          Additional Ports (host:container or host:container/udp, one per line)
                        </label>
                        <textarea
                          rows={2}
                          value={depExtraPortsText}
                          onChange={(e) => setDepExtraPortsText(e.target.value)}
                          placeholder={'80:80\n443:443'}
                          className="glass-input w-full rounded-xl p-2.5 font-mono"
                        />
                      </div>
                    )}

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block font-medium text-ng-secondary">
                          Capabilities (cap_add, one per line)
                        </label>
                        <textarea
                          rows={2}
                          value={depCapAddText}
                          onChange={(e) => setDepCapAddText(e.target.value)}
                          placeholder="NET_ADMIN"
                          className="glass-input w-full rounded-xl p-2.5 font-mono"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block font-medium text-ng-secondary">
                          Devices (host:container, one per line)
                        </label>
                        <textarea
                          rows={2}
                          value={depDevicesText}
                          onChange={(e) => setDepDevicesText(e.target.value)}
                          placeholder="/dev/net/tun:/dev/net/tun"
                          className="glass-input w-full rounded-xl p-2.5 font-mono"
                        />
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => setDepUseGpu(!depUseGpu)}
                      className="glass-well flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left"
                    >
                      <span className="min-w-0 flex-1 font-medium text-ng-primary">
                        Enable NVIDIA GPU Passthrough (requires nvidia-container-toolkit)
                      </span>
                      <span className="neon-switch" data-checked={depUseGpu}>
                        <span className="neon-switch-thumb" />
                      </span>
                    </button>
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setDeployOpen(false)}
                  className="btn-glass rounded-xl px-3.5 py-2 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={deploying}
                  className="btn-neon-emerald rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
                >
                  {deploying ? 'Pulling & Deploying...' : 'Deploy Container'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add / Edit Service & API Key Modal */}
      {toolModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-md">
          <div className="glass-modal max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl p-6">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-base font-bold text-ng-primary">
                {toolId ? `Configure ${toolName || toolId}` : 'Add Service'}
              </h3>
              <button onClick={() => setToolModalOpen(false)} className="btn-glass rounded-lg p-1.5 text-ng-muted hover:text-ng-primary">
                <X className="h-4 w-4" />
              </button>
            </div>

            {!toolId && availableToolPresets.length > 0 && (
              <div className="mb-4">
                <p className="mb-1.5 text-[11px] font-medium text-ng-muted">
                  Unconfigured Service Presets ({availableToolPresets.length} remaining)
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {availableToolPresets.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => openToolEdit(undefined, p)}
                      className="btn-glass inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium"
                    >
                      <AppIcon name={p.id} size="sm" isContainer={false} />
                      {p.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <form onSubmit={handleSaveTool} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-ng-secondary">Name *</label>
                  <input required value={toolName} onChange={(e) => setToolName(e.target.value)} className="glass-input w-full rounded-xl px-3 py-2 text-xs" />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-ng-secondary">Category</label>
                  <input value={toolCategory} onChange={(e) => setToolCategory(e.target.value)} className="glass-input w-full rounded-xl px-3 py-2 text-xs" />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ng-secondary">
                  External / Browser URL <span className="font-normal text-ng-muted">(used when opening in your browser)</span>
                </label>
                <input
                  value={toolUrl}
                  onChange={(e) => setToolUrl(e.target.value)}
                  placeholder={`https://server.ts.net:18096 or http://${serverHost}:8096`}
                  className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ng-secondary">
                  Internal Container URL <span className="font-normal text-ng-muted">(used for container-to-container &amp; agent API calls)</span>
                </label>
                <input
                  value={toolInternalUrl}
                  onChange={(e) => setToolInternalUrl(e.target.value)}
                  placeholder="http://jellyfin:8096"
                  className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ng-secondary">API Adapter (Auto-detects by default)</label>
                <select
                  value={toolAdapter}
                  onChange={(e) => setToolAdapter(e.target.value)}
                  className="glass-input w-full rounded-xl px-3 py-2 text-xs"
                >
                  <option value="auto">Auto-detect</option>
                  <option value="jellyfin">Jellyfin</option>
                  <option value="sonarr">Sonarr</option>
                  <option value="radarr">Radarr</option>
                  <option value="prowlarr">Prowlarr</option>
                  <option value="qbittorrent">qBittorrent</option>
                  <option value="deemix">Deemix</option>
                  <option value="seerr">Seerr</option>
                  <option value="homeassistant">Home Assistant</option>
                  <option value="generic">Generic HTTP</option>
                </select>
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="block text-xs font-medium text-ng-secondary">API Key (auto-detected when available)</label>
                  {toolId && (
                    <button
                      type="button"
                      onClick={async () => {
                        const matchedPreset = TOOL_PRESETS.find((p) => p.id === toolId.toLowerCase());
                        const matchedContainer = containers.find((c) => c.name.toLowerCase() === toolId.toLowerCase());
                        const resolvedExt = resolveExternalUrl(toolUrl, matchedPreset?.port, matchedContainer);
                        if (resolvedExt) setToolUrl(resolvedExt);
                        if (matchedPreset?.internal_url) {
                          setToolInternalUrl(matchedPreset.internal_url);
                        } else if (matchedContainer) {
                          const { containerPort, hostPort } = getContainerPorts(matchedContainer);
                          if (containerPort || hostPort) {
                            setToolInternalUrl(`http://${matchedContainer.name}:${containerPort ?? hostPort}`);
                          }
                        }
                        const res = await client.serviceConnections(toolId).catch(() => null);
                        if (res?.api_key) {
                          setToolApiKey(res.api_key);
                        }
                        setToolApiKeyStatus(res?.api_key_status ?? null);
                        setToolApiKeyReason(res?.api_key_reason ?? null);
                      }}
                      className="text-[11px] font-semibold text-[#8B5CF6] hover:underline dark:text-[#00F0FF]"
                    >
                      Auto-Detect URL &amp; Key
                    </button>
                  )}
                </div>
                <div className="relative">
                  <input
                    type={showToolApiKey ? 'text' : 'password'}
                    value={toolApiKey}
                    onChange={(e) => setToolApiKey(e.target.value)}
                    placeholder="Auto-detected or paste service API key"
                    className="glass-input w-full rounded-xl py-2 pl-3 pr-10 font-mono text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => setShowToolApiKey((prev) => !prev)}
                    aria-label={showToolApiKey ? 'Hide API key' : 'Show API key'}
                    className="absolute inset-y-0 right-2 flex items-center px-1 text-ng-muted hover:text-ng-primary"
                  >
                    {showToolApiKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
                {!toolApiKey && toolApiKeyReason && (
                  <p className="mt-1.5 flex items-start gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                    <span className="shrink-0 rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase">
                      {toolApiKeyStatus ? toolApiKeyStatus.replace(/_/g, ' ') : 'Not Scanned'}
                    </span>
                    <span>{toolApiKeyReason}</span>
                  </p>
                )}
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ng-secondary">Description</label>
                <input value={toolDesc} onChange={(e) => setToolDesc(e.target.value)} className="glass-input w-full rounded-xl px-3 py-2 text-xs" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setToolModalOpen(false)} className="btn-glass rounded-xl px-3.5 py-2 text-xs font-semibold">Cancel</button>
                <button type="submit" disabled={savingTool} className="btn-neon rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50">
                  {savingTool ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <ConfirmModal
        open={Boolean(confirmStopContainer)}
        title="Stop Container"
        description={
          <>
            Are you sure you want to stop container{' '}
            <strong className="text-ng-primary">{confirmStopContainer?.name}</strong>? Any active
            connections or downloads handled by it will pause until restarted.
          </>
        }
        target={confirmStopContainer ? `${confirmStopContainer.name} (${confirmStopContainer.image})` : undefined}
        confirmLabel="Stop Container"
        busyLabel="Stopping..."
        busy={busyKey !== null}
        onCancel={() => setConfirmStopContainer(null)}
        onConfirm={async () => {
          if (!confirmStopContainer) return;
          const target = confirmStopContainer;
          await handleContainerAction(target, 'stop');
          setConfirmStopContainer(null);
        }}
      />

      <ConfirmModal
        open={Boolean(confirmDeleteService)}
        title="Delete Custom Service"
        description={
          <>
            Are you sure you want to remove{' '}
            <strong className="text-ng-primary">{confirmDeleteService?.name}</strong> from your
            custom services list?
          </>
        }
        target={confirmDeleteService ? `${confirmDeleteService.name} — ${confirmDeleteService.url}` : undefined}
        confirmLabel="Delete Service"
        busyLabel="Deleting..."
        busy={busyKey !== null}
        onCancel={() => setConfirmDeleteService(null)}
        onConfirm={async () => {
          if (!confirmDeleteService) return;
          const target = confirmDeleteService;
          setBusyKey(`delete:${target.id}`);
          try {
            const res = await client.dispatchAction('custom', 'delete_service', { service_id: target.id });
            onActionResult(res);
            if (res.ok) await loadAll();
            setConfirmDeleteService(null);
          } catch (err) {
            onActionResult({
              ok: false,
              module: 'custom',
              action: 'delete_service',
              message: err instanceof Error ? err.message : `Failed to delete ${target.name}.`,
              data: {},
            });
          } finally {
            setBusyKey(null);
          }
        }}
      />
    </div>
  );
}
