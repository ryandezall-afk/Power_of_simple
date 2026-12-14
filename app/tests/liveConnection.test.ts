import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeReconnectDelayMs,
  LiveConnectionManager,
  type RefreshReason,
  type WebSocketLike,
} from '../src/lib/liveConnection.ts';

class FakeEventTarget {
  private listeners = new Map<string, Set<() => void>>();

  addEventListener(type: string, fn: () => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: () => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  emit(type: string): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn();
    }
  }
}

class FakeWebSocket implements WebSocketLike {
  readyState = 0; // CONNECTING
  onopen: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  closed = false;

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.({});
  }
}

describe('liveConnection.ts exponential backoff and mobile lifecycle', () => {
  it('computes capped exponential backoff delays', () => {
    const noJitter = () => 0.5;
    assert.equal(computeReconnectDelayMs(0, 1000, 30_000, noJitter), 1000);
    assert.equal(computeReconnectDelayMs(1, 1000, 30_000, noJitter), 2000);
    assert.equal(computeReconnectDelayMs(2, 1000, 30_000, noJitter), 4000);
    assert.equal(computeReconnectDelayMs(5, 1000, 30_000, noJitter), 30_000);
  });

  it('reconnects on online/offline network switches and app resume', async () => {
    const win = new FakeEventTarget() as FakeEventTarget & { navigator: { onLine: boolean } };
    win.navigator = { onLine: true };
    const doc = new FakeEventTarget() as FakeEventTarget & {
      visibilityState: DocumentVisibilityState;
    };
    doc.visibilityState = 'visible';

    const sockets: FakeWebSocket[] = [];
    const statuses: boolean[] = [];
    const refreshes: RefreshReason[] = [];
    let currentTime = 10_000;

    const manager = new LiveConnectionManager({
      url: 'wss://proxy.example.com/api/events?token=abc',
      baseDelayMs: 20,
      maxDelayMs: 100,
      handshakeTimeoutMs: 50,
      staleHiddenMs: 5000,
      random: () => 0.5,
      now: () => currentTime,
      targetWindow: win as unknown as Window,
      targetDocument: doc as unknown as Document,
      createWebSocket: () => {
        const ws = new FakeWebSocket();
        sockets.push(ws);
        return ws;
      },
      onMessage: () => {},
      onStatusChange: (c) => statuses.push(c),
      onRefreshNeeded: (r) => refreshes.push(r),
    });

    try {
      manager.start();
      assert.equal(sockets.length, 1);
      sockets[0].open();
      assert.deepEqual(statuses, [true]);

      // Simulate network drop -> offline -> online switch
      win.navigator.onLine = false;
      win.emit('offline');
      assert.equal(sockets[0].closed, true);
      assert.equal(statuses[statuses.length - 1], false);

      win.navigator.onLine = true;
      win.emit('online');
      assert.equal(sockets.length, 2);
      assert.equal(refreshes[0], 'online');
      sockets[1].open();

      // Simulate mobile sleep (hidden for > 5s) -> unlock/resume
      doc.visibilityState = 'hidden';
      doc.emit('visibilitychange');
      currentTime += 10_000;
      doc.visibilityState = 'visible';
      doc.emit('visibilitychange');

      assert.equal(sockets.length, 3);
      assert.equal(refreshes[1], 'resume');
    } finally {
      manager.stop();
    }
  });

  it('aborts stalled WebSocket handshake and retries with backoff', async () => {
    const win = new FakeEventTarget() as FakeEventTarget & { navigator: { onLine: boolean } };
    win.navigator = { onLine: true };
    const doc = new FakeEventTarget() as FakeEventTarget & {
      visibilityState: DocumentVisibilityState;
    };
    doc.visibilityState = 'visible';

    const sockets: FakeWebSocket[] = [];
    const manager = new LiveConnectionManager({
      url: 'wss://proxy.example.com/api/events?token=abc',
      baseDelayMs: 25,
      maxDelayMs: 100,
      handshakeTimeoutMs: 30,
      random: () => 0.5,
      targetWindow: win as unknown as Window,
      targetDocument: doc as unknown as Document,
      createWebSocket: () => {
        const ws = new FakeWebSocket();
        sockets.push(ws);
        return ws;
      },
      onMessage: () => {},
      onStatusChange: () => {},
    });

    try {
      manager.start();
      assert.equal(sockets.length, 1);

      // Wait past handshakeTimeoutMs (30ms) + baseDelayMs (25ms)
      await new Promise((r) => setTimeout(r, 100));
      assert.ok(sockets.length >= 2, `expected retry socket, got ${sockets.length}`);
      assert.equal(sockets[0].closed, true);
    } finally {
      manager.stop();
    }
  });

  it('resolves dynamic URL provider on every connect and reconnect for fresh auth tokens', () => {
    const win = new FakeEventTarget() as FakeEventTarget & { navigator: { onLine: boolean } };
    win.navigator = { onLine: true };
    const doc = new FakeEventTarget() as FakeEventTarget & {
      visibilityState: DocumentVisibilityState;
    };
    doc.visibilityState = 'visible';

    let currentToken = 'tok_1';
    const seenUrls: string[] = [];
    const sockets: FakeWebSocket[] = [];

    const manager = new LiveConnectionManager({
      url: () => `wss://mybox.ts.net/api/events?token=${currentToken}`,
      baseDelayMs: 20,
      maxDelayMs: 100,
      handshakeTimeoutMs: 50,
      targetWindow: win as unknown as Window,
      targetDocument: doc as unknown as Document,
      createWebSocket: (resolvedUrl) => {
        seenUrls.push(resolvedUrl);
        const ws = new FakeWebSocket();
        sockets.push(ws);
        return ws;
      },
      onMessage: () => {},
      onStatusChange: () => {},
    });

    try {
      manager.start();
      sockets[0].open();
      currentToken = 'tok_2_refreshed';
      win.emit('online');
      assert.deepEqual(seenUrls, [
        'wss://mybox.ts.net/api/events?token=tok_1',
        'wss://mybox.ts.net/api/events?token=tok_2_refreshed',
      ]);
    } finally {
      manager.stop();
    }
  });
});
