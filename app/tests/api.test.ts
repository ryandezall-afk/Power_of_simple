import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDomGlobals } from './testEnv.ts';
import { AgentClient, AgentUnreachableError, isUnreachableError, normalizeAgentUrl } from '../src/lib/api.ts';
import { _resetSecureStorageForTests, getCachedSessionToken } from '../src/lib/secureStorage.ts';

describe('api.ts auth, error, and offline handling', () => {
  beforeEach(() => {
    _resetSecureStorageForTests();
    setupDomGlobals({ tauri: false });
  });

  it('normalizes agent URLs with default port 8420 for HTTP', () => {
    assert.equal(normalizeAgentUrl('192.168.1.25'), 'http://192.168.1.25:8420');
    assert.equal(normalizeAgentUrl('http://nas.local:9000/'), 'http://nas.local:9000');
    assert.equal(normalizeAgentUrl('https://server.ts.net/'), 'https://server.ts.net');
  });

  it('attaches Bearer API key and stores/clears X-Session-Token on login & logout', async () => {
    const calls: Array<{ url: string; headers: Headers }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({ url: String(input), headers });
      if (String(input).endsWith('/api/auth/login')) {
        return new Response(JSON.stringify({ ok: true, user: { id: '1', username: 'admin', role: 'admin' }, token: 'sess_xyz' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const client = new AgentClient({ url: 'http://192.168.1.10:8420', apiKey: 'api_secret_1' });
    await client.authLogin('admin', 'pw');
    assert.equal(getCachedSessionToken('http://192.168.1.10:8420'), 'sess_xyz');

    await client.health();
    assert.equal(calls[1].headers.get('Authorization'), 'Bearer api_secret_1');
    assert.equal(calls[1].headers.get('X-Session-Token'), 'sess_xyz');

    await client.authLogout();
    assert.equal(getCachedSessionToken('http://192.168.1.10:8420'), null);
  });

  it('surfaces JSON detail message on HTTP 401/403 errors without marking unreachable', async () => {
    let reachableStatus: boolean | null = null;
    const unsub = AgentClient.subscribeReachability((_base, reachable) => {
      reachableStatus = reachable;
    });

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ detail: 'Invalid credentials' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const client = new AgentClient({ url: 'http://192.168.1.10:8420', apiKey: 'k' });
    await assert.rejects(() => client.health(), /HTTP 401: Invalid credentials/);
    assert.equal(reachableStatus, true);
    unsub();
  });

  it('throws AgentUnreachableError and notifies listeners on 502/503/504 and network offline errors', async () => {
    const events: boolean[] = [];
    const unsub = AgentClient.subscribeReachability((_base, reachable) => {
      events.push(reachable);
    });

    globalThis.fetch = (async () =>
      new Response('Bad Gateway', { status: 502, statusText: 'Bad Gateway' })) as typeof fetch;

    const client = new AgentClient({ url: 'http://192.168.1.10:8420', apiKey: 'k' });
    await assert.rejects(() => client.health(), (err: unknown) => err instanceof AgentUnreachableError);

    globalThis.fetch = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;

    await assert.rejects(() => client.health(), (err: unknown) => isUnreachableError(err));
    assert.deepEqual(events, [false, false]);
    unsub();
  });

  it('supports https:// reverse proxies, custom base paths/ports, and upgrades WebSockets to wss://', async () => {
    assert.equal(normalizeAgentUrl('https://proxy.example.com/pos/'), 'https://proxy.example.com/pos');
    assert.equal(normalizeAgentUrl('https://server.ts.net:8443/agent/'), 'https://server.ts.net:8443/agent');
    assert.equal(normalizeAgentUrl('http://192.168.1.50:8080/sub/'), 'http://192.168.1.50:8080/sub');

    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requestedUrls.push(String(input));
      return new Response(JSON.stringify({ ok: true, server_name: 'Proxy', version: '1.0.0' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const httpsClient = new AgentClient({
      url: normalizeAgentUrl('https://proxy.example.com:8443/pos/'),
      apiKey: 'key_abc',
    });
    await httpsClient.health();
    assert.equal(requestedUrls[0], 'https://proxy.example.com:8443/pos/api/health');
    assert.equal(
      httpsClient.eventsWebSocketUrl(),
      'wss://proxy.example.com:8443/pos/api/events'
    );
    assert.equal(httpsClient.eventsWebSocketAuthToken(), 'key_abc');

    const httpClient = new AgentClient({
      url: normalizeAgentUrl('192.168.1.25'),
      apiKey: 'key_local',
    });
    assert.equal(
      httpClient.eventsWebSocketUrl(),
      'ws://192.168.1.25:8420/api/events'
    );
    assert.equal(httpClient.eventsWebSocketAuthToken(), 'key_local');
  });

  it('hits clean timeout on stalled fetch or stalled response body and on 504/524 gateway timeouts', async () => {
    globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(init.signal?.reason ?? new Error('Request timed out')),
          { once: true }
        );
      })) as typeof fetch;

    const client = new AgentClient({ url: 'https://proxy.example.com', apiKey: 'k' });
    await assert.rejects(
      () => (client as unknown as { request: (p: string, i?: { timeoutMs?: number }) => Promise<unknown> }).request('/api/health', { timeoutMs: 20 }),
      (err: unknown) => err instanceof AgentUnreachableError && err.isTimeout
    );

    // Stalled body after 200 OK headers
    globalThis.fetch = (async () =>
      ({
        ok: true,
        status: 200,
        statusText: 'OK',
        text: () => new Promise<string>(() => {}),
      }) as unknown as Response) as typeof fetch;

    await assert.rejects(
      () => (client as unknown as { request: (p: string, i?: { timeoutMs?: number }) => Promise<unknown> }).request('/api/health', { timeoutMs: 20 }),
      (err: unknown) => err instanceof AgentUnreachableError && err.isTimeout
    );

    // Reverse proxy 504 Gateway Timeout
    globalThis.fetch = (async () =>
      new Response('Gateway Timeout', { status: 504, statusText: 'Gateway Timeout' })) as typeof fetch;
    await assert.rejects(
      () => client.health(),
      (err: unknown) => err instanceof AgentUnreachableError && err.isTimeout
    );
  });

  it('trims whitespace/trailing slashes on baseUrl & apiKey and appends token to fileRawUrl', () => {
    const client = new AgentClient({
      url: '  https://mybox.tail1234.ts.net///  ',
      apiKey: '  secret_key_123  ',
    });
    assert.equal(client.baseUrl, 'https://mybox.tail1234.ts.net');
    assert.equal(client.apiKey, 'secret_key_123');
    const raw = client.fileRawUrl('/media/movie.mp4');
    assert.equal(
      raw,
      'https://mybox.tail1234.ts.net/api/storage/raw?path=%2Fmedia%2Fmovie.mp4&token=secret_key_123'
    );
  });

  it('retries idempotent GET once on transient network error without marking unreachable', async () => {
    const events: boolean[] = [];
    const unsub = AgentClient.subscribeReachability((_base, reachable) => {
      events.push(reachable);
    });

    let attempts = 0;
    globalThis.fetch = (async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new TypeError('Failed to fetch');
      }
      return new Response(JSON.stringify({ ok: true, server_name: 'Home', version: '1.0.17' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const client = new AgentClient({ url: 'http://192.168.1.10:8420', apiKey: 'k' });
    const res = await client.health();
    assert.equal(res.ok, true);
    assert.equal(attempts, 2);
    assert.deepEqual(events, [true]);
    unsub();
  });

  it('does not mark server unreachable when caller aborts via external AbortSignal', async () => {
    const events: boolean[] = [];
    const unsub = AgentClient.subscribeReachability((_base, reachable) => {
      events.push(reachable);
    });

    const controller = new AbortController();
    globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const rejectAbort = () => {
          const abortErr = new Error('The user aborted a request.');
          abortErr.name = 'AbortError';
          reject(abortErr);
        };
        if (init?.signal?.aborted) {
          rejectAbort();
          return;
        }
        init?.signal?.addEventListener('abort', rejectAbort, { once: true });
      })) as typeof fetch;

    const client = new AgentClient({ url: 'http://192.168.1.10:8420', apiKey: 'k' });
    const pending = (
      client as unknown as { request: (p: string, i?: RequestInit) => Promise<unknown> }
    ).request('/api/health', { signal: controller.signal });
    controller.abort();

    await assert.rejects(() => pending, (err: unknown) => !(err instanceof AgentUnreachableError));
    assert.deepEqual(events, []);
    unsub();
  });

  it('does not mark server unreachable on timeout when notifyOnTimeout is false', async () => {
    const events: boolean[] = [];
    const unsub = AgentClient.subscribeReachability((_base, reachable) => {
      events.push(reachable);
    });

    globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(init.signal?.reason ?? new Error('Request timed out')),
          { once: true }
        );
      })) as typeof fetch;

    const client = new AgentClient({ url: 'http://192.168.1.10:8420', apiKey: 'k' });
    await assert.rejects(
      () =>
        (
          client as unknown as {
            request: (p: string, i?: { timeoutMs?: number; notifyOnTimeout?: boolean }) => Promise<unknown>;
          }
        ).request('/api/storage/files?path=%2Fmnt%2Fmedia', { timeoutMs: 20, notifyOnTimeout: false }),
      (err: unknown) => err instanceof AgentUnreachableError && err.isTimeout
    );
    assert.deepEqual(events, []);
    unsub();
  });

  it('uses same-origin credentials and enriches raw Failed to fetch errors with server context', async () => {
    const seenCredentials: Array<RequestCredentials | undefined> = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seenCredentials.push(init?.credentials);
      return new Response(JSON.stringify({ ok: true, server_name: 'Home', version: '1.0.35' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const client = new AgentClient({ url: 'http://192.168.1.50:8420', apiKey: 'k' });
    await client.health();
    assert.deepEqual(seenCredentials, ['same-origin']);

    globalThis.fetch = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;

    await assert.rejects(
      () => client.health(),
      (err: unknown) =>
        err instanceof AgentUnreachableError &&
        err.message.includes('Mixed Content') &&
        err.message.includes('http://192.168.1.50:8420')
    );

    const httpsClient = new AgentClient({ url: 'https://mybox.tail1234.ts.net', apiKey: 'k' });
    await assert.rejects(
      () => httpsClient.health(),
      (err: unknown) =>
        err instanceof AgentUnreachableError &&
        err.message.includes('https://mybox.tail1234.ts.net') &&
        err.message.includes('Failed to fetch')
    );
  });
});
