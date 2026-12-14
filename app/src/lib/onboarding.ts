import { normalizeAgentUrl } from './api';
import { generateId } from './storage';
import type { UserServer } from './ecosystem';
import type { ServerProfile } from '../types';

export type OnboardingMode = 'welcome' | 'login' | 'wizard';
export type WizardStep = 1 | 2 | 3;

export const DEMO_SERVER_ID = 'demo-server';
export const DEMO_SERVER_URL = 'demo://local';

export interface WelcomePathOption {
  id: 'login' | 'setup' | 'demo';
  title: string;
  subtitle: string;
  ctaLabel: string;
  primary?: boolean;
}

export const WELCOME_PATHS: readonly WelcomePathOption[] = [
  {
    id: 'login',
    title: 'Log In / Sign Up',
    subtitle: 'Sign in with your Power of Simple Ecosystem account to auto-reconnect your linked Home Server.',
    ctaLabel: 'Continue with Account',
    primary: true,
  },
  {
    id: 'setup',
    title: 'Set Up New Account & Server',
    subtitle: 'Guided 3-step setup to create your account, test your Home Server URL, and claim ownership.',
    ctaLabel: 'Start Guided Setup',
  },
  {
    id: 'demo',
    title: 'Try Demo Mode',
    subtitle: 'Explore all 6 tabs immediately with realistic simulated server telemetry — no server needed.',
    ctaLabel: 'Launch Demo Mode',
  },
] as const;

export function createDemoServerProfile(): ServerProfile {
  return {
    id: DEMO_SERVER_ID,
    name: 'Home Server (Demo)',
    url: DEMO_SERVER_URL,
    apiKey: 'demo',
    createdAt: Date.now(),
  };
}

export interface PostLoginResolution {
  route: 'home' | 'wizard_step_2';
  servers: ServerProfile[];
  activeServerId: string | null;
  activeServer: ServerProfile | null;
}

/**
 * Merges cloud-linked `user_servers` with any existing real local server profiles,
 * removes Demo Mode entries, and determines whether to drop directly into the Home
 * dashboard or route to Step 2 of the Server Setup wizard.
 */
export function resolvePostLoginServers(params: {
  remoteServers: UserServer[];
  localServers: ServerProfile[];
  activeServerId?: string | null;
  lastServerUrl?: string | null;
  generateServerId?: () => string;
}): PostLoginResolution {
  const makeId = params.generateServerId ?? generateId;
  const next: ServerProfile[] = params.localServers
    .filter((s) => s.url !== DEMO_SERVER_URL)
    .map((s) => ({ ...s }));

  let primaryRemoteId: string | null = null;

  for (const remote of params.remoteServers) {
    const cleanRemote = normalizeAgentUrl(remote.server_url);
    if (!cleanRemote) continue;
    const existing = next.find((s) => normalizeAgentUrl(s.url) === cleanRemote);
    if (!existing) {
      const created: ServerProfile = {
        id: makeId(),
        name: remote.server_name?.trim() || 'My Home Server',
        url: cleanRemote,
        apiKey: '',
        createdAt: Date.now(),
      };
      next.push(created);
      if (remote.is_primary || !primaryRemoteId) {
        primaryRemoteId = created.id;
      }
    } else {
      if (remote.server_name?.trim() && existing.name === 'Home Server') {
        existing.name = remote.server_name.trim();
      }
      if (remote.is_primary || !primaryRemoteId) {
        primaryRemoteId = existing.id;
      }
    }
  }

  if (next.length === 0) {
    return {
      route: 'wizard_step_2',
      servers: [],
      activeServerId: null,
      activeServer: null,
    };
  }

  const normalizedLastUrl = params.lastServerUrl ? normalizeAgentUrl(params.lastServerUrl) : '';
  const lastMatched = normalizedLastUrl
    ? next.find((s) => normalizeAgentUrl(s.url) === normalizedLastUrl)
    : undefined;
  const currentActive = params.activeServerId
    ? next.find((s) => s.id === params.activeServerId)
    : undefined;
  const primaryRemote = primaryRemoteId ? next.find((s) => s.id === primaryRemoteId) : undefined;

  // Prefer the cloud primary server when newly discovered on login, unless the user explicitly had a saved lastServerUrl match.
  const chosen = lastMatched ?? primaryRemote ?? currentActive ?? next[0];

  return {
    route: 'home',
    servers: next,
    activeServerId: chosen.id,
    activeServer: chosen,
  };
}

/**
 * Removes Demo Mode server profiles cleanly when exiting Demo Mode.
 */
export function exitDemoServerList(localServers: ServerProfile[]): {
  servers: ServerProfile[];
  remainingRealServer: ServerProfile | null;
} {
  const realServers = localServers.filter((s) => s.url !== DEMO_SERVER_URL);
  return {
    servers: realServers,
    remainingRealServer: realServers[0] ?? null,
  };
}

export function validateWizardAccount(
  email: string,
  password: string,
  mode: 'signup' | 'signin'
): string | null {
  const trimmedEmail = email.trim();
  if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
    return 'Please enter a valid email address.';
  }
  if (!password) {
    return 'Please enter your password.';
  }
  if (mode === 'signup' && password.length < 8) {
    return 'Password must be at least 8 characters.';
  }
  return null;
}

export function validateWizardServerUrl(rawUrl: string): {
  normalizedUrl: string;
  error: string | null;
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return {
      normalizedUrl: '',
      error: 'Please enter your Home Server LAN IP or Tailscale HTTPS URL.',
    };
  }
  const normalizedUrl = normalizeAgentUrl(trimmed);
  try {
    const parsed = new URL(normalizedUrl);
    if (!parsed.hostname || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      return {
        normalizedUrl: '',
        error: 'Enter a valid http:// or https:// server address.',
      };
    }
    return { normalizedUrl, error: null };
  } catch {
    return {
      normalizedUrl: '',
      error: 'Unable to parse that server URL. Example: 192.168.1.50:8420 or https://home.tail1234.ts.net',
    };
  }
}

export function determineLandingStage(params: {
  sessionBootstrapping: boolean;
  isDemo: boolean;
  hasEcosystemSession: boolean;
  hasActiveServer: boolean;
  legacyAuthenticated: boolean;
}): 'bootstrapping' | 'onboarding' | 'app' {
  if (params.sessionBootstrapping) {
    return 'bootstrapping';
  }
  if (params.isDemo) {
    return 'app';
  }
  if (!params.hasEcosystemSession && !params.legacyAuthenticated) {
    return 'onboarding';
  }
  if (params.hasEcosystemSession && !params.hasActiveServer) {
    return 'onboarding';
  }
  return 'app';
}
