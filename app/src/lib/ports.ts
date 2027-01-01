export interface PortMappingPayload {
  host_port: string;
  container_port: string;
  protocol: 'tcp' | 'udp';
  host_ip?: string;
}

function isValidPortNumber(value: string): boolean {
  if (!/^\d+$/.test(value)) return false;
  const num = Number(value);
  return num >= 1 && num <= 65535;
}

/**
 * Format only explicitly host-mapped container ports for the editable textarea.
 * Bare exposed ports (e.g. `443/tcp`, `80/tcp`, and port-zero entries) are excluded so they are
 * never accidentally turned into host port bindings on save.
 * Preserves explicit `host_ip` bindings (e.g. `127.0.0.1:5380:5380`, `100.79.127.92:53:53/udp`).
 */
export function formatMappedPortsForEditor(ports?: string[]): string {
  const seen = new Set<string>();
  const lines: string[] = [];

  for (const raw of ports ?? []) {
    const trimmed = raw.trim();
    const match = trimmed.match(/^(?:([^:\s]+):)?(\d+)->(\d+)(?:\/(tcp|udp))?$/i);
    if (!match) continue;

    const [, rawHostIp, hostPort, containerPort, rawProto] = match;
    if (!isValidPortNumber(hostPort) || !isValidPortNumber(containerPort)) continue;

    const hostIp = rawHostIp && rawHostIp !== '0.0.0.0' && rawHostIp !== '::' ? rawHostIp : '';
    const protoSuffix = rawProto && rawProto.toLowerCase() === 'udp' ? '/udp' : '';
    const prefix = hostIp ? `${hostIp}:` : '';
    const line = `${prefix}${hostPort}:${containerPort}${protoSuffix}`;

    if (!seen.has(line)) {
      seen.add(line);
      lines.push(line);
    }
  }

  return lines.join('\n');
}

/**
 * Parse editable port-mapping lines (`[host_ip:]host_port:container_port[/proto]`)
 * into backend `update_config` port payloads.
 * Bare exposed ports (`443/tcp`, `80`) and invalid port-zero entries are ignored.
 */
export function parsePortMappingsText(text: string): PortMappingPayload[] {
  const ports: PortMappingPayload[] = [];
  const seen = new Set<string>();

  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let portPart = trimmed;
    let proto: 'tcp' | 'udp' = 'tcp';
    if (trimmed.includes('/')) {
      const slashIdx = trimmed.lastIndexOf('/');
      portPart = trimmed.slice(0, slashIdx).trim();
      const protoPart = trimmed.slice(slashIdx + 1).trim().toLowerCase();
      if (protoPart !== 'tcp' && protoPart !== 'udp') {
        continue;
      }
      proto = protoPart;
    }

    const parts = portPart.split(':').map((s) => s.trim());
    let entry: PortMappingPayload | null = null;

    if (parts.length === 3 && parts[0] && isValidPortNumber(parts[1]) && isValidPortNumber(parts[2])) {
      entry = {
        host_ip: parts[0],
        host_port: parts[1],
        container_port: parts[2],
        protocol: proto,
      };
    } else if (parts.length === 2 && isValidPortNumber(parts[0]) && isValidPortNumber(parts[1])) {
      entry = {
        host_port: parts[0],
        container_port: parts[1],
        protocol: proto,
      };
    }

    if (!entry) continue;
    const key = `${entry.host_ip ?? ''}:${entry.host_port}:${entry.container_port}/${entry.protocol}`;
    if (!seen.has(key)) {
      seen.add(key);
      ports.push(entry);
    }
  }

  return ports;
}
