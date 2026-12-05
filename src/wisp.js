// Wisp v1 framing + optional policy helpers. Pure functions, unit-tested with node --test.
// Written from the Wisp protocol spec (github.com/MercuryWorkshop/wisp-protocol, CC-BY-4.0). No code copied.
// Packet: u8 type | u32le stream id | payload. All integers little-endian.

export const T = { CONNECT: 1, DATA: 2, CONTINUE: 3, CLOSE: 4, INFO: 5 };
export const R = {
  VOLUNTARY: 0x02, NETWORK_ERROR: 0x03, INVALID: 0x41, UNREACHABLE: 0x42, CONNECT_TIMEOUT: 0x43,
  REFUSED: 0x44, DATA_TIMEOUT: 0x47, BLOCKED: 0x48, THROTTLED: 0x49,
};
export const TCP = 1, UDP = 2;

export function parse(buf) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (u8.length < 5) throw new Error('short packet');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const p = { type: dv.getUint8(0), id: dv.getUint32(1, true), payload: u8.subarray(5) };
  if (p.type === T.CONNECT) {
    if (p.payload.length < 3) throw new Error('short CONNECT');
    p.streamType = p.payload[0];
    p.port = p.payload[1] | (p.payload[2] << 8);
    p.host = new TextDecoder().decode(p.payload.subarray(3));
  } else if (p.type === T.CONTINUE) {
    p.remaining = p.payload.length >= 4 ? new DataView(p.payload.buffer, p.payload.byteOffset, 4).getUint32(0, true) : 0;
  } else if (p.type === T.CLOSE) {
    p.reason = p.payload.length ? p.payload[0] : 0;
  }
  return p;
}
function frame(type, id, n) {
  const out = new Uint8Array(5 + n), dv = new DataView(out.buffer);
  dv.setUint8(0, type); dv.setUint32(1, id, true);
  return { out, dv };
}
export function connect(id, streamType, host, port) {
  const h = new TextEncoder().encode(host), { out, dv } = frame(T.CONNECT, id, 3 + h.length);
  out[5] = streamType; dv.setUint16(6, port, true); out.set(h, 8); return out;
}
export function data(id, bytes) { const { out } = frame(T.DATA, id, bytes.length); out.set(bytes, 5); return out; }
export function cont(id, remaining) { const { out, dv } = frame(T.CONTINUE, id, 4); dv.setUint32(5, remaining, true); return out; }
export function close(id, reason) { const { out } = frame(T.CLOSE, id, 1); out[5] = reason; return out; }
// INFO (Wisp v2): version + extension list. We advertise UDP (ext 0x01, empty payload).
export function info(major = 2, minor = 0) {
  const { out } = frame(T.INFO, 0, 2 + 5); out[5] = major; out[6] = minor;
  out[7] = 0x01; /* UDP ext, u32 payload length 0 */ return out;
}

// ---- opt-in policy helpers (ALL OFF unless configured; see README "Switches") ----
const V4_PRIVATE = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];
const v4num = (s) => s.split('.').reduce((a, o) => ((a << 8) | (+o & 255)) >>> 0, 0);
export const isIPv4 = (s) => /^(\d{1,3})(\.\d{1,3}){3}$/.test(s) && s.split('.').every((o) => +o <= 255);
export const isIPv6 = (s) => s.includes(':') && /^[0-9a-fA-F:.]+$/.test(s);
export function privateIPv4(s) { const n = v4num(s); return V4_PRIVATE.some(([net, b]) => ((n ^ v4num(net)) >>> (32 - b)) === 0); }
function v6words(s) {
  const [head, tail] = s.toLowerCase().split('::');
  const conv = (part) => (part ? part.split(':').flatMap((g) => (g.includes('.') ? [v4num(g) >>> 16, v4num(g) & 0xffff] : [parseInt(g, 16)])) : []);
  const h = conv(head), t = tail === undefined ? [] : conv(tail);
  return tail === undefined ? h : [...h, ...new Array(8 - h.length - t.length).fill(0), ...t];
}
export function privateIPv6(s) {
  const w = v6words(s);
  if (w.length !== 8 || w.some(Number.isNaN)) return true;
  if (w.every((x) => x === 0) || (w.slice(0, 7).every((x) => x === 0) && w[7] === 1)) return true;
  if (w.slice(0, 5).every((x) => x === 0) && w[5] === 0xffff) return privateIPv4(`${w[6] >>> 8}.${w[6] & 255}.${w[7] >>> 8}.${w[7] & 255}`);
  const top = w[0];
  return (top & 0xfe00) === 0xfc00 || (top & 0xffc0) === 0xfe80 || (top & 0xff00) === 0xff00 || (w[0] === 0x64 && w[1] === 0xff9b);
}
export const privateIP = (ip) => (isIPv4(ip) ? privateIPv4(ip) : isIPv6(ip) ? privateIPv6(ip) : true);

export async function keyOk(given, expected) {
  if (typeof given !== 'string' || !given || typeof expected !== 'string' || !expected) return false;
  const { createHash, timingSafeEqual } = await import('node:crypto');
  const h = (x) => createHash('sha256').update(x).digest();
  return timingSafeEqual(h(given), h(expected));
}
export class ByteBudget { constructor(max) { this.max = max; this.used = 0; } add(n) { this.used += n; return this.used <= this.max; } }
export class TokenBucket {
  constructor(rate, burst, now) { this.rate = rate; this.burst = burst; this.tokens = burst; this.t = now; }
  take(n, now) {
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.t) / 1000) * this.rate); this.t = now;
    this.tokens -= n; return this.tokens >= 0 ? 0 : Math.ceil((-this.tokens / this.rate) * 1000);
  }
}
