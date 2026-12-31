import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Box,
  Check,
  ChevronDown,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  HardDrive,
  KeyRound,
  Link2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Save,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Zap,
} from 'lucide-react';
import type { AgentClient } from '../../lib/api';
import type {
  ActionResult,
  ContainerInfo,
  CustomService,
  ServiceConnectionItem,
  ServiceConnectionsResponse,
  ToolDashboardData,
} from '../../types';
import { AppIcon } from '../ui/AppIcon';
import { BackButton } from '../ui/BackButton';
import { ConfirmModal } from '../ui/ConfirmModal';
import { ToolSettingsSuite } from '../tools/ToolSettingsSuite';
import { ToolSystemSuite } from '../tools/ToolSystemSuite';
import { TechnitiumPanel } from '../tools/TechnitiumPanel';

interface ToolDashboardViewProps {
  client: AgentClient;
  service: CustomService;
  container?: ContainerInfo;
  externalUrl?: string;
  onBack: () => void;
  onEdit: () => void;
  onRefreshParent: () => Promise<void>;
  onActionResult: (res: ActionResult) => void;
}

type DetailTab = 'api' | 'settings' | 'connections' | 'container' | 'logs';

function CollapseCard({
  title,
  defaultOpen,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  return (
    <details open={defaultOpen} className="glass-panel group w-full min-w-0 max-w-full overflow-hidden rounded-2xl">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-sm font-bold text-ng-primary [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 truncate">{title}</span>
        <ChevronDown className="h-4 w-4 shrink-0 text-ng-muted transition group-open:rotate-180" />
      </summary>
      <div className="min-w-0 max-w-full space-y-4 px-4 pb-4">{children}</div>
    </details>
  );
}

export function ToolDashboardView({
  client,
  service,
  container,
  externalUrl,
  onBack,
  onEdit,
  onRefreshParent,
  onActionResult,
}: ToolDashboardViewProps) {
  const isTechnitium =
    service.id.toLowerCase().includes('technitium') ||
    (container?.name.toLowerCase().includes('technitium') ?? false) ||
    (container?.image.toLowerCase().includes('technitium') ?? false);
  const [tab, setTab] = useState<DetailTab>('api');
  const [data, setData] = useState<ToolDashboardData | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmStopContainer, setConfirmStopContainer] = useState(false);
  const [confirmDeleteContainer, setConfirmDeleteContainer] = useState(false);
  const [confirmDeleteConn, setConfirmDeleteConn] = useState<{ conn_id: string; name: string } | null>(null);
  const [settingsForm, setSettingsForm] = useState<Record<string, string | number | boolean>>({});
  const [savingSettings, setSavingSettings] = useState(false);

  // Container settings state
  const [cpuLimitInput, setCpuLimitInput] = useState(container?.cpu_limit ? String(container.cpu_limit) : '');
  const [memCapInput, setMemCapInput] = useState(container?.memory_cap_mb ? String(container.memory_cap_mb) : '');
  const [restartPolicyInput, setRestartPolicyInput] = useState(container?.restart_policy || 'unless-stopped');
  const [envText, setEnvText] = useState((container?.env ?? []).join('\n'));
  const [mountRows, setMountRows] = useState<Array<{ source: string; destination: string; mode: string }>>(() =>
    (container?.mounts ?? []).map((m) => ({
      source: m.source || '',
      destination: m.destination || '',
      mode: m.mode === 'ro' ? 'ro' : 'rw',
    }))
  );
  const [portsText, setPortsText] = useState(() =>
    (container?.ports ?? [])
      .map((p) => {
        const arrow = p.match(/^(\d+)->(\d+)(?:\/(tcp|udp))?/i);
        if (arrow) {
          return `${arrow[1]}:${arrow[2]}${arrow[3] && arrow[3].toLowerCase() === 'udp' ? '/udp' : ''}`;
        }
        return p;
      })
      .join('\n')
  );

  // Logs state
  const [logs, setLogs] = useState('');
  const [logsTail, setLogsTail] = useState(200);
  const [logsLoading, setLogsLoading] = useState(false);

  // Connections & API Key state
  const [connData, setConnData] = useState<ServiceConnectionsResponse | null>(null);
  const [connLoading, setConnLoading] = useState(false);
  const [connError, setConnError] = useState<string | null>(null);
  const [showApiKey, setShowApiKey] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedLink, setCopiedLink] = useState<string | null>(null);
  const [selectedTargets, setSelectedTargets] = useState<string[]>([]);
  const [editingConn, setEditingConn] = useState<ServiceConnectionItem | null>(null);
  const [editHost, setEditHost] = useState('');
  const [editPort, setEditPort] = useState('');
  const [editSsl, setEditSsl] = useState(false);
  const [editConnKey, setEditConnKey] = useState('');

  useEffect(() => {
    setCpuLimitInput(container?.cpu_limit ? String(container.cpu_limit) : '');
    setMemCapInput(container?.memory_cap_mb ? String(container.memory_cap_mb) : '');
    setRestartPolicyInput(container?.restart_policy || 'unless-stopped');
    setEnvText((container?.env ?? []).join('\n'));
    setMountRows(
      (container?.mounts ?? []).map((m) => ({
        source: m.source || '',
        destination: m.destination || '',
        mode: m.mode === 'ro' ? 'ro' : 'rw',
      }))
    );
    setPortsText(
      (container?.ports ?? [])
        .map((p) => {
          const arrow = p.match(/^(\d+)->(\d+)(?:\/(tcp|udp))?/i);
          if (arrow) {
            return `${arrow[1]}:${arrow[2]}${arrow[3] && arrow[3].toLowerCase() === 'udp' ? '/udp' : ''}`;
          }
          return p;
        })
        .join('\n')
    );
  }, [container]);

  const loadApiDashboard = async () => {
    if (isTechnitium) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setApiError(null);
    try {
      const res = await client.toolDashboard(service.id);
      setData(res);
      const nextForm: Record<string, string | number | boolean> = {};
      for (const field of res.settings ?? []) {
        nextForm[field.key] = field.value;
      }
      setSettingsForm(nextForm);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : `Failed to load ${service.name} dashboard.`);
    } finally {
      setLoading(false);
    }
  };

  const loadLogs = async (tail = logsTail) => {
    if (!container) return;
    setLogsLoading(true);
    try {
      setLogs(await client.containerLogs(container.id, tail));
    } catch (err) {
      setLogs(`(Unable to load logs: ${err instanceof Error ? err.message : 'unknown error'})`);
    } finally {
      setLogsLoading(false);
    }
  };

  const loadConnections = async () => {
    setConnLoading(true);
    setConnError(null);
    try {
      const res = await client.serviceConnections(service.id);
      setConnData(res);
      setSelectedTargets(
        res.available_targets
          .filter((t) => !t.connected && t.recommended && t.installed)
          .map((t) => t.id)
      );
    } catch (err) {
      setConnData(null);
      setConnError(err instanceof Error ? err.message : `Failed to load ${service.name} connections.`);
    } finally {
      setConnLoading(false);
    }
  };

  useEffect(() => {
    loadApiDashboard();
  }, [client, service.id, service.api_key]);

  useEffect(() => {
    if (tab === 'logs' && container) {
      loadLogs(logsTail);
    }
    if (tab === 'connections') {
      loadConnections();
    }
  }, [tab, container?.id, logsTail]);

  const runAction = async (actionId: string, itemId?: string) => {
    setBusyAction(`${actionId}:${itemId ?? ''}`);
    try {
      const res = await client.dispatchAction('custom', actionId, {
        service_id: service.id,
        ...(itemId ? { item_id: itemId } : {}),
      });
      onActionResult(res);
      await loadApiDashboard();
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'custom',
        action: actionId,
        message: err instanceof Error ? err.message : `Action '${actionId}' failed.`,
        data: {},
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleContainerAction = async (action: 'start' | 'stop' | 'restart') => {
    if (!container) return;
    setBusyAction(`docker:${action}`);
    try {
      const res = await client.dispatchAction('docker', action, { container_id: container.id });
      onActionResult(res);
      await onRefreshParent();
      await loadApiDashboard();
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'docker',
        action,
        message: err instanceof Error ? err.message : `Failed to ${action} container.`,
        data: {},
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteContainer = async () => {
    if (!container) return;
    setBusyAction('docker:remove_container');
    try {
      const res = await client.dispatchAction('docker', 'remove_container', {
        container_id: container.id,
        service_id: service.id,
        remove_service: true,
      });
      onActionResult(res);
      if (res.ok) {
        setConfirmDeleteContainer(false);
        await onRefreshParent();
        onBack();
      }
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'docker',
        action: 'remove_container',
        message: err instanceof Error ? err.message : 'Failed to delete container.',
        data: {},
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      const res = await client.dispatchAction('custom', 'update_settings', {
        service_id: service.id,
        settings: settingsForm,
      });
      onActionResult(res);
      if (res.ok) await loadApiDashboard();
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'custom',
        action: 'update_settings',
        message: err instanceof Error ? err.message : 'Failed to save API settings.',
        data: {},
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveLimits = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!container) return;
    setSavingSettings(true);
    try {
      const cpuVal = cpuLimitInput.trim() ? Number(cpuLimitInput) : null;
      const memVal = memCapInput.trim() ? Number(memCapInput) : null;
      const res = await client.dispatchAction('docker', 'update_limits', {
        container_id: container.id,
        cpu_limit: cpuVal && cpuVal > 0 ? cpuVal : null,
        memory_cap_mb: memVal && memVal > 0 ? memVal : null,
        restart_policy: restartPolicyInput,
      });
      onActionResult(res);
      if (res.ok) await onRefreshParent();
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
    if (!container) return;
    setSavingSettings(true);
    try {
      const envList = envText
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.includes('='));
      const res = await client.dispatchAction('docker', 'update_env', {
        container_id: container.id,
        env: envList,
      });
      onActionResult(res);
      if (res.ok) await onRefreshParent();
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'docker',
        action: 'update_env',
        message: err instanceof Error ? err.message : 'Failed to update environment variables.',
        data: {},
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveMounts = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!container) return;
    setSavingSettings(true);
    try {
      const volumes = mountRows
        .map((r) => ({
          source: r.source.trim(),
          destination: r.destination.trim(),
          mode: r.mode === 'ro' ? 'ro' : 'rw',
        }))
        .filter((r) => r.source && r.destination)
        .map((r) => `${r.source}:${r.destination}${r.mode === 'ro' ? ':ro' : ''}`);
      const res = await client.dispatchAction('docker', 'update_config', {
        container_id: container.id,
        volumes,
      });
      onActionResult(res);
      if (res.ok) await onRefreshParent();
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'docker',
        action: 'update_config',
        message: err instanceof Error ? err.message : 'Failed to update volume mounts.',
        data: {},
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleToggleVpnRouting = async (enableVpn: boolean) => {
    if (!container) return;
    setSavingSettings(true);
    try {
      const res = await client.dispatchAction('docker', 'update_config', {
        container_id: container.id,
        route_via_vpn: enableVpn,
      });
      onActionResult(res);
      if (res.ok) await onRefreshParent();
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'docker',
        action: 'update_config',
        message: err instanceof Error ? err.message : 'Failed to update VPN routing.',
        data: {},
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSavePorts = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!container) return;
    setSavingSettings(true);
    try {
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
        container_id: container.id,
        ports,
      });
      onActionResult(res);
      if (res.ok) await onRefreshParent();
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'docker',
        action: 'update_config',
        message: err instanceof Error ? err.message : 'Failed to update container ports.',
        data: {},
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const filteredItems = (data?.items ?? []).filter((item) => {
    const q = filter.trim().toLowerCase();
    if (!q) return true;
    return (
      item.title.toLowerCase().includes(q) ||
      item.subtitle.toLowerCase().includes(q) ||
      item.status.toLowerCase().includes(q)
    );
  });

  const running = container?.state === 'running';
  const browserUrl = externalUrl || service.url || '';
  const internalPort = container?.ports?.[0]?.match(/\d+/)?.[0];
  const internalLink =
    service.internal_url || (container ? `http://${container.name}${internalPort ? `:${internalPort}` : ''}` : '');
  const copyLink = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedLink(key);
      setTimeout(() => setCopiedLink(null), 2000);
    } catch {
      // clipboard unavailable
    }
  };

  return (
    <div className="w-full min-w-0 max-w-full space-y-5 overflow-x-hidden">
      {/* Container Header: 3 stacked rows */}
      <div className="glass-panel w-full min-w-0 max-w-full space-y-3 overflow-hidden rounded-2xl p-3 sm:p-4">
        {/* Row 1: back + logo + name + image tag */}
        <div className="flex min-w-0 max-w-full items-center gap-2.5">
          <BackButton onClick={onBack} title="Back to Apps & Containers" />
          <div className="glass-well flex h-11 w-11 shrink-0 items-center justify-center rounded-xl">
            <AppIcon name={service.id || service.name} size="lg" isContainer={Boolean(container)} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <h2 className="min-w-0 truncate text-base font-bold tracking-tight text-ng-primary sm:text-lg">{service.name}</h2>
              {data && (
                <span className="hidden shrink-0 rounded-md bg-[#8B5CF6]/15 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-[#8B5CF6] dark:text-violet-300 min-[400px]:inline">
                  {data.adapter}
                </span>
              )}
            </div>
            <p className="block max-w-full truncate font-mono text-[11px] text-ng-muted" title={container?.image || service.description || service.url}>
              {container?.image || service.description || service.url}
            </p>
          </div>
        </div>

        {/* Row 2: status + connection + Open Web UI */}
        {(container || externalUrl || service.url) && (
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 border-t border-ng-subtle pt-3">
            {container && (
              <>
                <span
                  className={`inline-flex min-w-0 shrink items-center gap-1.5 truncate rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                    running
                      ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                      : 'border-ng-subtle glass-well text-ng-muted'
                  }`}
                >
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${running ? 'bg-emerald-400 shadow-[0_0_6px_#10B981]' : 'bg-slate-400'}`} />
                  <span className="truncate">{container.state}</span>
                </span>
                {container.vpn_routed ? (
                  <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2.5 py-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-300">
                    <ShieldCheck className="h-3 w-3" /> ProtonVPN
                  </span>
                ) : (
                  <span className="glass-well shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-medium text-ng-muted">
                    LAN Direct
                  </span>
                )}
              </>
            )}
            {(externalUrl || service.url) && (
              <a
                href={externalUrl || service.url}
                target="_blank"
                rel="noreferrer"
                className="btn-neon ml-auto inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 py-1.5 text-xs font-semibold"
              >
                Open Web UI <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
        )}

        {/* Row 3: actions */}
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 border-t border-ng-subtle pt-3">
          {container && (
            !running ? (
              <button
                disabled={busyAction !== null}
                onClick={() => handleContainerAction('start')}
                className="btn-neon-emerald inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" /> Start
              </button>
            ) : (
              <>
                <button
                  disabled={busyAction !== null}
                  onClick={() => handleContainerAction('restart')}
                  className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                >
                  <RotateCw className="h-3.5 w-3.5" /> Restart
                </button>
                <button
                  disabled={busyAction !== null}
                  onClick={() => setConfirmStopContainer(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#FF2A85]/35 bg-[#FF2A85]/12 px-3 py-1.5 text-xs font-semibold text-[#FF2A85] transition hover:bg-[#FF2A85]/20 disabled:opacity-50"
                >
                  <Square className="h-3.5 w-3.5" /> Stop
                </button>
              </>
            )
          )}
          {container && container.name !== 'power-of-simple-agent' && (
            <button
              disabled={busyAction !== null}
              onClick={() => setConfirmDeleteContainer(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/35 bg-rose-500/12 px-3 py-1.5 text-xs font-semibold text-rose-500 transition hover:bg-rose-500/20 disabled:opacity-50"
              title="Delete Container"
            >
              <Trash2 className="h-3.5 w-3.5" /> Delete
            </button>
          )}
          <button
            onClick={onEdit}
            className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
          >
            <KeyRound className="h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF]" />
            Service Config
          </button>
        </div>
      </div>

      {/* Sub-page Navigation Tabs */}
      <div className="glass-panel flex min-w-0 max-w-full flex-wrap gap-1.5 rounded-2xl p-1.5">
        {[
          { id: 'api' as DetailTab, label: isTechnitium ? 'Technitium DNS' : 'Overview', icon: Sparkles, show: true },
          { id: 'settings' as DetailTab, label: 'App Settings', icon: Settings, show: !isTechnitium },
          { id: 'connections' as DetailTab, label: 'Connections & API', icon: Link2, show: !isTechnitium },
          { id: 'container' as DetailTab, label: 'Container', icon: HardDrive, show: true },
          { id: 'logs' as DetailTab, label: 'Live Logs', icon: Terminal, show: Boolean(container) },
        ]
          .filter((t) => t.show)
          .map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={`inline-flex min-w-0 items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition ${
                  active ? 'btn-neon' : 'text-ng-secondary hover:bg-[#8B5CF6]/10 hover:text-ng-primary'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {t.label}
              </button>
            );
          })}
      </div>

      {/* TAB: Full App Settings Suite */}
      {tab === 'settings' && (
        <ToolSettingsSuite
          client={client}
          serviceId={service.id}
          serviceName={service.name}
          onActionResult={onActionResult}
        />
      )}

      {/* TAB 1B: Connections & API Key */}
      {tab === 'connections' && (
        connLoading && !connData ? (
          <div className="glass-panel rounded-2xl p-8 text-center text-sm text-ng-secondary">
            Inspecting API key and container connections...
          </div>
        ) : connData ? (
          <div className="space-y-5">
            {/* Access Links (browser + internal) and Ports */}
            {(browserUrl || internalLink || (container && container.ports.length > 0)) && (
              <div className="glass-panel min-w-0 max-w-full space-y-3 overflow-hidden rounded-2xl p-5">
                <div className="flex items-center gap-2">
                  <Link2 className="h-4 w-4 shrink-0 text-[#8B5CF6] dark:text-[#00F0FF]" />
                  <h3 className="text-sm font-bold text-ng-primary">Access Links</h3>
                </div>
                {[
                  { key: 'external', label: 'External (Browser)', value: browserUrl, open: true },
                  { key: 'internal', label: 'Internal (Docker)', value: internalLink, open: false },
                ]
                  .filter((l) => l.value)
                  .map((l) => (
                    <div key={l.key} className="glass-well min-w-0 max-w-full rounded-xl p-3">
                      <p className="mb-1 text-[11px] font-medium text-ng-muted">{l.label}</p>
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="min-w-0 flex-1 basis-40 break-all font-mono text-xs text-ng-primary">{l.value}</span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => copyLink(l.key, l.value)}
                            className="btn-glass inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold"
                          >
                            {copiedLink === l.key ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                            {copiedLink === l.key ? 'Copied' : 'Copy'}
                          </button>
                          {l.open && (
                            <a
                              href={l.value}
                              target="_blank"
                              rel="noreferrer"
                              className="btn-neon inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold"
                            >
                              Open <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                {container && (
                  <div className="glass-well min-w-0 max-w-full rounded-xl p-3">
                    <p className="mb-1.5 text-[11px] font-medium text-ng-muted">
                      Ports &amp; Network · mode:{' '}
                      <span className="break-all font-mono font-semibold text-ng-primary">{container.network_mode || 'default'}</span>
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {container.ports.length === 0 ? (
                        <span className="text-xs text-ng-muted">No directly exposed ports.</span>
                      ) : (
                        container.ports.map((pt) => (
                          <span key={pt} className="glass-well max-w-full break-all rounded-lg px-2.5 py-1 font-mono text-[11px] text-ng-primary">
                            {pt}
                          </span>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Plain-English Explanation */}
            <details className="glass-panel rounded-2xl border-[#8B5CF6]/25 p-4">
              <summary className="cursor-pointer text-xs font-bold text-ng-primary">How App Connections &amp; Auto-Wiring Work</summary>
              <div className="mt-3 flex items-start gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#8B5CF6]/15 text-[#8B5CF6] dark:text-[#00F0FF]">
                  <Link2 className="h-4 w-4" />
                </div>
                <div className="space-y-1 text-xs leading-relaxed text-ng-secondary">
                  <p>
                    Apps running in Docker communicate using internal container names (like{' '}
                    <code className="rounded bg-black/20 px-1 py-0.5 font-mono text-[11px] text-ng-primary">
                      http://radarr:7878
                    </code>{' '}
                    or{' '}
                    <code className="rounded bg-black/20 px-1 py-0.5 font-mono text-[11px] text-ng-primary">
                      http://gluetun:8080
                    </code>
                    ) and API keys instead of <code className="font-mono text-[11px]">localhost</code> or your LAN IP.
                  </p>
                  <p>
                    <span className="font-semibold text-ng-primary">When it&apos;s needed:</span> Any services you
                    already connected inside {service.name}&apos;s own web UI are detected automatically below. You only
                    need <span className="font-semibold text-ng-primary">Edit</span> or{' '}
                    <span className="font-semibold text-ng-primary">Auto-Wire</span> if a connection is missing, points
                    to a LAN/<code className="font-mono text-[11px]">localhost</code> address that fails inside Docker,
                    or needs an updated API key.
                  </p>
                </div>
              </div>
            </details>

            {/* Container API Key Card */}
            <div className="glass-panel rounded-2xl p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#8B5CF6]/15 text-[#8B5CF6] dark:text-[#00F0FF]">
                    <KeyRound className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h3 className="text-sm font-bold text-ng-primary">{service.name} API Key</h3>
                    <p className="break-all font-mono text-[11px] text-ng-muted">
                      {connData.api_key_source ||
                        (connData.api_key
                          ? 'Auto-discovered from container config'
                          : 'Automatic scan could not retrieve an API key')}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {connData.can_regenerate && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={async () => {
                        setBusyAction('regen-key');
                        try {
                          const res = await client.regenerateServiceApiKey(service.id);
                          onActionResult({
                            ok: res.ok,
                            module: 'connections',
                            action: 'regenerate_api_key',
                            message: res.message,
                            data: {},
                          });
                          await loadConnections();
                        } catch (err) {
                          onActionResult({
                            ok: false,
                            module: 'connections',
                            action: 'regenerate_api_key',
                            message: err instanceof Error ? err.message : 'Failed to regenerate API key.',
                            data: {},
                          });
                        } finally {
                          setBusyAction(null);
                        }
                      }}
                      className="btn-neon-magenta inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                    >
                      <RotateCw className="h-3.5 w-3.5" />
                      Regenerate Key
                    </button>
                  )}
                </div>
              </div>

              <div className="glass-well mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl px-3.5 py-2.5">
                {connData.api_key ? (
                  <span className="min-w-0 flex-1 truncate font-mono text-xs text-ng-primary">
                    {showApiKey
                      ? connData.api_key
                      : '•'.repeat(Math.min(28, connData.api_key.length))}
                  </span>
                ) : (
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-xs">
                    <span className="shrink-0 rounded-md border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-amber-700 dark:text-amber-300">
                      {connData.api_key_status ? connData.api_key_status.replace(/_/g, ' ') : 'Not Scanned'}
                    </span>
                    <span className="text-ng-secondary">
                      {connData.api_key_reason || 'No API key found for this container'}
                    </span>
                  </div>
                )}
                {connData.api_key && (
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setShowApiKey((v) => !v)}
                      className="btn-glass rounded-lg p-1.5 text-ng-secondary hover:text-ng-primary"
                      title={showApiKey ? 'Hide API key' : 'Show API key'}
                    >
                      {showApiKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await navigator.clipboard.writeText(connData.api_key || '');
                        setCopiedKey(true);
                        setTimeout(() => setCopiedKey(false), 2000);
                      }}
                      className="btn-glass inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold"
                    >
                      {copiedKey ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                      {copiedKey ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Active Connections + Live Health Check (Connection Settings Manager) */}
            <div className="glass-panel rounded-2xl p-5">
              <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-ng-primary">
                    Connected Services ({connData.connections.length})
                  </h3>
                  <p className="text-xs text-ng-secondary">
                    {connData.query_source
                      ? `Queried from ${connData.query_source} · live reachability tested inside Docker`
                      : 'Live reachability tested from inside your Docker network'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={loadConnections}
                  disabled={connLoading}
                  className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${connLoading ? 'animate-spin' : ''}`} />
                  Test &amp; Refresh
                </button>
              </div>

              {connData.query_error && (
                <div className="mb-3 flex items-start gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{connData.query_error}</span>
                </div>
              )}

              {connData.connections.length === 0 ? (
                <div className="glass-well rounded-xl p-6 text-center text-xs text-ng-muted">
                  {connData.query_error
                    ? `Unable to inspect ${service.name}'s configured connections right now.`
                    : connData.available_targets.length > 0
                      ? `No outgoing connections found in ${service.name}. Connect apps in ${service.name}'s web UI or use Auto-Wire below.`
                      : `No outgoing connections configured or required for ${service.name}.`}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {connData.connections.map((conn) => (
                    <div
                      key={conn.conn_id}
                      className={`glass-well rounded-xl p-3.5 text-xs ${
                        conn.ok
                          ? 'border-emerald-500/30'
                          : 'border-[#FF2A85]/40'
                      }`}
                    >
                      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            {conn.ok ? (
                              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500 dark:text-emerald-400" />
                            ) : (
                              <AlertTriangle className="h-4 w-4 shrink-0 text-[#FF2A85]" />
                            )}
                            <span className="font-bold text-ng-primary">{conn.name}</span>
                            <span className="rounded-md bg-[#8B5CF6]/15 px-2 py-0.5 text-[10px] font-semibold uppercase text-[#8B5CF6] dark:text-violet-300">
                              {conn.kind}
                            </span>
                            {conn.source && (
                              <span className="rounded-md bg-white/10 px-2 py-0.5 text-[10px] font-medium text-ng-secondary">
                                {conn.source}
                              </span>
                            )}
                            {conn.enabled === false && (
                              <span className="rounded-md bg-slate-500/20 px-2 py-0.5 text-[10px] font-semibold text-ng-muted">
                                Disabled
                              </span>
                            )}
                            {conn.uses_lan_ip && (
                              <span className="rounded-md bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-600 dark:text-amber-300">
                                Uses LAN/Localhost IP (Switch to Docker hostname)
                              </span>
                            )}
                          </div>
                          <p className="mt-1 truncate font-mono text-[11px] text-ng-secondary">
                            {conn.url}
                          </p>
                          <p
                            className={`mt-0.5 text-[11px] ${
                              conn.ok
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-[#FF2A85]'
                            }`}
                          >
                            {conn.detail}
                          </p>
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                          {conn.editable !== false && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingConn(conn);
                                setEditHost(conn.host);
                                setEditPort(String(conn.port));
                                setEditSsl(conn.use_ssl);
                                setEditConnKey(conn.api_key || '');
                              }}
                              className="btn-glass inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold"
                            >
                              <Pencil className="h-3 w-3" /> Edit
                            </button>
                          )}
                          {conn.removable && (
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() => setConfirmDeleteConn({ conn_id: conn.conn_id, name: conn.name })}
                              className="btn-glass inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-[#FF2A85] hover:bg-[#FF2A85]/10 disabled:opacity-50"
                            >
                              <Trash2 className="h-3 w-3" /> Remove
                            </button>
                          )}
                        </div>
                      </div>

                      {editingConn?.conn_id === conn.conn_id && (
                        <form
                          onSubmit={async (e) => {
                            e.preventDefault();
                            setBusyAction(`edit:${conn.conn_id}`);
                            try {
                              const res = await client.updateServiceConnection(service.id, {
                                conn_id: conn.conn_id,
                                host: editHost.trim(),
                                port: Number(editPort) || conn.port,
                                use_ssl: editSsl,
                                api_key: editConnKey.trim(),
                              });
                              onActionResult({
                                ok: res.ok,
                                module: 'connections',
                                action: 'update_connection',
                                message: res.message,
                                data: {},
                              });
                              if (res.ok) {
                                setEditingConn(null);
                                await loadConnections();
                              }
                            } catch (err) {
                              onActionResult({
                                ok: false,
                                module: 'connections',
                                action: 'update_connection',
                                message: err instanceof Error ? err.message : 'Failed to update service connection.',
                                data: {},
                              });
                            } finally {
                              setBusyAction(null);
                            }
                          }}
                          className="mt-3 space-y-2.5 border-t border-ng-subtle pt-3"
                        >
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                            <input
                              required
                              value={editHost}
                              onChange={(e) => setEditHost(e.target.value)}
                              placeholder="Hostname (e.g. radarr)"
                              className="glass-input rounded-lg px-2.5 py-1.5 font-mono text-xs sm:col-span-2"
                            />
                            <input
                              required
                              type="number"
                              value={editPort}
                              onChange={(e) => setEditPort(e.target.value)}
                              placeholder="Port"
                              className="glass-input rounded-lg px-2.5 py-1.5 font-mono text-xs"
                            />
                          </div>
                          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                            <input
                              value={editConnKey}
                              onChange={(e) => setEditConnKey(e.target.value)}
                              placeholder="API Key (leave blank to keep existing)"
                              className="glass-input flex-1 rounded-lg px-2.5 py-1.5 font-mono text-xs"
                            />
                            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-semibold text-ng-secondary">
                              <input
                                type="checkbox"
                                checked={editSsl}
                                onChange={(e) => setEditSsl(e.target.checked)}
                                className="rounded border-ng-subtle"
                              />
                              Use HTTPS (SSL)
                            </label>
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                try {
                                  const u = new URL(conn.recommended_url);
                                  setEditHost(u.hostname);
                                  setEditPort(u.port || String(conn.port));
                                  setEditSsl(u.protocol === 'https:');
                                } catch {
                                  // ignore
                                }
                              }}
                              className="text-[11px] font-semibold text-[#8B5CF6] hover:underline dark:text-[#00F0FF]"
                            >
                              Fill Docker URL ({conn.recommended_url})
                            </button>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setEditingConn(null)}
                                className="btn-glass rounded-lg px-2.5 py-1 text-[11px] font-semibold"
                              >
                                Cancel
                              </button>
                              <button
                                type="submit"
                                disabled={busyAction !== null}
                                className="btn-neon rounded-lg px-3 py-1 text-[11px] font-semibold disabled:opacity-50"
                              >
                                Save Settings
                              </button>
                            </div>
                          </div>
                        </form>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Auto-Wire Container Checklist (only show unconnected compatible targets) */}
            {connData.available_targets.some((t) => !t.connected) && (
              <div className="glass-panel rounded-2xl p-5">
                <div className="mb-3.5 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h3 className="text-sm font-bold text-ng-primary">
                      Auto-Wire Compatible Containers
                    </h3>
                    <p className="text-xs text-ng-secondary">
                      Only unconnected compatible containers are shown here. Auto-wiring adds missing connections and sets internal Docker addresses &amp; API keys automatically.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busyAction !== null || selectedTargets.length === 0}
                    onClick={async () => {
                      setBusyAction('autowire');
                      try {
                        const res = await client.autowireServiceConnections(
                          service.id,
                          selectedTargets
                        );
                        onActionResult({
                          ok: res.ok,
                          module: 'connections',
                          action: 'autowire',
                          message: res.message,
                          data: {},
                        });
                        await loadConnections();
                      } catch (err) {
                        onActionResult({
                          ok: false,
                          module: 'connections',
                          action: 'autowire',
                          message: err instanceof Error ? err.message : 'Auto-wiring failed.',
                          data: {},
                        });
                      } finally {
                        setBusyAction(null);
                      }
                    }}
                    className="btn-neon inline-flex shrink-0 items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
                  >
                    <Zap className="h-3.5 w-3.5" />
                    {busyAction === 'autowire' ? 'Wiring...' : 'Auto-Wire Selected'}
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {connData.available_targets
                    .filter((t) => !t.connected)
                    .map((t) => {
                    const checked = selectedTargets.includes(t.id);
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() =>
                          setSelectedTargets((prev) =>
                            checked ? prev.filter((x) => x !== t.id) : [...prev, t.id]
                          )
                        }
                        className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-3 text-left transition ${
                          checked
                            ? 'border-[#8B5CF6]/55 bg-[#8B5CF6]/12'
                            : 'glass-well'
                        }`}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <AppIcon name={t.id} size="sm" />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-xs font-bold text-ng-primary">{t.name}</span>
                              {t.running && (
                                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
                              )}
                              {t.recommended && (
                                <span className="rounded bg-[#8B5CF6]/15 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-[#8B5CF6] dark:text-[#00F0FF]">
                                  Recommended
                                </span>
                              )}
                              {t.connected && (
                                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-emerald-600 dark:text-emerald-400">
                                  Connected
                                </span>
                              )}
                              {!t.installed && (
                                <span className="rounded bg-slate-500/15 px-1.5 py-0.5 text-[9px] font-medium text-ng-muted">
                                  Not Installed
                                </span>
                              )}
                            </div>
                            <p className="truncate font-mono text-[10px] text-ng-muted">
                              {t.internal_url} {t.has_api_key ? '· Key Ready' : ''}
                            </p>
                          </div>
                        </div>
                        <span className="neon-switch" data-checked={checked}>
                          <span className="neon-switch-thumb" />
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        ) : connError ? (
          <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl border-[#FF2A85]/40 p-5 text-xs text-[#FF2A85]">
            <span>{connError}</span>
            <button onClick={loadConnections} className="btn-glass rounded-xl px-3 py-1.5 text-xs font-semibold">
              Retry
            </button>
          </div>
        ) : null
      )}

      {/* TAB 1: API & Controls */}
      {tab === 'api' && isTechnitium ? (
        <TechnitiumPanel
          client={client}
          onActionResult={onActionResult}
          onRefreshParent={onRefreshParent}
        />
      ) : tab === 'api' && (
        !data && loading ? (
          <div className="glass-panel rounded-2xl p-8 text-center text-sm text-ng-secondary">
            Loading {service.name}...
          </div>
        ) : apiError && !data ? (
          <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl border-[#FF2A85]/40 p-5 text-xs text-[#FF2A85]">
            <span>{apiError}</span>
            <button onClick={loadApiDashboard} className="btn-glass rounded-xl px-3 py-1.5 text-xs font-semibold">
              Retry
            </button>
          </div>
        ) : data ? (
          <div className="space-y-5">
            {!data.needs_api_key && data.message && (
              <div className="glass-panel rounded-2xl border-amber-500/35 p-4 text-xs text-amber-700 dark:text-amber-200">
                {data.message}
              </div>
            )}
            {data.needs_api_key && (
              <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl border-amber-500/35 p-4 text-xs text-amber-700 dark:text-amber-200">
                <div className="flex items-center gap-2.5">
                  <KeyRound className="h-4 w-4 shrink-0 text-amber-500 dark:text-amber-400" />
                  <span>{data.message}</span>
                </div>
                <button
                  onClick={onEdit}
                  className="rounded-xl bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
                >
                  Add API Key
                </button>
              </div>
            )}

            {/* Container Live CPU/RAM + API Stats */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {container && running && (
                <>
                  <div className="glass-panel overflow-hidden rounded-2xl p-4">
                    <span className="block truncate text-[11px] font-medium uppercase tracking-wider text-ng-muted">Container CPU</span>
                    <span className="mt-1.5 block truncate font-mono text-xl font-bold text-ng-primary">
                      {container.cpu_percent !== null ? `${container.cpu_percent}%` : '—'}
                    </span>
                  </div>
                  <div className="glass-panel overflow-hidden rounded-2xl p-4">
                    <span className="block truncate text-[11px] font-medium uppercase tracking-wider text-ng-muted">Container RAM</span>
                    <span className="mt-1.5 block truncate font-mono text-xl font-bold text-ng-primary">
                      {container.memory_mb !== null ? `${container.memory_mb} MB` : '—'}
                    </span>
                  </div>
                </>
              )}
              {data.stats.map((st) => (
                <div
                  key={st.label}
                  className="glass-panel overflow-hidden rounded-2xl p-4"
                >
                  <span className="block truncate text-[11px] font-medium uppercase tracking-wider text-ng-muted">{st.label}</span>
                  <span className="mt-1.5 block truncate text-xl font-bold text-ng-primary">{st.value}</span>
                </div>
              ))}
            </div>

            {data.actions.length > 0 && (
              <div className="glass-panel flex flex-wrap items-center justify-between gap-2 rounded-2xl p-3">
                <div className="flex flex-wrap gap-2">
                  {data.actions.map((act) => (
                    <button
                      key={act.id}
                      disabled={busyAction !== null}
                      onClick={() => runAction(act.id)}
                      className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
                    >
                      <Zap className="h-3.5 w-3.5" />
                      {act.label}
                    </button>
                  ))}
                </div>
                <button
                  onClick={loadApiDashboard}
                  disabled={loading}
                  className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold"
                >
                  <RefreshCw className={`h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF] ${loading ? 'animate-spin' : ''}`} /> Refresh
                </button>
              </div>
            )}

            {/* Live Sports Control Plane: M3U URLs, Jellyfin Wiring & /healthz Diagnostics */}
            {data.adapter === 'live-sports' && data.live_sports && (() => {
              const ls = data.live_sports;
              const fallbackBase = browserUrl ? browserUrl.replace(/\/+$/, '') : '';
              const resolvedPlaylistUrl = ls.playlist_url || (fallbackBase ? `${fallbackBase}/playlist.m3u` : '');
              const resolvedStremioUrl = ls.stremio_manifest_url || (fallbackBase ? `${fallbackBase}/manifest.json` : '');
              const hz = ls.healthz;
              const dl = hz?.daddylive;
              const sourceEntries = Object.entries(hz?.sources ?? {});

              return (
                <div className="space-y-4">
                  {/* Playlist & Jellyfin M3U Wiring */}
                  <div className="glass-panel space-y-3 rounded-2xl p-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Link2 className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
                        <h3 className="text-sm font-bold text-ng-primary">M3U Playlist &amp; Player Endpoints</h3>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="glass-well rounded-full px-2.5 py-0.5 font-mono text-ng-secondary">
                          {ls.vpn_routed ? `VPN: ${ls.gluetun_name || 'Gluetun'}` : 'Direct'}
                        </span>
                        <span className="glass-well rounded-full px-2.5 py-0.5 font-mono text-ng-secondary">
                          Port {ls.host_port}→{ls.container_port}
                        </span>
                        <span className="glass-well rounded-full px-2.5 py-0.5 font-mono text-ng-secondary">
                          Scan {ls.check_interval}s
                        </span>
                      </div>
                    </div>

                    {[
                      { key: 'ls-m3u', label: 'Jellyfin / IPTV M3U Playlist URL', value: resolvedPlaylistUrl },
                      { key: 'ls-stremio', label: 'Stremio Addon Manifest URL', value: resolvedStremioUrl },
                    ]
                      .filter((row) => row.value)
                      .map((row) => (
                        <div key={row.key} className="glass-well flex flex-wrap items-center justify-between gap-2 rounded-xl p-3">
                          <div className="min-w-0 flex-1">
                            <p className="text-[11px] font-medium text-ng-muted">{row.label}</p>
                            <p className="break-all font-mono text-xs text-ng-primary">{row.value}</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => copyLink(row.key, row.value)}
                            className="btn-glass inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold"
                          >
                            {copiedLink === row.key ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                            {copiedLink === row.key ? 'Copied' : 'Copy'}
                          </button>
                        </div>
                      ))}
                  </div>

                  {/* /healthz Diagnostics */}
                  {hz && (
                    <div className="glass-panel space-y-3 rounded-2xl p-5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <ShieldCheck className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
                          <h3 className="text-sm font-bold text-ng-primary">Live /healthz Diagnostics</h3>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span
                            className={`rounded-full px-2.5 py-0.5 font-semibold ${
                              ls.daddylive_disabled_gracefully
                                ? 'bg-slate-500/15 text-ng-secondary'
                                : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                            }`}
                          >
                            DaddyLive: {ls.daddylive_disabled_gracefully ? 'Disabled (no DL_TURNSTILE_URL)' : (ls.daddylive_label || dl?.mode || 'Active')}
                          </span>
                          {typeof hz.last_scan_duration === 'number' && (
                            <span className="glass-well rounded-full px-2.5 py-0.5 font-mono text-ng-secondary">
                              Last scan: {hz.last_scan_duration}s
                            </span>
                          )}
                        </div>
                      </div>

                      {!ls.daddylive_disabled_gracefully && dl && (
                        <div className="glass-well flex flex-wrap gap-x-4 gap-y-1 rounded-xl px-3.5 py-2.5 font-mono text-[11px] text-ng-secondary">
                          <span>Tickets: <strong className="text-ng-primary">{dl.tickets ?? 0}</strong></span>
                          <span>Starts/10m: <strong className="text-ng-primary">{dl.starts_in_window ?? 0}</strong></span>
                          <span>Offline: <strong className="text-ng-primary">{dl.offline ?? 0}</strong></span>
                          <span>Refusals: <strong className="text-ng-primary">{dl.redeem_refusals ?? 0}</strong></span>
                          {(dl.cooldown_for ?? 0) > 0 && (
                            <span className="text-amber-500">Cooldown: {dl.cooldown_for}s</span>
                          )}
                          {(dl.edge_rest_in ?? 0) > 0 && (
                            <span className="text-amber-500">Edge rest: {dl.edge_rest_in}s</span>
                          )}
                        </div>
                      )}

                      {sourceEntries.length > 0 && (
                        <div className="glass-well divide-y divide-ng overflow-hidden rounded-xl">
                          {sourceEntries.map(([srcName, src]) => {
                            const isGracefulDl = srcName === 'daddylive' && ls.daddylive_disabled_gracefully;
                            const badgeText = isGracefulDl
                              ? 'Disabled'
                              : src.broken
                                ? 'Degraded'
                                : src.dead_reason
                                  ? 'Unavailable'
                                  : src.status || 'Healthy';
                            const badgeCls = isGracefulDl
                              ? 'bg-slate-500/15 text-ng-muted'
                              : src.broken || src.dead_reason
                                ? 'bg-amber-500/15 text-amber-600 dark:text-amber-300'
                                : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300';
                            return (
                              <div key={srcName} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
                                <div className="min-w-0 flex-1">
                                  <p className="font-mono font-semibold text-ng-primary">{srcName}</p>
                                  <p className="truncate text-[11px] text-ng-muted">
                                    {src.alive ?? 0}/{src.channels ?? 0} alive
                                    {src.catalog_stale ? ' · catalog stale' : ''}
                                    {src.retry_in ? ` · retry in ${src.retry_in}s` : ''}
                                    {!isGracefulDl && (src.last_error || src.dead_reason)
                                      ? ` · ${src.last_error || src.dead_reason}`
                                      : ''}
                                  </p>
                                </div>
                                <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${badgeCls}`}>
                                  {badgeText}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}

            {data.settings && data.settings.length > 0 && (
              <form
                onSubmit={handleSaveSettings}
                className="glass-panel overflow-hidden rounded-2xl p-5"
              >
                <div className="mb-4 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Settings className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
                    <h3 className="text-sm font-semibold text-ng-primary">{service.name} API Settings</h3>
                  </div>
                  <button
                    type="submit"
                    disabled={savingSettings}
                    className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {savingSettings ? 'Saving...' : 'Save Settings'}
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {data.settings.map((field) => {
                    const val = settingsForm[field.key] ?? field.value;
                    if (field.type === 'boolean') {
                      const checked = Boolean(val);
                      return (
                        <button
                          key={field.key}
                          type="button"
                          onClick={() =>
                            setSettingsForm((prev) => ({ ...prev, [field.key]: !checked }))
                          }
                          className="glass-well flex w-full items-center justify-between gap-3 rounded-xl px-3.5 py-3 text-left text-xs"
                        >
                          <span className="min-w-0 flex-1 font-medium text-ng-primary">{field.label}</span>
                          <span className="neon-switch" data-checked={checked}>
                            <span className="neon-switch-thumb" />
                          </span>
                        </button>
                      );
                    }
                    if (field.type === 'select' && field.options) {
                      return (
                        <div key={field.key} className="glass-well rounded-xl p-3">
                          <label className="mb-1 block text-[11px] font-medium text-ng-muted">
                            {field.label}
                          </label>
                          <select
                            value={String(val)}
                            onChange={(e) =>
                              setSettingsForm((prev) => ({ ...prev, [field.key]: e.target.value }))
                            }
                            className="glass-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                          >
                            {field.options.map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                          </select>
                        </div>
                      );
                    }
                    return (
                      <div key={field.key} className="glass-well rounded-xl p-3">
                        <label className="mb-1 block text-[11px] font-medium text-ng-muted">
                          {field.label}
                        </label>
                        <input
                          type={field.type === 'number' ? 'number' : 'text'}
                          value={String(val)}
                          onChange={(e) =>
                            setSettingsForm((prev) => ({
                              ...prev,
                              [field.key]:
                                field.type === 'number' ? Number(e.target.value) : e.target.value,
                            }))
                          }
                          className="glass-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                        />
                      </div>
                    );
                  })}
                </div>
              </form>
            )}

            <div className="glass-panel overflow-hidden rounded-2xl p-5">
              <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Box className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
                  <h3 className="text-sm font-semibold text-ng-primary">
                    Live Items ({filteredItems.length})
                  </h3>
                </div>
                {data.items.length > 0 && (
                  <div className="relative w-full sm:w-64">
                    <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-ng-muted" />
                    <input
                      type="text"
                      value={filter}
                      onChange={(e) => setFilter(e.target.value)}
                      placeholder="Filter items..."
                      className="glass-input w-full rounded-xl py-1.5 pl-8 pr-3 text-xs"
                    />
                  </div>
                )}
              </div>

              {filteredItems.length === 0 ? (
                <div className="glass-well rounded-xl p-6 text-center text-xs text-ng-muted">
                  {data.needs_api_key
                    ? 'Enter an API key to load live items.'
                    : 'No active items right now.'}
                </div>
              ) : (
                <div className="glass-well divide-y divide-ng overflow-hidden rounded-xl">
                  {filteredItems.map((item) => (
                    <div
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold text-ng-primary">{item.title}</p>
                        <p className="truncate text-[11px] text-ng-muted">{item.subtitle}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="rounded-full bg-[#8B5CF6]/15 px-2.5 py-0.5 text-[11px] font-semibold text-[#8B5CF6] dark:text-violet-300">
                          {item.status}
                        </span>
                        {item.actions.map((act) => (
                          <button
                            key={act.id}
                            disabled={busyAction !== null}
                            onClick={() => runAction(act.id, item.id)}
                            className="btn-neon rounded-lg px-2.5 py-1 text-xs font-semibold disabled:opacity-50"
                          >
                            {act.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : apiError ? (
          <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl border-[#FF2A85]/40 p-5 text-xs text-[#FF2A85]">
            <span>{apiError}</span>
            <button onClick={loadApiDashboard} className="btn-glass rounded-xl px-3 py-1.5 text-xs font-semibold">
              Retry
            </button>
          </div>
        ) : null
      )}

      {/* TAB 2: Resources & Limits */}
      {tab === 'container' && container && (
        <CollapseCard title="Resources & Restart Policy" defaultOpen>
        <form
          onSubmit={handleSaveLimits}
          className="min-w-0 space-y-4"
        >
          <div>
            <h3 className="text-sm font-semibold text-ng-primary">Live Resource Limits & Restart Policy</h3>
            <p className="text-xs text-ng-secondary">Applied immediately without recreating {container.name}</p>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-ng-secondary">
                CPU Limit (cores, blank = unlimited)
              </label>
              <input
                type="number"
                step="0.25"
                min="0"
                value={cpuLimitInput}
                onChange={(e) => setCpuLimitInput(e.target.value)}
                placeholder="Unlimited (e.g. 2.0)"
                className="glass-input w-full rounded-xl px-3 py-2 text-xs"
              />
              <div className="mt-2 flex flex-wrap gap-1.5">
                {['', '0.5', '1', '2', '4'].map((val) => (
                  <button
                    key={val || 'unlim'}
                    type="button"
                    onClick={() => setCpuLimitInput(val)}
                    className="btn-glass rounded-lg px-2.5 py-1 text-[11px] font-medium"
                  >
                    {val ? `${val} CPU` : 'Unlimited'}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-ng-secondary">
                RAM Limit (MB, blank = unlimited)
              </label>
              <input
                type="number"
                step="128"
                min="0"
                value={memCapInput}
                onChange={(e) => setMemCapInput(e.target.value)}
                placeholder="Unlimited (e.g. 2048)"
                className="glass-input w-full rounded-xl px-3 py-2 text-xs"
              />
              <div className="mt-2 flex flex-wrap gap-1.5">
                {[
                  { label: 'Unlimited', val: '' },
                  { label: '512 MB', val: '512' },
                  { label: '1 GB', val: '1024' },
                  { label: '2 GB', val: '2048' },
                  { label: '4 GB', val: '4096' },
                ].map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => setMemCapInput(p.val)}
                    className="btn-glass rounded-lg px-2.5 py-1 text-[11px] font-medium"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="max-w-xs">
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

          <div className="flex justify-end border-t border-ng-subtle pt-3">
            <button
              type="submit"
              disabled={savingSettings}
              className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              {savingSettings ? 'Applying...' : 'Apply Limits'}
            </button>
          </div>
        </form>
        </CollapseCard>
      )}

      {/* TAB 3: Env & Mounts */}
      {tab === 'container' && container && (
        <CollapseCard title={`Environment & Volumes (${container.mounts.length})`}>
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <form
            onSubmit={handleSaveEnv}
            className="glass-well min-w-0 max-w-full space-y-3 rounded-2xl p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-ng-primary">Environment Variables</h3>
                <p className="text-[11px] text-amber-600 dark:text-amber-300">Saving recreates the container with the updated env.</p>
              </div>
              <button
                type="submit"
                disabled={savingSettings}
                className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" /> {savingSettings ? 'Recreating...' : 'Save & Recreate'}
              </button>
            </div>
            <textarea
              rows={14}
              value={envText}
              onChange={(e) => setEnvText(e.target.value)}
              className="glass-input w-full rounded-xl p-3 font-mono text-xs"
            />
          </form>

          <div className="min-w-0 max-w-full space-y-4">
            <form
              onSubmit={handleSaveMounts}
              className="glass-well min-w-0 max-w-full space-y-3 rounded-2xl p-4 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-ng-primary">Volume Mounts ({mountRows.length})</h3>
                  <p className="text-[11px] text-amber-600 dark:text-amber-300">
                    Saving recreates the container and updates docker-compose.yml.
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setMountRows((prev) => [...prev, { source: '', destination: '', mode: 'rw' }])}
                    className="btn-glass inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-semibold"
                  >
                    <Plus className="h-3.5 w-3.5" /> Add
                  </button>
                  <button
                    type="submit"
                    disabled={savingSettings}
                    className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
                  >
                    <Save className="h-3.5 w-3.5" /> {savingSettings ? 'Recreating...' : 'Save & Recreate'}
                  </button>
                </div>
              </div>

              {mountRows.length === 0 ? (
                <p className="text-ng-muted">No volume mounts configured. Click Add to create one.</p>
              ) : (
                <div className="space-y-2">
                  {mountRows.map((m, idx) => (
                    <div key={idx} className="glass-well space-y-1.5 rounded-xl p-2.5">
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={m.source}
                          onChange={(e) =>
                            setMountRows((prev) =>
                              prev.map((row, i) => (i === idx ? { ...row, source: e.target.value } : row))
                            )
                          }
                          placeholder="/mnt/media/Media/Audiobooks"
                          aria-label="Host path"
                          className="glass-input min-w-0 flex-1 rounded-lg px-2.5 py-1.5 font-mono text-[11px]"
                        />
                        <button
                          type="button"
                          onClick={() => setMountRows((prev) => prev.filter((_, i) => i !== idx))}
                          title="Remove mount"
                          className="btn-glass shrink-0 rounded-lg p-1.5 text-rose-500 hover:bg-rose-500/15"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className="shrink-0 font-mono text-[11px] text-ng-muted">→</span>
                        <input
                          type="text"
                          value={m.destination}
                          onChange={(e) =>
                            setMountRows((prev) =>
                              prev.map((row, i) => (i === idx ? { ...row, destination: e.target.value } : row))
                            )
                          }
                          placeholder="/downloads"
                          aria-label="Container path"
                          className="glass-input min-w-0 flex-1 rounded-lg px-2.5 py-1.5 font-mono text-[11px]"
                        />
                        <select
                          value={m.mode}
                          onChange={(e) =>
                            setMountRows((prev) =>
                              prev.map((row, i) => (i === idx ? { ...row, mode: e.target.value } : row))
                            )
                          }
                          aria-label="Mount mode"
                          className="glass-input shrink-0 rounded-lg px-2 py-1.5 font-mono text-[11px]"
                        >
                          <option value="rw">rw</option>
                          <option value="ro">ro</option>
                        </select>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </form>

            {container.name.toLowerCase() !== 'gluetun' && (
              <div className="glass-well min-w-0 max-w-full space-y-2.5 rounded-2xl p-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="flex items-center gap-1.5 text-sm font-semibold text-ng-primary">
                      <ShieldCheck className="h-4 w-4 text-emerald-500" /> VPN Routing (Gluetun)
                    </h3>
                    <p className="text-[11px] text-ng-muted">
                      {container.vpn_routed
                        ? 'All traffic is routed through Gluetun. Disabling restores direct bridge networking.'
                        : 'Route this container through Gluetun VPN. Existing exposed ports will be moved to Gluetun automatically.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={savingSettings}
                    onClick={() => handleToggleVpnRouting(!container.vpn_routed)}
                    className={
                      container.vpn_routed
                        ? 'btn-glass inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold text-amber-500 hover:bg-amber-500/15 disabled:opacity-50'
                        : 'btn-neon inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50'
                    }
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    {savingSettings
                      ? 'Recreating...'
                      : container.vpn_routed
                        ? 'Disable VPN Routing'
                        : 'Route via VPN (Gluetun)'}
                  </button>
                </div>
              </div>
            )}

            {!container.vpn_routed && (
              <form
                onSubmit={handleSavePorts}
                className="glass-well min-w-0 max-w-full space-y-3 rounded-2xl p-4 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-ng-primary">Exposed Ports</h3>
                    <p className="text-[11px] text-ng-muted">
                      One per line: <span className="font-mono">host:container[/udp]</span> or{' '}
                      <span className="font-mono">127.0.0.1:host:container</span>
                    </p>
                  </div>
                  <button
                    type="submit"
                    disabled={savingSettings}
                    className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
                  >
                    <Save className="h-3.5 w-3.5" /> {savingSettings ? 'Recreating...' : 'Save Ports'}
                  </button>
                </div>
                <textarea
                  rows={3}
                  value={portsText}
                  onChange={(e) => setPortsText(e.target.value)}
                  placeholder="127.0.0.1:5030:5030"
                  className="glass-input w-full rounded-xl p-3 font-mono text-xs"
                />
              </form>
            )}
          </div>
        </div>
        </CollapseCard>
      )}

      {/* Container tab: System / Maintenance */}
      {tab === 'container' && (
        <CollapseCard title="Maintenance & System">
          <ToolSystemSuite
            client={client}
            serviceId={service.id}
            serviceName={service.name}
            onActionResult={onActionResult}
          />
        </CollapseCard>
      )}

      {/* TAB 4: Live Logs */}
      {tab === 'logs' && container && (
        <div className="glass-panel overflow-hidden rounded-2xl p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-[#FF2A85]" />
                <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
                <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" />
              </div>
              <Terminal className="ml-1 h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
              <h3 className="text-sm font-semibold text-ng-primary">{container.name} — Container Logs</h3>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={logsTail}
                onChange={(e) => setLogsTail(Number(e.target.value))}
                className="glass-input rounded-lg px-2.5 py-1 text-xs"
              >
                <option value={100}>Last 100 lines</option>
                <option value={200}>Last 200 lines</option>
                <option value={500}>Last 500 lines</option>
                <option value={1000}>Last 1000 lines</option>
              </select>
              <button
                onClick={() => loadLogs(logsTail)}
                disabled={logsLoading}
                className="btn-glass inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold"
              >
                <RefreshCw className={`h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF] ${logsLoading ? 'animate-spin' : ''}`} /> Refresh
              </button>
            </div>
          </div>
          <pre className="terminal-glass max-h-[70vh] overflow-auto rounded-xl p-4 text-xs leading-relaxed">
            {logsLoading && !logs ? 'Loading logs...' : logs || '(No log output)'}
          </pre>
        </div>
      )}
      <ConfirmModal
        open={confirmStopContainer && Boolean(container)}
        title="Stop Container"
        description={
          <>
            Are you sure you want to stop{' '}
            <strong className="text-ng-primary">{container?.name}</strong>?
          </>
        }
        target={container ? `${container.name} (${container.image})` : undefined}
        confirmLabel="Stop Container"
        busyLabel="Stopping..."
        busy={busyAction === 'docker:stop'}
        onCancel={() => setConfirmStopContainer(false)}
        onConfirm={async () => {
          await handleContainerAction('stop');
          setConfirmStopContainer(false);
        }}
      />

      <ConfirmModal
        open={confirmDeleteContainer && Boolean(container)}
        title="Delete Container"
        description={
          <>
            Stop and remove Docker container{' '}
            <strong className="text-ng-primary">{container?.name}</strong>?
          </>
        }
        target={container ? `${container.name} (${container.image})` : undefined}
        warning="Your host config and media folders are kept, but the container and its service entry will be removed."
        confirmLabel="Delete Container"
        busyLabel="Deleting..."
        busy={busyAction === 'docker:remove_container'}
        onCancel={() => setConfirmDeleteContainer(false)}
        onConfirm={handleDeleteContainer}
      />

      <ConfirmModal
        open={Boolean(confirmDeleteConn)}
        title="Remove Service Connection"
        description={
          <>
            Remove <strong className="text-ng-primary">{confirmDeleteConn?.name}</strong> connection
            from <strong className="text-ng-primary">{service.name}</strong>?
          </>
        }
        target={confirmDeleteConn ? `${service.name} → ${confirmDeleteConn.name}` : undefined}
        confirmLabel="Remove Connection"
        busyLabel="Removing..."
        busy={Boolean(confirmDeleteConn && busyAction === `delete:${confirmDeleteConn.conn_id}`)}
        onCancel={() => setConfirmDeleteConn(null)}
        onConfirm={async () => {
          if (!confirmDeleteConn) return;
          const target = confirmDeleteConn;
          setBusyAction(`delete:${target.conn_id}`);
          try {
            const res = await client.deleteServiceConnection(service.id, target.conn_id);
            onActionResult({
              ok: res.ok,
              module: 'connections',
              action: 'delete_connection',
              message: res.message,
              data: {},
            });
            if (res.ok) {
              await loadConnections();
            }
            setConfirmDeleteConn(null);
          } catch (err) {
            onActionResult({
              ok: false,
              module: 'connections',
              action: 'delete_connection',
              message: err instanceof Error ? err.message : 'Failed to remove connection.',
              data: {},
            });
          } finally {
            setBusyAction(null);
          }
        }}
      />
    </div>
  );
}
