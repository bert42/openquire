import { expect, test } from 'bun:test';
import { addressGroup, clientAddress } from '../src/lib/server/hosted/address';

const SOCKET = '10.0.0.5';

test('the visitor is the entry two places from the right by default; forged entries on the left are ignored', () => {
  // Cloudflare appends the visitor, Traefik appends the Cloudflare edge
  expect(clientAddress('203.0.113.7, 172.68.1.1', SOCKET, 2)).toBe('203.0.113.7');
  expect(clientAddress('1.1.1.1, 9.9.9.9, 203.0.113.7, 172.68.1.1', SOCKET, 2)).toBe('203.0.113.7');
  expect(clientAddress('evil, 203.0.113.7,172.68.1.1', SOCKET, 2)).toBe('203.0.113.7');
  expect(clientAddress('2001:db8::1, 172.68.1.1', SOCKET, 2)).toBe('2001:db8::1');
});

test('other hop counts pick their own place', () => {
  expect(clientAddress('1.1.1.1, 203.0.113.7', SOCKET, 1)).toBe('203.0.113.7');
  expect(clientAddress('203.0.113.7, 172.68.1.1, 10.1.1.1', SOCKET, 3)).toBe('203.0.113.7');
  expect(clientAddress('203.0.113.7, 172.68.1.1', SOCKET, 0)).toBe(SOCKET);
});

test('too few entries, an empty header or none at all fall back to the socket address', () => {
  expect(clientAddress('172.68.1.1', SOCKET, 2)).toBe(SOCKET);
  expect(clientAddress('', SOCKET, 2)).toBe(SOCKET);
  expect(clientAddress(' , ', SOCKET, 2)).toBe(SOCKET);
  expect(clientAddress(null, SOCKET, 2)).toBe(SOCKET);
});

test('IPv4 addresses group by /24', () => {
  expect(addressGroup('203.0.113.7')).toBe('203.0.113.0/24');
  expect(addressGroup('203.0.113.250')).toBe(addressGroup('203.0.113.7'));
  expect(addressGroup('203.0.114.7')).not.toBe(addressGroup('203.0.113.7'));
  expect(addressGroup('::ffff:203.0.113.7')).toBe('203.0.113.0/24');
});

test('IPv6 addresses group by /64, however they are written', () => {
  expect(addressGroup('2001:db8:1:2::1')).toBe('2001:db8:1:2::/64');
  expect(addressGroup('2001:0DB8:0001:0002:ffff:1:2:3')).toBe('2001:db8:1:2::/64');
  expect(addressGroup('2001:db8::1')).toBe('2001:db8:0:0::/64');
  expect(addressGroup('2001:db8:1:3::1')).not.toBe(addressGroup('2001:db8:1:2::1'));
  expect(addressGroup('::1')).toBe('0:0:0:0::/64');
});

test('anything else is its own group', () => {
  expect(addressGroup('not an address')).toBe('not an address');
});
