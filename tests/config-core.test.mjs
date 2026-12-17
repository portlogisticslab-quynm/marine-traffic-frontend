// Unit tests for js/config-core.js. Run: node --test tests/
import assert from 'node:assert/strict';
import test from 'node:test';

import { isGatewayFailure, rebase, resolveBases } from '../js/config-core.js';

const loc = (protocol, hostname, port = '') => ({ protocol, hostname, port });

test('production host uses the Worker, home backup and VPS for the WebSocket', () => {
  const b = resolveBases(loc('https:', 'traffic.ose.vn'), null);
  assert.deepEqual(b, {
    api: 'https://api-traffic.ose.vn',
    backup: 'https://api-traffic-home.ose.vn',
    direct: 'https://api-traffic-vps.ose.vn',
    failover: true,
  });
});

test('marine-traffic.ose.vn and the traffic.ose.vn alias map to the same backends', () => {
  const a = resolveBases(loc('https:', 'marine-traffic.ose.vn'), null);
  const b = resolveBases(loc('https:', 'traffic.ose.vn'), null);
  assert.deepEqual(a, b);
  assert.equal(a.api, 'https://api-traffic.ose.vn');
  assert.equal(a.failover, true);
});

test('forced ?api= wins, has no backup and strips the trailing slash', () => {
  const b = resolveBases(loc('https:', 'traffic.ose.vn'), 'https://api-traffic-vps.ose.vn/');
  assert.deepEqual(b, {
    api: 'https://api-traffic-vps.ose.vn',
    backup: null,
    direct: 'https://api-traffic-vps.ose.vn',
    failover: false,
  });
});

test('local development defaults', () => {
  assert.equal(resolveBases(loc('http:', 'localhost', '8080'), null).api, 'http://localhost:8000');
  assert.equal(resolveBases(loc('http:', '127.0.0.1', '8000'), '').api, '');
  assert.equal(resolveBases(loc('file:', ''), null).api, 'http://localhost:8000');
  assert.equal(resolveBases(loc('http:', 'localhost', '8080'), null).failover, false);
});

test('only 502 and 504 count as gateway failures (503 = read-only, not a failure)', () => {
  assert.equal(isGatewayFailure(502), true);
  assert.equal(isGatewayFailure(504), true);
  for (const s of [200, 401, 403, 429, 500, 503]) assert.equal(isGatewayFailure(s), false);
});

test('rebase swaps the origin of the Worker for the backup', () => {
  assert.equal(
    rebase('https://api-traffic.ose.vn/api/v1/ais/live?bbox=1', 'https://api-traffic.ose.vn', 'https://api-traffic-home.ose.vn'),
    'https://api-traffic-home.ose.vn/api/v1/ais/live?bbox=1',
  );
  assert.equal(rebase('https://other/x', 'https://api-traffic.ose.vn', 'https://b'), 'https://other/x');
});
