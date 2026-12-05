"""Live end-to-end proof (runs in CI): open https://pwa.akeyo.io/?linux=1 in headless Chromium (iPhone 14 profile),
let the page discover the live baton from baton.json, then inside the browser VM:
  1. press "בדיקת רשת" → expect "מחובר ✓"
  2. wget -q -O- http://example.com | head -c 60 → expect HTML
  3. apk update (http:// repo) → report how far it gets
Prints PROOF lines; exits 1 if 1 or 2 fail (apk is reported, not gated)."""
import sys, time, json
from playwright.sync_api import sync_playwright

SITE = sys.argv[1] if len(sys.argv) > 1 else 'https://pwa.akeyo.io/'
ok = True
with sync_playwright() as p:
    dev = dict(p.devices['iPhone 14']); dev.pop('default_browser_type', None)
    b = p.chromium.launch(headless=True)
    page = b.new_context(**dev).new_page()
    errs = []; page.on('pageerror', lambda e: errs.append(str(e)))
    t0 = time.time()
    page.goto(SITE + '?linux=1', wait_until='domcontentloaded')
    page.wait_for_function("document.getElementById('linuxLine').textContent === 'לינוקס פועל ✓'", timeout=120000)
    scripts = page.evaluate("[...document.scripts].map(s=>s.src.split('/').pop()).filter(x=>x.startsWith('linux'))")
    print(f"PROOF boot green in {time.time()-t0:.1f}s; script={scripts}")
    net = page.evaluate('window.pwaLinuxNet || null'); relay = page.evaluate('window.pwaLinuxRelay || ""')
    print(f"PROOF page network source={json.dumps(net)} relay={relay}")
    print(f"PROOF status line before check: {page.inner_text('#actionOut')!r}")

    t1 = time.time(); page.click("#actions button:has-text('בדיקת רשת')")
    page.wait_for_function("/^בדיקת רשת: (?!…)/.test(document.getElementById('actionOut').textContent)", timeout=60000)
    line = page.inner_text('#actionOut')
    print(f"PROOF net check -> {line!r} ({time.time()-t1:.1f}s)")
    if 'מחובר ✓' not in line: ok = False

    r = page.evaluate("c => window.pwaLinuxRun(c, 60000)", 'wget -q -O- http://example.com | head -c 60')
    print(f"PROOF in-VM wget -> rc={r['code']} {r['out']!r}")
    if '<' not in r['out'] or 'html' not in r['out'].lower(): ok = False

    r = page.evaluate("c => window.pwaLinuxRun(c, 120000)",
        'cat /etc/apk/repositories; T=$(date +%s); apk update 2>&1 | tail -n 6; echo "apk_rc=$? secs=$(( $(date +%s) - T ))"')
    print("PROOF in-VM apk update ->")
    for l in r['out'].splitlines(): print('   ', l)

    r = page.evaluate("c => window.pwaLinuxRun(c, 30000)", "ip -o -4 addr show eth0 | awk '{print $4}'; cat /etc/resolv.conf 2>/dev/null | head -3")
    print(f"PROOF in-VM eth0/resolv -> {r['out']!r}")
    page.screenshot(path='pwa-e2e.png')
    print(f"PROOF page errors: {errs[:3]}")
    b.close()
print('RESULT', 'PASS' if ok else 'FAIL')
sys.exit(0 if ok else 1)
