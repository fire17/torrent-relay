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

## Desktop app (standalone, no Node needed)

Download the archive for your computer from the **Releases** page, unpack it, and run:

    ./torrent-relay              # macOS / Linux  (Windows: torrent-relay.exe)
    ./torrent-relay --tunnel     # also open a temporary public URL and print a phone pairing link

With `--tunnel` it prints two lines you can use from the phone:

    PUBLIC  wss://<random>.trycloudflare.com/wisp
    PAIR    https://pwa.akeyo.io/?linux=1&relay=wisps%3A%2F%2F<random>.trycloudflare.com%2Fwisp

Open the PAIR link on the phone: the browser Linux then uses this computer's internet. The archives include the
`cloudflared` binary (Apache-2.0) for `--tunnel`. macOS builds are ad-hoc signed, not notarized (right-click → Open the
first time); the Windows build is unsigned (SmartScreen may warn). Built in CI from this repo with Node 24 (SEA).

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

## Baton on GitHub Actions (`.github/workflows/baton.yml`)

A presence-driven relay host. Started on demand; serves while browsers are connected; stops when idle.

- **Start:** `gh workflow run baton.yml` (or the Actions tab → baton → Run workflow). Inputs `idle_min` / `max_min` override
  the repo variables for one run.
- **Discovery:** the live `wss://…/wisp` URL is written to `baton.json` on the `baton` branch:
  `https://raw.githubusercontent.com/<owner>/<repo>/baton/baton.json` → `{url, started, expires, version, idleMin, run}`.
  On exit it is replaced by `{url: null, stopped, run}`.
- **Stops when:** no WebSocket has been connected for `BATON_IDLE_MIN` minutes (repo variable, default 10), or after
  `BATON_MAX_MIN` minutes (default 300; GitHub's hard job limit is 6 h).
- **Always-on (OFF):** set repo variable `BATON_MODE=always` to also start on a cron and re-start via a `workflow_run`
  chain with `baton-tick.yml`. Best-effort: GitHub may throttle long chains.
- **Protections:** the same opt-in switches as above, read from repo variables (`RELAY_ORIGINS`, `RELAY_BLOCK_PRIVATE`,
  `RELAY_BLOCK_PORTS`, `RELAY_MAX_STREAMS`, `RELAY_MAX_MB`, `RELAY_RATE_LIMIT_KBPS`, `RELAY_IDLE_TIMEOUT_S`) and the
  repo secret `RELAY_KEY`. All unset = no protections.
- `baton-proof.yml`: reads `baton.json` and proves TCP + UDP through the live URL.

**Tunnel reliability:** the baton uses a cloudflared *quick tunnel* (trycloudflare.com, no account). Quick tunnels have
no uptime guarantee, and creating them is rate-limited (seen: HTTP 429 "Tunnelstore request failed" from GitHub's shared
runner IPs when several were created within minutes). `scripts/quick-tunnel.sh` retries with backoff (10/20/40/60/90 s).
Robust upgrades: a **named tunnel** (needs a Cloudflare account + a tunnel token as a repo secret), or running this same
server as a **desktop relay** on your own machine.

**Account risk (read this):** GitHub's terms for Actions say hosted runners should not be used for activity unrelated to
building/testing the repository's software, or as part of a serverless/production service. Running a public relay here can
lead GitHub to disable the repository or restrict the account. The owner chose to run it knowingly.

License: MIT
