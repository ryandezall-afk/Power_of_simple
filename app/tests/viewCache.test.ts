import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDomGlobals } from './testEnv.ts';
import { clearWarmState, loadWarmState, patchWarmState, WARM_CACHE_TTL_MS } from '../src/lib/viewCache.ts';

describe('viewCache.ts 1-minute warm state cache', () => {
  beforeEach(() => {
    setupDomGlobals({ tauri: false });
    clearWarmState();
  });

  it('persists and merges navigation & view state within the 1-minute TTL', () => {
    const t0 = 1_000_000;
    patchWarmState('https://box.ts.net', { activeTab: 'storage', settingsSection: 'general' }, t0);
    patchWarmState('https://box.ts.net', { storagePath: '/mnt/media/Movies' }, t0 + 10_000);

    const warm = loadWarmState('https://box.ts.net', t0 + 30_000);
    assert.ok(warm);
    assert.equal(warm.activeTab, 'storage');
    assert.equal(warm.settingsSection, 'general');
    assert.equal(warm.storagePath, '/mnt/media/Movies');
  });

  it('expires warm state after WARM_CACHE_TTL_MS (1 minute)', () => {
    const t0 = 2_000_000;
    patchWarmState('https://box.ts.net', { activeTab: 'storage', storagePath: '/mnt/media' }, t0);

    const stillFresh = loadWarmState('https://box.ts.net', t0 + WARM_CACHE_TTL_MS);
    assert.ok(stillFresh);

    const expired = loadWarmState('https://box.ts.net', t0 + WARM_CACHE_TTL_MS + 1);
    assert.equal(expired, null);
  });

  it('clears warm state per server or globally', () => {
    const t0 = 3_000_000;
    patchWarmState('https://a.ts.net', { activeTab: 'docker' }, t0);
    patchWarmState('https://b.ts.net', { activeTab: 'security' }, t0);

    clearWarmState('https://a.ts.net');
    assert.equal(loadWarmState('https://a.ts.net', t0 + 1000), null);
    assert.equal(loadWarmState('https://b.ts.net', t0 + 1000)?.activeTab, 'security');

    clearWarmState();
    assert.equal(loadWarmState('https://b.ts.net', t0 + 1000), null);
  });
});
