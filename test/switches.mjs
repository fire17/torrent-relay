// CI check that each opt-in switch actually refuses when ON (and that defaults let everything through).
// Runs a second relay instance in-process with protections enabled; no network beyond loopback + example.com.
import WebSocket from 'ws';
import * as W from '../src/wisp.js';
import { createRelay } from '../src/server.js';
import { loadConfig } from '../src/config.js';

const KEY = 'k'.repeat(40);
const relay = createRelay(loadConfig({ RELAY_KEY: KEY, RELAY_ORIGINS: 'https://pwa.akeyo.io', RELAY_BLOCK_PRIVATE: '1', RELAY_BLOCK_PORTS: '25', RELAY_LOG: 'quiet' }));
const port = await relay.listen(0);
const base = `ws://127.0.0.1:${port}/wisp`;
const results = [];
const check = (name, ok, detail) => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); };

function upgrade(url, origin) {
  return new Promise((res) => {
    const ws = new WebSocket(url, { headers: origin ? { Origin: origin } : {} });
    ws.once('open', () => res({ ws, status: 101 }));
    ws.once('unexpected-response', (_, r) => res({ status: r.statusCode }));
    ws.once('error', () => res({ status: 0 }));
  });
}
function closeReason(ws, id, host, port) {
  return new Promise((res) => {
    const t = setTimeout(() => res('timeout'), 8000);
    ws.on('message', (raw) => { const p = W.parse(raw); if (p.id === id && p.type === W.T.CLOSE) { clearTimeout(t); res('0x' + p.reason.toString(16)); } });
    ws.send(W.connect(id, W.TCP, host, port));
  });
}

check('no key → 401', (await upgrade(base, 'https://pwa.akeyo.io')).status === 401);
check('wrong key → 401', (await upgrade(base + '?k=' + 'x'.repeat(40), 'https://pwa.akeyo.io')).status === 401);
check('bad origin → 403', (await upgrade(base + '?k=' + KEY, 'https://evil.example')).status === 403);
const ok = await upgrade(base + '?k=' + KEY, 'https://pwa.akeyo.io');
check('key + origin → 101', ok.status === 101);
check('block-private: 127.0.0.1:22 → CLOSE 0x48', (await closeReason(ok.ws, 11, '127.0.0.1', 22)) === '0x48');
check('block-private: 169.254.169.254:80 → CLOSE 0x48', (await closeReason(ok.ws, 12, '169.254.169.254', 80)) === '0x48');
check('block-ports: example.com:25 → CLOSE 0x48', (await closeReason(ok.ws, 13, 'example.com', 25)) === '0x48');
ok.ws.close();
await relay.close();

// Defaults: a second instance with no switches accepts any origin / no key.
const open = createRelay(loadConfig({ RELAY_LOG: 'quiet' }));
const p2 = await open.listen(0);
const d = await upgrade(`ws://127.0.0.1:${p2}/wisp`, 'https://anything.example');
check('defaults: any origin, no key → 101', d.status === 101);
d.ws?.close(); await open.close();
process.exit(results.every(Boolean) ? 0 : 1);
