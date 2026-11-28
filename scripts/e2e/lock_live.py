import re, sys
from playwright.sync_api import sync_playwright
def login(pg, label):
    em, pw = open(f".creds/cred_{label}.txt", encoding="utf-8").read().split("\n")[:2]
    pg.goto("https://www.fdeinaws.com/login", wait_until="domcontentloaded")
    pg.get_by_role("button", name="Continue with email").click()
    pg.wait_for_selector('input[name="username"]:visible', timeout=30000)
    pg.locator('input[name="username"]:visible').first.fill(em); pg.locator('input[name="password"]:visible').first.fill(pw)
    pg.locator('input[name="password"]:visible').first.press("Enter"); pg.wait_for_url("**/dashboard", timeout=45000)
RANGE = "fetch('/videos/e01/en.mp4',{headers:{Range:'bytes=0-1023'}}).then(r=>r.status+' '+r.headers.get('content-type'))"
with sync_playwright() as p:
    b = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
    # ---- enrolled learner
    ctx = b.new_context(viewport={"width":1280,"height":900}); pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)[:100]))
    login(pg, "enrolled"); print("ENROLLED learner signed in")
    for n in (1,2,3,4,5):
        pg.goto(f"https://www.fdeinaws.com/learn/{n}", wait_until="domcontentloaded")
        pg.wait_for_selector("video[data-testid=episode-video]", timeout=30000)
        pg.evaluate("document.querySelector('video').muted=true"); pg.wait_for_timeout(1500)
        pg.evaluate("document.querySelector('video').play().catch(()=>0)"); pg.wait_for_timeout(3500)
        v = pg.evaluate("(()=>{const v=document.querySelector('video');return {rs:v.readyState,t:Math.round(v.currentTime*10)/10,dur:Math.round(v.duration),err:v.error&&v.error.code,poster:v.poster.split('/').slice(-2).join('/')}})()")
        pg.get_by_role("button", name="Transcript").click(); pg.wait_for_timeout(1500)
        cues = pg.locator("section ol button").count()
        poster_ok = pg.evaluate(f"fetch(document.querySelector('video').poster).then(r=>r.status+' '+r.headers.get('content-type'))")
        print(f"  episode {n}: readyState={v['rs']} played to {v['t']}s of {v['dur']}s, media error={v['err']} | transcript cues={cues} | poster {poster_ok}")
    names = sorted(c["name"] for c in ctx.cookies() if c["name"].startswith("CloudFront-")); print("  pass cookies in the browser:", names)
    print("  direct range request for e01 mp4:", pg.evaluate(RANGE)); print("  page errors:", errs[:2])
    ctx.close()
    # ---- signed in but not enrolled
    ctx = b.new_context(viewport={"width":1280,"height":900}); pg = ctx.new_page(); video_reqs = []
    pg.on("request", lambda r: video_reqs.append(r.url) if "/videos/" in r.url else None)
    login(pg, "plain"); print("PLAIN (not enrolled) learner signed in")
    pg.goto("https://www.fdeinaws.com/learn/1", wait_until="domcontentloaded"); pg.wait_for_timeout(3000)
    msg = pg.evaluate("(document.querySelector('[role=alert]')||{}).innerText||''")
    print("  lesson page message:", repr(msg), "| video element:", pg.locator("video").count(), "| /videos requests made:", len(video_reqs))
    print("  direct range request for e01 mp4:", pg.evaluate(RANGE))
    ctx.close(); b.close()
