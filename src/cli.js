// torrent-relay command line / desktop entry point. Also the entry for the standalone binaries (Node SEA).
//   torrent-relay [--port N] [--tunnel] [--cloudflared PATH] [--pwa URL] [--quiet]
// Settings come from flags, then environment variables (see README "Switches"), then defaults (all protections OFF).
// --tunnel: start a cloudflared quick tunnel (needs a cloudflared binary next to this one, on PATH, or via
// --cloudflared) and print the public wss:// URL plus a ready-to-open PWA link (?relay=…).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRelay } from './server.js';
import { loadConfig, describe } from './config.js';

export const VERSION = '0.2.0';

function parseArgs(argv) {
  const a = { port: undefined, tunnel: false, cloudflared: '', pwa: 'https://pwa.akeyo.io/', quiet: false, help: false, version: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = () => argv[++i];
    if (k === '--port' || k === '-p') a.port = Number(v());
    else if (k === '--tunnel' || k === '-t') a.tunnel = true;
    else if (k === '--cloudflared') a.cloudflared = v();
    else if (k === '--pwa') a.pwa = v();
    else if (k === '--quiet' || k === '-q') a.quiet = true;
    else if (k === '--help' || k === '-h') a.help = true;
    else if (k === '--version' || k === '-v') a.version = true;
  }
  return a;
}

const HELP = `torrent-relay ${VERSION}: Wisp relay (TCP + UDP) for browser Linux (v86).

  torrent-relay [--port 8080] [--tunnel] [--cloudflared PATH] [--pwa URL] [--quiet]

  --port, -p      local port (default 8080, or env PORT)
  --tunnel, -t    also open a temporary public URL with cloudflared (quick tunnel, no account)
  --cloudflared   path to cloudflared (default: next to this program, then PATH)
  --pwa           PWA to build the pairing link for (default https://pwa.akeyo.io/)

Protections are OFF by default; turn them on with env vars, e.g. RELAY_KEY=…, RELAY_BLOCK_PRIVATE=true
(full list in the README). Stop with Ctrl+C.`;

function findCloudflared(explicit) {
  if (explicit) return explicit;
  const exe = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  const beside = join(dirname(process.execPath), exe);
  return existsSync(beside) ? beside : exe; // fall back to PATH
}

function startTunnel(bin, port, onUrl, log) {
  const cf = spawn(bin, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  let seen = false;
  const scan = (buf) => {
    const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(buf.toString());
    if (m && !seen) { seen = true; onUrl(m[0]); }
    if (/status 429/.test(buf.toString())) log('cloudflared: rate-limited by trycloudflare (429); try again in a minute');
  };
  cf.stdout.on('data', scan); cf.stderr.on('data', scan);
  cf.on('error', (e) => log(`cloudflared not started (${e.code || e.message}). Download it from https://github.com/cloudflare/cloudflared/releases and pass --cloudflared PATH.`));
  cf.on('exit', (code) => { if (!seen) log(`cloudflared exited (${code}) before giving a URL`); });
  return cf;
}

export async function main(argv = process.argv.slice(2)) {
  const a = parseArgs(argv);
  if (a.help) { console.log(HELP); return; }
  if (a.version) { console.log(VERSION); return; }
  const env = { ...process.env };
  if (a.port) env.PORT = String(a.port);
  if (a.quiet) env.RELAY_LOG = 'quiet';
  const cfg = loadConfig(env);
  const relay = createRelay(cfg);
  const port = await relay.listen(cfg.port);
  const say = (...m) => console.log(...m);
  say(`torrent-relay ${VERSION} on ws://127.0.0.1:${port}${cfg.path}  (${describe(cfg)})`);
  let cf = null;
  if (a.tunnel) {
    say('starting cloudflared quick tunnel…');
    cf = startTunnel(findCloudflared(a.cloudflared), port, (https) => {
      const wss = `wss://${https.slice('https://'.length)}${cfg.path}`;
      const relayParam = 'wisps://' + wss.slice('wss://'.length) + (cfg.key ? `?k=${encodeURIComponent(cfg.key)}` : '');
      say(`PUBLIC  ${wss}`);
      say(`PAIR    ${a.pwa}?linux=1&relay=${encodeURIComponent(relayParam)}`);
      say('Open the PAIR link on the phone (or paste the relay into the PWA). Anyone with this URL can use the relay' +
          (cfg.key ? ' only with the key.' : '; set RELAY_KEY to require a key.'));
    }, (m) => say(m));
  }
  const stop = (sig) => { say(`\n${sig}: stopping`); try { cf?.kill(); } catch {} relay.close().finally(() => process.exit(0)); };
  process.on('SIGINT', () => stop('SIGINT')); process.on('SIGTERM', () => stop('SIGTERM'));
}

main().catch((e) => { console.error(e.stack || e.message); process.exit(1); });
