import test from 'node:test';
import assert from 'node:assert/strict';
import { formatMappedPortsForEditor, parsePortMappingsText } from '../src/lib/ports.ts';

test('formatMappedPortsForEditor excludes bare exposed ports and invalid */0 entries', () => {
  const formatted = formatMappedPortsForEditor([
    '80/tcp',
    '443/tcp',
    '443/udp',
    '67/udp',
    '853/tcp',
    '8053/tcp',
    '53443/tcp',
    '53/0',
    '5380/0',
    '100.79.127.92:53->53/tcp',
    '100.79.127.92:53->53/udp',
    '127.0.0.1:5380->5380/tcp',
    '0.0.0.0:8096->8096/tcp',
    ':::8096->8096/tcp',
  ]);

  assert.equal(
    formatted,
    [
      '100.79.127.92:53:53',
      '100.79.127.92:53:53/udp',
      '127.0.0.1:5380:5380',
      '8096:8096',
    ].join('\n')
  );
});

test('parsePortMappingsText preserves host_ip and ignores bare exposed ports and */0 entries', () => {
  const parsed = parsePortMappingsText(
    [
      '443/tcp',
      '80/tcp',
      '80',
      '53/0',
      '5380/0',
      '0:53',
      '53:0',
      '100.79.127.92:53:53/tcp',
      '100.79.127.92:53:53/udp',
      '127.0.0.1:5380:5380',
      '8096:8096',
    ].join('\n')
  );

  assert.deepEqual(parsed, [
    { host_ip: '100.79.127.92', host_port: '53', container_port: '53', protocol: 'tcp' },
    { host_ip: '100.79.127.92', host_port: '53', container_port: '53', protocol: 'udp' },
    { host_ip: '127.0.0.1', host_port: '5380', container_port: '5380', protocol: 'tcp' },
    { host_port: '8096', container_port: '8096', protocol: 'tcp' },
  ]);
});

test('parsePortMappingsText returns empty list when user clears all mappings', () => {
  assert.deepEqual(parsePortMappingsText('  \n  '), []);
});
