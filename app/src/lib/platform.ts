export type AppPlatform = 'android' | 'ios' | 'linux' | 'web';
export type DeviceOS = 'windows' | 'macos' | 'linux' | 'android' | 'ios' | 'other';
export type DistChannel = 'play' | 'appstore' | 'github' | 'linux';

/**
 * Resolves the distribution channel from VITE_DIST_CHANNEL ('play' | 'appstore' | 'github' | 'linux').
 * Falls back safely to 'appstore' on iOS, 'linux' on Linux, and 'github' otherwise when unset.
 */
export function getDistChannel(): DistChannel {
  const override = (globalThis as { __POS_DIST_CHANNEL__?: string }).__POS_DIST_CHANNEL__;
  const metaEnv = (import.meta as { env?: Record<string, string | undefined> }).env;
  const raw = (override ?? metaEnv?.VITE_DIST_CHANNEL ?? '').trim().toLowerCase();
  if (raw === 'play' || raw === 'appstore' || raw === 'github' || raw === 'linux') {
    return raw;
  }
  if (isIOS()) return 'appstore';
  if (isLinux()) return 'linux';
  return 'github';
}

export function isStoreDistribution(): boolean {
  const channel = getDistChannel();
  return channel === 'play' || channel === 'appstore';
}

/**
 * Returns true when running inside the native Tauri shell (desktop or mobile).
 */
export function isNativeTauriApp(): boolean {
  return (
    typeof window !== 'undefined' &&
    ('__TAURI_INTERNALS__' in window ||
      window.location.protocol === 'tauri:' ||
      window.location.hostname === 'tauri.localhost')
  );
}

/**
 * Detects the underlying operating system from navigator/userAgent, regardless
 * of whether the app is running inside Tauri or a standard web browser.
 */
export function detectDeviceOS(): DeviceOS {
  if (typeof navigator === 'undefined') return 'other';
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
  if (ua.includes('linux')) return 'linux';
  return 'other';
}

/**
 * High-level runtime platform bucket requested for feature isolation:
 * 'android' | 'ios' | 'linux' | 'web' (with 'web' covering browser sessions
 * and non-Linux desktop OSes unless OS-specific behavior is needed).
 */
export function getAppPlatform(): AppPlatform {
  if (!isNativeTauriApp()) return 'web';
  const os = detectDeviceOS();
  if (os === 'android') return 'android';
  if (os === 'ios') return 'ios';
  if (os === 'linux') return 'linux';
  return 'web';
}

export function isAndroid(): boolean {
  return detectDeviceOS() === 'android';
}

export function isIOS(): boolean {
  return detectDeviceOS() === 'ios';
}

export function isLinux(): boolean {
  return detectDeviceOS() === 'linux';
}

export function isDesktopOS(): boolean {
  const os = detectDeviceOS();
  return os === 'windows' || os === 'macos' || os === 'linux';
}

export function isMobileOS(): boolean {
  const os = detectDeviceOS();
  return os === 'android' || os === 'ios';
}

/**
 * Feature guards: isolate Android-specific native hooks and App Store restricted UI.
 */
export const platformFeatures = {
  /**
   * Store builds (VITE_DIST_CHANNEL=play or appstore) and iOS builds must
   * completely exclude in-app GitHub release update checks & download UI.
   * GitHub and Linux builds retain non-intrusive GitHub release checks.
   */
  supportsSelfUpdateUI(): boolean {
    if (isStoreDistribution()) return false;
    return !isIOS();
  },

  /**
   * Native APK download/intent self-updater is restricted to Android GitHub builds only.
   */
  supportsApkSelfUpdater(): boolean {
    return isNativeTauriApp() && isAndroid() && getDistChannel() === 'github';
  },

  /**
   * Hardware Back button interception is Android-only.
   */
  supportsHardwareBackButton(): boolean {
    return isNativeTauriApp() && isAndroid();
  },

  /**
   * Android edge-to-edge WindowInsetsCompat system bar bridge is Android-only.
   */
  supportsAndroidSystemBars(): boolean {
    return isNativeTauriApp() && isAndroid();
  },
} as const;
