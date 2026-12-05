import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as W from '../src/wisp.js';
import { loadConfig, describe } from '../src/config.js';

test('framing round-trip (CONNECT/DATA/CONTINUE/CLOSE)', () => {
  const c = W.parse(W.connect(7, W.UDP, 'router.bittorrent.com', 6881));
  assert.deepEqual([c.type, c.id, c.streamType, c.port, c.host], [1, 7, 2, 6881, 'router.bittorrent.com']);
  const d = W.parse(W.data(9, new Uint8Array([1, 2, 3]))); assert.deepEqual([d.type, d.id, [...d.payload]], [2, 9, [1, 2, 3]]);
  assert.equal(W.parse(W.cont(0, 128)).remaining, 128);
  assert.equal(W.parse(W.close(3, 0x48)).reason, 0x48);
  assert.throws(() => W.parse(new Uint8Array(2)));
});
test('defaults: every protection OFF', () => {
  const cfg = loadConfig({});
  assert.equal(cfg.key, ''); assert.deepEqual(cfg.origins, []); assert.equal(cfg.blockPrivate, false);
  assert.equal(cfg.blockPorts.size, 0); assert.equal(cfg.maxStreams, 0); assert.equal(cfg.maxBytes, 0);
  assert.equal(cfg.rate, 0); assert.equal(cfg.idleMs, 0);
  assert.equal(describe(cfg), 'protections: none (defaults)');
});
test('switches turn protections on', () => {
  const cfg = loadConfig({ RELAY_KEY: 'x'.repeat(32), RELAY_ORIGINS: 'https://pwa.akeyo.io, https://torrent.akeyo.io', RELAY_BLOCK_PRIVATE: 'true',
    RELAY_BLOCK_PORTS: '25,465', RELAY_MAX_STREAMS: '32', RELAY_MAX_MB: '200', RELAY_RATE_LIMIT_KBPS: '2048', RELAY_IDLE_TIMEOUT_S: '120' });
  assert.deepEqual(cfg.origins, ['https://pwa.akeyo.io', 'https://torrent.akeyo.io']);
  assert.deepEqual([...cfg.blockPorts], [25, 465]);
  assert.equal(cfg.maxBytes, 200 * 1048576); assert.equal(cfg.rate, 2048 * 1024);
  assert.match(describe(cfg), /key, origins, block-private, block-ports, max-streams, max-bytes, rate-limit, idle-timeout/);
});
test('opt-in helpers: key, private IPs, budgets', async () => {
  assert.equal(await W.keyOk('a'.repeat(32), 'a'.repeat(32)), true);
  assert.equal(await W.keyOk('a'.repeat(31), 'a'.repeat(32)), false);
  assert.equal(await W.keyOk('', 'a'), false);
  for (const ip of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '192.168.1.1', '::1', 'fd00::1', '::ffff:10.0.0.1']) assert.equal(W.privateIP(ip), true, ip);
  for (const ip of ['1.1.1.1', '93.184.215.14', '2606:4700::1111']) assert.equal(W.privateIP(ip), false, ip);
  const b = new W.ByteBudget(10); assert.equal(b.add(10), true); assert.equal(b.add(1), false);
  const t = new W.TokenBucket(1000, 2000, 0); assert.equal(t.take(2000, 0), 0); assert.equal(t.take(500, 0), 500);
});
