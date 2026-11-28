"""Live checks for the five hardening changes. Prints PASS/FAIL lines and every content-security-policy violation seen."""
import json, pathlib, re, sys
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
B = "https://www.fdeinaws.com"
results, violations = [], []
RANGE = "fetch('/videos/e01/en.mp4',{headers:{Range:'bytes=0-99'}}).then(r=>r.status+' '+(r.headers.get('content-type')||''))"
CSP_HOOK = """
window.__csp = [];
document.addEventListener('securitypolicyviolation', e => window.__csp.push({d: e.violatedDirective, u: (e.blockedURI||'').slice(0,90), disp: e.disposition, f: (e.sourceFile||'').slice(-40)}));
"""


def rec(name, ok, detail=""):
    results.append(ok); print(("PASS " if ok else "FAIL ") + name + ((" | " + detail) if detail else ""), flush=True)


def login(pg):
    em, pw = (HERE / ".creds" / "cred_enrolled.txt").read_text(encoding="utf-8").split("\n")[:2]
    pg.goto(B + "/login", wait_until="domcontentloaded")
    pg.get_by_role("button", name="Continue with email").click()
    pg.wait_for_selector('input[name="username"]:visible', timeout=30000)
    pg.locator('input[name="username"]:visible').first.fill(em); pg.locator('input[name="password"]:visible').first.fill(pw)
    pg.locator('input[name="password"]:visible').first.press("Enter"); pg.wait_for_url("**/dashboard", timeout=45000)


def harvest(pg, where):
    try:
        for v in pg.evaluate("window.__csp || []"): violations.append((where, v))
    except Exception:
        pass


def pass_cookies(ctx): return sorted(c["name"] for c in ctx.cookies() if c["name"].startswith("CloudFront-"))


with sync_playwright() as p:
    b = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])

    # ---------------------------------------------------------------- 1. Log out clears the pass
    ctx = b.new_context(viewport={"width": 1280, "height": 900}); pg = ctx.new_page(); pg.add_init_script(CSP_HOOK)
    console_csp = []
    pg.on("console", lambda m: console_csp.append(m.text[:160]) if "Content Security Policy" in m.text or "Report Only" in m.text else None)
    for path in ("/", "/course", "/labs", "/register", "/no-such-page"):
        pg.goto(B + path, wait_until="networkidle"); pg.wait_for_timeout(700); harvest(pg, "public " + path)
    login(pg); harvest(pg, "after login")
    pg.goto(B + "/learn/1", wait_until="domcontentloaded"); pg.wait_for_selector("video[data-testid=episode-video]", timeout=30000)
    pg.evaluate("document.querySelector('video').muted=true"); pg.evaluate("document.querySelector('video').play().catch(()=>0)"); pg.wait_for_timeout(2500)
    pg.get_by_role("button", name="Transcript").click(); pg.wait_for_timeout(1500)
    pg.evaluate("document.querySelector('video').currentTime=60"); pg.wait_for_timeout(1000); harvest(pg, "lesson 1 (play, transcript, seek)")
    rec("signed in: pass cookies present and the video streams", pass_cookies(ctx) == ["CloudFront-Key-Pair-Id", "CloudFront-Policy", "CloudFront-Signature"] and pg.evaluate(RANGE).startswith("206 video"), pg.evaluate(RANGE))
    for path in ("/quiz/episode-1", "/dashboard", "/certificate", "/labs/bedrock-lab"):
        pg.goto(B + path, wait_until="networkidle"); pg.wait_for_timeout(900); harvest(pg, "signed-in " + path)
    pg.goto(B + "/learn/2", wait_until="domcontentloaded"); pg.wait_for_selector("video[data-testid=episode-video]", timeout=30000)
    pg.get_by_role("button", name="Log out").first.click(); pg.wait_for_timeout(3500)
    rec("Log out: the site shows signed out", pg.get_by_role("link", name="Log in").count() >= 1)
    rec("Log out: the three pass cookies are gone", pass_cookies(ctx) == [], str(pass_cookies(ctx)))
    after = pg.evaluate(RANGE.replace("{headers", "{cache:'no-store',headers"))
    rec("Log out: the same browser can no longer fetch a video", not after.startswith("206") and "video" not in after, after)
    ctx.close()

    # ---------------------------------------------------------------- 2. a pass is renewed while a lesson stays open
    ctx = b.new_context(viewport={"width": 1280, "height": 900}); pg = ctx.new_page(); pg.add_init_script(CSP_HOOK)
    login(pg)
    posts = []
    pg.on("response", lambda r: posts.append((r.status, r.request.method, r.url.replace(B, ""))) if r.url.endswith("/video-access") and r.request.method == "POST" else None)
    pg.clock.install()
    pg.goto(B + "/learn/3", wait_until="domcontentloaded"); pg.wait_for_selector("video[data-testid=episode-video]", timeout=30000)
    n0 = len(posts)
    pg.clock.fast_forward("30:00"); pg.wait_for_timeout(1200); n1 = len(posts)
    pg.clock.fast_forward("08:00"); pg.wait_for_timeout(2500); n2 = len(posts)
    rec("renewal: asks for the first pass when the lesson opens", n0 == 1, f"{n0} request(s)")
    rec("renewal: nothing extra at 30 minutes", n1 == 1)
    rec("renewal: a fresh pass is requested after 36 minutes and granted", n2 == 2 and posts[-1][0] == 200, str(posts[-1:]))
    rec("renewal: the player is still there", pg.locator("video[data-testid=episode-video]").count() == 1)
    harvest(pg, "lesson 3 (renewal)"); ctx.close()

    # ---------------------------------------------------------------- 3. headers and anonymous access on the real pass API
    ctx = b.new_context(); pg = ctx.new_page()
    r = pg.request.post(B + "/video-access"); rec("pass API without a token is refused", r.status == 401, f"HTTP {r.status}")
    r = pg.request.post(B + "/video-access/clear"); sc = r.headers.get("set-cookie", "")
    rec("clear needs no token and expires the cookies", r.status == 200 and sc.count("Max-Age=0") >= 1 and "Path=/videos" in sc, f"HTTP {r.status}")
    r = pg.request.get(B + "/videos/e01/en.mp4", headers={"Range": "bytes=0-99"})
    rec("anonymous video request gets the site page, not video", "video" not in (r.headers.get("content-type") or ""), r.headers.get("content-type"))
    hdr = pg.request.get(B + "/").headers
    rec("page carries X-Frame-Options DENY and a frame-ancestors policy", hdr.get("x-frame-options") == "DENY" and "frame-ancestors 'none'" in hdr.get("content-security-policy", ""))
    rec("page carries Permissions-Policy and the ENFORCED full policy (no report-only copy)", "camera=()" in hdr.get("permissions-policy", "") and "default-src 'self'" in hdr.get("content-security-policy", "") and "content-security-policy-report-only" not in hdr)
    ctx.close(); b.close()

print("\nCSP console reports:", len(console_csp))
for m in console_csp[:6]: print("  ", m)
print("CSP violation events:", len(violations))
for where, v in violations[:12]: print("  ", where, "|", v)
print(f"\nSUMMARY: {sum(results)} passed, {len(results) - sum(results)} failed, of {len(results)}")
