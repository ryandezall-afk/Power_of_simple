export class MemoryStorage implements Storage {
  private map = new Map<string, string>();

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }

  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
}

export function setupDomGlobals(opts?: {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  tauri?: boolean;
  distChannel?: string;
}): MemoryStorage {
  const storage = new MemoryStorage();
  const g = globalThis as Record<string, unknown>;

  g.localStorage = storage;
  g.window = {
    location: {
      protocol: opts?.tauri ? 'tauri:' : 'https:',
      hostname: opts?.tauri ? 'tauri.localhost' : 'app.example.com',
      origin: 'https://app.example.com',
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: () => {},
    removeEventListener: () => {},
    ...(opts?.tauri ? { __TAURI_INTERNALS__: {} } : {}),
  };

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      userAgent: opts?.userAgent ?? 'Mozilla/5.0 (X11; Linux x86_64)',
      platform: opts?.platform ?? 'Linux x86_64',
      maxTouchPoints: opts?.maxTouchPoints ?? 0,
    },
  });

  g.__POS_DIST_CHANNEL__ = opts?.distChannel;

  return storage;
}
