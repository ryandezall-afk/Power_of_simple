import { invoke } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import {
  detectDeviceOS,
  isNativeTauriApp,
  platformFeatures,
  type DeviceOS,
} from './platform';

export { isNativeTauriApp };

export const GITHUB_REPO = 'ryandezall-afk/Power_of_simple';
export const RELEASES_PAGE_URL = `https://github.com/${GITHUB_REPO}/releases/latest`;
export const CURRENT_APP_VERSION: string =
  typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.0.7';

export type DevicePlatform = DeviceOS;

export interface AppUpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseTitle: string;
  releaseNotes: string;
  publishedAt: string | null;
  releaseUrl: string;
  downloadUrl: string;
  assetName: string | null;
  platform: DevicePlatform;
  platformLabel: string;
}

export type AgentUpdateState = 'up_to_date' | 'update_available' | 'unknown';

export interface AgentUpdateStatus {
  state: AgentUpdateState;
  currentVersion: string | null;
  latestVersion: string | null;
  hasUpdate: boolean;
}

export function getAgentUpdateStatus(
  agentVersion: string | null | undefined,
  latestVersion: string | null | undefined
): AgentUpdateStatus {
  const current = agentVersion?.trim().replace(/^v/i, '') || null;
  const latest = latestVersion?.trim().replace(/^v/i, '') || null;
  if (!current || !latest) {
    return {
      state: 'unknown',
      currentVersion: current,
      latestVersion: latest,
      hasUpdate: false,
    };
  }
  const hasUpdate = compareSemver(latest, current) > 0;
  return {
    state: hasUpdate ? 'update_available' : 'up_to_date',
    currentVersion: current,
    latestVersion: latest,
    hasUpdate,
  };
}

export function detectPlatform(): DevicePlatform {
  return detectDeviceOS();
}

export function platformDisplayName(platform: DevicePlatform): string {
  switch (platform) {
    case 'windows':
      return 'Windows PC';
    case 'macos':
      return 'Mac';
    case 'linux':
      return 'Linux';
    case 'android':
      return 'Android';
    case 'ios':
      return 'iPhone / iPad';
    default:
      return 'Device';
  }
}

export function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

interface GitHubReleaseAsset {
  name: string;
  browser_download_url: string;
}

interface GitHubReleaseResponse {
  tag_name?: string;
  name?: string;
  body?: string;
  published_at?: string;
  html_url?: string;
  assets?: GitHubReleaseAsset[];
}

function pickAssetForPlatform(
  assets: GitHubReleaseAsset[],
  platform: DevicePlatform
): GitHubReleaseAsset | null {
  if (!assets.length) return null;
  const lower = (s: string) => s.toLowerCase();

  if (platform === 'windows') {
    return (
      assets.find((a) => lower(a.name).endsWith('.exe')) ??
      assets.find((a) => lower(a.name).endsWith('.msi')) ??
      null
    );
  }
  if (platform === 'macos') {
    return assets.find((a) => lower(a.name).endsWith('.dmg')) ?? null;
  }
  if (platform === 'linux') {
    return (
      assets.find((a) => lower(a.name).endsWith('.appimage')) ??
      assets.find((a) => lower(a.name).endsWith('.deb')) ??
      null
    );
  }
  if (platform === 'android') {
    if (!platformFeatures.supportsApkSelfUpdater()) return null;
    return assets.find((a) => lower(a.name).endsWith('.apk')) ?? null;
  }
  if (platform === 'ios') {
    return null;
  }
  return null;
}

function parseRelease(data: GitHubReleaseResponse): AppUpdateInfo | null {
  const latestRaw = data.tag_name;
  if (!latestRaw) return null;
  const platform = detectPlatform();
  const platformLabel = platformDisplayName(platform);
  const latestVersion = latestRaw.replace(/^v/i, '');
  const hasUpdate = compareSemver(latestVersion, CURRENT_APP_VERSION) > 0;
  const matched = pickAssetForPlatform(data.assets ?? [], platform);
  const releaseUrl = data.html_url || RELEASES_PAGE_URL;

  return {
    currentVersion: CURRENT_APP_VERSION,
    latestVersion,
    hasUpdate,
    releaseTitle: data.name || `v${latestVersion}`,
    releaseNotes: (data.body || '').trim() || 'Performance improvements, bug fixes, and UI polish.',
    publishedAt: data.published_at || null,
    releaseUrl,
    downloadUrl: matched?.browser_download_url || releaseUrl,
    assetName: matched?.name ?? null,
    platform,
    platformLabel,
  };
}

export async function checkForAppUpdate(): Promise<{
  info: AppUpdateInfo | null;
  error?: string;
}> {
  if (!platformFeatures.supportsSelfUpdateUI()) {
    return { info: null };
  }
  try {
    const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (res.status === 404) {
      return {
        info: null,
        error:
          'Release check unavailable while the GitHub repository is Private (switch repo to Public to enable automatic in-app update checks).',
      };
    }
    if (!res.ok) {
      return { info: null, error: `Update server returned HTTP ${res.status}.` };
    }
    const data = (await res.json()) as GitHubReleaseResponse;
    return { info: parseRelease(data) };
  } catch (err) {
    return {
      info: null,
      error: err instanceof Error ? err.message : 'Unable to reach GitHub Releases.',
    };
  }
}

export async function installUpdateInApp(info: AppUpdateInfo): Promise<{
  ok: boolean;
  message: string;
}> {
  if (!platformFeatures.supportsSelfUpdateUI()) {
    return {
      ok: false,
      message: 'App updates on this distribution channel are managed through your app store.',
    };
  }
  if (info.platform === 'android' && !platformFeatures.supportsApkSelfUpdater()) {
    return {
      ok: false,
      message: 'Android APK handoff is only enabled on GitHub distribution builds.',
    };
  }
  const filename = info.assetName || `PowerOfSimple-v${info.latestVersion}`;

  // On Desktop Tauri (Windows / macOS), download directly into temp and launch the installer natively
  if (isNativeTauriApp() && (info.platform === 'windows' || info.platform === 'macos') && info.assetName) {
    try {
      const msg = await invoke<string>('download_and_install_update', {
        url: info.downloadUrl,
        filename,
      });
      return { ok: true, message: msg };
    } catch (err) {
      const errStr = String(err);
      if (!errStr.includes('DIRECT_DOWNLOAD_FALLBACK')) {
        return { ok: false, message: errStr };
      }
    }
  }

  // On Android / iOS native Tauri apps, hand off to system browser / download manager via plugin-opener
  if (isNativeTauriApp()) {
    try {
      await openUrl(info.downloadUrl);
      return {
        ok: true,
        message: info.assetName
          ? `Downloading ${info.assetName} in your browser — tap the notification to install.`
          : `Opening latest release v${info.latestVersion}...`,
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : `Failed to open download link for ${filename}.`,
      };
    }
  }

  // On Web, open the direct installer download in a new tab (browsers ignore <a download> cross-origin)
  const opened = window.open(info.downloadUrl, '_blank', 'noopener,noreferrer');
  if (!opened) {
    window.location.assign(info.downloadUrl);
  }

  return {
    ok: true,
    message: info.assetName
      ? `Downloading ${info.assetName} — run the downloaded file to install.`
      : `Opening latest release v${info.latestVersion}...`,
  };
}
