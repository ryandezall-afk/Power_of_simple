import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDomGlobals } from './testEnv.ts';
import {
  buildSupportDiagnostics,
  clearDiagnosticErrors,
  MAX_DIAGNOSTIC_ERRORS,
  recordDiagnosticError,
  redactSensitiveText,
} from '../src/lib/diagnostics.ts';

describe('diagnostics.ts redaction and support bundle', () => {
  beforeEach(() => {
    setupDomGlobals();
    clearDiagnosticErrors();
  });

  it('redacts API keys, tokens, URLs, IPv4 addresses, and local/Tailscale hostnames', () => {
    const raw =
      'Failed POST https://my-nas.tail123.ts.net:8420/api/auth?apiKey=secret123&qrToken=qr99 ' +
      'with Bearer super_secret_bearer_token from 192.168.1.44:8420 (X-Session-Token: tok_abc)';
    const redacted = redactSensitiveText(raw, ['my-custom-secret']);

    assert.equal(redacted.includes('secret123'), false);
    assert.equal(redacted.includes('qr99'), false);
    assert.equal(redacted.includes('super_secret_bearer_token'), false);
    assert.equal(redacted.includes('tok_abc'), false);
    assert.equal(redacted.includes('192.168.1.44'), false);
    assert.equal(redacted.includes('my-nas.tail123.ts.net'), false);
  });

  it('caps error buffer at 20 entries and includes required metadata', () => {
    for (let i = 0; i < 25; i++) {
      recordDiagnosticError('api', `Error #${i} connecting to http://10.0.0.5:8420`, ['secret-xyz']);
    }

    const json = buildSupportDiagnostics({
      appVersion: '0.1.22',
      agentVersion: '0.5.1',
      platform: 'linux',
      distChannel: 'linux',
      enabledModules: ['apps', 'storage'],
      extraSecrets: ['secret-xyz'],
    });
    const parsed = JSON.parse(json);

    assert.equal(parsed.appVersion, '0.1.22');
    assert.equal(parsed.agentVersion, '0.5.1');
    assert.equal(parsed.platform, 'linux');
    assert.equal(parsed.distChannel, 'linux');
    assert.deepEqual(parsed.enabledModules, ['apps', 'storage']);
    assert.equal(parsed.recentErrors.length, MAX_DIAGNOSTIC_ERRORS);
    assert.ok(parsed.recentErrors[0].message.includes('Error #5'));
    assert.equal(json.includes('10.0.0.5'), false);
  });
});
