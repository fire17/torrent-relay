# torrent-relay

A small **Wisp** relay server for Node (MIT). It lets a browser VM (for example [v86](https://github.com/copy/v86) with
`net_device: { relay_url: 'wss://<host>/wisp' }`) open real **TCP and UDP** sockets, so Linux in the browser gets internet:
`apk add`, `wget`, BitTorrent with DHT, and so on.

- Protocol: Wisp v1 (CONNECT / DATA / CONTINUE / CLOSE), with UDP streams (stream type 2). Written from the
  [Wisp protocol spec](https://github.com/MercuryWorkshop/wisp-protocol) by ading2210 / Mercury Workshop (CC-BY-4.0).
  No code from other Wisp implementations is used.
- One dependency: [`ws`](https://github.com/websockets/ws) 8.23.0 (MIT), pinned in `package-lock.json`.

## Run

    npm ci
    PORT=8080 node src/server.js        # → ws://<host>:8080/wisp , GET /health for stats

Put it behind any HTTPS front (cloudflared, Caddy, nginx) so browsers can use `wss://`.

## Switches (all OFF by default)

By default the relay has **no limits**: any origin, no key, every destination, full speed.
Each protection below is an environment variable you can turn on:

| Variable | Default | When set |
|---|---|---|
| `RELAY_KEY` | off | Clients must connect with `?k=<key>` (constant-time check). Wrong or missing key → HTTP 401 before any stream opens. |
| `RELAY_ORIGINS` | off | Comma list of allowed `Origin` headers, e.g. `https://pwa.akeyo.io,https://torrent.akeyo.io`. Others → 403. (Browsers only; scripts can fake Origin, so pair it with a key.) |
| `RELAY_BLOCK_PRIVATE` | off | `true` → refuse destinations that resolve to private, loopback, link-local, CGNAT, multicast or cloud-metadata (169.254.169.254) addresses. Checked after DNS; the relay connects to the vetted address. |
| `RELAY_BLOCK_PORTS` | off | Comma list of destination ports to refuse, e.g. `25`. |
| `RELAY_MAX_STREAMS` | off | Max open streams per WebSocket. |
| `RELAY_MAX_MB` | off | Max MB per WebSocket (both directions); then everything closes. |
| `RELAY_RATE_LIMIT_KBPS` | off | Per-client-IP rate (KB/s, token bucket, `RELAY_BURST_MB` burst, default 16). |
| `RELAY_IDLE_TIMEOUT_S` | off | Close streams idle this many seconds. |
| `RELAY_TRUST_PROXY` | off | `true` → take the client IP from `CF-Connecting-IP` / `X-Forwarded-For` (needed for per-IP limits behind a proxy). |
| `RELAY_PATH` | `/wisp` | WebSocket path. |
| `RELAY_LOG` | `info` | `debug`, `info` or `quiet`. Keys and payloads are never logged. |

The startup line prints which protections are on, e.g. `protections: none (defaults)`.

## What running it with defaults means

With every switch off, anyone who finds the URL can use the relay as an open TCP/UDP proxy, and all traffic leaves
from **your** IP address (torrents, scans, anything). Turn on at least `RELAY_KEY` if the URL could be seen by others.

## Tests

- `npm test`: framing, defaults-off, switches, helper functions.
- CI (`.github/workflows/test.yml`): starts the relay on the runner for a few minutes and proves, as a Wisp client,
  a TCP stream to `example.com:80` (HTTP 200) and a UDP BitTorrent DHT ping to `router.bittorrent.com:6881` (KRPC reply),
  first on localhost and then through a temporary cloudflared quick tunnel (pinned 2026.11.0, sha256-checked).
  It also checks that each switch refuses when on. The job then exits; it does not host the relay.

License: MIT
