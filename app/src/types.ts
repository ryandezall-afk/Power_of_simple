export interface ServerProfile {
  id: string;
  name: string;
  url: string;
  apiKey: string;
  createdAt: number;
}

export interface AuthUser {
  id: string;
  username: string;
  email?: string | null;
  role: 'admin' | 'user';
  is_owner?: boolean;
  auth_provider?: string;
  created_at?: number;
}

export interface AuthStatusResponse {
  initialized: boolean;
  authenticated: boolean;
  user: AuthUser | null;
  claimed?: boolean;
  supabase_auth_enabled?: boolean;
  legacy_auth_enabled?: boolean;
  access_denied?: boolean;
  detail?: string | null;
}

export interface AllowedUsersResponse {
  owner_user_id: string | null;
  owner_email: string | null;
  claimed_at: string | null;
  allowed_user_ids: string[];
  env_override_user_ids?: string[];
}

export interface CapabilityItem {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  configured: boolean;
  details: Record<string, unknown>;
}

export interface CapabilitiesResponse {
  server_name: string;
  version: string;
  modules: CapabilityItem[];
}

export interface ActionResult {
  ok: boolean;
  module: string;
  action: string;
  message: string;
  data: Record<string, unknown>;
}

export interface ContainerInfo {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  uptime: string | null;
  cpu_percent: number | null;
  memory_mb: number | null;
  memory_limit_mb: number | null;
  cpu_limit?: number | null;
  memory_cap_mb?: number | null;
  restart_policy?: string | null;
  network_mode?: string | null;
  vpn_routed?: boolean;
  env?: string[];
  ports: string[];
  mounts: { source: string; destination: string; mode: string }[];
}

export interface DriveInfo {
  path: string;
  device: string;
  fstype: string;
  total_bytes: number;
  used_bytes: number;
  free_bytes: number;
  percent: number;
}

export interface FolderBreakdown {
  name: string;
  path: string;
  size_bytes: number;
  containers: string[];
}

export interface FileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size_bytes: number;
  modified_at: number;
}

export interface FileListResponse {
  path: string;
  parent: string | null;
  roots: string[];
  entries: FileEntry[];
}

export interface FilePreviewResponse {
  name: string;
  path: string;
  size_bytes: number;
  mime_type: string;
  kind: 'text' | 'image' | 'video' | 'audio' | 'binary';
  content: string | null;
  truncated: boolean;
  duplicates?: string[];
}

export interface DownloadsCleanupItem {
  name: string;
  path: string;
  matched_path: string;
  size_bytes: number;
  is_hardlink: boolean;
}

export interface DownloadsCleanupUnmatchedItem {
  name: string;
  path: string;
  size_bytes: number;
  reason: string;
}

export interface DownloadsCleanupPreview {
  downloads_path: string | null;
  safe_items: DownloadsCleanupItem[];
  unmatched_items?: DownloadsCleanupUnmatchedItem[];
  total_reclaimable_bytes: number;
  total_matched_bytes: number;
  skipped_count: number;
  message?: string;
}

export interface DuplicateFileEntry {
  path: string;
  name: string;
  folder: string;
  size_bytes: number;
  recommended_keep: boolean;
}

export interface DuplicateGroup {
  id: string;
  title: string;
  kind: 'exact_duplicate' | string;
  reclaimable_bytes: number;
  files: DuplicateFileEntry[];
}

export interface CloseMatchFileEntry {
  path: string;
  name: string;
  folder: string;
  size_bytes: number;
  quality_label?: string;
}

export interface CloseMatchGroup {
  id: string;
  title: string;
  reason: string;
  files: CloseMatchFileEntry[];
}

export interface DuplicatesPreviewResponse {
  scan_root: string;
  scanned_files: number;
  groups: DuplicateGroup[];
  close_matches?: CloseMatchGroup[];
  duplicate_count: number;
  close_match_count?: number;
  total_reclaimable_bytes: number;
}

export interface DownloadsQueueScanItem {
  id: string;
  source: 'qbittorrent' | 'sonarr' | 'radarr' | 'seerr' | 'disk' | string;
  title: string;
  raw_title?: string;
  status: string;
  progress: number;
  size_bytes: number;
  is_hardlink: boolean;
  matched_library_path?: string | null;
  match_kind?: string | null;
  folder_status: 'ok' | 'wrong_folder' | 'missing' | 'unknown';
  folder_detail: string;
  explanation: string;
  path?: string | null;
  suggested_destination?: string | null;
  safe_to_delete: boolean;
  fix_action?: {
    action: string;
    label: string;
    source: string;
    payload?: Record<string, unknown>;
  } | null;
}

export interface DownloadsQueueScanResponse {
  downloads_path: string | null;
  safe_to_delete: DownloadsQueueScanItem[];
  needs_attention: DownloadsQueueScanItem[];
  total_reclaimable_bytes: number;
  summary: {
    total_checked: number;
    safe_count: number;
    attention_count: number;
    wrong_folder_count: number;
  };
}

export interface DownloadItem {
  id: string;
  source: 'qbittorrent' | 'sonarr' | 'radarr' | 'seerr';
  title: string;
  status: string;
  progress: number;
  size_bytes: number;
  downloaded_bytes: number;
  download_speed_bps: number;
  upload_speed_bps: number;
  eta_seconds: number | null;
  category?: string | null;
  media_label?: string | null;
  reason?: string | null;
  diagnosis?: string | null;
  release_stage?: string | null;
  bucket?: 'downloading' | 'queued' | 'requested';
  fix_action?: {
    action: string;
    label: string;
    source: string;
    payload?: Record<string, unknown>;
  } | null;
  added_at?: number | null;
  in_library?: boolean;
  is_phantom?: boolean;
  seeds?: number | null;
  ratio?: number | null;
  matched_library_path?: string | null;
  match_kind?: string | null;
  folder_status?: 'ok' | 'wrong_folder' | 'missing' | 'unknown' | null;
  folder_detail?: string | null;
  safe_to_delete?: boolean;
  save_path?: string | null;
}

export interface DiagnosticCheck {
  id: string;
  name: string;
  kind: 'vpn' | 'port' | 'http';
  ok: boolean;
  latency_ms: number | null;
  detail: string;
  meta: Record<string, unknown>;
}

export interface CustomServiceAction {
  id: string;
  label: string;
  method?: string;
  url?: string;
}

export interface CustomService {
  id: string;
  name: string;
  category?: string;
  description?: string;
  adapter?: string;
  url?: string;
  internal_url?: string;
  api_key?: string;
  icon?: string;
  actions?: CustomServiceAction[];
}

export interface DeezerTrack {
  id: string;
  title: string;
  artist: string;
  album: string;
  cover: string;
  duration: number;
  link: string;
  preview: string;
}

export interface ToolSettingField {
  key: string;
  label: string;
  type: 'text' | 'number' | 'boolean' | 'select' | 'password';
  value: string | number | boolean;
  options?: string[];
  help?: string;
}

export interface ToolCollectionItem {
  id: string;
  title: string;
  subtitle: string;
  enabled?: boolean | null;
  badges?: string[];
  fields: ToolSettingField[];
  raw: Record<string, unknown>;
}

export interface ToolSettingsSection {
  id: string;
  label: string;
  kind: 'form' | 'collection';
  description?: string;
  fields?: ToolSettingField[];
  raw?: Record<string, unknown>;
  canCreate?: boolean;
  canDelete?: boolean;
  canTest?: boolean;
  canToggle?: boolean;
  items?: ToolCollectionItem[];
  createFields?: ToolSettingField[];
  createTemplates?: ToolCollectionItem[];
}

export interface ToolSettingsResponse {
  adapter: string;
  service_id: string;
  message?: string;
  api_prompt?: {
    label: string;
    hint: string;
    placeholder?: string;
  };
  sections: ToolSettingsSection[];
}

export interface ToolSystemResponse {
  adapter: string;
  service_id: string;
  status: Record<string, unknown>;
  health: Array<{ type?: string; message?: string; source?: string; wikiUrl?: string }>;
  disks: Array<{ path?: string; label?: string; freeSpace?: number; totalSpace?: number }>;
  tasks: Array<{ id?: string | number; name?: string; taskName?: string; state?: string; interval?: number; lastExecution?: string; nextExecution?: string; nextExecutionTime?: string }>;
  backups: Array<{ id?: string | number; name?: string; time?: string; size?: number; type?: string }>;
  updates: Array<{ version?: string; branch?: string; installed?: boolean; installable?: boolean; releaseDate?: string }>;
  events: Array<{ time: string; level: string; logger: string; message: string }>;
  actions: Array<{ id: string; label: string }>;
}

export interface LiveSportsHealthzSource {
  channels?: number;
  alive?: number;
  listed?: number;
  status?: string;
  broken?: boolean;
  dead_reason?: string | null;
  zero_scans?: number;
  last_error?: string | null;
  catalog_stale?: boolean;
  catalog_attempts?: number;
  catalog_successes?: number;
  catalog_failures?: number;
  last_catalog_outcome?: string | null;
  retry_in?: number;
  last_alive_at?: number | null;
}

export interface LiveSportsHealthzData {
  ok?: boolean;
  alive?: number;
  channels?: number;
  uptime?: number;
  last_scan_duration?: number;
  degraded?: string[];
  catalog?: {
    restored?: boolean;
    restored_at?: number | null;
    refresh_due?: boolean;
    sources?: number;
  };
  recovery?: Record<string, unknown>;
  daddylive?: {
    base?: string;
    embed?: string;
    scheme?: string;
    cooldown_for?: number;
    conn_failures?: number;
    cached_embed_paths?: number;
    dead_embed_hosts?: number;
    scan_cursor?: number;
    edge?: string;
    disabled?: string | null;
    tickets?: number;
    solver_retry_in?: number;
    redeem_refusals?: number;
    edge_rest_in?: number;
    mode?: string;
    starts_in_window?: number;
    offline?: number;
  };
  sources?: Record<string, LiveSportsHealthzSource>;
}

export interface LiveSportsDashboardInfo {
  reachable: boolean;
  http_status?: number | null;
  internal_url?: string | null;
  base_url: string;
  playlist_url: string;
  stremio_manifest_url: string;
  vpn_routed: boolean;
  gluetun_name?: string | null;
  host_port: number;
  container_port: number;
  check_interval: number;
  daddylive_label?: string;
  daddylive_disabled_gracefully: boolean;
  real_degraded?: string[];
  healthz: LiveSportsHealthzData | null;
}

export interface ToolDashboardData {
  id: string;
  name: string;
  adapter: string;
  needs_api_key: boolean;
  message?: string;
  stats: { label: string; value: string }[];
  actions: { id: string; label: string }[];
  items: {
    id: string;
    title: string;
    subtitle: string;
    status: string;
    actions: { id: string; label: string }[];
  }[];
  settings?: ToolSettingField[];
  live_sports?: LiveSportsDashboardInfo;
}

export interface SecurityOverviewResponse {
  protonvpn: {
    found: boolean;
    state: string;
    connected?: boolean;
    detail?: string;
    public_ip?: string;
    city?: string;
    country?: string;
    routed_containers: { name: string; state: string }[];
    settings: Record<string, string>;
  };
  tailscale: {
    available: boolean;
    reason?: string;
    backend_state?: string;
    hostname?: string;
    dns_name?: string;
    tailscale_ips?: string[];
    online?: boolean;
    peer_count?: number;
    peers?: {
      hostname: string;
      dns_name: string;
      ip: string;
      os: string;
      owner?: string;
      owner_login?: string;
      is_self?: boolean;
      online: boolean;
      exit_node: boolean;
    }[];
    node_id?: string;
    acl_info?: {
      api_key_configured: boolean;
      admin_login: string;
      server_ip: string;
      owners: { login_name: string; display_name: string; devices: string[] }[];
      acl_console_url: string;
      keys_console_url: string;
    };
    discoverable_services?: {
      id: string;
      name: string;
      local_port: number;
      suggested_https_port: number;
      active: boolean;
      active_https_port: number;
      https_url: string | null;
    }[];
    serve?: {
      enabled: boolean;
      dashboard_https: boolean;
      https_url: string;
      enable_url: string;
      routes: {
        host_port: string;
        https_port?: string;
        local_port?: string;
        service_name?: string;
        path: string;
        target: string;
        url?: string;
      }[];
    };
    prefs?: {
      WantRunning?: boolean;
      RunSSH: boolean;
      RunWebClient?: boolean;
      ShieldsUp: boolean;
      CorpDNS: boolean;
      RouteAll: boolean;
      ExitNodeAllowLANAccess: boolean;
      NoSNAT?: boolean;
      AutoUpdateApply?: boolean;
      Hostname?: string;
      AdvertiseExitNode?: boolean;
      SubnetRoutes?: string[];
    };
  };
  agent_security: {
    auto_pair: boolean;
    api_key_configured: boolean;
  };
  exposed_ports: {
    container: string;
    state: string;
    host_ip: string;
    host_port: string;
    container_port: string;
    via_vpn: boolean;
  }[];
  checks: DiagnosticCheck[];
}

export interface ActivityEvent {
  id: string;
  type: string;
  timestamp: string;
  data: {
    message?: string;
    ok?: boolean;
    module?: string;
    action?: string;
    [key: string]: unknown;
  };
}

export interface OverviewResponse {
  server_name: string;
  cpu: {
    percent: number;
    cores: number;
    load_avg: number[];
  };
  memory: {
    total_bytes: number;
    used_bytes: number;
    available_bytes: number;
    percent: number;
  };
  health: {
    status: 'healthy' | 'attention';
    containers_running: number;
    containers_total: number;
    max_disk_percent: number;
    checks_ok: number;
    checks_total: number;
  };
  recent_activity: ActivityEvent[];
}

export type MetricsWindow = 'live' | '1h' | '24h';
export type BreakdownCategory = 'cpu' | 'ram' | 'health';

export interface ContainerMetricRow {
  id: string;
  name: string;
  image: string;
  state: string;
  cpu_percent: number;
  memory_mb: number;
  memory_limit_mb: number;
  memory_percent: number;
}

export interface HostProcessRow {
  pid: number;
  name: string;
  cpu_percent: number;
  memory_mb: number;
  memory_percent: number;
}

export interface ServiceConnectionItem {
  conn_id: string;
  target_id: string;
  name: string;
  kind: string;
  host: string;
  port: number;
  use_ssl: boolean;
  url: string;
  secondary_url?: string;
  api_key: string;
  recommended_url: string;
  uses_lan_ip: boolean;
  enabled?: boolean;
  source?: string;
  editable?: boolean;
  removable?: boolean;
  ok: boolean;
  status_code: number | null;
  detail: string;
}

export interface ServiceTargetOption {
  id: string;
  name: string;
  installed: boolean;
  running: boolean;
  host: string;
  port: number;
  internal_url: string;
  has_api_key: boolean;
  connected: boolean;
  recommended: boolean;
}

export interface ServiceConnectionsResponse {
  service_id: string;
  api_key: string | null;
  api_key_source: string | null;
  api_key_status?: string | null;
  api_key_reason?: string | null;
  can_regenerate: boolean;
  query_source?: string | null;
  query_error?: string | null;
  supports_autowire?: boolean;
  connections: ServiceConnectionItem[];
  available_targets: ServiceTargetOption[];
}

export interface MetricsBreakdownResponse {
  window: MetricsWindow;
  sample_count: number;
  system: {
    cpu_percent: number;
    memory_percent: number;
    memory_total_bytes: number;
    memory_used_bytes: number;
    containers_cpu_percent?: number;
    containers_memory_mb?: number;
    containers_memory_percent?: number;
    host_other_cpu_percent?: number;
    host_other_memory_mb?: number;
    host_other_memory_percent?: number;
  };
  containers: ContainerMetricRow[];
  processes?: HostProcessRow[];
  drives: DriveInfo[];
  checks: DiagnosticCheck[];
}

// ============================================================================
// Technitium DNS Server Types
// ============================================================================

export interface TechnitiumApiEnvelope<T = Record<string, unknown>> {
  ok: boolean;
  status: string;
  configured?: boolean;
  online?: boolean;
  error?: string | null;
  http_status?: number | null;
  response: T | null;
  server?: string | null;
  details?: Record<string, unknown>;
}

export interface TechnitiumConfig {
  url: string;
  token_configured: boolean;
  token_preview: string | null;
  default_node: string | null;
}

export interface TechnitiumPreflight {
  ok: boolean;
  port_53_in_use: boolean;
  systemd_resolved_active: boolean;
  resolv_stub_detected: boolean;
  technitium_owns_53: boolean;
  conflict: boolean;
  listeners: Array<{ protocol: string; address: string; process: string }>;
  warning: string | null;
  remediation: string[];
}

export interface TechnitiumContainerStatus {
  docker_available: boolean;
  exists: boolean;
  running: boolean;
  state: string;
  status?: string;
  id?: string;
  name: string;
  image: string;
  ports: string[];
  error?: string;
}

export interface TechnitiumTailscaleInfo {
  hostname: string;
  tailscale_ip: string | null;
  note: string;
}

export interface TechnitiumStatusResponse {
  ok: boolean;
  config: TechnitiumConfig;
  container: TechnitiumContainerStatus;
  preflight: TechnitiumPreflight;
  tailscale: TechnitiumTailscaleInfo;
  api: {
    ok: boolean;
    status: string;
    online: boolean;
    error?: string | null;
    server?: string | null;
  };
}

export interface TechnitiumStatsSummary {
  totalQueries?: number;
  totalNoError?: number;
  totalServerFailure?: number;
  totalNxDomain?: number;
  totalRefused?: number;
  totalAuthoritative?: number;
  totalRecursive?: number;
  totalCached?: number;
  totalBlocked?: number;
  totalDropped?: number;
  totalClients?: number;
  zones?: number;
  cachedEntries?: number;
  allowedZones?: number;
  blockedZones?: number;
  allowListZones?: number;
  blockListZones?: number;
}

export interface TechnitiumZone {
  name: string;
  type: string;
  internal?: boolean;
  dnssecStatus?: string;
  soaSerial?: number;
  disabled?: boolean;
  lastModified?: string;
}

export interface TechnitiumRecord {
  disabled?: boolean;
  name: string;
  type: string;
  ttl: number;
  rData?: Record<string, unknown>;
  dnssecStatus?: string;
  comments?: string;
}

export interface TechnitiumQueryLogEntry {
  rowNumber?: number;
  timestamp: string;
  clientIpAddress: string;
  protocol: string;
  responseType: string;
  responseRtt?: number;
  rcode: string;
  qname: string;
  qtype: string;
  qclass?: string;
  answer?: string;
}

export interface TechnitiumDnsApp {
  name: string;
  version?: string;
  description?: string;
  dnsApps?: Array<{
    classPath: string;
    description?: string;
    isAppRecordRequestHandler?: boolean;
    isRequestController?: boolean;
    isAuthoritativeRequestHandler?: boolean;
    isRequestBlockingHandler?: boolean;
    isQueryLogger?: boolean;
    isPostProcessor?: boolean;
  }>;
}

export interface TechnitiumStoreApp {
  name: string;
  version?: string;
  description?: string;
  url?: string;
  size?: string;
  installed?: boolean;
  installedVersion?: string;
  updateAvailable?: boolean;
}

export interface TechnitiumDhcpScope {
  name: string;
  enabled: boolean;
  startingAddress: string;
  endingAddress: string;
  subnetMask: string;
  networkAddress?: string;
  broadcastAddress?: string;
  interfaceAddress?: string;
}

export interface TechnitiumDhcpLease {
  scope: string;
  type: string;
  hardwareAddress: string;
  clientIdentifier?: string;
  address: string;
  hostName?: string;
  leaseObtained?: string;
  leaseExpires?: string;
}
