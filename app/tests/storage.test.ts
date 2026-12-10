import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDomGlobals } from './testEnv.ts';
import {
  encodePairingPayload,
  encodeSignInQrPayload,
  loadServers,
  parsePairingPayload,
  saveServers,
} from '../src/lib/storage.ts';
import {
  _resetSecureStorageForTests,
  getCachedSessionToken,
  initSecureStorage,
  isUsingNativeSecretStore,
  SERVERS_STORAGE_KEY,
  SESSION_TOKENS_STORAGE_KEY,
  setCachedSessionToken,
} from '../src/lib/secureStorage.ts';

describe('storage.ts pairing payload parsing & secure migration', () => {
  beforeEach(() => {
    _resetSecureStorageForTests();
  });

  it('parses JSON pairing payloads with fallback server name', () => {
    const raw = encodePairingPayload({
      name: 'Homelab',
      url: 'http://192.168.1.50:8420',
      apiKey: 'secret-key-123',
    });
    const parsed = parsePairingPayload(raw);
    assert.deepEqual(parsed, {
      name: 'Homelab',
      url: 'http://192.168.1.50:8420',
      apiKey: 'secret-key-123',
    });

    const noName = parsePairingPayload(JSON.stringify({ url: 'http://10.0.0.2:8420', apiKey: 'abc' }));
    assert.equal(noName?.name, 'My Server');
    assert.equal(noName?.apiKey, 'abc');
  });

  it('parses pos://pair and pos://signin QR payloads', () => {
    const pairUri = 'pos://pair?name=NAS&url=http%3A%2F%2F100.64.0.1%3A8420&key=pos_abc123';
    assert.deepEqual(parsePairingPayload(pairUri), {
      name: 'NAS',
      url: 'http://100.64.0.1:8420',
      apiKey: 'pos_abc123',
    });

    const signInUri = encodeSignInQrPayload(
      { name: 'MediaBox', url: 'https://server.ts.net', apiKey: 'k_999' },
      'qr_tok_42'
    );
    assert.deepEqual(parsePairingPayload(signInUri), {
      name: 'MediaBox',
      url: 'https://server.ts.net',
      apiKey: 'k_999',
      qrToken: 'qr_tok_42',
    });
  });

  it('rejects empty, malformed, or incomplete pairing payloads', () => {
    assert.equal(parsePairingPayload(''), null);
    assert.equal(parsePairingPayload('   '), null);
    assert.equal(parsePairingPayload('not json or uri'), null);
    assert.equal(parsePairingPayload('pos://pair?name=OnlyName'), null);
    assert.equal(parsePairingPayload(JSON.stringify({ url: 'http://localhost:8420' })), null);
  });

  it('migrates legacy localStorage API keys & session tokens into native secret store', async () => {
    const ls = setupDomGlobals({ tauri: true });
    const nativeBacking = new Map<string, string>();
    (globalThis.window as Record<string, unknown>).__POS_NATIVE_SECRETS__ = {
      getSecret: (k: string) => nativeBacking.get(k) ?? null,
      setSecret: (k: string, v: string) => {
        nativeBacking.set(k, v);
        return true;
      },
      deleteSecret: (k: string) => nativeBacking.delete(k),
    };

    ls.setItem(
      SERVERS_STORAGE_KEY,
      JSON.stringify([
        { id: 'srv-1', name: 'Home', url: 'http://192.168.1.10:8420', apiKey: 'legacy-api-key', createdAt: 1 },
      ])
    );
    ls.setItem(
      SESSION_TOKENS_STORAGE_KEY,
      JSON.stringify({ 'http://192.168.1.10:8420': 'legacy-session-tok' })
    );

    await initSecureStorage();

    assert.equal(isUsingNativeSecretStore(), true);
    assert.equal(loadServers()[0].apiKey, 'legacy-api-key');
    assert.equal(getCachedSessionToken('http://192.168.1.10:8420'), 'legacy-session-tok');

    // Plain localStorage must have secrets stripped after migration
    const storedServers = JSON.parse(ls.getItem(SERVERS_STORAGE_KEY)!);
    assert.equal(storedServers[0].apiKey, '');
    assert.equal(ls.getItem(SESSION_TOKENS_STORAGE_KEY), null);
    assert.ok(nativeBacking.size > 0);
  });

  it('falls back safely to localStorage when native secret store is unavailable', async () => {
    const ls = setupDomGlobals({ tauri: false });
    await initSecureStorage();

    assert.equal(isUsingNativeSecretStore(), false);
    saveServers([{ id: 'srv-2', name: 'Web', url: 'http://localhost:8420', apiKey: 'web-key', createdAt: 2 }]);
    setCachedSessionToken('http://localhost:8420', 'web-session');

    assert.equal(loadServers()[0].apiKey, 'web-key');
    assert.equal(getCachedSessionToken('http://localhost:8420'), 'web-session');
    assert.ok(ls.getItem(SESSION_TOKENS_STORAGE_KEY)?.includes('web-session'));
  });
});
