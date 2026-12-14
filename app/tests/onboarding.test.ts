import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDomGlobals } from './testEnv.ts';
import { AgentClient } from '../src/lib/api.ts';
import { DemoAgentClient } from '../src/lib/demoClient.ts';
import {
  createDemoServerProfile,
  DEMO_SERVER_URL,
  determineLandingStage,
  exitDemoServerList,
  resolvePostLoginServers,
  validateWizardAccount,
  validateWizardServerUrl,
  WELCOME_PATHS,
} from '../src/lib/onboarding.ts';
import {
  _resetSecureStorageForTests,
  createPersistentEcosystemStorage,
  getCachedLastServerUrl,
  initSecureStorage,
  setCachedLastServerUrl,
} from '../src/lib/secureStorage.ts';
import { loadLastServerUrl, saveLastServerUrl } from '../src/lib/storage.ts';
import type { UserServer } from '../src/lib/ecosystem.ts';
import type { ServerProfile } from '../src/types.ts';

describe('onboarding.ts Welcome paths, auto-reconnect, Demo Mode & 3-step wizard', () => {
  beforeEach(() => {
    _resetSecureStorageForTests();
    setupDomGlobals({ tauri: false });
  });

  it('exposes the 3 clear Welcome paths (Login, New Setup Wizard, Demo Mode) and gates landing cleanly', () => {
    assert.deepEqual(
      WELCOME_PATHS.map((p) => p.id),
      ['login', 'setup', 'demo']
    );
    assert.equal(WELCOME_PATHS[0].primary, true);

    // Cold-start session hydration never flashes Welcome
    assert.equal(
      determineLandingStage({
        sessionBootstrapping: true,
        isDemo: false,
        hasEcosystemSession: false,
        hasActiveServer: false,
        legacyAuthenticated: false,
      }),
      'bootstrapping'
    );

    // Unauthenticated fresh launch shows Welcome/Onboarding
    assert.equal(
      determineLandingStage({
        sessionBootstrapping: false,
        isDemo: false,
        hasEcosystemSession: false,
        hasActiveServer: false,
        legacyAuthenticated: false,
      }),
      'onboarding'
    );

    // Signed-in user with no linked server routes to onboarding (Step 2)
    assert.equal(
      determineLandingStage({
        sessionBootstrapping: false,
        isDemo: false,
        hasEcosystemSession: true,
        hasActiveServer: false,
        legacyAuthenticated: false,
      }),
      'onboarding'
    );

    // Returning signed-in user with linked server drops straight into the app
    assert.equal(
      determineLandingStage({
        sessionBootstrapping: false,
        isDemo: false,
        hasEcosystemSession: true,
        hasActiveServer: true,
        legacyAuthenticated: false,
      }),
      'app'
    );

    // Demo Mode launches the 6-tab app immediately without any account
    assert.equal(
      determineLandingStage({
        sessionBootstrapping: false,
        isDemo: true,
        hasEcosystemSession: false,
        hasActiveServer: true,
        legacyAuthenticated: false,
      }),
      'app'
    );
  });

  it('auto-discovers linked user_servers after login and drops straight into Home (or Step 2 if none)', () => {
    const remoteServers: UserServer[] = [
      {
        id: 'srv-1',
        user_id: 'uid-1',
        server_name: 'Backup NAS',
        server_url: 'https://backup.tail1234.ts.net/',
        is_primary: false,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
      {
        id: 'srv-2',
        user_id: 'uid-1',
        server_name: 'Primary Home Server',
        server_url: 'https://home.tail1234.ts.net/',
        is_primary: true,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
    ];

    let idCounter = 1;
    const discovered = resolvePostLoginServers({
      remoteServers,
      localServers: [createDemoServerProfile()],
      activeServerId: 'demo-server',
      lastServerUrl: null,
      generateServerId: () => `gen-${idCounter++}`,
    });

    assert.equal(discovered.route, 'home');
    assert.equal(discovered.servers.length, 2);
    assert.equal(
      discovered.servers.some((s) => s.url === DEMO_SERVER_URL),
      false
    );
    assert.equal(discovered.activeServer?.name, 'Primary Home Server');
    assert.equal(discovered.activeServer?.url, 'https://home.tail1234.ts.net');

    // Respects previously selected lastServerUrl across updates
    const resumedLast = resolvePostLoginServers({
      remoteServers,
      localServers: discovered.servers,
      activeServerId: null,
      lastServerUrl: 'https://backup.tail1234.ts.net',
    });
    assert.equal(resumedLast.route, 'home');
    assert.equal(resumedLast.activeServer?.name, 'Backup NAS');

    // Account with 0 linked servers routes straight to Wizard Step 2
    const emptyRes = resolvePostLoginServers({
      remoteServers: [],
      localServers: [createDemoServerProfile()],
      activeServerId: 'demo-server',
      lastServerUrl: null,
    });
    assert.equal(emptyRes.route, 'wizard_step_2');
    assert.equal(emptyRes.activeServerId, null);
    assert.equal(emptyRes.servers.length, 0);
  });

  it('enters and exits Demo Mode cleanly and simulates destructive/write actions without network calls', async () => {
    const demo = createDemoServerProfile();
    assert.equal(demo.url, DEMO_SERVER_URL);

    const realServer: ServerProfile = {
      id: 'real-1',
      name: 'My Server',
      url: 'https://home.tail1234.ts.net',
      apiKey: '',
      createdAt: 1,
    };

    const exited = exitDemoServerList([demo, realServer]);
    assert.equal(exited.servers.length, 1);
    assert.equal(exited.remainingRealServer?.id, 'real-1');

    const exitedOnlyDemo = exitDemoServerList([demo]);
    assert.equal(exitedOnlyDemo.servers.length, 0);
    assert.equal(exitedOnlyDemo.remainingRealServer, null);

    // Ensure DemoAgentClient covers all 6 tabs and simulates writes cleanly offline
    globalThis.fetch = (async () => {
      throw new Error('Demo Mode must never make real network requests');
    }) as typeof fetch;

    const client = new DemoAgentClient();
    const caps = await client.capabilities();
    assert.ok(caps.modules.length >= 4);
    const overview = await client.overview();
    assert.ok(overview.cpu.cores > 0);
    const containersBefore = await client.containers();
    const deployed = await client.dispatchAction('docker', 'deploy', {
      name: 'test-nginx',
      image: 'nginx:alpine',
    });
    assert.equal(deployed.ok, true);
    assert.match(deployed.message, /Simulated in Demo Mode/i);
    assert.equal((await client.containers()).length, containersBefore.length + 1);

    const removed = await client.dispatchAction('downloads', 'delete', {
      id: 'hash-1',
      delete_files: true,
    });
    assert.equal(removed.ok, true);
    assert.match(removed.message, /Simulated in Demo Mode/i);
  });

  it('validates 3-step New Account & Server wizard inputs and runs test-connection + claim flow', async () => {
    // Step 1 validation
    assert.ok(validateWizardAccount('', 'password123', 'signup'));
    assert.ok(validateWizardAccount('not-an-email', 'password123', 'signup'));
    assert.ok(validateWizardAccount('user@example.com', 'short', 'signup'));
    assert.equal(validateWizardAccount('user@example.com', 'strongpass1', 'signup'), null);
    assert.equal(validateWizardAccount('user@example.com', 'pw', 'signin'), null);

    // Step 2 URL trimming & normalization
    assert.ok(validateWizardServerUrl('   ').error);
    const lan = validateWizardServerUrl('  192.168.1.50  ');
    assert.equal(lan.error, null);
    assert.equal(lan.normalizedUrl, 'http://192.168.1.50:8420');

    const ts = validateWizardServerUrl('  https://home.tail1234.ts.net///  ');
    assert.equal(ts.error, null);
    assert.equal(ts.normalizedUrl, 'https://home.tail1234.ts.net');

    // Step 2 + Step 3 AgentClient handshake: /api/health -> /api/auth/claim-status -> POST /api/auth/claim
    const calls: Array<{ method: string; url: string }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ method: init?.method ?? 'GET', url });
      if (url.endsWith('/api/health')) {
        return new Response(
          JSON.stringify({ ok: true, server_name: 'Living Room NAS', version: '1.0.15' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/api/auth/claim-status')) {
        return new Response(
          JSON.stringify({
            claimed: false,
            supabase_auth_enabled: true,
            server_name: 'Living Room NAS',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/api/auth/claim')) {
        return new Response(
          JSON.stringify({
            ok: true,
            claimed: true,
            owner_user_id: 'owner-uuid-1',
            server_name: 'Living Room NAS',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const probe = new AgentClient({ url: ts.normalizedUrl, apiKey: '' });
    const health = await probe.health();
    assert.equal(health.server_name, 'Living Room NAS');

    const status = await probe.claimStatus();
    assert.equal(status.claimed, false);
    assert.equal(status.supabase_auth_enabled, true);

    const claim = await probe.claimServer();
    assert.equal(claim.ok, true);
    assert.equal(claim.claimed, true);
    assert.deepEqual(
      calls.map((c) => `${c.method} ${new URL(c.url).pathname}`),
      ['GET /api/health', 'GET /api/auth/claim-status', 'POST /api/auth/claim']
    );
  });

  it('persists Supabase auth session and lastServerUrl across WebView storage clears via native store', async () => {
    const nativeBag = new Map<string, string>();
    setupDomGlobals({ tauri: false });
    (window as unknown as { __POS_NATIVE_SECRETS__?: unknown }).__POS_NATIVE_SECRETS__ = {
      getSecret: (k: string) => nativeBag.get(k) ?? null,
      setSecret: (k: string, v: string) => {
        nativeBag.set(k, v);
        return true;
      },
      deleteSecret: (k: string) => nativeBag.delete(k),
    };

    await initSecureStorage();
    const authStorage = createPersistentEcosystemStorage();
    const testAuthKey = 'pos.ecosystem.test.auth.v1';
    authStorage.setItem(testAuthKey, '{"access_token":"tok_persisted","refresh_token":"ref_1"}');
    saveLastServerUrl('https://home.tail1234.ts.net');

    // Allow queued native persistence write to flush
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(nativeBag.size > 0);

    // Simulate an app update that wipes WebView localStorage while native Keystore survives
    localStorage.clear();
    _resetSecureStorageForTests();

    await initSecureStorage();
    const restoredStorage = createPersistentEcosystemStorage();
    assert.equal(
      restoredStorage.getItem(testAuthKey),
      '{"access_token":"tok_persisted","refresh_token":"ref_1"}'
    );
    assert.equal(loadLastServerUrl(), 'https://home.tail1234.ts.net');
    assert.equal(getCachedLastServerUrl(), 'https://home.tail1234.ts.net');

    // Clearing last server URL removes it cleanly
    setCachedLastServerUrl(null);
    assert.equal(loadLastServerUrl(), null);
  });
});
