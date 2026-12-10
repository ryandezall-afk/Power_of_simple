import type {
  ActionResult,
  AuthStatusResponse,
  AuthUser,
  CapabilitiesResponse,
  ContainerInfo,
  CustomService,
  DeezerTrack,
  DiagnosticCheck,
  DownloadItem,
  DownloadsCleanupPreview,
  DriveInfo,
  FileListResponse,
  FilePreviewResponse,
  FolderBreakdown,
  MetricsBreakdownResponse,
  MetricsWindow,
  OverviewResponse,
  SecurityOverviewResponse,
  ServiceConnectionsResponse,
  ToolDashboardData,
} from '../types';
import type { AgentClient } from './api';

export class DemoAgentClient implements Pick<
  AgentClient,
  | 'health'
  | 'authStatus'
  | 'authSetup'
  | 'authLogin'
  | 'authLogout'
  | 'listUsers'
  | 'createUser'
  | 'deleteUser'
  | 'capabilities'
  | 'overview'
  | 'metricsBreakdown'
  | 'containers'
  | 'containerLogs'
  | 'drives'
  | 'folderBreakdown'
  | 'files'
  | 'filePreview'
  | 'fileRawUrl'
  | 'downloadsCleanupPreview'
  | 'downloads'
  | 'diagnostics'
  | 'securityOverview'
  | 'customServices'
  | 'deezerSearch'
  | 'toolDashboard'
  | 'serviceConnections'
  | 'regenerateServiceApiKey'
  | 'updateServiceConnection'
  | 'autowireServiceConnections'
  | 'dispatchAction'
> {
  private containerState: ContainerInfo[] = [
    {
      id: 'a1b2c3d4',
      name: 'jellyfin',
      image: 'jellyfin/jellyfin:latest',
      state: 'running',
      status: 'Up 6 days',
      uptime: '6d 4h',
      cpu_percent: 4.2,
      memory_mb: 612.4,
      memory_limit_mb: 16384,
      ports: ['8096->8096/tcp'],
      mounts: [{ source: '/mnt/media/Media', destination: '/media', mode: 'rw' }],
    },
    {
      id: 'e5f6g7h8',
      name: 'gluetun',
      image: 'qmcgaw/gluetun:latest',
      state: 'running',
      status: 'Up 6 days (healthy)',
      uptime: '6d 4h',
      cpu_percent: 0.8,
      memory_mb: 48.2,
      memory_limit_mb: 16384,
      ports: ['8080->8080/tcp', '8050->8050/tcp'],
      mounts: [],
    },
    {
      id: 'i9j0k1l2',
      name: 'qbittorrent',
      image: 'lscr.io/linuxserver/qbittorrent:latest',
      state: 'running',
      status: 'Up 6 days',
      uptime: '6d 4h',
      cpu_percent: 2.6,
      memory_mb: 284.0,
      memory_limit_mb: 16384,
      ports: [],
      mounts: [{ source: '/mnt/media/Media/Downloads', destination: '/downloads', mode: 'rw' }],
    },
    {
      id: 'm3n4o5p6',
      name: 'sonarr',
      image: 'lscr.io/linuxserver/sonarr:latest',
      state: 'running',
      status: 'Up 6 days',
      uptime: '6d 4h',
      cpu_percent: 1.1,
      memory_mb: 196.5,
      memory_limit_mb: 16384,
      ports: ['8989->8989/tcp'],
      mounts: [{ source: '/mnt/media/Media/TV', destination: '/tv', mode: 'rw' }],
    },
    {
      id: 'q7r8s9t0',
      name: 'radarr',
      image: 'lscr.io/linuxserver/radarr:latest',
      state: 'running',
      status: 'Up 6 days',
      uptime: '6d 4h',
      cpu_percent: 0.9,
      memory_mb: 174.1,
      memory_limit_mb: 16384,
      ports: ['7878->7878/tcp'],
      mounts: [{ source: '/mnt/media/Media/Movies', destination: '/movies', mode: 'rw' }],
    },
    {
      id: 'u1v2w3x4',
      name: 'deemix',
      image: 'ghcr.io/bambanah/deemix:latest',
      state: 'exited',
      status: 'Exited (0) 2 hours ago',
      uptime: null,
      cpu_percent: null,
      memory_mb: null,
      memory_limit_mb: null,
      ports: ['6595->6595/tcp'],
      mounts: [{ source: '/mnt/media/Media/Music', destination: '/downloads', mode: 'rw' }],
    },
  ];

  private downloadState: DownloadItem[] = [
    {
      id: 'hash-1',
      source: 'qbittorrent',
      title: 'Ubuntu 24.04.1 LTS Desktop (64-bit)',
      status: 'downloading',
      progress: 64.5,
      size_bytes: 5_800_000_000,
      downloaded_bytes: 3_741_000_000,
      download_speed_bps: 18_400_000,
      upload_speed_bps: 1_200_000,
      eta_seconds: 112,
      category: 'isos',
      reason: 'Manual qBittorrent download',
      added_at: Math.floor(Date.now() / 1000) - 1800,
      in_library: false,
      is_phantom: false,
      seeds: 48,
    },
    {
      id: 'hash-2',
      source: 'sonarr',
      title: 'Severance.S02E04.1080p.WEB.H264',
      media_label: 'Severance S02E04',
      status: 'downloading',
      progress: 82.0,
      size_bytes: 2_400_000_000,
      downloaded_bytes: 1_968_000_000,
      download_speed_bps: 9_200_000,
      upload_speed_bps: 0,
      eta_seconds: 47,
      category: 'sonarr',
      reason: 'Auto-requested by Sonarr · Episode download in progress',
      added_at: Math.floor(Date.now() / 1000) - 5400,
      in_library: false,
      is_phantom: false,
    },
    {
      id: 'hash-3',
      source: 'radarr',
      title: 'Dune.Part.Two.2024.2160p.UHD.BluRay',
      media_label: 'Dune: Part Two (2024)',
      status: 'stalledDL',
      progress: 100.0,
      size_bytes: 18_500_000_000,
      downloaded_bytes: 18_500_000_000,
      download_speed_bps: 0,
      upload_speed_bps: 0,
      eta_seconds: null,
      category: 'radarr',
      reason: 'Completed & already copied into library',
      added_at: Math.floor(Date.now() / 1000) - 86400,
      in_library: true,
      is_phantom: true,
      seeds: 0,
    },
  ];

  async health() {
    return { ok: true, server_name: 'Home Server (Demo)', version: '0.1.0' };
  }

  async authStatus(): Promise<AuthStatusResponse> {
    return { initialized: true, authenticated: true, user: { id: 'demo', username: 'admin', role: 'admin' } };
  }

  async authSetup(username: string) {
    return { ok: true, user: { id: 'demo', username, role: 'admin' as const }, token: 'demo' };
  }

  async authLogin(username: string) {
    return { ok: true, user: { id: 'demo', username, role: 'admin' as const }, token: 'demo' };
  }

  async authLogout() {
    return { ok: true };
  }

  async listUsers(): Promise<AuthUser[]> {
    return [{ id: 'demo', username: 'admin', role: 'admin' }];
  }

  async createUser(username: string, _password: string, role: 'admin' | 'user') {
    return { ok: true, user: { id: 'demo-u', username, role } };
  }

  async deleteUser() {
    return { ok: true };
  }

  async changePassword() {
    return { ok: true, user: { id: 'demo', username: 'admin', role: 'admin' as const } };
  }

  async adminResetPassword() {
    return { ok: true, user: { id: 'demo-u', username: 'user', role: 'user' as const } };
  }

  async capabilities(): Promise<CapabilitiesResponse> {
    return {
      server_name: 'Home Server (Demo)',
      version: '0.1.0',
      modules: [
        { id: 'docker', name: 'Containers', description: 'Container stats & control', enabled: true, configured: true, details: {} },
        { id: 'storage', name: 'Storage & File Map', description: 'Drives & files', enabled: true, configured: true, details: {} },
        { id: 'downloads', name: 'Active Downloads', description: 'qBittorrent + *arr', enabled: true, configured: true, details: {} },
        { id: 'diagnostics', name: 'Connection & VPN Diagnostics', description: 'VPN & port checks', enabled: true, configured: true, details: {} },
        { id: 'custom', name: 'Custom Services', description: 'custom_services.yaml', enabled: true, configured: true, details: {} },
      ],
    };
  }

  async overview(): Promise<OverviewResponse> {
    const running = this.containerState.filter((c) => c.state === 'running').length;
    return {
      server_name: 'Home Server (Demo)',
      cpu: { percent: 18.4, cores: 8, load_avg: [0.64, 0.58, 0.51] },
      memory: {
        total_bytes: 32 * 1024 ** 3,
        used_bytes: 13.8 * 1024 ** 3,
        available_bytes: 18.2 * 1024 ** 3,
        percent: 43.1,
      },
      health: {
        status: running === this.containerState.length ? 'healthy' : 'attention',
        containers_running: running,
        containers_total: this.containerState.length,
        max_disk_percent: 64.0,
        checks_ok: 4,
        checks_total: 4,
      },
      recent_activity: [
        {
          id: 'evt-1',
          type: 'module.action',
          timestamp: new Date(Date.now() - 45_000).toISOString(),
          data: { module: 'docker', action: 'restart', message: "Container 'jellyfin' restarted (running).", ok: true },
        },
        {
          id: 'evt-2',
          type: 'agent.started',
          timestamp: new Date(Date.now() - 360_000).toISOString(),
          data: { message: "Agent 'Home Server (Demo)' started", ok: true },
        },
      ],
    };
  }

  async metricsBreakdown(window: MetricsWindow = 'live'): Promise<MetricsBreakdownResponse> {
    const factor = window === 'live' ? 1 : window === '1h' ? 0.85 : 0.72;
    const totalMb = 32 * 1024;
    return {
      window,
      sample_count: window === 'live' ? 1 : window === '1h' ? 42 : 480,
      system: {
        cpu_percent: Number((18.4 * factor).toFixed(1)),
        memory_percent: Number((43.1 * factor).toFixed(1)),
        memory_total_bytes: 32 * 1024 ** 3,
        memory_used_bytes: 13.8 * 1024 ** 3,
      },
      containers: this.containerState.map((c) => {
        const memMb = Number(((c.memory_mb ?? 0) * factor).toFixed(1));
        return {
          id: c.id,
          name: c.name,
          image: c.image,
          state: c.state,
          cpu_percent: Number(((c.cpu_percent ?? 0) * factor).toFixed(2)),
          memory_mb: memMb,
          memory_limit_mb: totalMb,
          memory_percent: Number(((memMb / totalMb) * 100).toFixed(2)),
        };
      }),
      drives: await this.drives(),
      checks: await this.diagnostics(),
    };
  }

  async containers(): Promise<ContainerInfo[]> {
    return [...this.containerState];
  }

  async containerLogs(id: string): Promise<string> {
    const c = this.containerState.find((item) => item.id === id);
    return [
      `2026-12-07T19:35:01Z [${c?.name ?? id}] Starting service...`,
      `2026-12-07T19:35:02Z [${c?.name ?? id}] Listening on configured ports`,
      `2026-12-07T19:38:44Z [${c?.name ?? id}] Healthcheck passed (200 OK)`,
    ].join('\n');
  }

  async drives(): Promise<DriveInfo[]> {
    return [
      {
        path: '/mnt/media',
        device: '/dev/sda1',
        fstype: 'ext4',
        total_bytes: 8_000_000_000_000,
        used_bytes: 5_120_000_000_000,
        free_bytes: 2_880_000_000_000,
        percent: 64.0,
      },
      {
        path: '/',
        device: '/dev/nvme0n1p2',
        fstype: 'ext4',
        total_bytes: 500_000_000_000,
        used_bytes: 185_000_000_000,
        free_bytes: 315_000_000_000,
        percent: 37.0,
      },
    ];
  }

  async folderBreakdown(): Promise<FolderBreakdown[]> {
    return [
      { name: 'Movies', path: '/mnt/media/Media/Movies', size_bytes: 2_640_000_000_000, containers: ['jellyfin', 'radarr'] },
      { name: 'TV', path: '/mnt/media/Media/TV', size_bytes: 1_580_000_000_000, containers: ['jellyfin', 'sonarr'] },
      { name: 'Music', path: '/mnt/media/Media/Music', size_bytes: 420_000_000_000, containers: ['jellyfin', 'deemix'] },
      { name: 'Downloads', path: '/mnt/media/Media/Downloads', size_bytes: 310_000_000_000, containers: ['qbittorrent', 'sonarr', 'radarr'] },
    ];
  }

  async files(path?: string): Promise<FileListResponse> {
    const current = path || '/mnt/media';
    if (current === '/mnt/media') {
      return {
        path: '/mnt/media',
        parent: null,
        roots: ['/mnt/media', '/'],
        entries: [
          { name: 'Media', path: '/mnt/media/Media', is_dir: true, size_bytes: 0, modified_at: Date.now() / 1000 },
          { name: 'Backups', path: '/mnt/media/Backups', is_dir: true, size_bytes: 0, modified_at: Date.now() / 1000 },
        ],
      };
    }
    return {
      path: current,
      parent: '/mnt/media',
      roots: ['/mnt/media', '/'],
      entries: [
        { name: 'Movies', path: `${current}/Movies`, is_dir: true, size_bytes: 0, modified_at: Date.now() / 1000 },
        { name: 'TV', path: `${current}/TV`, is_dir: true, size_bytes: 0, modified_at: Date.now() / 1000 },
        { name: 'Music', path: `${current}/Music`, is_dir: true, size_bytes: 0, modified_at: Date.now() / 1000 },
        { name: 'Downloads', path: `${current}/Downloads`, is_dir: true, size_bytes: 0, modified_at: Date.now() / 1000 },
        { name: 'library.db', path: `${current}/library.db`, is_dir: false, size_bytes: 48_230_400, modified_at: Date.now() / 1000 },
      ],
    };
  }

  async filePreview(path: string): Promise<FilePreviewResponse> {
    const name = path.split('/').pop() || 'file';
    return {
      name,
      path,
      size_bytes: 1248,
      mime_type: 'text/plain',
      kind: 'text',
      content: `# Demo preview for ${path}\n\nThis is sample file content in Demo Mode.`,
      truncated: false,
      duplicates: ['/mnt/media/Backups/' + name],
    };
  }

  fileRawUrl(_path: string): string {
    return '#';
  }

  async downloadsCleanupPreview(): Promise<DownloadsCleanupPreview> {
    return {
      downloads_path: '/mnt/media/Media/Downloads',
      safe_items: [
        {
          name: 'Dune.Part.Two.2024.mkv',
          path: '/mnt/media/Media/Downloads/Dune.Part.Two.2024.mkv',
          matched_path: '/mnt/media/Media/Movies/Dune Part Two (2024)/Dune.Part.Two.2024.mkv',
          size_bytes: 18_500_000_000,
          is_hardlink: false,
        },
      ],
      total_reclaimable_bytes: 18_500_000_000,
      total_matched_bytes: 18_500_000_000,
      skipped_count: 2,
    };
  }

  async downloads(): Promise<DownloadItem[]> {
    return [...this.downloadState];
  }

  async diagnostics(): Promise<DiagnosticCheck[]> {
    return [
      {
        id: 'gluetun-vpn',
        name: 'Gluetun VPN Tunnel',
        kind: 'vpn',
        ok: true,
        latency_ms: 42.3,
        detail: 'VPN IP: 149.40.51.232 (Toronto, Canada)',
        meta: {},
      },
      {
        id: 'target-0',
        name: 'qBittorrent',
        kind: 'http',
        ok: true,
        latency_ms: 6.1,
        detail: 'HTTP 200 from http://gluetun:8080',
        meta: {},
      },
      {
        id: 'target-1',
        name: 'Sonarr',
        kind: 'http',
        ok: true,
        latency_ms: 8.4,
        detail: 'HTTP 200 from http://sonarr:8989',
        meta: {},
      },
      {
        id: 'target-2',
        name: 'Radarr',
        kind: 'http',
        ok: true,
        latency_ms: 7.9,
        detail: 'HTTP 200 from http://radarr:7878',
        meta: {},
      },
    ];
  }

  async customServices(): Promise<CustomService[]> {
    return [
      {
        id: 'jellyfin',
        name: 'Jellyfin Media Server',
        category: 'Media',
        description: 'Movies, TV shows, anime, and music streaming',
        url: 'http://192.168.1.50:8096',
        actions: [{ id: 'scan-library', label: 'Scan Library' }],
      },
      {
        id: 'deemix',
        name: 'Deemix Music Request',
        category: 'Music',
        description: 'High-quality music downloader & library sync',
        url: 'http://192.168.1.50:6595',
        actions: [],
      },
    ];
  }

  async deezerSearch(query: string): Promise<DeezerTrack[]> {
    return [
      {
        id: '1',
        title: `${query} (Demo Track)`,
        artist: 'Demo Artist',
        album: 'Demo Album',
        cover: '',
        duration: 215,
        link: 'https://www.deezer.com/track/3135556',
        preview: '',
      },
    ];
  }

  async securityOverview(): Promise<SecurityOverviewResponse> {
    return {
      protonvpn: {
        found: true,
        state: 'running',
        connected: true,
        detail: 'VPN IP: 159.26.103.95 (Seattle, US)',
        public_ip: '159.26.103.95',
        city: 'Seattle',
        country: 'US',
        routed_containers: [
          { name: 'qbittorrent', state: 'running' },
          { name: 'jellyball', state: 'running' },
        ],
        settings: {
          VPN_SERVICE_PROVIDER: 'custom',
          VPN_TYPE: 'wireguard',
          WIREGUARD_ENDPOINT_IP: '149.40.51.232',
          WIREGUARD_ENDPOINT_PORT: '51820',
          FIREWALL_OUTBOUND_SUBNETS: '192.168.1.0/24',
          VPN_PORT_FORWARDING: 'on',
          VPN_PORT_FORWARDING_PROVIDER: 'protonvpn',
        },
      },
      tailscale: {
        available: true,
        backend_state: 'Running',
        hostname: 'home-server',
        dns_name: 'home-server.tailnet.ts.net.',
        tailscale_ips: ['100.122.173.122'],
        online: true,
        peer_count: 4,
        prefs: {
          RunSSH: true,
          ShieldsUp: false,
          CorpDNS: true,
          RouteAll: false,
          ExitNodeAllowLANAccess: true,
        },
      },
      agent_security: { auto_pair: true, api_key_configured: true },
      exposed_ports: [
        { container: 'jellyfin', state: 'running', host_ip: '0.0.0.0', host_port: '8096', container_port: '8096/tcp', via_vpn: false },
        { container: 'gluetun', state: 'running', host_ip: '0.0.0.0', host_port: '8080', container_port: '8080/tcp', via_vpn: true },
      ],
      checks: await this.diagnostics(),
    };
  }

  async toolDashboard(serviceId: string): Promise<ToolDashboardData> {
    return {
      id: serviceId,
      name: serviceId,
      adapter: 'demo',
      needs_api_key: false,
      stats: [
        { label: 'Status', value: 'Online' },
        { label: 'Active Items', value: '2' },
      ],
      actions: [{ id: 'demo_sync', label: 'Sync Now' }],
      items: [
        {
          id: '1',
          title: 'Demo Item 1',
          subtitle: 'Sample stream / task',
          status: 'Active',
          actions: [{ id: 'demo_toggle', label: 'Toggle' }],
        },
      ],
      settings: [
        { key: 'ServerName', label: 'Server Name', type: 'text', value: 'Home Server' },
        { key: 'EnableMetrics', label: 'Enable Metrics', type: 'boolean', value: true },
      ],
    };
  }

  async serviceConnections(serviceId: string): Promise<ServiceConnectionsResponse> {
    return {
      service_id: serviceId,
      api_key: 'demo-api-key-7b726f4708d34971',
      api_key_source: `/host_server/configs/${serviceId}/config.xml`,
      can_regenerate: true,
      connections: [
        {
          conn_id: `${serviceId}:radarr:0`,
          target_id: 'radarr',
          name: 'Radarr',
          kind: 'Media Server',
          host: 'radarr',
          port: 7878,
          use_ssl: false,
          url: 'http://radarr:7878',
          api_key: 'demo-radarr-key',
          recommended_url: 'http://radarr:7878',
          uses_lan_ip: false,
          ok: true,
          status_code: 200,
          detail: 'Connected (HTTP 200)',
        },
      ],
      available_targets: [
        {
          id: 'radarr',
          name: 'Radarr',
          installed: true,
          running: true,
          host: 'radarr',
          port: 7878,
          internal_url: 'http://radarr:7878',
          has_api_key: true,
          connected: true,
        },
        {
          id: 'sonarr',
          name: 'Sonarr',
          installed: true,
          running: true,
          host: 'sonarr',
          port: 8989,
          internal_url: 'http://sonarr:8989',
          has_api_key: true,
          connected: false,
        },
      ],
    };
  }

  async regenerateServiceApiKey(serviceId: string) {
    return { ok: true, api_key: 'demo-regenerated-key', message: `Regenerated demo API key for ${serviceId}.` };
  }

  async updateServiceConnection(_serviceId: string, payload: { conn_id: string; host: string; port: number }) {
    return { ok: true, message: `Updated ${payload.conn_id} to ${payload.host}:${payload.port} (Demo).` };
  }

  async autowireServiceConnections(_serviceId: string, targetIds: string[]) {
    return { ok: true, message: `Auto-wired ${targetIds.join(', ')} (Demo).` };
  }

  async dispatchAction(
    module: string,
    action: string,
    payload: Record<string, unknown> = {}
  ): Promise<ActionResult> {
    if (module === 'docker') {
      const id = String(payload.container_id || '');
      this.containerState = this.containerState.map((c) => {
        if (c.id !== id) return c;
        const nextState = action === 'stop' ? 'exited' : 'running';
        return {
          ...c,
          state: nextState,
          status: nextState === 'running' ? 'Up 1m' : 'Exited (0)',
          uptime: nextState === 'running' ? '1m' : null,
          cpu_percent: nextState === 'running' ? 1.4 : null,
          memory_mb: nextState === 'running' ? 128.0 : null,
        };
      });
      return {
        ok: true,
        module,
        action,
        message: `Demo container ${action}ed.`,
        data: {},
      };
    }
    if (module === 'downloads') {
      const id = String(payload.id || '');
      if (action === 'cleanup_stale') {
        const before = this.downloadState.length;
        this.downloadState = this.downloadState.filter(
          (d) => !(d.is_phantom || (d.in_library && d.progress >= 99.9))
        );
        return {
          ok: true,
          module,
          action,
          message: `Cleaned up ${before - this.downloadState.length} phantom / in-library download(s).`,
          data: {},
        };
      }
      if (action === 'delete' || action === 'remove') {
        this.downloadState = this.downloadState.filter((d) => d.id !== id);
        return {
          ok: true,
          module,
          action,
          message: payload.delete_files
            ? 'Demo download and files deleted.'
            : 'Demo download removed from list.',
          data: {},
        };
      }
      this.downloadState = this.downloadState.map((d) => {
        if (d.id !== id) return d;
        const paused = action === 'pause' || action === 'stop';
        return {
          ...d,
          status: paused ? 'pausedDL' : 'downloading',
          download_speed_bps: paused ? 0 : 14_200_000,
        };
      });
      return {
        ok: true,
        module,
        action,
        message: `Demo download ${action}d.`,
        data: {},
      };
    }
    return {
      ok: true,
      module,
      action,
      message: `Executed ${module}.${action} (Demo Mode)`,
      data: {},
    };
  }
}
