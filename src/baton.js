// Baton runner: starts the relay, waits for the tunnel URL, then keeps the process alive while users are connected.
// Exits (code 0) when idle for IDLE_MIN minutes, or when MAX_MIN minutes have passed, whichever comes first.
// The workflow around it publishes/clears baton.json; this file only decides WHEN to stop.
//   env: IDLE_MIN (default 10), MAX_MIN (default 300), STATUS_FILE (optional: JSON status written every 15 s)
import { writeFileSync } from 'node:fs';
import { createRelay } from './server.js';
import { loadConfig, describe } from './config.js';

const cfg = loadConfig();
const IDLE_MS = (Number(process.env.IDLE_MIN) || 10) * 60000;
const MAX_MS = (Number(process.env.MAX_MIN) || 300) * 60000;
const relay = createRelay(cfg);
const port = await relay.listen(cfg.port);
const t0 = Date.now();
let lastBusy = Date.now(), peak = 0;

const tick = () => {
  const s = relay.stats, now = Date.now();
  // Busy = a socket is open now, OR any socket/stream event happened since the last tick (short connections that
  // open and close between 15 s ticks used to be missed, so idle was counted from relay start).
  if (s.sockets > 0) lastBusy = now;
  if (s.lastActive > lastBusy) lastBusy = s.lastActive;
  peak = Math.max(peak, s.sockets, s.lastActive > t0 && peak === 0 ? 1 : 0);
  const idleFor = now - lastBusy, upFor = now - t0;
  const status = { port, protections: describe(cfg), sockets: s.sockets, peakSockets: peak, streams: s.streams, tcp: s.tcp, udp: s.udp,
    upMin: +(upFor / 60000).toFixed(1), idleMin: +(idleFor / 60000).toFixed(1), idleLimitMin: IDLE_MS / 60000, maxMin: MAX_MS / 60000 };
  if (process.env.STATUS_FILE) try { writeFileSync(process.env.STATUS_FILE, JSON.stringify(status)); } catch {}
  let why = null;
  if (idleFor >= IDLE_MS) why = `idle ${status.idleMin} min (limit ${IDLE_MS / 60000})`;
  else if (upFor >= MAX_MS) why = `max time ${status.upMin} min (limit ${MAX_MS / 60000})`;
  if (why) { console.log(new Date().toISOString(), 'stopping:', why, JSON.stringify(status)); relay.close().finally(() => process.exit(0)); }
};
setInterval(tick, 15000);
console.log(new Date().toISOString(), `baton relay up on :${port}; idle limit ${IDLE_MS / 60000} min, max ${MAX_MS / 60000} min; ${describe(cfg)}`);
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { console.log('signal', sig); relay.close().finally(() => process.exit(0)); });
