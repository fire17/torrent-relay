// End-to-end proof, run in CI: connect to a relay URL as a Wisp client and prove
//   (1) a TCP stream to example.com:80 returns an HTTP 200, and
//   (2) a UDP stream doing a BitTorrent DHT ping (KRPC) to router.bittorrent.com:6881 gets a KRPC reply.
// usage: node test/e2e.mjs <ws(s)://host/wisp[?k=…]>   → prints PROOF lines + JSON summary; exit 1 on failure.
import WebSocket from 'ws';
import { randomBytes } from 'node:crypto';
import * as W from '../src/wisp.js';

const url = process.argv[2];
if (!url) { console.error('usage: e2e.mjs <ws-url>'); process.exit(2); }
const t0 = performance.now();
const ws = new WebSocket(url, { headers: { Origin: 'https://pwa.akeyo.io' } });
ws.binaryType = 'nodebuffer';
const waiters = new Map(); // id -> { onData, onClose }
let openedMs = 0;
ws.on('message', (raw) => {
  const p = W.parse(raw);
  const w = waiters.get(p.id); if (!w) return;
  if (p.type === W.T.DATA) w.onData(Buffer.from(p.payload));
  else if (p.type === W.T.CLOSE) w.onClose(p.reason);
});
const opened = new Promise((ok, fail) => { ws.once('open', () => { openedMs = performance.now() - t0; ok(); }); ws.once('error', fail); ws.once('unexpected-response', (_, r) => fail(new Error('HTTP ' + r.statusCode))); });

function stream(id, type, host, port, payload, until, timeoutMs = 15000) {
  return new Promise((ok, fail) => {
    const chunks = []; const s0 = performance.now();
    const timer = setTimeout(() => { waiters.delete(id); fail(new Error(`stream ${id} timeout`)); }, timeoutMs);
    const finish = (r) => { clearTimeout(timer); waiters.delete(id); ok({ ...r, ms: Math.round(performance.now() - s0) }); };
    waiters.set(id, {
      onData: (b) => { chunks.push(b); const all = Buffer.concat(chunks); if (until(all)) { ws.send(W.close(id, W.R.VOLUNTARY)); finish({ buf: all }); } },
      onClose: (reason) => { const all = Buffer.concat(chunks); until(all) ? finish({ buf: all }) : (clearTimeout(timer), waiters.delete(id), fail(new Error(`stream ${id} closed 0x${reason.toString(16)}`))); },
    });
    ws.send(W.connect(id, type, host, port));
    ws.send(W.data(id, payload));
  });
}

// Minimal bencode for the KRPC ping: d1:ad2:id20:<id>e1:q4:ping1:t2:<t>1:y1:qe
const nodeId = randomBytes(20), tx = randomBytes(2);
const ping = Buffer.concat([Buffer.from('d1:ad2:id20:'), nodeId, Buffer.from('e1:q4:ping1:t2:'), tx, Buffer.from('1:y1:qe')]);

try {
  await opened;
  const tcp = await stream(1, W.TCP, 'example.com', 80,
    Buffer.from('GET / HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\nUser-Agent: torrent-relay-e2e\r\n\r\n'),
    (b) => /^HTTP\/1\.[01] \d{3}/.test(b.toString('latin1')) && b.includes('\r\n\r\n'));
  const status = tcp.buf.toString('latin1').split('\r\n')[0];
  console.log(`PROOF TCP example.com:80 -> "${status}" in ${tcp.ms} ms`);
  if (!/ 200 /.test(status)) throw new Error('expected HTTP 200, got ' + status);

  const udp = await stream(2, W.UDP, 'router.bittorrent.com', 6881, ping,
    (b) => b.length > 0 && b.includes(Buffer.from('1:y1:r')) && b.includes(Buffer.concat([Buffer.from('1:t2:'), tx])));
  const rid = udp.buf.indexOf('2:id20:');
  console.log(`PROOF UDP router.bittorrent.com:6881 DHT ping -> KRPC reply (${udp.buf.length} B, y=r, t matches${rid >= 0 ? ', node id ' + udp.buf.subarray(rid + 7, rid + 27).toString('hex').slice(0, 12) + '…' : ''}) in ${udp.ms} ms`);

  console.log('SUMMARY ' + JSON.stringify({ url: url.replace(/k=[^&]+/, 'k=…'), wsOpenMs: Math.round(openedMs), tcpMs: tcp.ms, udpMs: udp.ms, ok: true }));
  ws.close(); process.exit(0);
} catch (e) {
  console.log('FAIL ' + e.message);
  console.log('SUMMARY ' + JSON.stringify({ url: url.replace(/k=[^&]+/, 'k=…'), ok: false, error: e.message }));
  try { ws.close(); } catch {} process.exit(1);
}
