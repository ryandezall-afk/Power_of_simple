import type {
  ActionResult,
  AllowedUsersResponse,
  AuthStatusResponse,
  AuthUser,
  CapabilitiesResponse,
  ContainerInfo,
  CustomService,
  DeezerTrack,
  DiagnosticCheck,
  DownloadItem,
  DownloadsCleanupPreview,
  DownloadsQueueScanResponse,
  DriveInfo,
  DuplicatesPreviewResponse,
  FileListResponse,
  FilePreviewResponse,
  FolderBreakdown,
  MetricsBreakdownResponse,
  MetricsWindow,
  OverviewResponse,
  SecurityOverviewResponse,
  ServiceConnectionsResponse,
  ToolDashboardData,
  ToolSettingsResponse,
  ToolSystemResponse,
} from '../types';
import type { AgentClient } from './api';

export class DemoAgentClient implements Pick<
  AgentClient,
  | 'health'
  | 'authStatus'
  | 'claimStatus'
  | 'claimServer'
  | 'listAllowedUsers'
  | 'addAllowedUser'
  | 'removeAllowedUser'
  | 'authSetup'
  | 'authLogin'
  | 'authLogout'
  | 'createQrToken'
  | 'authQrLogin'
  | 'listUsers'
  | 'createUser'
  | 'deleteUser'
  | 'changePassword'
  | 'adminResetPassword'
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
  | 'downloadsQueueScan'
  | 'storageDuplicatesPreview'
  | 'getPathSettings'
  | 'savePathSettings'
  | 'downloads'
  | 'diagnostics'
  | 'securityOverview'
  | 'customServices'
  | 'deezerSearch'
  | 'toolDashboard'
  | 'toolSettings'
  | 'saveToolSettings'
  | 'createToolSettingItem'
  | 'updateToolSettingItem'
  | 'deleteToolSettingItem'
  | 'testToolSettingItem'
  | 'toolSystem'
  | 'runToolSystemAction'
  | 'serviceConnections'
  | 'regenerateServiceApiKey'
  | 'updateServiceConnection'
  | 'autowireServiceConnections'
  | 'deleteServiceConnection'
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
      mounts: [{ source: '/data/media', destination: '/media', mode: 'rw' }],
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
      mounts: [{ source: '/data/media/Downloads', destination: '/downloads', mode: 'rw' }],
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
      mounts: [{ source: '/data/media/TV', destination: '/tv', mode: 'rw' }],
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
      mounts: [{ source: '/data/media/Movies', destination: '/movies', mode: 'rw' }],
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
      mounts: [{ source: '/data/media/Music', destination: '/downloads', mode: 'rw' }],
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

  private allowedUsersState: string[] = [];

  async authStatus(): Promise<AuthStatusResponse> {
    return {
      initialized: true,
      authenticated: true,
      user: { id: 'demo', username: 'admin', role: 'admin', is_owner: true },
      claimed: true,
      supabase_auth_enabled: true,
      legacy_auth_enabled: false,
    };
  }

  async claimStatus() {
    return { claimed: true, supabase_auth_enabled: true, server_name: 'Home Server (Demo)' };
  }

  async claimServer() {
    return { ok: true, claimed: true, owner_user_id: 'demo', server_name: 'Home Server (Demo)' };
  }

  async listAllowedUsers(): Promise<AllowedUsersResponse> {
    return {
      owner_user_id: 'demo',
      owner_email: 'demo@powerofsimple.local',
      claimed_at: new Date().toISOString(),
      allowed_user_ids: [...this.allowedUsersState],
      env_override_user_ids: [],
    };
  }

  async addAllowedUser(userId: string) {
    const clean = userId.trim();
    if (clean && !this.allowedUsersState.includes(clean)) {
      this.allowedUsersState.push(clean);
    }
    return { ok: true, ...(await this.listAllowedUsers()) };
  }

  async removeAllowedUser(userId: string) {
    this.allowedUsersState = this.allowedUsersState.filter((u) => u !== userId.trim());
    return { ok: true, ...(await this.listAllowedUsers()) };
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

  async createQrToken() {
    return { token: 'demo-qr-token-000000', expires_in: 120 };
  }

  async authQrLogin() {
    return { ok: true, user: { id: 'demo', username: 'admin', role: 'admin' as const }, token: 'demo' };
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

  async adminResetPassword(userId: string) {
    return { ok: true, user: { id: userId, username: 'user', role: 'user' as const } };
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
        path: '/data',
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
      { name: 'Movies', path: '/data/media/Movies', size_bytes: 2_640_000_000_000, containers: ['jellyfin', 'radarr'] },
      { name: 'TV', path: '/data/media/TV', size_bytes: 1_580_000_000_000, containers: ['jellyfin', 'sonarr'] },
      { name: 'Music', path: '/data/media/Music', size_bytes: 420_000_000_000, containers: ['jellyfin', 'deemix'] },
      { name: 'Downloads', path: '/data/media/Downloads', size_bytes: 310_000_000_000, containers: ['qbittorrent', 'sonarr', 'radarr'] },
    ];
  }

  async files(path?: string): Promise<FileListResponse> {
    const current = path || '/data';
    if (current === '/data') {
      return {
        path: '/data',
        parent: null,
        roots: ['/data', '/'],
        entries: [
          { name: 'media', path: '/data/media', is_dir: true, size_bytes: 0, modified_at: Date.now() / 1000 },
          { name: 'Backups', path: '/data/Backups', is_dir: true, size_bytes: 0, modified_at: Date.now() / 1000 },
        ],
      };
    }
    return {
      path: current,
      parent: '/data',
      roots: ['/data', '/'],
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
      duplicates: ['/data/Backups/' + name],
    };
  }

  fileRawUrl(_path: string): string {
    return '#';
  }

  async downloadsCleanupPreview(): Promise<DownloadsCleanupPreview> {
    return {
      downloads_path: '/data/media/Downloads',
      safe_items: [
        {
          name: 'Dune.Part.Two.2024.mkv',
          path: '/data/media/Downloads/Dune.Part.Two.2024.mkv',
          matched_path: '/data/media/Movies/Dune Part Two (2024)/Dune.Part.Two.2024.mkv',
          size_bytes: 18_500_000_000,
          is_hardlink: false,
        },
      ],
      total_reclaimable_bytes: 18_500_000_000,
      total_matched_bytes: 18_500_000_000,
      skipped_count: 2,
    };
  }

  async downloadsQueueScan(): Promise<DownloadsQueueScanResponse> {
    return {
      downloads_path: '/data/media/Downloads',
      safe_to_delete: [
        {
          id: 'demo-1',
          source: 'qbittorrent',
          title: 'Dune.Part.Two.2024.2160p.WEB-DL.mkv',
          raw_title: 'Dune.Part.Two.2024.2160p.WEB-DL.mkv',
          status: 'uploading',
          progress: 100,
          size_bytes: 18_500_000_000,
          is_hardlink: false,
          matched_library_path: '/data/media/Movies/Dune Part Two (2024)/Dune.Part.Two.2024.2160p.WEB-DL.mkv',
          match_kind: 'exact_file',
          folder_status: 'ok',
          folder_detail: 'In expected movie/Radarr path (/data/media/Downloads/radarr)',
          explanation: 'Exact filename and byte size match in media library.',
          path: '/data/media/Downloads/radarr/Dune.Part.Two.2024.2160p.WEB-DL.mkv',
          safe_to_delete: true,
          fix_action: null,
        },
      ],
      needs_attention: [
        {
          id: 'demo-2',
          source: 'qbittorrent',
          title: '[SubsPlease] Sousou no Frieren - 14 (1080p) [ABC123].mkv',
          raw_title: '[SubsPlease] Sousou no Frieren - 14 (1080p) [ABC123].mkv',
          status: 'stalledUP',
          progress: 100,
          size_bytes: 1_450_000_000,
          is_hardlink: false,
          matched_library_path: "/data/media/Anime/Frieren Beyond Journey's End/Season 01/Frieren - S01E14.mkv",
          match_kind: 'alternate_title',
          folder_status: 'ok',
          folder_detail: 'In expected anime path (/data/media/Downloads/anime)',
          explanation: "Matched via alternate title (Sousou no Frieren → Frieren: Beyond Journey's End) — manual review only.",
          path: '/data/media/Downloads/anime/[SubsPlease] Sousou no Frieren - 14 (1080p).mkv',
          safe_to_delete: false,
          fix_action: null,
        },
        {
          id: 'demo-3',
          source: 'qbittorrent',
          title: 'Severance.S02E03.1080p.WEB-DL.mkv',
          raw_title: 'Severance.S02E03.1080p.WEB-DL.mkv',
          status: 'stalledDL',
          progress: 42,
          size_bytes: 2_100_000_000,
          is_hardlink: false,
          matched_library_path: null,
          match_kind: null,
          folder_status: 'wrong_folder',
          folder_detail: 'TV/Sonarr item is inside a Movies folder: /data/media/Downloads/movies',
          explanation: 'Stalled — waiting for seeds and saved in the wrong category folder.',
          path: '/data/media/Downloads/movies/Severance.S02E03.1080p.WEB-DL.mkv',
          safe_to_delete: false,
          fix_action: null,
        },
      ],
      total_reclaimable_bytes: 18_500_000_000,
      summary: {
        total_checked: 3,
        safe_count: 1,
        attention_count: 2,
        wrong_folder_count: 1,
      },
    };
  }

  async storageDuplicatesPreview(path?: string): Promise<DuplicatesPreviewResponse> {
    return {
      scan_root: path || '/data/media',
      scanned_files: 1248,
      duplicate_count: 1,
      close_match_count: 1,
      total_reclaimable_bytes: 4_294_967_296,
      groups: [
        {
          id: 'dup-demo-1',
          title: 'Big Buck Bunny (2008)',
          kind: 'exact_duplicate',
          reclaimable_bytes: 4_294_967_296,
          files: [
            {
              path: '/data/media/Movies/Big Buck Bunny (2008)/Big Buck Bunny (2008) 1080p.mkv',
              name: 'Big Buck Bunny (2008) 1080p.mkv',
              folder: '/data/media/Movies/Big Buck Bunny (2008)',
              size_bytes: 4_294_967_296,
              recommended_keep: true,
            },
            {
              path: '/data/media/Downloads/complete/Big Buck Bunny (2008) 1080p.mkv',
              name: 'Big Buck Bunny (2008) 1080p.mkv',
              folder: '/data/media/Downloads/complete',
              size_bytes: 4_294_967_296,
              recommended_keep: false,
            },
          ],
        },
      ],
      close_matches: [],
    };
  }

  async getPathSettings(): Promise<{ media_dirs: string[]; downloads_dir: string | null; storage_roots: string[] }> {
    return {
      media_dirs: ['/data/media/Movies', '/data/media/TV', '/data/media/Anime', '/data/media/Music'],
      downloads_dir: '/data/media/Downloads',
      storage_roots: ['/data', '/'],
    };
  }

  async savePathSettings(body: {
    media_dirs: string[];
    downloads_dir: string | null;
  }): Promise<{ ok: boolean; media_dirs: string[]; downloads_dir: string | null; storage_roots: string[] }> {
    return {
      ok: true,
      media_dirs: body.media_dirs,
      downloads_dir: body.downloads_dir,
      storage_roots: ['/data', '/'],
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
        detail: 'VPN IP: 203.0.113.10 (Toronto, Canada)',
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
        detail: 'VPN IP: 198.51.100.42 (Seattle, US)',
        public_ip: '198.51.100.42',
        city: 'Seattle',
        country: 'US',
        routed_containers: [
          { name: 'qbittorrent', state: 'running' },
          { name: 'jellyball', state: 'running' },
        ],
        settings: {
          VPN_SERVICE_PROVIDER: 'custom',
          VPN_TYPE: 'wireguard',
          WIREGUARD_ENDPOINT_IP: '203.0.113.10',
          WIREGUARD_ENDPOINT_PORT: '51820',
          FIREWALL_OUTBOUND_SUBNETS: '192.168.1.0/24',
          VPN_PORT_FORWARDING: 'on',
          VPN_PORT_FORWARDING_PROVIDER: 'protonvpn',
        },
      },
      tailscale: {
        available: true,
        backend_state: 'Running',
        hostname: 'demo-server',
        dns_name: 'demo-server.example.ts.net.',
        tailscale_ips: ['100.64.0.10'],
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
      api_key: 'demo-api-key-0000000000000000',
      api_key_source: `/host_server/configs/${serviceId}/config.xml`,
      can_regenerate: true,
      query_source: 'Demo API',
      query_error: null,
      supports_autowire: true,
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
          enabled: true,
          source: 'Demo API',
          editable: true,
          removable: true,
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
          recommended: true,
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
          recommended: true,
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

  async deleteServiceConnection(_serviceId: string, connId: string) {
    return { ok: true, message: `Removed ${connId} (Demo).` };
  }

  async toolSettings(serviceId: string): Promise<ToolSettingsResponse> {
    return {
      adapter: serviceId,
      service_id: serviceId,
      sections: [
        {
          id: 'general',
          label: 'General (Demo)',
          kind: 'form',
          description: 'Offline sample settings for Demo Mode.',
          fields: [
            { key: 'instanceName', label: 'Instance Name', type: 'text', value: `${serviceId} (Demo)` },
            { key: 'enableLogging', label: 'Enable Activity Logging', type: 'boolean', value: true },
            { key: 'port', label: 'Service Port', type: 'number', value: 8989 },
          ],
        },
        {
          id: 'indexers',
          label: 'Connected Sources',
          kind: 'collection',
          canCreate: false,
          canDelete: false,
          canTest: true,
          canToggle: true,
          items: [
            {
              id: 'demo-src-1',
              title: 'Primary Indexer (Demo)',
              subtitle: 'RSS + Interactive Search enabled',
              enabled: true,
              badges: ['RSS', 'Search'],
              fields: [
                { key: 'name', label: 'Name', type: 'text', value: 'Primary Indexer (Demo)' },
                { key: 'priority', label: 'Priority', type: 'number', value: 25 },
              ],
              raw: {},
            },
          ],
        },
      ],
    };
  }

  async saveToolSettings(serviceId: string, sectionId: string, _payload: Record<string, unknown>) {
    return { ok: true, message: `Saved ${serviceId} (${sectionId}) settings in Demo Mode.` };
  }

  async createToolSettingItem(serviceId: string, sectionId: string, _payload: Record<string, unknown>) {
    return { ok: true, message: `Created item in ${serviceId} (${sectionId}) (Demo Mode).` };
  }

  async updateToolSettingItem(serviceId: string, sectionId: string, itemId: string, _payload: Record<string, unknown>) {
    return { ok: true, message: `Updated ${itemId} in ${serviceId} (${sectionId}) (Demo Mode).` };
  }

  async deleteToolSettingItem(serviceId: string, _sectionId: string, itemId: string) {
    return { ok: true, message: `Removed ${itemId} from ${serviceId} (Demo Mode).` };
  }

  async testToolSettingItem(serviceId: string, _sectionId: string, itemId: string) {
    return { ok: true, message: `Connection test succeeded for ${itemId} on ${serviceId} (Demo Mode).` };
  }

  async toolSystem(serviceId: string): Promise<ToolSystemResponse> {
    return {
      adapter: serviceId,
      service_id: serviceId,
      status: { version: '4.0.0-demo', appName: serviceId, osName: 'Linux (Demo)' },
      health: [],
      disks: [{ path: '/data/media', label: 'Media Pool', freeSpace: 6_200_000_000_000, totalSpace: 16_000_000_000_000 }],
      tasks: [
        { id: 1, name: 'Library Scan', state: 'completed', interval: 60, lastExecution: new Date().toISOString() },
        { id: 2, name: 'RSS Sync', state: 'completed', interval: 15, lastExecution: new Date().toISOString() },
      ],
      backups: [{ id: 1, name: 'demo_backup_latest.zip', time: new Date().toISOString(), size: 4_120_000, type: 'scheduled' }],
      updates: [{ version: '4.0.0', branch: 'main', installed: true, installable: false }],
      events: [
        { time: new Date().toISOString(), level: 'Info', logger: 'DemoAgent', message: `${serviceId} running in offline Demo Mode.` },
      ],
      actions: [{ id: 'refresh', label: 'Refresh Status' }],
    };
  }

  async runToolSystemAction(serviceId: string, action: string) {
    return { ok: true, message: `Executed ${action} on ${serviceId} (Demo Mode).` };
  }

  async dispatchAction(
    module: string,
    action: string,
    payload: Record<string, unknown> = {}
  ): Promise<ActionResult> {
    if (module === 'docker') {
      if (action === 'deploy') {
        const name = String(payload.name || 'new-app').trim() || 'new-app';
        const image = String(payload.image || 'nginx:alpine').trim();
        this.containerState = [
          ...this.containerState.filter((c) => c.name !== name),
          {
            id: `demo-${Date.now().toString(36)}`,
            name,
            image,
            state: 'running',
            status: 'Up just now',
            uptime: '1m',
            cpu_percent: 0.4,
            memory_mb: 64.0,
            memory_limit_mb: 16384,
            ports: [],
            mounts: [],
          },
        ];
        return {
          ok: true,
          module,
          action,
          message: `Deployed '${name}' — Simulated in Demo Mode.`,
          data: {},
        };
      }
      const id = String(payload.container_id || '');
      if (action === 'remove' || action === 'delete') {
        this.containerState = this.containerState.filter((c) => c.id !== id);
        return {
          ok: true,
          module,
          action,
          message: 'Container removed — Simulated in Demo Mode.',
          data: {},
        };
      }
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
        message: `Container ${action} — Simulated in Demo Mode.`,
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
          message: `Cleaned up ${before - this.downloadState.length} item(s) — Simulated in Demo Mode.`,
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
            ? 'Download and files deleted — Simulated in Demo Mode.'
            : 'Download removed from queue — Simulated in Demo Mode.',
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
        message: `Download ${action} — Simulated in Demo Mode.`,
        data: {},
      };
    }
    return {
      ok: true,
      module,
      action,
      message: `${module}.${action} — Simulated in Demo Mode.`,
      data: {},
    };
  }
}
