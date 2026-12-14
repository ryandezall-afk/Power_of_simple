import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  Box,
  CheckCircle2,
  ChevronDown,
  Download,
  HardDrive,
  LayoutDashboard,
  LogIn,
  LogOut,
  Pencil,
  Plus,
  RefreshCw,
  Settings,
  Shield,
  Sparkles,
  Trash2,
  User,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { AgentClient, isUnreachableError, normalizeAgentUrl } from './lib/api';
import { LiveConnectionManager } from './lib/liveConnection';
import { DemoAgentClient } from './lib/demoClient';
import {
  generateId,
  loadActiveServerId,
  loadServers,
  parsePairingPayload,
  saveActiveServerId,
  saveServers,
} from './lib/storage';
import { useTheme, type ThemePreference } from './lib/theme';
import { applyTextSize, saveTextSize, type TextSizePreference } from './lib/textSize';
import {
  claimQrSignInSession,
  getLinkedServers,
  getProfile,
  getSession,
  handleAuthCallbackFromUrl,
  initPowerOfSimpleEcosystem,
  isEcosystemConfigured,
  onAuthStateChange,
  parseEcosystemQrPayload,
  removeUserServer,
  setCachedEcosystemAccessToken,
  signOut as ecosystemSignOut,
  syncPreferences,
  upsertUserServer,
  type Session as EcosystemSession,
} from './lib/ecosystem';
import { useBackHandler, useEscapeKey } from './lib/useEscapeKey';
import { isNativeTauriApp, platformFeatures } from './lib/platform';
import {
  checkForAppUpdate,
  CURRENT_APP_VERSION,
  getAgentUpdateStatus,
  type AppUpdateInfo,
} from './lib/updates';
import type {
  ActionResult,
  ActivityEvent,
  AuthStatusResponse,
  CapabilitiesResponse,
  DownloadItem,
  OverviewResponse,
  ServerProfile,
} from './types';
import { PairingModal } from './components/modals/PairingModal';
import { LazyQrScannerModal } from './components/modals/LazyQrScannerModal';
import { SetupWizard } from './components/ui/SetupWizard';
import type { SettingsSection } from './components/views/SettingsView';

const SettingsView = lazy(() =>
  import('./components/views/SettingsView').then((m) => ({ default: m.SettingsView }))
);
import { LoginView } from './components/views/LoginView';
import { DashboardView } from './components/views/DashboardView';
import { AppsView } from './components/views/AppsView';
import { StorageView } from './components/views/StorageView';
import { DownloadsView } from './components/views/DownloadsView';
import { SecurityView } from './components/views/SecurityView';

const MODULE_ICONS: Record<string, typeof Box> = {
  apps: Box,
  storage: HardDrive,
  downloads: ArrowDownToLine,
  diagnostics: Shield,
};

const MODULE_SHORT_LABELS: Record<string, string> = {
  overview: 'Home',
  apps: 'Apps',
  storage: 'Storage',
  downloads: 'Queue',
  diagnostics: 'Security',
  settings: 'Settings',
};

export function App() {
  const { preference: themePreference, setPreference: setThemePreferenceLocal, resolvedTheme } = useTheme();
  const [ecosystemSession, setEcosystemSession] = useState<EcosystemSession | null>(null);
  const [authCallbackState, setAuthCallbackState] = useState<'idle' | 'processing' | 'error'>(() => {
    if (typeof window === 'undefined') return 'idle';
    const { search, hash } = window.location;
    const sp = new URLSearchParams(search);
    const hp = new URLSearchParams(hash.replace(/^#/, ''));
    if (
      sp.has('code') ||
      hp.has('access_token') ||
      sp.has('error_description') ||
      hp.has('error_description') ||
      sp.has('error') ||
      hp.has('error')
    ) {
      return 'processing';
    }
    return 'idle';
  });
  const [authCallbackError, setAuthCallbackError] = useState<string | null>(null);
  const [servers, setServers] = useState<ServerProfile[]>(() => loadServers());
  const [activeId, setActiveId] = useState<string | null>(() => {
    const saved = loadActiveServerId();
    const list = loadServers();
    if (saved && list.some((s) => s.id === saved)) return saved;
    return list[0]?.id ?? null;
  });

  const [pairingOpen, setPairingOpen] = useState(false);
  const [welcomeScannerOpen, setWelcomeScannerOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('general');
  const [editingServer, setEditingServer] = useState<ServerProfile | null>(null);
  const [mobileServerMenuOpen, setMobileServerMenuOpen] = useState(false);
  const [authState, setAuthState] = useState<AuthStatusResponse | null>(null);
  const [serverClaimStatus, setServerClaimStatus] = useState<{
    claimed: boolean;
    supabase_auth_enabled?: boolean;
    server_name?: string;
  } | null>(null);
  const [claimingServer, setClaimingServer] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [caps, setCaps] = useState<CapabilitiesResponse | null>(null);
  const [agentVersion, setAgentVersion] = useState<string | null>(null);
  const [connError, setConnError] = useState<string | null>(null);
  const [serverUnreachable, setServerUnreachable] = useState(false);
  const [retryingConnection, setRetryingConnection] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [wsConnected, setWsConnected] = useState(false);
  const [liveDownloads, setLiveDownloads] = useState<DownloadItem[] | null>(null);
  const [liveSystem, setLiveSystem] = useState<{
    cpu: OverviewResponse['cpu'];
    memory: OverviewResponse['memory'];
  } | null>(null);
  const [liveEvents, setLiveEvents] = useState<ActivityEvent[]>([]);
  const [activeTab, setActiveTab] = useState<string>('overview');
  const [toast, setToast] = useState<{ ok: boolean; msg: string } | null>(null);
  const [updateInfo, setUpdateInfo] = useState<AppUpdateInfo | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  const canSelfUpdate = platformFeatures.supportsSelfUpdateUI();

  useBackHandler(activeTab !== 'overview', () => setActiveTab('overview'), {
    escape: false,
    isOverlay: false,
  });
  useEscapeKey(mobileServerMenuOpen, () => setMobileServerMenuOpen(false));

  const openSettings = (initial: SettingsSection = 'general') => {
    setSettingsSection(initial === 'updates' && !canSelfUpdate ? 'general' : initial);
    setActiveTab('settings');
  };

  useEffect(() => {
    if (!canSelfUpdate) return;
    checkForAppUpdate().then(({ info, error }) => {
      if (info) setUpdateInfo(info);
      if (error) setUpdateError(error);
    });
  }, [canSelfUpdate]);

  const handleManualUpdateCheck = async () => {
    if (!canSelfUpdate) return;
    setCheckingUpdate(true);
    setUpdateError(null);
    try {
      const { info, error } = await checkForAppUpdate();
      if (error) setUpdateError(error);
      if (info) {
        setUpdateInfo(info);
        setUpdateDismissed(false);
      }
    } finally {
      setCheckingUpdate(false);
    }
  };

  const setThemePreference = (pref: ThemePreference) => {
    setThemePreferenceLocal(pref);
    if (ecosystemSession) {
      void syncPreferences({ theme_preference: pref }).catch(() => {});
    }
  };

  useEffect(() => {
    initPowerOfSimpleEcosystem();
    if (!isEcosystemConfigured()) {
      setAuthCallbackState('idle');
      return;
    }

    let cancelled = false;
    void (async () => {
      try {
        const cb = await handleAuthCallbackFromUrl();
        if (cancelled) return;
        if (cb.handled) {
          if (cb.error) {
            setAuthCallbackError(cb.error);
            setAuthCallbackState('error');
          } else if (cb.session) {
            setCachedEcosystemAccessToken(cb.session.access_token);
            setEcosystemSession(cb.session);
            setRetryNonce((n) => n + 1);
            setAuthCallbackState('idle');
            showToast({
              ok: true,
              module: 'auth',
              action: 'ecosystem_confirmed',
              message: 'Account confirmed — signed in.',
              data: {},
            });
          } else {
            setAuthCallbackState('idle');
          }
          return;
        }
      } catch (err) {
        if (!cancelled && authCallbackState === 'processing') {
          setAuthCallbackError(
            err instanceof Error ? err.message : 'Unable to complete email confirmation.'
          );
          setAuthCallbackState('error');
          return;
        }
      }

      const session = await getSession().catch(() => null);
      if (cancelled) return;
      setCachedEcosystemAccessToken(session?.access_token ?? null);
      setEcosystemSession(session);
      setAuthCallbackState('idle');
      if (session) {
        setRetryNonce((n) => n + 1);
      }
    })();

    const unsubscribe = onAuthStateChange((_event, session) => {
      setCachedEcosystemAccessToken(session?.access_token ?? null);
      setEcosystemSession(session);
      setRetryNonce((n) => n + 1);
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!ecosystemSession) return;
    let cancelled = false;

    // 1. Pull shared profile preferences (theme + text size) across apps
    void getProfile()
      .then((profile) => {
        if (cancelled || !profile) return;
        if (
          profile.theme_preference === 'system' ||
          profile.theme_preference === 'light' ||
          profile.theme_preference === 'dark'
        ) {
          setThemePreferenceLocal(profile.theme_preference);
        }
        if (
          profile.text_size === 'system' ||
          profile.text_size === 'small' ||
          profile.text_size === 'default' ||
          profile.text_size === 'large' ||
          profile.text_size === 'xlarge'
        ) {
          applyTextSize(profile.text_size as TextSizePreference);
          saveTextSize(profile.text_size as TextSizePreference);
        }
      })
      .catch(() => {});

    // 2. Discover linked Home Servers from user_servers (and publish local active server if not in cloud yet)
    void getLinkedServers()
      .then((remoteServers) => {
        if (cancelled) return;
        const currentReal = servers.find((s) => s.id === activeId && s.url !== 'demo://local');
        if (remoteServers.length > 0) {
          let discoveredPrimaryId: string | null = null;
          let shouldSwitchActive = false;
          setServers((prev) => {
            const next = [...prev.filter((s) => s.url !== 'demo://local')];
            for (const remote of remoteServers) {
              const cleanRemote = normalizeAgentUrl(remote.server_url);
              const existing = next.find((s) => normalizeAgentUrl(s.url) === cleanRemote);
              if (!existing) {
                const created: ServerProfile = {
                  id: generateId(),
                  name: remote.server_name || 'My Home Server',
                  url: cleanRemote,
                  apiKey: '',
                  createdAt: Date.now(),
                };
                next.push(created);
                if (!discoveredPrimaryId || remote.is_primary) {
                  discoveredPrimaryId = created.id;
                }
              } else if (remote.is_primary || !discoveredPrimaryId) {
                discoveredPrimaryId = existing.id;
              }
            }
            if (!activeId || !next.some((s) => s.id === activeId)) {
              shouldSwitchActive = true;
            }
            return next;
          });
          if (shouldSwitchActive && discoveredPrimaryId) {
            setActiveId(discoveredPrimaryId);
          }
          // If the user is already connected to a real local server not yet in user_servers, link it too
          if (currentReal) {
            const cleanLocal = normalizeAgentUrl(currentReal.url);
            const alreadyLinked = remoteServers.some(
              (r) => normalizeAgentUrl(r.server_url) === cleanLocal
            );
            if (!alreadyLinked) {
              void upsertUserServer({
                server_name: currentReal.name,
                server_url: cleanLocal,
                is_primary: true,
              }).catch(() => {});
            }
          }
        } else if (currentReal) {
          void upsertUserServer({
            server_name: currentReal.name,
            server_url: normalizeAgentUrl(currentReal.url),
            is_primary: true,
          }).catch(() => {});
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ecosystemSession?.user?.id]);

  const activeServer = useMemo(
    () => servers.find((s) => s.id === activeId) ?? null,
    [servers, activeId]
  );

  const isDemo = activeServer?.url === 'demo://local';

  const client = useMemo(() => {
    if (!activeServer) return null;
    return isDemo ? (new DemoAgentClient() as unknown as AgentClient) : new AgentClient(activeServer);
  }, [activeServer, isDemo]);

  useEffect(() => {
    saveServers(servers);
  }, [servers]);

  useEffect(() => {
    saveActiveServerId(activeId);
  }, [activeId]);

  useEffect(() => {
    if (servers.length > 0) return;
    if (isNativeTauriApp() || window.location.port === '1420') return;
    AgentClient.autoPair(window.location.origin)
      .then((paired) => {
        handleSaveServer({
          id: generateId(),
          name: paired.server_name || 'Home Server',
          url: window.location.origin,
          apiKey: paired.api_key,
          createdAt: Date.now(),
        });
      })
      .catch(() => {
        // Ignore if not served by an agent
      });
  }, []);

  useEffect(() => {
    if (!activeServer || isDemo) {
      setServerUnreachable(false);
      return;
    }
    const targetBase = activeServer.url.replace(/\/+$/, '');
    return AgentClient.subscribeReachability((baseUrl, reachable) => {
      if (baseUrl === targetBase) {
        setServerUnreachable(!reachable);
        if (reachable) {
          setConnError(null);
        }
      }
    });
  }, [activeServer, isDemo]);

  useEffect(() => {
    if (!activeServer || isDemo) return;
    const handleOffline = () => {
      setWsConnected(false);
    };
    window.addEventListener('offline', handleOffline);
    return () => window.removeEventListener('offline', handleOffline);
  }, [activeServer, isDemo]);

  const handleRetryConnection = async () => {
    if (!client || isDemo) return;
    setRetryingConnection(true);
    try {
      await client.health();
      setServerUnreachable(false);
      setConnError(null);
      setRetryNonce((n) => n + 1);
    } catch (err) {
      if (isUnreachableError(err)) {
        setServerUnreachable(true);
      }
      setConnError(err instanceof Error ? err.message : 'Unable to reach server');
    } finally {
      setRetryingConnection(false);
    }
  };

  useEffect(() => {
    if (!client) {
      setAuthState(null);
      setServerClaimStatus(null);
      setClaimError(null);
      setCaps(null);
      setAgentVersion(null);
      setConnError(null);
      setServerUnreachable(false);
      return;
    }
    let cancelled = false;
    setConnError(null);
    setClaimError(null);
    client
      .health()
      .then((h) => {
        if (!cancelled && h?.version) setAgentVersion(h.version);
      })
      .catch(() => {
        if (!cancelled) setAgentVersion(null);
      });
    if (!isDemo) {
      client
        .claimStatus()
        .then((cs) => {
          if (!cancelled) setServerClaimStatus(cs);
        })
        .catch(() => {
          if (!cancelled) setServerClaimStatus({ claimed: true });
        });
    } else {
      setServerClaimStatus({ claimed: true });
    }
    client
      .authStatus()
      .then((st) => {
        if (!cancelled) setAuthState(st);
      })
      .catch(() => {
        if (!cancelled) setAuthState({ initialized: false, authenticated: false, user: null });
      });

    client
      .capabilities()
      .then((res) => {
        if (cancelled) return;
        setCaps(res);
        setServerUnreachable(false);
        const enabled = res.modules.filter((m) => m.enabled && m.configured);
        if (activeTab !== 'overview' && activeTab !== 'settings' && enabled.length > 0 && !enabled.some((m) => m.id === activeTab)) {
          setActiveTab('overview');
        }
      })
      .catch(async (err) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : 'Unable to reach server';
        if (isUnreachableError(err)) {
          setServerUnreachable(true);
        }
        if (msg.includes('401') && activeServer && !isDemo) {
          // HTTP 401 on a protected endpoint means authentication is required — show LoginView, not a connection error.
          if (!cancelled) {
            setAuthState((prev) =>
              prev ? { ...prev, authenticated: false, user: null } : { initialized: true, authenticated: false, user: null }
            );
          }
          return;
        }
        if (!cancelled) {
          setConnError(msg);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [client, retryNonce]);

  useEffect(() => {
    if (!client || isDemo) {
      setWsConnected(isDemo);
      return;
    }
    const manager = new LiveConnectionManager({
      url: client.eventsWebSocketUrl(),
      onStatusChange: (connected) => setWsConnected(connected),
      onRefreshNeeded: () => setRetryNonce((n) => n + 1),
      onMessage: (raw) => {
        if (!raw || typeof raw !== 'object') return;
        const msg = raw as Record<string, unknown>;
        if (msg.type === 'telemetry.tick') {
          const data = msg.data as
            | { downloads?: DownloadItem[]; system?: { cpu: OverviewResponse['cpu']; memory: OverviewResponse['memory'] } }
            | undefined;
          if (Array.isArray(data?.downloads)) {
            setLiveDownloads(data.downloads);
          }
          if (data?.system?.cpu && data?.system?.memory) {
            setLiveSystem(data.system);
          }
        } else if (msg.type === 'module.action' && msg.id) {
          setLiveEvents((prev) => [msg as unknown as ActivityEvent, ...prev].slice(0, 20));
        }
      },
    });

    manager.start();
    return () => {
      manager.stop();
    };
  }, [client, isDemo]);

  const showToast = (res: ActionResult) => {
    setToast({ ok: res.ok, msg: res.message });
    window.setTimeout(() => setToast(null), 3500);
  };

  const handleSaveServer = (profile: ServerProfile) => {
    const isReal = profile.url !== 'demo://local';
    setServers((prev) => {
      const cleaned = isReal ? prev.filter((s) => s.url !== 'demo://local') : prev;
      const exists = cleaned.some((s) => s.id === profile.id);
      return exists
        ? cleaned.map((s) => (s.id === profile.id ? profile : s))
        : [...cleaned, profile];
    });
    setActiveId(profile.id);
    if (isReal && ecosystemSession) {
      void upsertUserServer({
        server_name: profile.name,
        server_url: profile.url,
        is_primary: true,
      }).catch(() => {});
    }
  };

  const handleQrScanSignIn = async (rawPayload: string) => {
    // 1. Check unified Ecosystem QR Sign-In (pos://ecosystem-signin?code=...&k=...)
    const ecoQr = parseEcosystemQrPayload(rawPayload);
    if (ecoQr) {
      const { session, user } = await claimQrSignInSession(rawPayload);
      setCachedEcosystemAccessToken(session?.access_token ?? null);
      setEcosystemSession(session);
      setRetryNonce((n) => n + 1);
      showToast({
        ok: true,
        module: 'auth',
        action: 'qr_login',
        message: `Signed in to Ecosystem as ${user?.email || 'your account'} via QR code`,
        data: {},
      });
      return;
    }

    // 2. Fallback to legacy local server QR pairing/sign-in
    const parsed = parsePairingPayload(rawPayload);
    if (!parsed) {
      throw new Error('Unrecognized QR sign-in code.');
    }
    const cleanUrl = normalizeAgentUrl(parsed.url);
    const existing = servers.find((s) => normalizeAgentUrl(s.url) === cleanUrl);
    let resolvedApiKey = parsed.apiKey || existing?.apiKey || '';
    let resolvedName = parsed.name || existing?.name || 'Home Server';
    const nextClient = new AgentClient({ url: cleanUrl, apiKey: resolvedApiKey });
    if (parsed.qrToken) {
      const loginRes = await nextClient.authQrLogin(parsed.qrToken);
      if (!resolvedApiKey) {
        try {
          const paired = await AgentClient.autoPair(cleanUrl);
          resolvedApiKey = paired.api_key;
          if (!parsed.name && paired.server_name) {
            resolvedName = paired.server_name;
          }
        } catch {
          // Auto-pair may be disabled; session token still authenticates requests.
        }
      }
      const profile: ServerProfile = {
        id: existing?.id ?? generateId(),
        name: resolvedName,
        url: cleanUrl,
        apiKey: resolvedApiKey,
        createdAt: existing?.createdAt ?? Date.now(),
      };
      handleSaveServer(profile);
      setAuthState({ initialized: true, authenticated: true, user: loginRes.user });
      showToast({
        ok: true,
        module: 'auth',
        action: 'qr_login',
        message: `Signed in as ${loginRes.user.username} via QR code`,
        data: {},
      });
    } else {
      const profile: ServerProfile = {
        id: existing?.id ?? generateId(),
        name: resolvedName,
        url: cleanUrl,
        apiKey: resolvedApiKey,
        createdAt: existing?.createdAt ?? Date.now(),
      };
      handleSaveServer(profile);
      showToast({
        ok: true,
        module: 'servers',
        action: 'pair',
        message: `Paired server '${profile.name}'.`,
        data: {},
      });
    }
  };

  const handleExitDemo = () => {
    const realServers = servers.filter((s) => s.url !== 'demo://local');
    setServers(realServers);
    if (realServers.length > 0) {
      setActiveId(realServers[0].id);
    } else {
      setActiveId(null);
      setEditingServer(null);
      setPairingOpen(true);
    }
  };

  const handleActivateDemo = () => {
    const demoProfile: ServerProfile = {
      id: 'demo-server',
      name: 'Home Server (Demo)',
      url: 'demo://local',
      apiKey: 'demo',
      createdAt: Date.now(),
    };
    handleSaveServer(demoProfile);
  };

  const handleClaimServer = async () => {
    if (!client || !activeServer || isDemo) return;
    setClaimingServer(true);
    setClaimError(null);
    try {
      const res = await client.claimServer();
      const canonicalName = res.server_name || activeServer.name;
      const canonicalUrl = normalizeAgentUrl(activeServer.url);
      setServerClaimStatus({
        claimed: true,
        supabase_auth_enabled: true,
        server_name: canonicalName,
      });
      setConnError(null);

      // Update local server profile with canonical name/URL
      setServers((prev) =>
        prev.map((s) =>
          s.id === activeServer.id
            ? { ...s, name: canonicalName, url: canonicalUrl }
            : s
        )
      );

      let cloudLinked = false;
      let cloudLinkError: string | null = null;
      if (ecosystemSession) {
        try {
          await upsertUserServer({
            server_name: canonicalName,
            server_url: canonicalUrl,
            is_primary: true,
          });
          cloudLinked = true;
        } catch (linkErr) {
          cloudLinkError =
            linkErr instanceof Error ? linkErr.message : 'Unable to sync server to Ecosystem cloud.';
        }
        if (ecosystemSession.user) {
          setAuthState({
            initialized: true,
            authenticated: true,
            user: {
              id: ecosystemSession.user.id,
              username: ecosystemSession.user.email || ecosystemSession.user.id,
              role: 'admin',
            },
          });
        }
      }
      showToast({
        ok: true,
        module: 'auth',
        action: 'claim_server',
        message: cloudLinked
          ? `Claimed '${canonicalName}' and linked to your ecosystem account.`
          : cloudLinkError
            ? `Claimed '${canonicalName}' on server, but cloud sync failed: ${cloudLinkError}`
            : `Claimed '${canonicalName}'.`,
        data: {},
      });
      setRetryNonce((n) => n + 1);
    } catch (err) {
      setClaimError(err instanceof Error ? err.message : 'Failed to claim Home Server.');
    } finally {
      setClaimingServer(false);
    }
  };

  const handleDeleteServer = (id: string) => {
    const target = servers.find((s) => s.id === id);
    if (target && target.url !== 'demo://local' && ecosystemSession) {
      void removeUserServer(target.url).catch(() => {});
    }
    setServers((prev) => {
      const next = prev.filter((s) => s.id !== id);
      if (activeId === id) {
        setActiveId(next[0]?.id ?? null);
      }
      return next;
    });
  };

  const visibleModules = useMemo(() => {
    const enabled = (caps?.modules ?? []).filter((m) => m.enabled && m.configured);
    const hasApps = enabled.some((m) => m.id === 'docker' || m.id === 'custom');
    const list: { id: string; name: string }[] = [];
    if (hasApps) list.push({ id: 'apps', name: 'Apps & Containers' });
    for (const m of enabled) {
      if (m.id === 'docker' || m.id === 'custom') continue;
      list.push({
        id: m.id,
        name: m.id === 'diagnostics' ? 'VPN & Security' : m.name,
      });
    }
    return list;
  }, [caps]);

  const navItems = useMemo(
    () => [
      { id: 'overview', name: 'Dashboard', icon: LayoutDashboard },
      ...visibleModules.map((mod) => ({
        id: mod.id,
        name: mod.name,
        icon: MODULE_ICONS[mod.id] ?? Box,
      })),
      { id: 'settings', name: 'Settings', icon: Settings },
    ],
    [visibleModules]
  );

  // Hide mobile top bar on scroll down, reveal on scroll up (threshold + always visible near top for iOS bounce)
  const [topBarHidden, setTopBarHidden] = useState(false);
  const lastScrollY = useRef(0);
  useEffect(() => {
    const THRESHOLD = 10;
    const TOP_ZONE = 8;
    let ticking = false;
    const update = () => {
      ticking = false;
      const y = window.scrollY || document.documentElement.scrollTop || 0;
      if (y <= TOP_ZONE) {
        // At top or iOS rubber-band overscroll (negative y): always visible
        setTopBarHidden(false);
        lastScrollY.current = Math.max(y, 0);
        return;
      }
      const maxY = document.documentElement.scrollHeight - window.innerHeight;
      if (y > maxY) return; // bottom overscroll bounce: ignore
      const delta = y - lastScrollY.current;
      if (Math.abs(delta) < THRESHOLD) return;
      setTopBarHidden(delta > 0);
      lastScrollY.current = y;
    };
    const onScroll = () => {
      if (!ticking) {
        ticking = true;
        window.requestAnimationFrame(update);
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <div className="neon-bg flex min-h-dvh flex-col text-ng-primary md:flex-row">
      {/* ==================== MOBILE TOP BAR (< md) ==================== */}
      <div className="mobile-top-bar sticky top-0 z-30 md:hidden" data-hidden={topBarHidden}>
        <header className="glass-nav safe-top-header flex items-center justify-between gap-2 border-b pb-3">
          <button
            type="button"
            onClick={() => setActiveTab('overview')}
            title="Dashboard"
            className="flex min-w-0 items-center gap-2.5 text-left transition active:scale-[0.98]"
          >
            <div className="relative h-9 w-9 shrink-0">
              <img
                src="/logo.png"
                alt="Power of Simple"
                className="h-9 w-9 rounded-xl shadow-[0_0_16px_rgba(139,92,246,0.5)]"
              />
              {canSelfUpdate && updateInfo?.hasUpdate && (
                <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-[#FF2A85] ring-2 ring-[#0B0D19]" />
              )}
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-bold tracking-tight text-ng-primary">
                Power of Simple
              </h1>
              <div className="flex items-center gap-1.5 text-[11px]">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    wsConnected
                      ? 'bg-emerald-400 shadow-[0_0_8px_#10B981]'
                      : 'bg-slate-400 dark:bg-slate-600'
                  }`}
                />
                <span className={wsConnected ? 'font-medium text-emerald-500 dark:text-emerald-400' : 'text-ng-muted'}>
                  {wsConnected ? 'Live' : 'Offline'}
                </span>
              </div>
            </div>
          </button>

          {servers.length > 0 && (
            <button
              type="button"
              onClick={() => setMobileServerMenuOpen((v) => !v)}
              className="btn-glass inline-flex max-w-[165px] shrink-0 items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold"
            >
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  wsConnected ? 'bg-emerald-400 shadow-[0_0_6px_#10B981]' : 'bg-slate-400'
                }`}
              />
              <span className="truncate">{activeServer?.name ?? 'Servers'}</span>
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ng-muted" />
            </button>
          )}
        </header>

        {/* Mobile Server Fleet Dropdown Drawer */}
        {mobileServerMenuOpen && servers.length > 0 && (
          <div className="glass-nav border-b px-4 py-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-ng-muted">
                Server Fleet ({servers.length})
              </p>
              <button
                type="button"
                onClick={() => {
                  setMobileServerMenuOpen(false);
                  setEditingServer(null);
                  setPairingOpen(true);
                }}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#8B5CF6] dark:text-[#00F0FF]"
              >
                <Plus className="h-3 w-3" /> Pair Server
              </button>
            </div>
          <div className="space-y-1.5">
            {servers.map((s) => {
              const selected = s.id === activeId;
              return (
                <div
                  key={s.id}
                  className={`flex items-center justify-between rounded-xl px-3 py-2 text-xs transition ${
                    selected
                      ? 'border border-[#8B5CF6]/50 bg-[#8B5CF6]/15 text-ng-primary shadow-[0_0_12px_rgba(139,92,246,0.2)]'
                      : 'glass-well text-ng-secondary'
                  }`}
                >
                  <button
                    onClick={() => {
                      setActiveId(s.id);
                      setMobileServerMenuOpen(false);
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        selected ? 'bg-emerald-400 shadow-[0_0_8px_#10B981]' : 'bg-slate-400/60'
                      }`}
                    />
                    <div className="min-w-0">
                      <span className="block truncate font-semibold">{s.name}</span>
                      <span className="block truncate font-mono text-[10px] text-ng-muted">{s.url}</span>
                    </div>
                  </button>
                  <div className="ml-2 flex items-center gap-1">
                    <button
                      onClick={() => {
                        setEditingServer(s);
                        setPairingOpen(true);
                        setMobileServerMenuOpen(false);
                      }}
                      className="rounded-lg p-1.5 text-ng-muted hover:text-ng-primary"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      onClick={() => handleDeleteServer(s.id)}
                      className="rounded-lg p-1.5 text-ng-muted hover:text-[#FF2A85]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="mt-3 flex items-center justify-between border-t border-ng-subtle pt-2.5 text-[11px]">
            <span className="font-mono text-ng-muted">App v{CURRENT_APP_VERSION}</span>
            {canSelfUpdate && (
              <button
                type="button"
                onClick={() => {
                  setMobileServerMenuOpen(false);
                  openSettings('updates');
                }}
                className="btn-glass inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-semibold"
              >
                <Download className="h-3 w-3 text-[#8B5CF6] dark:text-[#00F0FF]" />
                Update App
              </button>
            )}
          </div>
        </div>
        )}
      </div>

      {/* ==================== DESKTOP GLASS SIDEBAR (md+) ==================== */}
      <aside className="glass-nav hidden md:sticky md:top-0 md:flex md:h-dvh md:w-60 md:shrink-0 md:flex-col md:border-r md:p-4 lg:w-64">
        <div className="mb-5 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('overview')}
            title="Dashboard"
            className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl p-1 text-left transition hover:bg-[#8B5CF6]/8"
          >
            <div className="relative h-9 w-9 shrink-0">
              <img
                src="/logo.png"
                alt="Power of Simple"
                className="h-9 w-9 rounded-xl shadow-[0_0_18px_rgba(139,92,246,0.5)]"
              />
              {canSelfUpdate && updateInfo?.hasUpdate && (
                <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-[#FF2A85] ring-2 ring-[#0B0D19]" />
              )}
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-bold tracking-tight text-ng-primary">
                Power of Simple
              </h1>
              <div className="flex items-center gap-1.5 text-[11px] text-ng-muted">
                {wsConnected ? (
                  <>
                    <Wifi className="h-3 w-3 text-emerald-500 dark:text-emerald-400" />
                    <span className="font-medium text-emerald-600 dark:text-emerald-400">Live</span>
                  </>
                ) : (
                  <>
                    <WifiOff className="h-3 w-3 text-ng-muted" />
                    <span>Offline</span>
                  </>
                )}
              </div>
            </div>
          </button>
        </div>

        {/* Multi-Server Switcher (Server Fleet) */}
        {servers.length > 0 && (
          <div className="mb-5 space-y-1.5">
            <span className="px-1.5 text-[10px] font-semibold uppercase tracking-wider text-ng-muted">
              Server Fleet
            </span>
            {servers.map((s) => {
              const selected = s.id === activeId;
              return (
                <div
                  key={s.id}
                  className={`group flex items-center justify-between rounded-xl px-2.5 py-2 text-xs transition ${
                    selected
                      ? 'border border-[#8B5CF6]/50 bg-[#8B5CF6]/15 text-ng-primary shadow-[0_0_14px_rgba(139,92,246,0.2)]'
                      : 'border border-transparent text-ng-secondary hover:border-ng hover:bg-[#8B5CF6]/5 hover:text-ng-primary'
                  }`}
                >
                  <button
                    onClick={() => setActiveId(s.id)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        selected
                          ? 'bg-emerald-400 shadow-[0_0_8px_#10B981]'
                          : 'bg-slate-400/50 dark:bg-slate-600'
                      }`}
                    />
                    <div className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{s.name}</span>
                      <span className="block truncate font-mono text-[10px] text-ng-muted">{s.url}</span>
                    </div>
                  </button>
                  <div className="ml-1 flex items-center gap-0.5 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
                    <button
                      onClick={() => {
                        setEditingServer(s);
                        setPairingOpen(true);
                      }}
                      className="rounded-lg p-1 text-ng-muted hover:bg-[#8B5CF6]/15 hover:text-ng-primary"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      onClick={() => handleDeleteServer(s.id)}
                      className="rounded-lg p-1 text-ng-muted hover:bg-[#FF2A85]/15 hover:text-[#FF2A85]"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Capability-Driven Navigation */}
        {caps && (
          <nav className="flex flex-col gap-1.5">
            <span className="px-1.5 text-[10px] font-semibold uppercase tracking-wider text-ng-muted">
              Modules
            </span>
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setActiveTab(item.id)}
                  className={`flex shrink-0 items-center gap-2.5 rounded-xl px-3 py-2.5 text-xs font-medium transition ${
                    active
                      ? 'border border-[#8B5CF6]/45 bg-gradient-to-r from-[#8B5CF6]/20 via-[#8B5CF6]/10 to-[#00F0FF]/10 text-ng-primary shadow-[0_0_16px_rgba(139,92,246,0.22)]'
                      : 'border border-transparent text-ng-secondary hover:bg-[#8B5CF6]/8 hover:text-ng-primary'
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 ${
                      active ? 'text-[#8B5CF6] dark:text-[#00F0FF]' : 'text-ng-muted'
                    }`}
                  />
                  <span>{item.name}</span>
                  {active && (
                    <span className="ml-auto h-1.5 w-1.5 rounded-full bg-[#8B5CF6] shadow-[0_0_8px_#8B5CF6] dark:bg-[#00F0FF] dark:shadow-[0_0_8px_#00F0FF]" />
                  )}
                </button>
              );
            })}
          </nav>
        )}

        {/* Signed-in User Footer & App Version */}
        <div className="mt-auto space-y-2 pt-4">
          {authState?.authenticated && authState.user && (
            <div className="glass-well flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-xs">
              <div className="flex min-w-0 items-center gap-2.5">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#8B5CF6]/20 text-[#8B5CF6] dark:text-[#00F0FF]">
                  <User className="h-3.5 w-3.5" />
                </div>
                <div className="min-w-0">
                  <p className="truncate font-semibold text-ng-primary">{authState.user.username}</p>
                  <span className="text-[10px] font-medium uppercase tracking-wider text-ng-muted">
                    {authState.user.role}
                  </span>
                </div>
              </div>
              <button
                onClick={async () => {
                  if (ecosystemSession) {
                    await ecosystemSignOut().catch(() => {});
                    setCachedEcosystemAccessToken(null);
                    setEcosystemSession(null);
                  }
                  if (client) await client.authLogout().catch(() => {});
                  setAuthState((prev) =>
                    prev ? { ...prev, authenticated: false, user: null } : null
                  );
                }}
                title="Sign out"
                className="rounded-lg p-1.5 text-ng-muted transition hover:bg-[#FF2A85]/15 hover:text-[#FF2A85]"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <div className="flex items-center justify-between px-1 text-[11px] text-ng-muted">
            <span className="font-mono">v{CURRENT_APP_VERSION}</span>
            {canSelfUpdate && (
              <button
                type="button"
                onClick={() => openSettings('updates')}
                className="inline-flex items-center gap-1 font-medium text-ng-secondary transition hover:text-[#8B5CF6] dark:hover:text-[#00F0FF]"
              >
                <Download className="h-3 w-3" />
                {updateInfo?.hasUpdate
                  ? `Update v${updateInfo.latestVersion}`
                  : getAgentUpdateStatus(agentVersion, updateInfo?.latestVersion).hasUpdate
                    ? `Server Update v${updateInfo?.latestVersion}`
                    : 'Updates'}
              </button>
            )}
          </div>
        </div>
      </aside>

      {/* ==================== MAIN CONTENT ==================== */}
      <main className="safe-main-pb min-w-0 flex-1 p-4 sm:p-6 lg:p-8">
        <div className="mx-auto w-full max-w-7xl">
          {isDemo && (
            <div className="glass-panel mb-5 flex flex-col gap-3 rounded-2xl border-amber-500/40 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-500 dark:text-amber-400">
                  <Sparkles className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-bold text-ng-primary">Demo Mode Active</p>
                  <p className="text-[11px] text-ng-secondary">
                    Exploring sample data. Exit demo to pair and sign into your real server.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleExitDemo}
                className="btn-neon inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
              >
                <LogIn className="h-3.5 w-3.5" />
                Exit Demo & Sign In
              </button>
            </div>
          )}

          {canSelfUpdate && updateInfo?.hasUpdate && !updateDismissed && (
            <div className="glass-panel mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border-[#8B5CF6]/45 px-4 py-3 shadow-[0_0_24px_rgba(139,92,246,0.22)]">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#8B5CF6]/25 to-[#00F0FF]/20 text-[#8B5CF6] dark:text-[#00F0FF]">
                  <Download className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-bold text-ng-primary">
                    Update Available — v{updateInfo.latestVersion}
                  </p>
                  <p className="truncate text-[11px] text-ng-secondary">
                    Installed: v{updateInfo.currentVersion}
                    {updateInfo.assetName ? ` · Ready: ${updateInfo.assetName}` : ''}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => openSettings('updates')}
                  className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
                >
                  <Download className="h-3.5 w-3.5" />
                  Update Now
                </button>
                <button
                  type="button"
                  onClick={() => setUpdateDismissed(true)}
                  title="Dismiss update notice"
                  className="btn-glass rounded-lg p-1.5 text-ng-muted hover:text-ng-primary"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
          {activeServer && !isDemo && serverUnreachable && (
            <div
              role="status"
              className="glass-panel mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border-amber-500/40 bg-amber-500/8 px-4 py-3"
            >
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-500 dark:text-amber-400">
                  <WifiOff className="h-4 w-4" />
                </div>
                <p className="text-xs font-medium text-ng-primary">
                  Can&apos;t reach server — check Wi-Fi or VPN/Tailscale
                </p>
              </div>
              <button
                type="button"
                disabled={retryingConnection}
                onClick={handleRetryConnection}
                className="btn-glass inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF] ${
                    retryingConnection ? 'animate-spin' : ''
                  }`}
                />
                {retryingConnection ? 'Retrying...' : 'Retry'}
              </button>
            </div>
          )}

          {authCallbackState !== 'idle' ? (
            <div className="flex min-h-[70vh] items-center justify-center p-4">
              <div className="glass-modal w-full max-w-md rounded-3xl p-7 text-center">
                <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-[#8B5CF6]/25 to-[#00F0FF]/20 text-[#8B5CF6] shadow-[0_0_24px_rgba(139,92,246,0.3)] dark:text-[#00F0FF]">
                  {authCallbackState === 'error' ? (
                    <Shield className="h-7 w-7 text-[#FF2A85]" />
                  ) : (
                    <CheckCircle2 className="h-7 w-7 animate-pulse text-emerald-400" />
                  )}
                </div>
                <h2 className="text-lg font-bold tracking-tight text-ng-primary">
                  {authCallbackState === 'error'
                    ? 'Confirmation Link Issue'
                    : 'Account confirmed — signing you in...'}
                </h2>
                <p className="mt-2 text-xs leading-relaxed text-ng-secondary">
                  {authCallbackState === 'error'
                    ? authCallbackError || 'The confirmation link may have expired or already been used.'
                    : 'Securing your Power of Simple Ecosystem session and syncing your Home Server.'}
                </p>
                {authCallbackState === 'error' && (
                  <button
                    type="button"
                    onClick={() => {
                      setAuthCallbackError(null);
                      setAuthCallbackState('idle');
                    }}
                    className="btn-neon mt-5 w-full rounded-xl py-2.5 text-sm font-semibold"
                  >
                    Continue to Sign In
                  </button>
                )}
              </div>
            </div>
          ) : activeTab === 'settings' ? (
            <Suspense fallback={<div className="py-12 text-center text-sm text-[#94A3B8]">Loading Settings...</div>}>
              <SettingsView
                initialSection={settingsSection}
                themePreference={themePreference}
                resolvedTheme={resolvedTheme}
                onSelectTheme={setThemePreference}
                servers={servers}
                activeServerId={activeId}
                wsConnected={wsConnected}
                onSelectServer={setActiveId}
                onPairNewServer={() => {
                  setEditingServer(null);
                  setPairingOpen(true);
                }}
                onEditServer={(s) => {
                  setEditingServer(s);
                  setPairingOpen(true);
                }}
                onDeleteServer={handleDeleteServer}
                authUser={authState?.authenticated ? authState.user : null}
                ecosystemSession={ecosystemSession}
                onEcosystemSessionChange={(nextSession) => {
                  setCachedEcosystemAccessToken(nextSession?.access_token ?? null);
                  setEcosystemSession(nextSession);
                  setRetryNonce((n) => n + 1);
                }}
                client={client}
                isDemo={isDemo}
                updateInfo={updateInfo}
                updateError={updateError}
                checkingUpdate={checkingUpdate}
                onCheckUpdates={handleManualUpdateCheck}
                agentVersion={agentVersion}
                onServerUpdated={() => setRetryNonce((n) => n + 1)}
                enabledModules={
                  caps?.modules.filter((m) => m.enabled).map((m) => m.id) ?? []
                }
                onActionResult={showToast}
              />
            </Suspense>
          ) : !activeServer ? (
            <SetupWizard
              onComplete={handleSaveServer}
              onQrSignIn={handleQrScanSignIn}
              onActivateDemo={handleActivateDemo}
              onSkipToManual={() => {
                setEditingServer(null);
                setPairingOpen(true);
              }}
            />
          ) : !isDemo &&
            serverClaimStatus &&
            !serverClaimStatus.claimed &&
            serverClaimStatus.supabase_auth_enabled ? (
            ecosystemSession ? (
              <div className="flex min-h-[70vh] items-center justify-center p-4">
                <div className="glass-modal w-full max-w-md rounded-3xl p-7 text-center">
                  <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-[#8B5CF6]/25 to-[#00F0FF]/20 text-[#8B5CF6] shadow-[0_0_24px_rgba(139,92,246,0.3)] dark:text-[#00F0FF]">
                    <Shield className="h-7 w-7" />
                  </div>
                  <h2 className="text-lg font-bold tracking-tight text-ng-primary">
                    Claim This Home Server
                  </h2>
                  <p className="mt-2 text-xs leading-relaxed text-ng-secondary">
                    <span className="font-semibold text-ng-primary">
                      {serverClaimStatus.server_name || activeServer.name}
                    </span>{' '}
                    has not been claimed yet. Claiming locks ownership to{' '}
                    <span className="font-semibold text-ng-primary">
                      {ecosystemSession.user?.email || ecosystemSession.user?.id}
                    </span>{' '}
                    and automatically syncs this server to Nocturne, Music, and all your devices.
                  </p>
                  {claimError && (
                    <div className="mt-4 rounded-xl border border-[#FF2A85]/40 bg-[#FF2A85]/12 p-3 text-left text-xs text-[#FF2A85]">
                      {claimError}
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={claimingServer}
                    onClick={handleClaimServer}
                    className="btn-neon mt-5 w-full rounded-xl py-2.5 text-sm font-semibold disabled:opacity-50"
                  >
                    {claimingServer ? 'Claiming Home Server...' : 'Claim This Home Server'}
                  </button>
                </div>
              </div>
            ) : (
              <LoginView
                serverName={serverClaimStatus.server_name || activeServer.name}
                onEcosystemAuthenticated={(session) => {
                  setCachedEcosystemAccessToken(session?.access_token ?? null);
                  setEcosystemSession(session);
                  setRetryNonce((n) => n + 1);
                }}
                onQrSignIn={handleQrScanSignIn}
              />
            )
          ) : client && authState && !authState.authenticated && !isDemo ? (
            <LoginView
              serverName={activeServer.name}
              onEcosystemAuthenticated={(session) => {
                setCachedEcosystemAccessToken(session?.access_token ?? null);
                setEcosystemSession(session);
                setServers((prev) => prev.filter((s) => s.url !== 'demo://local'));
                if (session?.user) {
                  setAuthState({
                    initialized: true,
                    authenticated: true,
                    user: {
                      id: session.user.id,
                      username: session.user.email || session.user.id,
                      role: 'admin',
                    },
                  });
                }
                setConnError(null);
                setRetryNonce((n) => n + 1);
              }}
              onQrSignIn={handleQrScanSignIn}
            />
          ) : connError && !caps ? (
            <div className="glass-panel flex flex-col items-start justify-between gap-4 rounded-2xl border-amber-500/35 p-6 sm:flex-row sm:items-center">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-500 dark:text-amber-400">
                  <WifiOff className="h-5 w-5" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-ng-primary">
                    {serverUnreachable
                      ? `Can't reach ${activeServer.name} — check Wi-Fi or VPN/Tailscale`
                      : `Connection failed (${activeServer.name})`}
                  </p>
                  <p className="mt-1 text-xs text-ng-secondary">{connError}</p>
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={retryingConnection}
                  onClick={handleRetryConnection}
                  className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${retryingConnection ? 'animate-spin' : ''}`} />
                  {retryingConnection ? 'Retrying...' : 'Retry'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingServer(activeServer);
                    setPairingOpen(true);
                  }}
                  className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
                >
                  <Pencil className="h-3.5 w-3.5" /> Edit Server
                </button>
                {connError.includes('403') && ecosystemSession && (
                  <button
                    type="button"
                    onClick={async () => {
                      await ecosystemSignOut().catch(() => {});
                      setCachedEcosystemAccessToken(null);
                      setEcosystemSession(null);
                      setAuthState({ initialized: true, authenticated: false, user: null });
                      setConnError(null);
                    }}
                    className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold text-[#FF2A85]"
                  >
                    <LogOut className="h-3.5 w-3.5" /> Switch Account
                  </button>
                )}
              </div>
            </div>
          ) : client && caps ? (
            <>
              {activeTab === 'overview' && (
                <DashboardView
                  client={client}
                  serverName={activeServer.name}
                  liveSystem={liveSystem}
                  liveEvents={liveEvents}
                  onNavigate={setActiveTab}
                  availableModules={visibleModules.map((m) => m.id)}
                  refreshKey={retryNonce}
                />
              )}
              {activeTab === 'apps' && (
                <AppsView
                  client={client}
                  serverUrl={activeServer?.url}
                  onActionResult={showToast}
                  refreshKey={retryNonce}
                />
              )}
              {activeTab === 'storage' && (
                <StorageView client={client} onActionResult={showToast} refreshKey={retryNonce} />
              )}
              {activeTab === 'downloads' && (
                <DownloadsView
                  client={client}
                  liveDownloads={liveDownloads}
                  onActionResult={showToast}
                  refreshKey={retryNonce}
                />
              )}
              {activeTab === 'diagnostics' && (
                <SecurityView client={client} onActionResult={showToast} refreshKey={retryNonce} />
              )}
            </>
          ) : (
            <div className="glass-panel rounded-2xl p-8 text-center text-sm text-ng-secondary">
              Discovering capabilities on <span className="font-semibold text-ng-primary">{activeServer.name}</span>...
            </div>
          )}
        </div>
      </main>

      {/* ==================== MOBILE BOTTOM NAVIGATION BAR (< md) ==================== */}
      {caps && (
        <nav
          aria-label="Mobile navigation"
          className="glass-nav safe-bottom-nav fixed inset-x-0 bottom-0 z-30 border-t pt-1.5 md:hidden"
        >
          <div className="mx-auto flex max-w-md items-center justify-around gap-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`relative flex min-h-[48px] min-w-[54px] flex-1 flex-col items-center justify-center gap-0.5 rounded-xl px-1.5 py-1 text-[10px] font-medium transition ${
                    active
                      ? 'bg-[#8B5CF6]/15 text-[#8B5CF6] dark:text-[#00F0FF]'
                      : 'text-ng-muted hover:text-ng-primary'
                  }`}
                >
                  {active && (
                    <span className="absolute top-0 h-0.5 w-7 rounded-full bg-gradient-to-r from-[#8B5CF6] to-[#00F0FF] shadow-[0_0_8px_#00F0FF]" />
                  )}
                  <Icon className="h-5 w-5" />
                  <span className="truncate">{MODULE_SHORT_LABELS[item.id] ?? item.name}</span>
                </button>
              );
            })}
          </div>
        </nav>
      )}

      {/* Glassmorphic Toast Notification */}
      {toast && (
        <div
          className={`glass-modal safe-toast-bottom fixed right-4 z-50 rounded-xl px-4 py-2.5 text-xs font-medium md:right-5 ${
            toast.ok
              ? 'border-emerald-500/40 text-emerald-700 shadow-[0_0_20px_rgba(16,185,129,0.25)] dark:text-emerald-300'
              : 'border-[#FF2A85]/45 text-[#FF2A85] shadow-[0_0_20px_rgba(255,42,133,0.28)]'
          }`}
        >
          {toast.msg}
        </div>
      )}

      <PairingModal
        key={editingServer?.id ?? (pairingOpen ? 'new' : 'closed')}
        open={pairingOpen}
        onClose={() => setPairingOpen(false)}
        onSave={handleSaveServer}
        initialServer={editingServer}
        onQrSignIn={handleQrScanSignIn}
      />

      <LazyQrScannerModal
        open={welcomeScannerOpen}
        title="Scan Sign-In QR Code"
        subtitle="Pair your server and sign in automatically from an already signed-in device."
        onClose={() => setWelcomeScannerOpen(false)}
        onScan={async (payload) => {
          setWelcomeScannerOpen(false);
          try {
            await handleQrScanSignIn(payload);
          } catch (err) {
            showToast({
              ok: false,
              module: 'auth',
              action: 'qr_login',
              message: err instanceof Error ? err.message : 'QR sign-in failed',
              data: {},
            });
          }
        }}
      />
    </div>
  );
}

export default App;
