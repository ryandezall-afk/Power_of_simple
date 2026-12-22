export type RefreshReason = 'online' | 'resume' | 'reconnect';

export interface WebSocketLike {
  readonly readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  send?(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface LiveConnectionOptions {
  url: string | (() => string);
  getAuthToken?: () => string | null;
  onMessage: (data: unknown) => void;
  onStatusChange: (connected: boolean) => void;
  onRefreshNeeded?: (reason: RefreshReason) => void;
  createWebSocket?: (url: string) => WebSocketLike;
  baseDelayMs?: number;
  maxDelayMs?: number;
  handshakeTimeoutMs?: number;
  staleHiddenMs?: number;
  random?: () => number;
  now?: () => number;
  targetWindow?: Pick<Window, 'addEventListener' | 'removeEventListener'> & {
    navigator?: { onLine?: boolean };
  };
  targetDocument?: Pick<Document, 'addEventListener' | 'removeEventListener' | 'visibilityState'>;
}

const WS_CONNECTING = 0;
const WS_OPEN = 1;

/**
 * Computes exponential backoff delay with optional jitter, capped at maxDelayMs.
 */
export function computeReconnectDelayMs(
  attempt: number,
  baseDelayMs = 1000,
  maxDelayMs = 30_000,
  random: () => number = Math.random
): number {
  const exp = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, Math.max(0, attempt)));
  const jitter = exp * 0.2 * (random() * 2 - 1);
  const minFloor = Math.min(250, baseDelayMs);
  return Math.max(minFloor, Math.round(exp + jitter));
}

/**
 * Manages a resilient WebSocket connection across mobile app sleep/resume,
 * desktop focus/wake, and Wi-Fi / cellular / Tailscale VPN network switches.
 */
export class LiveConnectionManager {
  private readonly opts: Required<
    Pick<
      LiveConnectionOptions,
      'baseDelayMs' | 'maxDelayMs' | 'handshakeTimeoutMs' | 'staleHiddenMs' | 'random' | 'now'
    >
  > &
    LiveConnectionOptions;

  private ws: WebSocketLike | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  private closed = false;
  private hiddenAt: number | null = null;
  private lastResumeAt = 0;
  private hasOpenedOnce = false;
  private skipNextOpenRefresh = false;

  constructor(options: LiveConnectionOptions) {
    this.opts = {
      baseDelayMs: 1000,
      maxDelayMs: 30_000,
      handshakeTimeoutMs: 10_000,
      staleHiddenMs: 5_000,
      random: Math.random,
      now: Date.now,
      ...options,
    };
  }

  start(): void {
    this.closed = false;
    this.attachLifecycleListeners();
    this.connect();
  }

  stop(): void {
    this.closed = true;
    this.detachLifecycleListeners();
    this.clearTimers();
    this.teardownSocket();
  }

  /**
   * Forces an immediate reconnect (resets backoff), e.g. on network switch or resume.
   */
  reconnectNow(reason: RefreshReason = 'reconnect'): void {
    if (this.closed) return;
    if (this.isOffline()) return;
    this.attempt = 0;
    this.skipNextOpenRefresh = true;
    this.clearTimers();
    this.teardownSocket();
    this.connect();
    this.opts.onRefreshNeeded?.(reason);
  }

  private isOffline(): boolean {
    const win = this.opts.targetWindow ?? (typeof window !== 'undefined' ? window : undefined);
    return win?.navigator?.onLine === false;
  }

  private clearTimers(): void {
    if (this.retryTimer !== null) {
      globalThis.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.handshakeTimer !== null) {
      globalThis.clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
  }

  private teardownSocket(): void {
    if (!this.ws) return;
    const old = this.ws;
    this.ws = null;
    old.onopen = null;
    old.onclose = null;
    old.onerror = null;
    old.onmessage = null;
    try {
      old.close();
    } catch {
      // ignore close errors on stale sockets
    }
  }

  private connect(): void {
    if (this.closed || this.isOffline()) return;
    this.clearTimers();
    this.teardownSocket();

    const factory =
      this.opts.createWebSocket ?? ((url: string) => new WebSocket(url) as unknown as WebSocketLike);

    let socket: WebSocketLike;
    try {
      const targetUrl = typeof this.opts.url === 'function' ? this.opts.url() : this.opts.url;
      socket = factory(targetUrl);
    } catch {
      this.opts.onStatusChange(false);
      this.scheduleRetry();
      return;
    }
    this.ws = socket;

    this.handshakeTimer = globalThis.setTimeout(() => {
      if (this.ws === socket && socket.readyState === WS_CONNECTING) {
        this.teardownSocket();
        this.opts.onStatusChange(false);
        this.scheduleRetry();
      }
    }, this.opts.handshakeTimeoutMs);

    socket.onopen = () => {
      if (this.closed || this.ws !== socket) return;
      if (this.handshakeTimer !== null) {
        globalThis.clearTimeout(this.handshakeTimer);
        this.handshakeTimer = null;
      }
      const authToken = this.opts.getAuthToken?.();
      if (authToken && typeof socket.send === 'function') {
        try {
          socket.send(JSON.stringify({ type: 'auth', token: authToken }));
        } catch {
          // ignore send errors on closing socket
        }
      }
      const wasReconnect = (this.hasOpenedOnce || this.attempt > 0) && !this.skipNextOpenRefresh;
      this.hasOpenedOnce = true;
      this.skipNextOpenRefresh = false;
      this.attempt = 0;
      this.opts.onStatusChange(true);
      if (wasReconnect) {
        this.opts.onRefreshNeeded?.('reconnect');
      }
    };

    socket.onclose = () => {
      if (this.ws !== socket) return;
      this.clearTimers();
      this.ws = null;
      this.opts.onStatusChange(false);
      if (!this.closed && !this.isOffline()) {
        this.scheduleRetry();
      }
    };

    socket.onerror = () => {
      // onclose usually follows, but ensure connecting sockets don't linger
      if (this.ws === socket && socket.readyState !== WS_OPEN && socket.readyState !== WS_CONNECTING) {
        this.opts.onStatusChange(false);
      }
    };

    socket.onmessage = (evt) => {
      if (this.closed || this.ws !== socket) return;
      try {
        const parsed = typeof evt.data === 'string' ? JSON.parse(evt.data) : evt.data;
        this.opts.onMessage(parsed);
      } catch {
        // ignore malformed event
      }
    };
  }

  private scheduleRetry(): void {
    if (this.closed || this.isOffline() || this.retryTimer !== null) return;
    const delay = computeReconnectDelayMs(
      this.attempt,
      this.opts.baseDelayMs,
      this.opts.maxDelayMs,
      this.opts.random
    );
    this.attempt += 1;
    this.retryTimer = globalThis.setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delay);
  }

  private readonly handleOnline = (): void => {
    this.reconnectNow('online');
  };

  private readonly handleOffline = (): void => {
    this.clearTimers();
    this.teardownSocket();
    this.opts.onStatusChange(false);
  };

  private readonly handleVisibilityChange = (): void => {
    const doc = this.opts.targetDocument ?? (typeof document !== 'undefined' ? document : undefined);
    if (!doc) return;
    if (doc.visibilityState === 'hidden') {
      this.hiddenAt = this.opts.now();
      return;
    }
    if (doc.visibilityState === 'visible') {
      this.handleResume();
    }
  };

  private readonly handlePageHide = (): void => {
    this.hiddenAt = this.opts.now();
  };

  private readonly handleResume = (): void => {
    if (this.closed || this.isOffline()) return;
    const now = this.opts.now();
    if (now - this.lastResumeAt < 1500) return;

    const wasHiddenMs = this.hiddenAt !== null ? now - this.hiddenAt : 0;
    const socketNotOpen = !this.ws || this.ws.readyState !== WS_OPEN;
    const wasStaleBackground = this.hiddenAt !== null && wasHiddenMs >= this.opts.staleHiddenMs;

    if (!socketNotOpen && !wasStaleBackground) {
      return;
    }

    this.hiddenAt = null;
    this.lastResumeAt = now;
    this.reconnectNow('resume');
  };

  private attachLifecycleListeners(): void {
    const win = this.opts.targetWindow ?? (typeof window !== 'undefined' ? window : undefined);
    const doc = this.opts.targetDocument ?? (typeof document !== 'undefined' ? document : undefined);
    win?.addEventListener('online', this.handleOnline);
    win?.addEventListener('offline', this.handleOffline);
    win?.addEventListener('pageshow', this.handleResume);
    win?.addEventListener('pagehide', this.handlePageHide);
    win?.addEventListener('focus', this.handleResume);
    doc?.addEventListener('visibilitychange', this.handleVisibilityChange);
  }

  private detachLifecycleListeners(): void {
    const win = this.opts.targetWindow ?? (typeof window !== 'undefined' ? window : undefined);
    const doc = this.opts.targetDocument ?? (typeof document !== 'undefined' ? document : undefined);
    win?.removeEventListener('online', this.handleOnline);
    win?.removeEventListener('offline', this.handleOffline);
    win?.removeEventListener('pageshow', this.handleResume);
    win?.removeEventListener('pagehide', this.handlePageHide);
    win?.removeEventListener('focus', this.handleResume);
    doc?.removeEventListener('visibilitychange', this.handleVisibilityChange);
  }
}
