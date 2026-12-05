// Every protection is OFF by default (owner's standing rule). Each one is an opt-in env switch.
const num = (v) => (v === undefined || v === '' ? 0 : Number(v));
const on = (v) => /^(1|true|yes|on)$/i.test(v || '');
const list = (v) => (v || '').split(',').map((s) => s.trim()).filter(Boolean);

export function loadConfig(env = process.env) {
  return {
    port: num(env.PORT) || 8080,
    path: env.RELAY_PATH || '/wisp',
    key: env.RELAY_KEY || '',                          // set → clients must send ?k=<key>
    origins: list(env.RELAY_ORIGINS),                  // set → only these Origin headers may connect
    blockPrivate: on(env.RELAY_BLOCK_PRIVATE),         // on  → refuse private/loopback/link-local/metadata IPs (after DNS)
    blockPorts: new Set(list(env.RELAY_BLOCK_PORTS).map(Number)), // e.g. "25" → refuse those destination ports
    maxStreams: num(env.RELAY_MAX_STREAMS),            // >0 → streams per WebSocket
    maxBytes: num(env.RELAY_MAX_MB) * 1048576,         // >0 → bytes per WebSocket (both directions)
    rate: num(env.RELAY_RATE_LIMIT_KBPS) * 1024,       // >0 → per-client-IP bytes/s (token bucket)
    burst: (num(env.RELAY_BURST_MB) || 16) * 1048576,
    idleMs: num(env.RELAY_IDLE_TIMEOUT_S) * 1000,      // >0 → close streams idle that long
    connectMs: (num(env.RELAY_CONNECT_TIMEOUT_S) || 15) * 1000, // dial timeout (plumbing, not a limit)
    trustProxy: on(env.RELAY_TRUST_PROXY),             // on → client IP from CF-Connecting-IP / X-Forwarded-For
    log: env.RELAY_LOG || 'info',                      // 'debug' | 'info' | 'quiet' (never logs keys or payloads)
  };
}

export function describe(cfg) {
  const on = [];
  if (cfg.key) on.push('key'); if (cfg.origins.length) on.push('origins'); if (cfg.blockPrivate) on.push('block-private');
  if (cfg.blockPorts.size) on.push('block-ports'); if (cfg.maxStreams) on.push('max-streams'); if (cfg.maxBytes) on.push('max-bytes');
  if (cfg.rate) on.push('rate-limit'); if (cfg.idleMs) on.push('idle-timeout');
  return on.length ? `protections: ${on.join(', ')}` : 'protections: none (defaults)';
}
