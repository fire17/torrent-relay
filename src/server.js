// torrent-relay: a Wisp v1 (+ v2 UDP extension) server for Node. MIT.
// Gives a browser VM (v86, net_device relay_url 'wss://…/wisp') real TCP and UDP sockets.
// Defaults: no limits, any origin, no key. Every protection is an opt-in switch (see config.js / README).
import http from 'node:http';
import net from 'node:net';
import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import { WebSocketServer } from 'ws';
import * as W from './wisp.js';
import { loadConfig, describe } from './config.js';

const BUFFER = 128; // packets a client may send per TCP stream before it must wait for CONTINUE

export function createRelay(cfg = loadConfig()) {
  const log = (lvl, ...a) => { if (cfg.log === 'debug' || (cfg.log === 'info' && lvl !== 'debug')) console.log(new Date().toISOString(), lvl, ...a); };
  const buckets = new Map();
  const stats = { sockets: 0, streams: 0, tcp: 0, udp: 0, bytesIn: 0, bytesOut: 0, lastActive: 0 }; // lastActive: ms epoch of last socket/stream event

  const server = http.createServer((req, res) => {
    if (req.url === '/health') { res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); return res.end(JSON.stringify({ ok: true, ...stats })); }
    res.writeHead(404); res.end('not found\n');
  });
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 1 << 20 });

  server.on('upgrade', async (req, sock, head) => {
    const url = new URL(req.url, 'http://x');
    const deny = (code, msg) => { sock.end(`HTTP/1.1 ${code} ${msg}\r\nconnection: close\r\n\r\n`); log('info', 'deny', code, msg); };
    if (url.pathname !== cfg.path && url.pathname !== cfg.path + '/') return deny(404, 'Not Found');
    if (cfg.origins.length && !cfg.origins.includes(req.headers.origin || '')) return deny(403, 'Forbidden');
    if (cfg.key && !(await W.keyOk(url.searchParams.get('k') || '', cfg.key))) return deny(401, 'Unauthorized');
    const ip = (cfg.trustProxy && (req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0].trim())) || req.socket.remoteAddress;
    wss.handleUpgrade(req, sock, head, (ws) => serve(ws, ip));
  });

  function serve(ws, ip) {
    stats.sockets++; stats.lastActive = Date.now();
    const streams = new Map();
    const budget = cfg.maxBytes ? new W.ByteBudget(cfg.maxBytes) : null;
    let bucket = null;
    if (cfg.rate) { if (!buckets.has(ip)) buckets.set(ip, new W.TokenBucket(cfg.rate, cfg.burst, Date.now())); bucket = buckets.get(ip); }
    const send = (u8) => { if (ws.readyState === 1) ws.send(u8); };
    const charge = (n) => { if (!budget || budget.add(n)) return true; for (const id of [...streams.keys()]) end(id, W.R.THROTTLED); ws.close(1008, 'byte cap'); return false; };
    const pace = (n) => { if (!bucket) return null; const ms = bucket.take(n, Date.now()); return ms ? new Promise((r) => setTimeout(r, Math.min(ms, 5000))) : null; };

    // Handshake: v1 clients expect CONTINUE on stream 0 first; v2 clients also read INFO (we advertise UDP).
    send(W.cont(0, BUFFER));

    function end(id, reason, notify = true) {
      const s = streams.get(id); if (!s || s.closed) return;
      s.closed = true; clearTimeout(s.idle); streams.delete(id);
      try { s.tcp?.destroy(); } catch {} try { s.udp?.close(); } catch {}
      if (notify) send(W.close(id, reason));
    }
    function touch(id) {
      if (!cfg.idleMs) return; const s = streams.get(id); if (!s) return;
      clearTimeout(s.idle); s.idle = setTimeout(() => end(id, W.R.DATA_TIMEOUT), cfg.idleMs);
    }
    async function resolve(host) {
      const h = host.replace(/^\[|\]$/g, '');
      if (W.isIPv4(h) || W.isIPv6(h)) return [h];
      const r = await dns.lookup(h, { all: true, verbatim: true });
      return r.map((x) => x.address);
    }

    async function open(p) {
      if (p.id === 0 || streams.has(p.id)) return send(W.close(p.id, W.R.INVALID));
      if (p.streamType !== W.TCP && p.streamType !== W.UDP) return send(W.close(p.id, W.R.INVALID));
      if (cfg.blockPorts.has(p.port)) return send(W.close(p.id, W.R.BLOCKED));
      if (cfg.maxStreams && streams.size >= cfg.maxStreams) return send(W.close(p.id, W.R.THROTTLED));
      const s = { closed: false, received: 0, queue: [] };
      streams.set(p.id, s); stats.streams++; touch(p.id);
      let ips;
      try { ips = await resolve(p.host); } catch { return end(p.id, W.R.UNREACHABLE); }
      if (!ips.length) return end(p.id, W.R.UNREACHABLE);
      if (cfg.blockPrivate && ips.some(W.privateIP)) return end(p.id, W.R.BLOCKED);
      const ip0 = ips[0]; // connect to the resolved address (when blockPrivate is on, this is the vetted one)
      if (s.closed) return;

      if (p.streamType === W.UDP) {
        stats.udp++;
        s.udp = dgram.createSocket(W.isIPv6(ip0) ? 'udp6' : 'udp4');
        s.udp.on('message', async (msg) => {
          if (s.closed || !charge(msg.length)) return; touch(p.id);
          const w = pace(msg.length); if (w) await w;
          send(W.data(p.id, msg));
        });
        s.udp.on('error', () => end(p.id, W.R.NETWORK_ERROR));
        s.udp.connect(p.port, ip0, () => { s.udpReady = true; for (const d of s.queue.splice(0)) s.udp.send(d); });
        log('debug', 'udp', p.id, p.host, p.port);
        return;
      }

      stats.tcp++;
      const c = net.connect({ host: ip0, port: p.port });
      s.tcp = c;
      const timer = setTimeout(() => end(p.id, W.R.CONNECT_TIMEOUT), cfg.connectMs);
      c.on('connect', () => { clearTimeout(timer); for (const d of s.queue.splice(0)) c.write(d); });
      c.on('data', async (d) => {
        if (!charge(d.length)) return; touch(p.id); stats.bytesIn += d.length;
        const w = pace(d.length); if (w) { c.pause(); await w; c.resume(); }
        send(W.data(p.id, d));
      });
      c.on('error', (e) => { clearTimeout(timer); end(p.id, e.code === 'ECONNREFUSED' ? W.R.REFUSED : W.R.NETWORK_ERROR); });
      c.on('close', () => { clearTimeout(timer); end(p.id, W.R.VOLUNTARY); });
      log('debug', 'tcp', p.id, p.host, p.port);
    }

    ws.on('message', async (raw, isBinary) => {
      stats.lastActive = Date.now();
      if (!isBinary) return;
      let p; try { p = W.parse(raw); } catch { return; }
      if (p.type === W.T.CONNECT) return open(p);
      const s = streams.get(p.id);
      if (p.type === W.T.DATA) {
        if (!s || !charge(p.payload.length)) return; touch(p.id); stats.bytesOut += p.payload.length;
        const chunk = Buffer.from(p.payload);
        const w = pace(chunk.length); if (w) await w;
        if (s.udp) { if (s.udpReady) s.udp.send(chunk); else s.queue.push(chunk); return; }
        if (s.tcp && s.tcp.readyState === 'open') s.tcp.write(chunk); else s.queue.push(chunk);
        if (++s.received >= BUFFER / 2) { s.received = 0; send(W.cont(p.id, BUFFER)); }
      } else if (p.type === W.T.CLOSE) {
        end(p.id, W.R.VOLUNTARY, false);
      }
    });
    ws.on('close', () => { stats.sockets--; stats.lastActive = Date.now(); for (const id of [...streams.keys()]) end(id, W.R.VOLUNTARY, false); });
    ws.on('error', () => {});
  }

  return {
    server, stats,
    listen: (port = cfg.port) => new Promise((r) => server.listen(port, () => { log('info', `listening :${server.address().port}${cfg.path}`, describe(cfg)); r(server.address().port); })),
    close: () => new Promise((r) => { wss.close(); server.close(() => r()); }),
  };
}


if (import.meta.url === `file://${process.argv[1]}`) createRelay().listen();
