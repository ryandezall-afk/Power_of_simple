import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compareSemver, getAgentUpdateStatus } from '../src/lib/updates.ts';

describe('updates.ts version comparison & server agent status', () => {
  it('compares semver strings with or without leading v', () => {
    assert.equal(compareSemver('1.0.6', 'v1.0.6'), 0);
    assert.ok(compareSemver('1.0.7', '1.0.6') > 0);
    assert.ok(compareSemver('1.0.5', '1.0.6') < 0);
  });

  it('reports up_to_date when agent matches or exceeds latest release', () => {
    assert.deepEqual(getAgentUpdateStatus('1.0.6', '1.0.6'), {
      state: 'up_to_date',
      currentVersion: '1.0.6',
      latestVersion: '1.0.6',
      hasUpdate: false,
    });
    assert.deepEqual(getAgentUpdateStatus('v1.0.7', '1.0.6'), {
      state: 'up_to_date',
      currentVersion: '1.0.7',
      latestVersion: '1.0.6',
      hasUpdate: false,
    });
  });

  it('reports update_available when latest release is newer than agent', () => {
    assert.deepEqual(getAgentUpdateStatus('1.0.5', '1.0.6'), {
      state: 'update_available',
      currentVersion: '1.0.5',
      latestVersion: '1.0.6',
      hasUpdate: true,
    });
  });

  it('reports unknown when agent version or latest release is missing', () => {
    assert.deepEqual(getAgentUpdateStatus(null, '1.0.6'), {
      state: 'unknown',
      currentVersion: null,
      latestVersion: '1.0.6',
      hasUpdate: false,
    });
    assert.deepEqual(getAgentUpdateStatus('1.0.6', null), {
      state: 'unknown',
      currentVersion: '1.0.6',
      latestVersion: null,
      hasUpdate: false,
    });
  });
});
