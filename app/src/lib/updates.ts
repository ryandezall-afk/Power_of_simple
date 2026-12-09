export const GITHUB_REPO = 'ryandezall-afk/Power_of_simple';
export const RELEASES_PAGE_URL = `https://github.com/${GITHUB_REPO}/releases/latest`;
export const CURRENT_APP_VERSION: string =
  typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.1.6';

export type DevicePlatform = 'windows' | 'macos' | 'android' | 'ios' | 'other';

export interface AppUpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  downloadUrl: string;
  assetName: string | null;
  platform: DevicePlatform;
  platformLabel: string;
}

export function detectPlatform(): DevicePlatform {
  const ua = (navigator.userAgent || '').toLowerCase();
  if (ua.includes('android')) return 'android';
  if (
    ua.includes('iphone') ||
    ua.includes('ipad') ||
    ua.includes('ipod') ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  ) {
    return 'ios';
  }
  if (ua.includes('win')) return 'windows';
  if (ua.includes('mac')) return 'macos';
  return 'other';
}

export function platformDisplayName(platform: DevicePlatform): string {
  switch (platform) {
    case 'windows':
      return 'Windows';
    case 'macos':
      return 'Mac';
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
  if (platform === 'android') {
    return assets.find((a) => lower(a.name).endsWith('.apk')) ?? null;
  }
  if (platform === 'ios') {
    return assets.find((a) => lower(a.name).endsWith('.ipa')) ?? null;
  }
  return null;
}

export async function checkForAppUpdate(): Promise<AppUpdateInfo | null> {
  const platform = detectPlatform();
  const platformLabel = platformDisplayName(platform);
  try {
    const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as GitHubReleaseResponse;
    const latestRaw = data.tag_name;
    if (!latestRaw) return null;

    const latestVersion = latestRaw.replace(/^v/i, '');
    const hasUpdate = compareSemver(latestVersion, CURRENT_APP_VERSION) > 0;
    const matched = pickAssetForPlatform(data.assets ?? [], platform);
    const releaseUrl = data.html_url || RELEASES_PAGE_URL;

    return {
      currentVersion: CURRENT_APP_VERSION,
      latestVersion,
      hasUpdate,
      releaseUrl,
      downloadUrl: matched?.browser_download_url || releaseUrl,
      assetName: matched?.name ?? null,
      platform,
      platformLabel,
    };
  } catch {
    return null;
  }
}
