import { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Box,
  Camera,
  Check,
  CheckCircle2,
  ClipboardPaste,
  Container,
  Copy,
  FolderOpen,
  ImageUp,
  KeyRound,
  Layers,
  Loader2,
  QrCode,
  RefreshCw,
  Server,
  Share2,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { AgentClient, normalizeAgentUrl } from '../../lib/api';
import { parseEcosystemQrPayload } from '../../lib/ecosystem';
import { isDesktopOS } from '../../lib/platform';
import { decodeQrFromImageFile } from '../../lib/qrImage';
import { generateId, parsePairingPayload } from '../../lib/storage';
import { CURRENT_APP_VERSION } from '../../lib/updates';
import type { ContainerInfo, ServerProfile } from '../../types';
import { LazyQrScannerModal } from '../modals/LazyQrScannerModal';

export type SetupStyle = 'compose' | 'portainer' | 'unraid_truenas';

interface SetupWizardProps {
  onComplete: (profile: ServerProfile) => void;
  onQrSignIn?: (payload: string) => Promise<void>;
  onActivateDemo?: () => void;
  onSkipToManual?: () => void;
}

interface VerificationState {
  running: boolean;
  agentVersion: string | null;
  minAppVersion: string | null;
  apiVersionOk: boolean;
  apiVersionDetail: string;
  dockerSocketOk: boolean;
  dockerSocketDetail: string;
  containers: ContainerInfo[];
  containersDetail: string;
}

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

function buildDockerComposeYaml(opts: {
  style: SetupStyle;
  serverName: string;
  port: string;
  configPath: string;
  mediaPath: string;
  downloadsPath: string;
}): string {
  const cleanPort = opts.port.trim() || '8420';
  const cleanName = opts.serverName.trim() || 'Home Server';
  const defaultCfg = opts.style === 'unraid_truenas' ? '/mnt/user/appdata/pos-agent' : './config';
  const cfgPath = opts.configPath.trim() || defaultCfg;
  const mediaPath = opts.mediaPath.trim();
  const downloadsPath = opts.downloadsPath.trim();

  const volumes: string[] = [
    '      - /var/run/docker.sock:/var/run/docker.sock',
    `      - ${cfgPath}:/config`,
  ];
  const env: string[] = [
    `      - POS_PORT=${cleanPort}`,
    `      - POS_SERVER_NAME=${cleanName}`,
  ];

  if (mediaPath) {
    volumes.push(`      - ${mediaPath}:/media:ro`);
    env.push('      - POS_MEDIA_DIRS=/media');
  }
  if (downloadsPath) {
    volumes.push(`      - ${downloadsPath}:/downloads`);
    env.push('      - POS_DOWNLOADS_DIR=/downloads');
  }

  return [
    'services:',
    '  pos-agent:',
    '    image: ghcr.io/ryandezall-afk/pos-agent:latest',
    '    container_name: pos-agent',
    '    restart: unless-stopped',
    '    ports:',
    `      - "${cleanPort}:${cleanPort}"`,
    '    volumes:',
    ...volumes,
    '    environment:',
    ...env,
  ].join('\n');
}

const STYLE_OPTIONS: {
  id: SetupStyle;
  title: string;
  subtitle: string;
  hint: string;
}[] = [
  {
    id: 'compose',
    title: 'Docker Compose',
    subtitle: 'Ubuntu, Debian, Raspberry Pi, or any Linux host',
    hint: 'Save as docker-compose.yml and run: docker compose up -d',
  },
  {
    id: 'portainer',
    title: 'Portainer',
    subtitle: 'Stacks -> Add stack -> Web editor',
    hint: 'In Portainer, open Stacks -> Add stack, paste this YAML, and click Deploy the stack.',
  },
  {
    id: 'unraid_truenas',
    title: 'Unraid / TrueNAS',
    subtitle: 'Compose Manager plugin or TrueNAS Custom App YAML',
    hint: 'Paste into Unraid Compose Manager or TrueNAS Apps -> Custom App (YAML). Adjust /mnt/user/... paths to match your pool.',
  },
];

export function SetupWizard({
  onComplete,
  onQrSignIn,
  onActivateDemo,
  onSkipToManual,
}: SetupWizardProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);

  // Step 1: Container setup & compose generator
  const [style, setStyle] = useState<SetupStyle>('compose');
  const [serverName, setServerName] = useState('Home Server');
  const [port, setPort] = useState('8420');
  const [configPath, setConfigPath] = useState('./config');
  const [mediaPath, setMediaPath] = useState('');
  const [downloadsPath, setDownloadsPath] = useState('');
  const [copied, setCopied] = useState(false);
  const [shareNote, setShareNote] = useState<string | null>(null);

  // Step 2: Pairing
  const [url, setUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [qrInput, setQrInput] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);
  const qrImageInputRef = useRef<HTMLInputElement | null>(null);
  const desktop = isDesktopOS();

  // Step 3: Post-connect verification
  const [pairedProfile, setPairedProfile] = useState<ServerProfile | null>(null);
  const [verification, setVerification] = useState<VerificationState>({
    running: false,
    agentVersion: null,
    minAppVersion: null,
    apiVersionOk: false,
    apiVersionDetail: '',
    dockerSocketOk: false,
    dockerSocketDetail: '',
    containers: [],
    containersDetail: '',
  });

  const composeYaml = useMemo(
    () =>
      buildDockerComposeYaml({
        style,
        serverName,
        port,
        configPath,
        mediaPath,
        downloadsPath,
      }),
    [style, serverName, port, configPath, mediaPath, downloadsPath]
  );

  const handleStyleChange = (next: SetupStyle) => {
    setStyle(next);
    if (next === 'unraid_truenas' && (configPath === './config' || !configPath.trim())) {
      setConfigPath('/mnt/user/appdata/pos-agent');
    } else if (next !== 'unraid_truenas' && configPath === '/mnt/user/appdata/pos-agent') {
      setConfigPath('./config');
    }
  };

  const handleCopyCompose = async () => {
    try {
      await navigator.clipboard.writeText(composeYaml);
      setCopied(true);
      setShareNote(null);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      setShareNote('Copy failed — select and copy the YAML manually.');
    }
  };

  const handleShareCompose = async () => {
    setShareNote(null);
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'pos-agent docker-compose.yml',
          text: composeYaml,
        });
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
      }
    }
    try {
      const blob = new Blob([composeYaml + '\n'], { type: 'text/yaml;charset=utf-8' });
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = 'docker-compose.yml';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(blobUrl);
      setShareNote('Downloaded docker-compose.yml');
      window.setTimeout(() => setShareNote(null), 2600);
    } catch {
      await handleCopyCompose();
      setShareNote('Copied docker-compose.yml to clipboard');
    }
  };

  const applyPairingPayload = (rawPayload: string) => {
    const parsed = parsePairingPayload(rawPayload);
    if (!parsed) {
      setPairError('Invalid QR or pairing payload. Expected pos://pair?... or JSON.');
      return false;
    }
    setPairError(null);
    if (parsed.name) setServerName(parsed.name);
    setUrl(parsed.url);
    setApiKey(parsed.apiKey);
    setQrInput('');
    return true;
  };

  const handleImportPayload = () => {
    applyPairingPayload(qrInput);
  };

  const handlePastePairingPayload = async () => {
    setPairError(null);
    if (!navigator.clipboard?.readText) {
      setPairError('Clipboard access is unavailable. Paste directly into the pairing field.');
      return;
    }
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) {
        setPairError('Clipboard is empty.');
        return;
      }
      setQrInput(text);
      applyPairingPayload(text);
    } catch {
      setPairError('Clipboard permission denied. Paste directly into the pairing field.');
    }
  };

  const handleImportQrImage = async (event: React.ChangeEvent<HTMLInputElement>) => {
    setPairError(null);
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const decoded = await decodeQrFromImageFile(file);
      if (parseEcosystemQrPayload(decoded) && onQrSignIn) {
        setConnecting(true);
        try {
          await onQrSignIn(decoded);
        } finally {
          setConnecting(false);
        }
        return;
      }
      const parsed = parsePairingPayload(decoded);
      if (parsed?.qrToken && onQrSignIn) {
        setConnecting(true);
        try {
          await onQrSignIn(decoded);
        } finally {
          setConnecting(false);
        }
        return;
      }
      applyPairingPayload(decoded);
    } catch (err) {
      setPairError(err instanceof Error ? err.message : 'Failed to decode QR image.');
    }
  };

  const runVerification = async (profile: ServerProfile) => {
    setVerification({
      running: true,
      agentVersion: null,
      minAppVersion: null,
      apiVersionOk: false,
      apiVersionDetail: 'Checking agent version...',
      dockerSocketOk: false,
      dockerSocketDetail: 'Checking Docker socket...',
      containers: [],
      containersDetail: 'Discovering containers...',
    });

    const client = new AgentClient(profile);

    let agentVersion: string | null = null;
    let minAppVersion: string | null = null;
    let apiVersionOk = true;
    let apiVersionDetail = 'Connected to pos-agent';

    try {
      const health = await client.health();
      agentVersion = health.version;
      minAppVersion = health.min_app_version ?? null;
      if (minAppVersion && compareSemver(CURRENT_APP_VERSION, minAppVersion) < 0) {
        apiVersionOk = false;
        apiVersionDetail = `App v${CURRENT_APP_VERSION} is older than agent minimum v${minAppVersion}. Please update the app.`;
      } else {
        apiVersionOk = true;
        apiVersionDetail = `Agent v${health.version} · App v${CURRENT_APP_VERSION} (Compatible)`;
      }
    } catch (err) {
      apiVersionOk = false;
      apiVersionDetail = err instanceof Error ? err.message : 'Unable to verify agent version';
    }

    let dockerSocketOk = false;
    let dockerSocketDetail = 'Docker socket not mounted (/var/run/docker.sock)';
    let discovered: ContainerInfo[] = [];
    let containersDetail = 'Skipped because Docker socket is unavailable';

    try {
      const caps = await client.capabilities();
      const dockerMod = caps.modules.find((m) => m.id === 'docker');
      if (dockerMod?.enabled && dockerMod?.configured) {
        dockerSocketOk = true;
        dockerSocketDetail = 'Connected to /var/run/docker.sock';
        try {
          discovered = await client.containers(false);
          const runningCount = discovered.filter((c) => c.state === 'running').length;
          containersDetail =
            discovered.length > 0
              ? `Discovered ${discovered.length} container(s) (${runningCount} running)`
              : 'Docker socket connected, 0 containers discovered yet';
        } catch (err) {
          containersDetail = err instanceof Error ? err.message : 'Failed to list containers';
        }
      } else {
        dockerSocketOk = false;
        const reason =
          typeof dockerMod?.details?.reason === 'string'
            ? dockerMod.details.reason
            : 'Docker socket not available';
        dockerSocketDetail = `${reason} — mount /var/run/docker.sock:/var/run/docker.sock to manage containers.`;
      }
    } catch (err) {
      dockerSocketOk = false;
      dockerSocketDetail = err instanceof Error ? err.message : 'Unable to inspect agent capabilities';
    }

    setVerification({
      running: false,
      agentVersion,
      minAppVersion,
      apiVersionOk,
      apiVersionDetail,
      dockerSocketOk,
      dockerSocketDetail,
      containers: discovered,
      containersDetail,
    });
  };

  const handleConnectAndVerify = async () => {
    const cleanUrl = normalizeAgentUrl(url);
    if (!cleanUrl) {
      setPairError('Enter your server URL (e.g. http://192.168.1.50:8420 or https://my-server.ts.net).');
      return;
    }
    setConnecting(true);
    setPairError(null);
    try {
      let resolvedKey = apiKey.trim();
      let resolvedName = serverName.trim();

      const probeClient = new AgentClient({ url: cleanUrl, apiKey: resolvedKey });
      const health = await probeClient.health();
      if (!resolvedName && health.server_name) {
        resolvedName = health.server_name;
      }

      if (!resolvedKey && health.auto_pair) {
        try {
          const paired = await AgentClient.autoPair(cleanUrl);
          resolvedKey = paired.api_key;
          if (!resolvedName) resolvedName = paired.server_name;
        } catch {
          // Auto-pair may be disabled; Supabase Ecosystem account handles authentication.
        }
      }

      const profile: ServerProfile = {
        id: generateId(),
        name: resolvedName || health.server_name || 'Home Server',
        url: cleanUrl,
        apiKey: resolvedKey,
        createdAt: Date.now(),
      };
      setPairedProfile(profile);
      setStep(3);
      void runVerification(profile);
    } catch (err) {
      setPairError(
        err instanceof Error
          ? err.message
          : 'Could not reach pos-agent. Check the URL, port, Wi-Fi, or Tailscale/VPN.'
      );
    } finally {
      setConnecting(false);
    }
  };

  const activeStyleInfo = STYLE_OPTIONS.find((s) => s.id === style) ?? STYLE_OPTIONS[0];

  return (
    <div className="glass-panel rounded-3xl p-6 sm:p-8">
      {/* Header explaining pos-agent requirement */}
      <div className="flex flex-col gap-4 border-b border-ng-subtle pb-6 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3.5">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#8B5CF6]/25 to-[#00F0FF]/20 text-[#8B5CF6] shadow-[0_0_24px_rgba(139,92,246,0.28)] dark:text-[#00F0FF]">
            <Container className="h-6 w-6" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-bold tracking-tight text-ng-primary">
                Connect to Your Server
              </h2>
              <span className="rounded-full border border-[#8B5CF6]/35 bg-[#8B5CF6]/12 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#8B5CF6] dark:text-[#00F0FF]">
                Free Companion Container
              </span>
            </div>
            <p className="mt-1 max-w-2xl text-xs leading-relaxed text-ng-secondary">
              Power of Simple pairs with the free, open-source{' '}
              <code className="rounded bg-[#8B5CF6]/12 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-ng-primary">
                pos-agent
              </code>{' '}
              Docker container running on your home server or NAS. Follow the 3 quick steps below to
              install it, pair, and verify your connection.
            </p>
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {onActivateDemo && (
            <button
              type="button"
              onClick={onActivateDemo}
              className="btn-neon inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold shadow-[0_0_20px_rgba(139,92,246,0.35)]"
            >
              <Sparkles className="h-4 w-4" />
              Try Demo Mode (Offline)
            </button>
          )}
          {onSkipToManual && (
            <button
              type="button"
              onClick={onSkipToManual}
              className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2.5 text-xs font-semibold"
            >
              <Server className="h-3.5 w-3.5 text-ng-muted" />
              Quick Pair
            </button>
          )}
        </div>
      </div>

      {onActivateDemo && (
        <div className="mt-5 flex flex-col gap-3 rounded-2xl border border-[#8B5CF6]/35 bg-gradient-to-r from-[#8B5CF6]/12 via-[#00F0FF]/8 to-transparent px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#8B5CF6]/20 text-[#8B5CF6] dark:text-[#00F0FF]">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <p className="text-xs font-bold text-ng-primary">
                No server handy? Preview the full app in 1 tap
              </p>
              <p className="mt-0.5 text-[11px] text-ng-secondary">
                Explore Overview, Docker Containers, Storage, Downloads, VPN Security, and Tool dashboards 100% offline with realistic sample data.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onActivateDemo}
            className="btn-neon shrink-0 rounded-xl px-4 py-2 text-xs font-bold"
          >
            Launch Demo Mode
          </button>
        </div>
      )}

      {/* Stepper Indicator */}
      <div className="my-6 grid grid-cols-3 gap-2">
        {[
          { num: 1 as const, label: '1. Install pos-agent' },
          { num: 2 as const, label: '2. Pair App' },
          { num: 3 as const, label: '3. Verify Stack' },
        ].map((item) => {
          const active = step === item.num;
          const completed = step > item.num;
          return (
            <button
              key={item.num}
              type="button"
              disabled={item.num === 3 && !pairedProfile}
              onClick={() => {
                if (item.num < step || (item.num === 3 && pairedProfile)) {
                  setStep(item.num);
                }
              }}
              className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-xs font-semibold transition ${
                active
                  ? 'border-[#8B5CF6]/50 bg-[#8B5CF6]/15 text-ng-primary shadow-[0_0_14px_rgba(139,92,246,0.2)]'
                  : completed
                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'
                    : 'border-ng-subtle glass-well text-ng-muted'
              }`}
            >
              {completed ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> : null}
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* ==================== STEP 1: SETUP STYLE & COMPOSE ==================== */}
      {step === 1 && (
        <div className="space-y-5">
          <div>
            <label className="mb-2 block text-xs font-semibold uppercase tracking-wider text-ng-muted">
              Choose Your Setup Style
            </label>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {STYLE_OPTIONS.map((opt) => {
                const selected = style === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleStyleChange(opt.id)}
                    className={`rounded-2xl border p-4 text-left transition ${
                      selected
                        ? 'border-[#8B5CF6]/60 bg-[#8B5CF6]/14 shadow-[0_0_16px_rgba(139,92,246,0.2)]'
                        : 'border-ng-subtle glass-well hover:border-[#8B5CF6]/35'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-ng-primary">{opt.title}</span>
                      <Layers
                        className={`h-4 w-4 ${
                          selected ? 'text-[#8B5CF6] dark:text-[#00F0FF]' : 'text-ng-muted'
                        }`}
                      />
                    </div>
                    <p className="mt-1 text-[11px] text-ng-secondary">{opt.subtitle}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Optional Paths & Settings */}
          <div className="glass-well rounded-2xl p-4">
            <div className="mb-3 flex items-center gap-2">
              <FolderOpen className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
              <h3 className="text-xs font-bold uppercase tracking-wider text-ng-primary">
                Server &amp; Optional Mount Paths
              </h3>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-ng-secondary">
                  Server Name
                </label>
                <input
                  type="text"
                  value={serverName}
                  onChange={(e) => setServerName(e.target.value)}
                  placeholder="Home Server"
                  className="glass-input w-full rounded-xl px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-ng-secondary">
                  Agent Port
                </label>
                <input
                  type="text"
                  value={port}
                  onChange={(e) => setPort(e.target.value.replace(/[^\d]/g, ''))}
                  placeholder="8420"
                  className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-ng-secondary">
                  Config Volume Path
                </label>
                <input
                  type="text"
                  value={configPath}
                  onChange={(e) => setConfigPath(e.target.value)}
                  placeholder="./config"
                  className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-ng-secondary">
                  Media Path <span className="text-ng-muted">(optional, read-only)</span>
                </label>
                <input
                  type="text"
                  value={mediaPath}
                  onChange={(e) => setMediaPath(e.target.value)}
                  placeholder={style === 'unraid_truenas' ? '/mnt/user/media' : '/mnt/media (optional)'}
                  className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-ng-secondary">
                  Downloads Path <span className="text-ng-muted">(optional)</span>
                </label>
                <input
                  type="text"
                  value={downloadsPath}
                  onChange={(e) => setDownloadsPath(e.target.value)}
                  placeholder={style === 'unraid_truenas' ? '/mnt/user/downloads' : '/mnt/downloads (optional)'}
                  className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs"
                />
              </div>
            </div>
          </div>

          {/* Generated docker-compose.yml */}
          <div className="glass-well overflow-hidden rounded-2xl border border-ng-subtle">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ng-subtle px-4 py-3">
              <div>
                <p className="font-mono text-xs font-bold text-ng-primary">docker-compose.yml</p>
                <p className="text-[11px] text-ng-secondary">{activeStyleInfo.hint}</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopyCompose}
                  className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
                >
                  {copied ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-500" /> Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF]" /> Copy
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleShareCompose}
                  className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
                >
                  <Share2 className="h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF]" /> Share
                </button>
              </div>
            </div>
            <pre className="max-h-72 overflow-x-auto p-4 font-mono text-[11px] leading-relaxed text-ng-primary">
              {composeYaml}
            </pre>
            {shareNote && (
              <div className="border-t border-ng-subtle px-4 py-2 text-[11px] text-emerald-600 dark:text-emerald-300">
                {shareNote}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <p className="text-[11px] text-ng-muted">
              Already running <span className="font-mono">pos-agent</span>? Jump straight to pairing.
            </p>
            <button
              type="button"
              onClick={() => setStep(2)}
              className="btn-neon inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold"
            >
              Next: Pair App <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* ==================== STEP 2: QR SCAN / MANUAL PAIRING ==================== */}
      {step === 2 && (
        <div className="space-y-4">
          <div className="glass-well rounded-2xl p-4">
            <label className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-ng-secondary">
              <QrCode className="h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF]" />
              Option A: Scan First-Boot QR Code or Paste Payload
            </label>
            <p className="mb-3 text-[11px] text-ng-muted">
              Check your <span className="font-mono">pos-agent</span> container logs for the first-boot QR code, or paste a <span className="font-mono">pos://pair?...</span> payload.
            </p>
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={qrInput}
                onChange={(e) => setQrInput(e.target.value)}
                placeholder='pos://pair?name=...&url=http://...&apiKey=...'
                className="glass-input min-w-[200px] flex-1 rounded-xl px-3 py-2 text-xs"
              />
              <button
                type="button"
                onClick={handleImportPayload}
                className="btn-glass rounded-xl px-3.5 py-2 text-xs font-semibold"
              >
                Import
              </button>
              <button
                type="button"
                onClick={handlePastePairingPayload}
                className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
              >
                <ClipboardPaste className="h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF]" /> Paste
              </button>
              <button
                type="button"
                onClick={() => qrImageInputRef.current?.click()}
                className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
              >
                <ImageUp className="h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF]" /> QR Image
              </button>
              <input
                ref={qrImageInputRef}
                type="file"
                accept="image/*"
                onChange={handleImportQrImage}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => setScannerOpen(true)}
                className={`${desktop ? 'btn-glass' : 'btn-neon'} inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold`}
              >
                <Camera className="h-3.5 w-3.5" /> {desktop ? 'Camera / QR' : 'Scan QR'}
              </button>
            </div>
          </div>

          <div className="glass-well space-y-3 rounded-2xl p-4">
            <p className="text-xs font-semibold text-ng-secondary">
              Option B: Manual Pairing
            </p>
            <div>
              <label className="mb-1 block text-xs font-medium text-ng-secondary">
                Server URL <span className="text-[#FF2A85]">*</span>
              </label>
              <input
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder={`http://192.168.1.50:${port || '8420'} or https://my-server.ts.net`}
                className="glass-input w-full rounded-xl px-3.5 py-2 text-sm"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-ng-secondary">
                  Server Name <span className="text-ng-muted">(optional)</span>
                </label>
                <input
                  type="text"
                  value={serverName}
                  onChange={(e) => setServerName(e.target.value)}
                  placeholder="Home Server"
                  className="glass-input w-full rounded-xl px-3.5 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 flex items-center gap-1.5 text-xs font-medium text-ng-secondary">
                  <KeyRound className="h-3.5 w-3.5 text-ng-muted" />
                  API Key <span className="text-ng-muted">(auto-paired if blank)</span>
                </label>
                <input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="Leave blank for 1-click pairing"
                  className="glass-input w-full rounded-xl px-3.5 py-2 text-sm"
                />
              </div>
            </div>
          </div>

          {pairError && (
            <div className="flex items-start gap-2 rounded-xl border border-[#FF2A85]/40 bg-[#FF2A85]/12 p-3 text-xs text-[#FF2A85]">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{pairError}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Back
            </button>
            <button
              type="button"
              disabled={connecting}
              onClick={handleConnectAndVerify}
              className="btn-neon inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold disabled:opacity-50"
            >
              {connecting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" /> Connecting...
                </>
              ) : (
                <>
                  Connect &amp; Verify <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* ==================== STEP 3: POST-CONNECT VERIFICATION ==================== */}
      {step === 3 && pairedProfile && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-ng-primary">
                Post-Connect Verification — {pairedProfile.name}
              </h3>
              <p className="font-mono text-[11px] text-ng-muted">{pairedProfile.url}</p>
            </div>
            <button
              type="button"
              disabled={verification.running}
              onClick={() => runVerification(pairedProfile)}
              className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${verification.running ? 'animate-spin' : ''}`} />
              Re-run Checks
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {/* Check 1: API Version Match */}
            <div className="glass-well rounded-2xl p-4">
              <div className="flex items-center gap-2">
                {verification.running ? (
                  <Loader2 className="h-4 w-4 animate-spin text-[#8B5CF6] dark:text-[#00F0FF]" />
                ) : verification.apiVersionOk ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                ) : (
                  <AlertTriangle className="h-4 w-4 text-amber-500" />
                )}
                <span className="text-xs font-bold text-ng-primary">API Version Match</span>
              </div>
              <p className="mt-2 text-xs text-ng-secondary">{verification.apiVersionDetail}</p>
            </div>

            {/* Check 2: Docker Socket */}
            <div className="glass-well rounded-2xl p-4">
              <div className="flex items-center gap-2">
                {verification.running ? (
                  <Loader2 className="h-4 w-4 animate-spin text-[#8B5CF6] dark:text-[#00F0FF]" />
                ) : verification.dockerSocketOk ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                ) : (
                  <AlertTriangle className="h-4 w-4 text-amber-500" />
                )}
                <span className="text-xs font-bold text-ng-primary">Docker Socket</span>
              </div>
              <p className="mt-2 text-xs text-ng-secondary">{verification.dockerSocketDetail}</p>
            </div>

            {/* Check 3: Discovered Containers */}
            <div className="glass-well rounded-2xl p-4">
              <div className="flex items-center gap-2">
                {verification.running ? (
                  <Loader2 className="h-4 w-4 animate-spin text-[#8B5CF6] dark:text-[#00F0FF]" />
                ) : verification.dockerSocketOk ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                ) : (
                  <Box className="h-4 w-4 text-ng-muted" />
                )}
                <span className="text-xs font-bold text-ng-primary">Discovered Containers</span>
              </div>
              <p className="mt-2 text-xs text-ng-secondary">{verification.containersDetail}</p>
            </div>
          </div>

          {verification.containers.length > 0 && (
            <div className="glass-well rounded-2xl p-4">
              <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ng-muted">
                Detected Stack ({verification.containers.length})
              </p>
              <div className="flex flex-wrap gap-2">
                {verification.containers.slice(0, 12).map((c) => (
                  <span
                    key={c.id}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium ${
                      c.state === 'running'
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'
                        : 'border-ng-subtle glass-well text-ng-muted'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        c.state === 'running' ? 'bg-emerald-400' : 'bg-slate-400'
                      }`}
                    />
                    {c.name}
                  </span>
                ))}
                {verification.containers.length > 12 && (
                  <span className="px-2 py-1 text-xs text-ng-muted">
                    +{verification.containers.length - 12} more
                  </span>
                )}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <button
              type="button"
              onClick={() => setStep(2)}
              className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Back
            </button>
            <button
              type="button"
              disabled={verification.running}
              onClick={() => onComplete(pairedProfile)}
              className="btn-neon inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold disabled:opacity-50"
            >
              <ShieldCheck className="h-4 w-4" />
              Finish &amp; Open Dashboard
            </button>
          </div>
        </div>
      )}

      <LazyQrScannerModal
        open={scannerOpen}
        title="Scan pos-agent Pairing QR"
        onClose={() => setScannerOpen(false)}
        onScan={async (payload) => {
          setScannerOpen(false);
          if (parseEcosystemQrPayload(payload) && onQrSignIn) {
            setConnecting(true);
            setPairError(null);
            try {
              await onQrSignIn(payload);
            } catch (err) {
              setPairError(err instanceof Error ? err.message : 'QR sign-in failed');
            } finally {
              setConnecting(false);
            }
            return;
          }
          const parsed = parsePairingPayload(payload);
          if (!parsed) {
            setPairError('Unrecognized QR code format.');
            return;
          }
          if (parsed.qrToken && onQrSignIn) {
            setConnecting(true);
            try {
              await onQrSignIn(payload);
            } catch (err) {
              setPairError(err instanceof Error ? err.message : 'QR sign-in failed');
            } finally {
              setConnecting(false);
            }
            return;
          }
          setPairError(null);
          if (parsed.name) setServerName(parsed.name);
          setUrl(parsed.url);
          setApiKey(parsed.apiKey);
        }}
      />
    </div>
  );
}
