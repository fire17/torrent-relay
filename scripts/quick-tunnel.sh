#!/usr/bin/env bash
# Start a cloudflared quick tunnel to http://127.0.0.1:$1 with retries.
# trycloudflare.com rate-limits tunnel creation (HTTP 429 "Tunnelstore request failed"), especially from shared
# CI IPs, and has no uptime guarantee. We retry with backoff 10/20/40/60/90 s.
# Prints the https URL on stdout and exits 0 once /health answers through it.
# Exit 75 = rate-limited every time (EX_TEMPFAIL); exit 1 = other failure. Logs go to stderr and cf.log.
set -uo pipefail
PORT="${1:?usage: quick-tunnel.sh PORT}"
CF="${CLOUDFLARED:-./cloudflared}"
DELAYS=(0 10 20 40 60 90)
saw429=0
for i in "${!DELAYS[@]}"; do
  d=${DELAYS[$i]}
  if [ "$d" -gt 0 ]; then echo "quick-tunnel: retry $i in ${d}s" >&2; sleep "$d"; fi
  : > cf.log
  nohup "$CF" tunnel --no-autoupdate --url "http://127.0.0.1:${PORT}" >> cf.log 2>&1 &
  pid=$!
  URL=""
  for _ in $(seq 1 45); do
    URL=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' cf.log | head -1 || true)
    [ -n "$URL" ] && break
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    sleep 1
  done
  if [ -z "$URL" ]; then
    if grep -q 'status 429' cf.log; then saw429=1; echo "quick-tunnel: attempt $((i+1)) rate-limited (429)" >&2
    else echo "quick-tunnel: attempt $((i+1)) no URL: $(tail -n 2 cf.log | tr '\n' ' ')" >&2; fi
    kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null
    continue
  fi
  for _ in $(seq 1 45); do
    if curl -fs "$URL/health" >/dev/null; then echo "quick-tunnel: up on attempt $((i+1)): $URL" >&2; echo "$URL"; exit 0; fi
    sleep 2
  done
  echo "quick-tunnel: attempt $((i+1)) got $URL but /health never answered" >&2
  kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null
done
[ "$saw429" = 1 ] && { echo "quick-tunnel: rate-limited on every attempt" >&2; exit 75; }
exit 1
