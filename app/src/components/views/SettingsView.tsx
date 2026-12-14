import { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  Check,
  CheckCircle2,
  Cloud,
  Copy,
  Download,
  Eye,
  EyeOff,
  Info,
  Lock,
  LogIn,
  LogOut,
  Monitor,
  Moon,
  Pencil,
  Plus,
  QrCode,
  RefreshCw,
  Server,
  Settings,
  Sparkles,
  Sun,
  Trash2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { isUnreachableError, type AgentClient } from '../../lib/api';
import { buildSupportDiagnostics } from '../../lib/diagnostics';
import {
  createQrSignInSession,
  isEcosystemConfigured,
  signIn as ecosystemSignIn,
  signOut as ecosystemSignOut,
  signUp as ecosystemSignUp,
  syncPreferences,
  type Session as EcosystemSession,
} from '../../lib/ecosystem';
import { getAppPlatform, getDistChannel, platformFeatures } from '../../lib/platform';
import type { ResolvedTheme, ThemePreference } from '../../lib/theme';
import { useTextSize, type TextSizePreference } from '../../lib/textSize';
import {
  CURRENT_APP_VERSION,
  detectPlatform,
  getAgentUpdateStatus,
  installUpdateInApp,
  platformDisplayName,
  type AppUpdateInfo,
} from '../../lib/updates';
import type { ActionResult, AuthUser, ServerProfile } from '../../types';
import { ConfirmModal } from '../ui/ConfirmModal';

export type SettingsSection = 'general' | 'servers' | 'security' | 'updates' | 'about';

interface SettingsViewProps {
  initialSection?: SettingsSection;
  themePreference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  onSelectTheme: (pref: ThemePreference) => void;
  servers: ServerProfile[];
  activeServerId: string | null;
  wsConnected: boolean;
  onSelectServer: (id: string) => void;
  onPairNewServer: () => void;
  onEditServer: (server: ServerProfile) => void;
  onDeleteServer: (id: string) => void;
  authUser: AuthUser | null;
  ecosystemSession?: EcosystemSession | null;
  onEcosystemSessionChange?: (session: EcosystemSession | null) => void;
  client?: AgentClient | null;
  isDemo?: boolean;
  updateInfo: AppUpdateInfo | null;
  updateError: string | null;
  checkingUpdate: boolean;
  onCheckUpdates: () => Promise<void>;
  agentVersion?: string | null;
  onServerUpdated?: () => void;
  enabledModules?: string[];
  onActionResult: (res: ActionResult) => void;
}

export function SettingsView({
  initialSection = 'general',
  themePreference,
  resolvedTheme,
  onSelectTheme,
  servers,
  activeServerId,
  wsConnected,
  onSelectServer,
  onPairNewServer,
  onEditServer,
  onDeleteServer,
  authUser,
  ecosystemSession = null,
  onEcosystemSessionChange,
  client,
  isDemo = false,
  updateInfo,
  updateError,
  checkingUpdate,
  onCheckUpdates,
  agentVersion = null,
  onServerUpdated,
  enabledModules = [],
  onActionResult,
}: SettingsViewProps) {
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const [installing, setInstalling] = useState(false);
  const [updatingServer, setUpdatingServer] = useState(false);
  const [qrPayload, setQrPayload] = useState<string | null>(null);
  const [qrLoading, setQrLoading] = useState(false);
  const [qrCopied, setQrCopied] = useState(false);
  const [diagCopied, setDiagCopied] = useState(false);

  // Agent Access & Hardening state
  const [securityLoading, setSecurityLoading] = useState(false);
  const [securityBusy, setSecurityBusy] = useState(false);
  const [autoPair, setAutoPair] = useState<boolean | null>(null);
  const [confirmDeleteServer, setConfirmDeleteServer] = useState<ServerProfile | null>(null);

  // Media & Downloads Paths state
  const [mediaDirsInput, setMediaDirsInput] = useState('');
  const [downloadsDirInput, setDownloadsDirInput] = useState('');
  const [pathsSaving, setPathsSaving] = useState(false);

  // Ecosystem Cloud Account form state
  const [ecoEmail, setEcoEmail] = useState('');
  const [ecoPassword, setEcoPassword] = useState('');
  const [showEcoPassword, setShowEcoPassword] = useState(false);
  const [ecoRegister, setEcoRegister] = useState(false);
  const [ecoBusy, setEcoBusy] = useState(false);
  const ecosystemConfigured = isEcosystemConfigured();

  const loadSecurity = async () => {
    if (!client) return;
    setSecurityLoading(true);
    try {
      const overview = await client.securityOverview();
      setAutoPair(overview.agent_security.auto_pair);
    } catch {
      setAutoPair(null);
    } finally {
      setSecurityLoading(false);
    }
  };

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  useEffect(() => {
    if (section === 'updates' && !updateInfo && !checkingUpdate) {
      void onCheckUpdates();
    }
    if (section === 'security' && client) {
      void loadSecurity();
    }
    if (section === 'general' && client) {
      void client
        .getPathSettings()
        .then((res) => {
          setMediaDirsInput((res.media_dirs ?? []).join('\n'));
          setDownloadsDirInput(res.downloads_dir ?? '');
        })
        .catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, client]);

  const activeServer = servers.find((s) => s.id === activeServerId) ?? null;
  const platformLabel = platformDisplayName(detectPlatform());
  const { preference: textSizePreference, setPreference: setTextSizePreference } = useTextSize();

  const handleInstallNow = async () => {
    if (!platformFeatures.supportsSelfUpdateUI() || !updateInfo) return;
    setInstalling(true);
    try {
      const res = await installUpdateInApp(updateInfo);
      onActionResult({
        ok: res.ok,
        module: 'updates',
        action: 'install',
        message: res.message,
        data: {},
      });
    } finally {
      setInstalling(false);
    }
  };

  const handleUpdateServerContainer = async () => {
    if (!client || isDemo) return;
    setUpdatingServer(true);
    let triggered = false;
    try {
      const res = await client.dispatchAction('docker', 'update_self_container', {});
      onActionResult(res);
      triggered = res.ok;
    } catch (err) {
      if (isUnreachableError(err)) {
        // Container may have stopped mid-response while restarting with the new image
        triggered = true;
        onActionResult({
          ok: true,
          module: 'docker',
          action: 'update_self_container',
          message: 'Server container is restarting with the new image...',
          data: {},
        });
      } else {
        onActionResult({
          ok: false,
          module: 'docker',
          action: 'update_self_container',
          message: err instanceof Error ? err.message : 'Failed to update server container.',
          data: {},
        });
      }
    }

    if (triggered) {
      // Wait for the helper container to recreate & start pos-agent, then refresh version
      await new Promise((r) => window.setTimeout(r, 4000));
      for (let attempt = 0; attempt < 12; attempt++) {
        try {
          const h = await client.health();
          if (h?.ok) {
            onServerUpdated?.();
            onActionResult({
              ok: true,
              module: 'docker',
              action: 'update_self_container',
              message: h.version
                ? `Server Agent is back online (v${h.version}).`
                : 'Server Agent is back online.',
              data: {},
            });
            break;
          }
        } catch {
          // Still restarting
        }
        await new Promise((r) => window.setTimeout(r, 2500));
      }
    }
    setUpdatingServer(false);
  };

  const generateQuickSignInQr = async () => {
    setQrLoading(true);
    try {
      if (ecosystemSession) {
        const res = await createQrSignInSession({ ttlSeconds: 300 });
        setQrPayload(res.qrPayload);
      } else {
        throw new Error('Sign in to your Ecosystem account first to generate a QR sign-in code.');
      }
    } catch (err) {
      onActionResult({
        ok: false,
        module: 'auth',
        action: 'qr_token',
        message: err instanceof Error ? err.message : 'Failed to generate QR sign-in token.',
        data: {},
      });
    } finally {
      setQrLoading(false);
    }
  };

  const handleToggleAutoPair = async () => {
    if (!client || autoPair === null) return;
    setSecurityBusy(true);
    try {
      const res = await client.dispatchAction('diagnostics', 'set_auto_pair', {
        enabled: !autoPair,
      });
      onActionResult(res);
      if (res.ok) await loadSecurity();
    } finally {
      setSecurityBusy(false);
    }
  };

  const canSelfUpdate = platformFeatures.supportsSelfUpdateUI();
  const canUpdateServer = Boolean(client) && !isDemo;
  const agentUpdateStatus = getAgentUpdateStatus(agentVersion, updateInfo?.latestVersion);

  const navItems: { id: SettingsSection; label: string; icon: typeof Sun; badge?: boolean }[] = [
    { id: 'general', label: 'General & Account', icon: Settings },
    { id: 'servers', label: `Servers (${servers.length})`, icon: Server },
    { id: 'security', label: 'Agent Access & Hardening', icon: Lock },
    ...(canSelfUpdate || canUpdateServer
      ? [
          {
            id: 'updates' as const,
            label: 'Updates',
            icon: Download,
            badge: Boolean(updateInfo?.hasUpdate || agentUpdateStatus.hasUpdate),
          },
        ]
      : []),
    { id: 'about', label: 'About', icon: Info },
  ];

  return (
    <div className="space-y-5">
      <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-[#8B5CF6]/25 to-[#00F0FF]/20 text-[#8B5CF6] dark:text-[#00F0FF]">
            <Settings className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold tracking-tight text-ng-primary">App Settings</h2>
            <p className="text-xs text-ng-secondary">
              {canSelfUpdate
                ? 'Theme, account, Quick Phone Sign-In QR, servers, agent access & hardening, and updates'
                : 'Theme, account, Quick Phone Sign-In QR, servers, and agent access & hardening'}
            </p>
          </div>
        </div>
        <span className="glass-well rounded-full px-3 py-1 font-mono text-[11px] text-ng-muted">
          v{CURRENT_APP_VERSION} · {platformLabel}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left Navigation */}
        <div className="glass-panel rounded-2xl p-2.5 lg:col-span-3">
          <div className="flex gap-1.5 overflow-x-auto lg:flex-col lg:overflow-x-visible">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id)}
                  className={`flex shrink-0 items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 text-left text-xs font-semibold transition ${
                    active ? 'btn-neon' : 'text-ng-secondary hover:bg-[#8B5CF6]/10 hover:text-ng-primary'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <Icon className="h-4 w-4" />
                    {item.label}
                  </span>
                  {item.badge && (
                    <span className="h-2 w-2 rounded-full bg-[#FF2A85] shadow-[0_0_8px_#FF2A85]" />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Panel */}
        <div className="glass-panel rounded-2xl p-5 lg:col-span-9">
          {section === 'general' && (
            <div className="space-y-6">
              <div>
                <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-ng-muted">
                  Appearance & Theme
                </h3>
                <div className="grid grid-cols-3 gap-2.5">
                  {[
                    { id: 'light' as ThemePreference, label: 'Light', icon: Sun },
                    { id: 'dark' as ThemePreference, label: 'Dark', icon: Moon },
                    { id: 'system' as ThemePreference, label: 'System', icon: Monitor },
                  ].map((opt) => {
                    const Icon = opt.icon;
                    const active = themePreference === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onSelectTheme(opt.id)}
                        className={`flex flex-col items-center gap-2 rounded-xl border p-3.5 text-xs font-semibold transition ${
                          active
                            ? 'border-[#8B5CF6]/60 bg-[#8B5CF6]/15 text-ng-primary shadow-[0_0_16px_rgba(139,92,246,0.2)]'
                            : 'glass-well text-ng-secondary hover:text-ng-primary'
                        }`}
                      >
                        <Icon className={`h-4 w-4 ${active ? 'text-[#8B5CF6] dark:text-[#00F0FF]' : ''}`} />
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
                <p className="mt-2 text-[11px] text-ng-muted">
                  Currently rendering <span className="font-semibold text-ng-primary">{resolvedTheme}</span> mode.
                </p>
              </div>

              <div>
                <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-ng-muted">
                  Text Size
                </h3>
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                  {[
                    { id: 'system' as TextSizePreference, label: 'Follow System' },
                    { id: 'small' as TextSizePreference, label: 'Small' },
                    { id: 'default' as TextSizePreference, label: 'Default' },
                    { id: 'large' as TextSizePreference, label: 'Large' },
                    { id: 'xlarge' as TextSizePreference, label: 'Extra Large' },
                  ].map((opt) => {
                    const active = textSizePreference === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setTextSizePreference(opt.id);
                          if (ecosystemSession) {
                            void syncPreferences({ text_size: opt.id }).catch(() => {});
                          }
                        }}
                        className={`rounded-xl border p-3 text-xs font-semibold transition ${
                          active
                            ? 'border-[#8B5CF6]/60 bg-[#8B5CF6]/15 text-ng-primary shadow-[0_0_16px_rgba(139,92,246,0.2)]'
                            : 'glass-well text-ng-secondary hover:text-ng-primary'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
                <p className="mt-2 text-[11px] text-ng-muted">
                  Follow System uses your device's text size setting.
                </p>
              </div>

              <div>
                <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-ng-muted">
                  Ecosystem Cloud Sync (Supabase)
                </h3>
                {!ecosystemConfigured ? (
                  <div className="glass-well rounded-xl px-4 py-3 text-xs text-ng-muted">
                    Set <span className="font-mono text-ng-primary">VITE_SUPABASE_URL</span> and{' '}
                    <span className="font-mono text-ng-primary">VITE_SUPABASE_ANON_KEY</span> to enable unified sign-in, preference sync, and automatic Home Server discovery across companion apps.
                  </div>
                ) : ecosystemSession ? (
                  <div className="glass-well flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3 text-xs">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#00F0FF]/15 text-[#0284C7] dark:text-[#00F0FF]">
                        <Cloud className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <p className="truncate font-bold text-ng-primary">
                          {ecosystemSession.user?.email || ecosystemSession.user?.id}
                        </p>
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                          {activeServer && !isDemo && wsConnected
                            ? '• Live • Home Server Connected'
                            : '• Cloud Synced'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={ecoBusy}
                      onClick={async () => {
                        setEcoBusy(true);
                        try {
                          await ecosystemSignOut();
                          onEcosystemSessionChange?.(null);
                          onActionResult({
                            ok: true,
                            module: 'auth',
                            action: 'ecosystem_signout',
                            message: 'Signed out of Ecosystem account.',
                            data: {},
                          });
                        } catch (err) {
                          onActionResult({
                            ok: false,
                            module: 'auth',
                            action: 'ecosystem_signout',
                            message: err instanceof Error ? err.message : 'Sign-out failed',
                            data: {},
                          });
                        } finally {
                          setEcoBusy(false);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[#FF2A85]/35 bg-[#FF2A85]/12 px-3 py-1.5 text-xs font-semibold text-[#FF2A85] hover:bg-[#FF2A85]/20 disabled:opacity-50"
                    >
                      <LogOut className="h-3.5 w-3.5" /> Sign Out
                    </button>
                  </div>
                ) : (
                  <form
                    key={ecoRegister ? 'eco-signup' : 'eco-signin'}
                    method="post"
                    autoComplete="on"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      setEcoBusy(true);
                      try {
                        const res = ecoRegister
                          ? await ecosystemSignUp(ecoEmail, ecoPassword)
                          : await ecosystemSignIn(ecoEmail, ecoPassword);
                        if (res.session) {
                          onEcosystemSessionChange?.(res.session);
                          setEcoPassword('');
                          onActionResult({
                            ok: true,
                            module: 'auth',
                            action: 'ecosystem_signin',
                            message: `Signed in as ${res.user?.email || ecoEmail}. Home Server synced.`,
                            data: {},
                          });
                        } else if (ecoRegister) {
                          onActionResult({
                            ok: true,
                            module: 'auth',
                            action: 'ecosystem_signup',
                            message: 'Account created! Check your email to confirm, then sign in.',
                            data: {},
                          });
                          setEcoRegister(false);
                        }
                      } catch (err) {
                        onActionResult({
                          ok: false,
                          module: 'auth',
                          action: 'ecosystem_signin',
                          message: err instanceof Error ? err.message : 'Ecosystem sign-in failed',
                          data: {},
                        });
                      } finally {
                        setEcoBusy(false);
                      }
                    }}
                    className="glass-well space-y-3 rounded-xl p-4 text-xs"
                  >
                    <p className="text-ng-secondary">
                      Sign in once to sync your Home Server URL, theme, and text size across Power of Simple, Nocturne, and Music.
                    </p>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <input
                        name="email"
                        type="email"
                        inputMode="email"
                        autoComplete="username"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        required
                        value={ecoEmail}
                        onChange={(e) => setEcoEmail(e.target.value)}
                        placeholder="Email address"
                        className="glass-input rounded-xl px-3 py-2 text-xs"
                      />
                      <div className="relative">
                        <input
                          name={ecoRegister ? 'new-password' : 'password'}
                          type={showEcoPassword ? 'text' : 'password'}
                          autoComplete={ecoRegister ? 'new-password' : 'current-password'}
                          autoCapitalize="none"
                          autoCorrect="off"
                          spellCheck={false}
                          required
                          minLength={ecoRegister ? 8 : undefined}
                          value={ecoPassword}
                          onChange={(e) => setEcoPassword(e.target.value)}
                          placeholder={ecoRegister ? 'Password (8+ chars)' : 'Password'}
                          className="glass-input w-full rounded-xl py-2 pl-3 pr-9 text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => setShowEcoPassword((v) => !v)}
                          aria-label={showEcoPassword ? 'Hide password' : 'Show password'}
                          title={showEcoPassword ? 'Hide password' : 'Show password'}
                          className="absolute inset-y-0 right-0 flex items-center px-2.5 text-ng-muted transition hover:text-ng-primary"
                        >
                          {showEcoPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        </button>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setEcoRegister((v) => !v)}
                        className="text-[11px] font-medium text-ng-secondary hover:text-ng-primary"
                      >
                        {ecoRegister ? 'Have an account? Sign in' : 'New here? Create account'}
                      </button>
                      <button
                        type="submit"
                        disabled={ecoBusy}
                        className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
                      >
                        <LogIn className="h-3.5 w-3.5" />
                        {ecoBusy
                          ? ecoRegister
                            ? 'Creating...'
                            : 'Signing in...'
                          : ecoRegister
                            ? 'Create Account'
                            : 'Sign In'}
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {client && authUser?.role === 'admin' && (
                <div>
                  <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-ng-muted">
                    Media & Downloads Paths
                  </h3>
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      setPathsSaving(true);
                      try {
                        const dirs = mediaDirsInput
                          .split(/[\n,]+/)
                          .map((s) => s.trim())
                          .filter(Boolean);
                        const dl = downloadsDirInput.trim() || null;
                        await client.savePathSettings({ media_dirs: dirs, downloads_dir: dl });
                        onActionResult({
                          ok: true,
                          module: 'settings',
                          action: 'save_paths',
                          message: 'Saved media library and downloads paths.',
                          data: {},
                        });
                      } catch (err) {
                        onActionResult({
                          ok: false,
                          module: 'settings',
                          action: 'save_paths',
                          message: err instanceof Error ? err.message : 'Failed to save paths',
                          data: {},
                        });
                      } finally {
                        setPathsSaving(false);
                      }
                    }}
                    className="glass-well space-y-3 rounded-xl p-4 text-xs"
                  >
                    <div>
                      <label className="mb-1 block font-semibold text-ng-primary">
                        Downloads Folder (<span className="font-mono text-[11px]">POS_DOWNLOADS_DIR</span>)
                      </label>
                      <input
                        value={downloadsDirInput}
                        onChange={(e) => setDownloadsDirInput(e.target.value)}
                        placeholder="/data/media/Downloads"
                        className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block font-semibold text-ng-primary">
                        Media Library Folders (<span className="font-mono text-[11px]">POS_MEDIA_DIRS</span>, one per line)
                      </label>
                      <textarea
                        rows={3}
                        value={mediaDirsInput}
                        onChange={(e) => setMediaDirsInput(e.target.value)}
                        placeholder={'/data/media/Movies\n/data/media/TV\n/data/media/Anime'}
                        className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs"
                      />
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={pathsSaving}
                        className="btn-neon rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
                      >
                        {pathsSaving ? 'Saving...' : 'Save Paths'}
                      </button>
                    </div>
                  </form>
                </div>
              )}

              {(ecosystemSession || (authUser && client && activeServer && !isDemo)) && (
                <div>
                  <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-ng-muted">
                    Quick Phone Sign-In (QR Code)
                  </h3>
                  <div className="glass-well rounded-xl p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-semibold text-ng-primary">
                          Sign in on your phone without typing
                        </p>
                        <p className="mt-0.5 text-[11px] text-ng-muted">
                          Single-use, expires in 5 minutes.{' '}
                          {ecosystemSession
                            ? `Signs into Ecosystem (${ecosystemSession.user?.email || 'account'}) and discovers your Home Server automatically.`
                            : `Pairs & signs in as ${authUser?.username}.`}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={qrLoading}
                        onClick={generateQuickSignInQr}
                        className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
                      >
                        <QrCode className="h-3.5 w-3.5" />
                        {qrLoading ? 'Generating...' : qrPayload ? 'Regenerate QR' : 'Show Sign-In QR'}
                      </button>
                    </div>

                    {qrPayload && (
                      <div className="mt-4 flex flex-col items-center gap-3 border-t border-ng-subtle pt-4">
                        <div className="rounded-2xl bg-white p-3 shadow-md">
                          <QRCodeSVG value={qrPayload} size={192} />
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={async () => {
                              await navigator.clipboard.writeText(qrPayload);
                              setQrCopied(true);
                              setTimeout(() => setQrCopied(false), 1800);
                            }}
                            className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
                          >
                            {qrCopied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                            {qrCopied ? 'Copied Link' : 'Copy Sign-In Link'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setQrPayload(null)}
                            className="btn-glass rounded-xl px-3 py-1.5 text-xs font-semibold text-ng-muted"
                          >
                            Hide
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {section === 'servers' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs">
                  {wsConnected ? (
                    <>
                      <Wifi className="h-4 w-4 text-emerald-500 dark:text-emerald-400" />
                      <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                        Live Telemetry Connected
                      </span>
                    </>
                  ) : (
                    <>
                      <WifiOff className="h-4 w-4 text-ng-muted" />
                      <span className="text-ng-muted">Telemetry Offline</span>
                    </>
                  )}
                </div>
                <button
                  type="button"
                  onClick={onPairNewServer}
                  className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
                >
                  <Plus className="h-3.5 w-3.5" /> Pair New Server
                </button>
              </div>

              <div className="space-y-2.5">
                {servers.map((s) => {
                  const isActive = s.id === activeServerId;
                  return (
                    <div
                      key={s.id}
                      className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3.5 transition ${
                        isActive ? 'border-[#8B5CF6]/55 bg-[#8B5CF6]/12' : 'glass-well'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onSelectServer(s.id)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-bold text-ng-primary">{s.name}</span>
                          {isActive && (
                            <span className="rounded-full bg-[#00F0FF]/20 px-2 py-0.5 text-[10px] font-bold text-[#0284C7] dark:text-[#00F0FF]">
                              ACTIVE
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate font-mono text-[11px] text-ng-muted">{s.url}</p>
                      </button>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {s.url !== 'demo://local' && (
                          <button
                            type="button"
                            onClick={() => onEditServer(s)}
                            className="btn-glass rounded-lg p-2 text-ng-secondary hover:text-ng-primary"
                            title="Edit Server"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteServer(s)}
                          className="rounded-lg border border-[#FF2A85]/35 bg-[#FF2A85]/10 p-2 text-[#FF2A85] hover:bg-[#FF2A85]/20"
                          title="Remove Server"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
                {servers.length === 0 && (
                  <p className="py-6 text-center text-xs text-ng-muted">
                    No servers paired yet. Click Pair New Server above.
                  </p>
                )}
              </div>
            </div>
          )}

          {section === 'security' && (
            <div className="space-y-5">
              <div>
                <h3 className="text-sm font-bold text-ng-primary">Agent Access & Hardening</h3>
                <p className="text-xs text-ng-secondary">
                  Control pairing policy and API authentication
                </p>
              </div>

              {!client ? (
                <div className="glass-well rounded-xl p-6 text-center text-xs text-ng-muted">
                  Pair or select a server to manage Agent Access & Hardening.
                </div>
              ) : securityLoading && autoPair === null ? (
                <div className="glass-well rounded-xl p-6 text-center text-xs text-ng-secondary">
                  Loading Agent Access & Hardening...
                </div>
              ) : (
                <>
                  <div className="space-y-3 text-xs">
                    <div className="glass-well flex flex-wrap items-center justify-between gap-3 rounded-xl p-4">
                      <div>
                        <p className="text-sm font-semibold text-ng-primary">1-Click LAN Auto-Pairing</p>
                        <p className="mt-0.5 text-ng-secondary">
                          When enabled, devices on your network can pair automatically with just the server URL. Lock this after pairing your devices for maximum security.
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={securityBusy || autoPair === null}
                        onClick={handleToggleAutoPair}
                        className={`rounded-xl border px-4 py-2 text-xs font-semibold transition disabled:opacity-50 ${
                          autoPair
                            ? 'border-amber-500/40 bg-amber-500/15 text-amber-700 hover:bg-amber-500/25 dark:text-amber-300'
                            : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/25 dark:text-emerald-300'
                        }`}
                      >
                        {autoPair ? 'Enabled — Click to Lock Down' : 'Locked (Strict API Key Required)'}
                      </button>
                    </div>

                    <div className="glass-well flex items-center justify-between rounded-xl p-4">
                      <div>
                        <p className="text-sm font-semibold text-ng-primary">Bearer API Key Authentication</p>
                        <p className="mt-0.5 text-ng-secondary">
                          All API endpoints and WebSocket streams require a valid token.
                        </p>
                      </div>
                      <span className="rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-3 py-1 font-mono font-semibold text-emerald-600 dark:text-emerald-300">
                        Active
                      </span>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {(canSelfUpdate || canUpdateServer) && section === 'updates' && (
            <div className="space-y-4">
              {canSelfUpdate && (
                <>
                  <div className="glass-well flex flex-wrap items-center justify-between gap-3 rounded-xl p-4">
                    <div>
                      <span className="text-[11px] font-medium uppercase tracking-wider text-ng-muted">
                        Installed App ({platformLabel})
                      </span>
                      <p className="mt-0.5 font-mono text-base font-bold text-ng-primary">
                        v{CURRENT_APP_VERSION}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={checkingUpdate}
                      onClick={() => void onCheckUpdates()}
                      className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} />
                      {checkingUpdate ? 'Checking...' : 'Check for Updates'}
                    </button>
                  </div>

                  {updateError && (
                    <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-300">
                      {updateError}
                    </div>
                  )}

                  {updateInfo && (
                    <div className="glass-well rounded-xl p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          {updateInfo.hasUpdate ? (
                            <Sparkles className="h-4 w-4 text-[#00F0FF]" />
                          ) : (
                            <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                          )}
                          <h4 className="text-sm font-bold text-ng-primary">
                            {updateInfo.hasUpdate
                              ? `New App Version Available: v${updateInfo.latestVersion}`
                              : `App Is Up to Date (v${updateInfo.latestVersion})`}
                          </h4>
                        </div>
                        {updateInfo.publishedAt && (
                          <span className="font-mono text-[10px] text-ng-muted">
                            {new Date(updateInfo.publishedAt).toLocaleDateString()}
                          </span>
                        )}
                      </div>

                      <div className="mt-3 max-h-56 overflow-y-auto whitespace-pre-wrap rounded-xl border border-ng-subtle bg-black/20 p-3 text-xs leading-relaxed text-ng-secondary">
                        {updateInfo.releaseNotes}
                      </div>

                      {updateInfo.assetName && (
                        <p className="mt-2.5 truncate font-mono text-[11px] text-ng-muted">
                          Package: {updateInfo.assetName}
                        </p>
                      )}

                      {updateInfo.hasUpdate && (
                        <button
                          type="button"
                          disabled={installing}
                          onClick={handleInstallNow}
                          className="btn-neon mt-3.5 inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold disabled:opacity-50"
                        >
                          <Download className={`h-4 w-4 ${installing ? 'animate-bounce' : ''}`} />
                          {installing
                            ? `Downloading & Installing v${updateInfo.latestVersion}...`
                            : `Update App to v${updateInfo.latestVersion}`}
                        </button>
                      )}
                    </div>
                  )}
                </>
              )}

              {canUpdateServer && (
                <div className="glass-well rounded-xl p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <span className="text-[11px] font-medium uppercase tracking-wider text-ng-muted">
                        Server Agent Container
                      </span>
                      <p className="mt-0.5 font-mono text-base font-bold text-ng-primary">
                        {agentVersion ? `v${agentVersion}` : 'Connected'}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={updatingServer}
                      onClick={() => void handleUpdateServerContainer()}
                      className={`${
                        agentUpdateStatus.state === 'update_available' ? 'btn-neon font-bold' : 'btn-glass font-semibold'
                      } inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs disabled:opacity-50`}
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${updatingServer ? 'animate-spin' : ''}`} />
                      {updatingServer
                        ? 'Updating Server...'
                        : agentUpdateStatus.state === 'update_available' && agentUpdateStatus.latestVersion
                          ? `Update Server to v${agentUpdateStatus.latestVersion}`
                          : agentUpdateStatus.state === 'up_to_date'
                            ? 'Re-pull Latest'
                            : 'Update Server Container'}
                    </button>
                  </div>

                  {agentUpdateStatus.state === 'up_to_date' && (
                    <div className="mt-3 flex items-center gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-2">
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                      <span className="text-xs font-semibold text-ng-primary">
                        Server Agent Is Up to Date (v{agentUpdateStatus.currentVersion})
                      </span>
                    </div>
                  )}

                  {agentUpdateStatus.state === 'update_available' && agentUpdateStatus.latestVersion && (
                    <div className="mt-3 flex items-center gap-2 rounded-xl border border-[#8B5CF6]/45 bg-[#8B5CF6]/10 px-3 py-2">
                      <Sparkles className="h-4 w-4 shrink-0 text-[#00F0FF]" />
                      <span className="text-xs font-semibold text-ng-primary">
                        New Server Version Available: v{agentUpdateStatus.latestVersion}
                        {agentUpdateStatus.currentVersion ? ` (Installed: v${agentUpdateStatus.currentVersion})` : ''}
                      </span>
                    </div>
                  )}

                  {agentUpdateStatus.state === 'unknown' && canSelfUpdate && (
                    <p className="mt-2.5 text-xs text-ng-muted">
                      {checkingUpdate
                        ? 'Checking latest server release...'
                        : 'Latest server version status unavailable — click Check for Updates above to compare.'}
                    </p>
                  )}

                  <p className="mt-2 text-xs text-ng-muted">
                    Pulls the latest Power of Simple agent image and recreates your server container with the same volumes, ports, and environment. Brief disconnect (~5–15s) while restarting.
                  </p>
                </div>
              )}
            </div>
          )}

          {section === 'about' && (
            <div className="space-y-3 text-xs">
              <div className="glass-well space-y-2 rounded-xl p-4">
                <div className="flex justify-between gap-2">
                  <span className="text-ng-muted">Application</span>
                  <span className="font-semibold text-ng-primary">Power of Simple</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-ng-muted">Version</span>
                  <span className="font-mono font-semibold text-ng-primary">v{CURRENT_APP_VERSION}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-ng-muted">pos-agent</span>
                  <span className="font-mono font-semibold text-ng-primary">
                    {agentVersion ? `v${agentVersion}` : 'Not connected'}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-ng-muted">Platform</span>
                  <span className="font-semibold text-ng-primary">{platformLabel}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-ng-muted">Channel</span>
                  <span className="font-mono font-semibold text-ng-primary">{getDistChannel()}</span>
                </div>
              </div>

              <div className="glass-well space-y-2.5 rounded-xl p-4">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <div className="font-semibold text-ng-primary">Support Diagnostics</div>
                    <div className="text-[11px] text-ng-muted">
                      Copies app/agent versions, platform, enabled modules, and recent errors with API keys, tokens, and hostnames redacted.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      const extraSecrets = servers.flatMap((s) => [s.url, s.apiKey]).filter(Boolean);
                      const text = buildSupportDiagnostics({
                        appVersion: CURRENT_APP_VERSION,
                        agentVersion,
                        platform: getAppPlatform(),
                        distChannel: getDistChannel(),
                        enabledModules,
                        extraSecrets,
                      });
                      try {
                        if (navigator.clipboard?.writeText) {
                          await navigator.clipboard.writeText(text);
                        } else {
                          const ta = document.createElement('textarea');
                          ta.value = text;
                          ta.style.position = 'fixed';
                          ta.style.opacity = '0';
                          document.body.appendChild(ta);
                          ta.select();
                          document.execCommand('copy');
                          document.body.removeChild(ta);
                        }
                        setDiagCopied(true);
                        setTimeout(() => setDiagCopied(false), 2000);
                        onActionResult({
                          ok: true,
                          module: 'diagnostics',
                          action: 'copy_support_diagnostics',
                          message: 'Redacted support diagnostics copied to clipboard.',
                          data: {},
                        });
                      } catch {
                        onActionResult({
                          ok: false,
                          module: 'diagnostics',
                          action: 'copy_support_diagnostics',
                          message: 'Unable to copy support diagnostics to clipboard.',
                          data: {},
                        });
                      }
                    }}
                    className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl border border-[#8B5CF6]/40 bg-[#8B5CF6]/15 px-3 py-2 text-xs font-semibold text-[#C4B5FD] hover:bg-[#8B5CF6]/25"
                  >
                    {diagCopied ? <Check className="h-3.5 w-3.5 text-[#10B981]" /> : <Copy className="h-3.5 w-3.5" />}
                    {diagCopied ? 'Copied!' : 'Copy Support Diagnostics'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
      <ConfirmModal
        open={Boolean(confirmDeleteServer)}
        title="Remove Server Profile"
        description={
          <>
            Remove <strong className="text-ng-primary">{confirmDeleteServer?.name}</strong> from
            this device&apos;s saved servers?
          </>
        }
        target={confirmDeleteServer ? `${confirmDeleteServer.name} (${confirmDeleteServer.url})` : undefined}
        confirmLabel="Remove Server"
        busyLabel="Removing..."
        onCancel={() => setConfirmDeleteServer(null)}
        onConfirm={() => {
          if (!confirmDeleteServer) return;
          onDeleteServer(confirmDeleteServer.id);
          setConfirmDeleteServer(null);
        }}
      />
    </div>
  );
}
