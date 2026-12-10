import { isUsingNativeSecretStore } from './secureStorage';

export const MAX_DIAGNOSTIC_ERRORS = 20;

export interface DiagnosticErrorEntry {
  ts: string;
  source: string;
  message: string;
}

const errorBuffer: DiagnosticErrorEntry[] = [];
let globalListenersRegistered = false;

export function redactSensitiveText(input: string, extraSecrets: string[] = []): string {
  let out = input;

  // 1. Exact matches for any caller-provided secrets / hostnames
  for (const secret of extraSecrets) {
    const trimmed = secret.trim();
    if (trimmed.length >= 4) {
      out = out.split(trimmed).join('[REDACTED]');
    }
  }

  // 2. Auth headers & tokens
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED_SECRET]');
  out = out.replace(/(X-Session-Token\s*[:=]\s*)[^\s,;]+/gi, '$1[REDACTED_SECRET]');

  // 3. Query string & JSON key-value secrets
  out = out.replace(
    /([?&](?:apiKey|api_key|key|token|qrToken|password|secret)=)[^&\s"'`]+/gi,
    '$1[REDACTED_SECRET]'
  );
  out = out.replace(
    /("(?:apiKey|api_key|token|qrToken|password|secret)"\s*:\s*")[^"]*(")/gi,
    '$1[REDACTED_SECRET]$2'
  );

  // 4. URLs, IPv4 addresses, and local/Tailscale hostnames
  out = out.replace(/\b(?:https?|wss?|pos):\/\/[^\s"'`<>]+/gi, '[REDACTED_HOST]');
  out = out.replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, '[REDACTED_HOST]');
  out = out.replace(
    /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:local|ts\.net|lan|home)(?::\d+)?\b/gi,
    '[REDACTED_HOST]'
  );

  return out;
}

export function recordDiagnosticError(
  source: string,
  err: unknown,
  extraSecrets: string[] = []
): void {
  const rawMessage =
    err instanceof Error ? `${err.name}: ${err.message}` : typeof err === 'string' ? err : String(err);
  const redacted = redactSensitiveText(rawMessage, extraSecrets).slice(0, 320);

  errorBuffer.push({
    ts: new Date().toISOString(),
    source,
    message: redacted,
  });

  if (errorBuffer.length > MAX_DIAGNOSTIC_ERRORS) {
    errorBuffer.splice(0, errorBuffer.length - MAX_DIAGNOSTIC_ERRORS);
  }
}

export function getDiagnosticErrors(): DiagnosticErrorEntry[] {
  return [...errorBuffer];
}

export function clearDiagnosticErrors(): void {
  errorBuffer.length = 0;
}

export function registerGlobalErrorDiagnostics(): void {
  if (typeof window === 'undefined' || globalListenersRegistered) return;
  globalListenersRegistered = true;

  window.addEventListener('error', (event) => {
    recordDiagnosticError('window.error', event.error ?? event.message ?? 'Unknown error');
  });

  window.addEventListener('unhandledrejection', (event) => {
    recordDiagnosticError('unhandledrejection', event.reason ?? 'Unhandled promise rejection');
  });
}

export interface SupportDiagnosticsInput {
  appVersion: string;
  agentVersion?: string | null;
  platform: string;
  distChannel: string;
  enabledModules: string[];
  extraSecrets?: string[];
}

export function buildSupportDiagnostics(input: SupportDiagnosticsInput): string {
  const extra = input.extraSecrets ?? [];
  const payload = {
    appVersion: input.appVersion,
    agentVersion: input.agentVersion || 'unknown',
    platform: input.platform,
    distChannel: input.distChannel,
    secretStore: isUsingNativeSecretStore() ? 'native' : 'fallback',
    enabledModules: input.enabledModules,
    recentErrors: errorBuffer.map((entry) => ({
      ts: entry.ts,
      source: entry.source,
      message: redactSensitiveText(entry.message, extra),
    })),
  };
  return JSON.stringify(payload, null, 2);
}
