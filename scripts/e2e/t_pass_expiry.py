"""A video pass expiring in the middle of a video, for real (real CloudFront, real clock).

  python t_pass_expiry.py [minutes]       # default 18; needs the pass lifetime set to 900 s (15 min) on ai-workboard-video

Run it only while the stack's PassLifetimeSeconds is 900. Two learners watch Episode 1 at the same time:
  A  normal:   the lesson page renews the pass at 60% (9 min). Expect: the video plays straight through the 15-minute mark.
  B  no renewal: the renewal request is blocked in the browser, so the pass really expires at 15 min.
     Expect (design): what is already buffered plays, then the video cannot load more. We record what the learner sees,
     whether the page recovers by itself, and whether a reload fixes it.
"""
import sys, time, re
from playwright.sync_api import sync_playwright
from helpers import login

MINUTES = float(sys.argv[1]) if len(sys.argv) > 1 else 18
BASE = "https://www.fdeinaws.com"
VIDEO = "() => { const v = document.querySelector('video'); return v ? { t: Math.round(v.currentTime), paused: v.paused, ready: v.readyState, err: v.error ? v.error.code : null, buf: [...Array(v.buffered.length).keys()].map(i => [Math.round(v.buffered.start(i)), Math.round(v.buffered.end(i))]), dur: Math.round(v.duration || 0) } : null; }"
FLAGS = ["--autoplay-policy=no-user-gesture-required"]
COOKIE = "CloudFront-Policy"


def exp(ctx):
    for c in ctx.cookies():
        if c["name"] == COOKIE:
            return int(c["expires"] - time.time())
    return None


def start(ctx, block_renewal):
    pg = ctx.new_page()
    calls = {"n": 0}
    posts = []
    if block_renewal:
        def handler(route):
            if route.request.method == "POST" and route.request.url.endswith("/video-access"):
                calls["n"] += 1
                return route.continue_() if calls["n"] == 1 else route.abort()
            return route.continue_()
        pg.route("**/video-access", handler)
    pg.on("request", lambda r: posts.append(round(time.time())) if r.method == "POST" and r.url.endswith("/video-access") else None)
    login(pg)
    pg.goto(BASE + "/learn/1", wait_until="networkidle")
    pg.wait_for_selector("video", timeout=40000)
    pg.evaluate("() => { const v = document.querySelector('video'); v.muted = true; return v.play(); }")
    pg.wait_for_timeout(4000)
    return pg, posts


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(args=FLAGS)
        ca, cb = browser.new_context(viewport={"width": 1280, "height": 800}), browser.new_context(viewport={"width": 1280, "height": 800})
        pa, posts_a = start(ca, False)
        pb, posts_b = start(cb, True)
        t0 = time.time()
        print(f"started; pass A expires in {exp(ca)} s, pass B in {exp(cb)} s")
        a0 = exp(ca)
        renewed_at = None
        seeked = False
        gone = set()
        while time.time() - t0 < MINUTES * 60:
            time.sleep(30)
            m = (time.time() - t0) / 60
            va, vb = pa.evaluate(VIDEO), pb.evaluate(VIDEO)
            ea = exp(ca)
            for name, page, v in (("A", pa, va), ("B", pb, vb)):
                if v is None and name not in gone:  # the lesson page no longer has a video element: say what the learner sees
                    gone.add(name)
                    txt = page.evaluate("document.querySelector('main') ? document.querySelector('main').innerText.slice(0, 500) : document.body.innerText.slice(0, 500)")
                    print(f"   >>> {name}: NO VIDEO ELEMENT at {m:.1f} min. Page shows: {txt.replace(chr(10), ' | ')[:380]}", flush=True)
                    page.screenshot(path=f"shots/t_pass_{name}_no_video.png")
            if va is None or vb is None:
                va = va or {"t": "-", "paused": "-", "err": "-"}
                vb = vb or {"t": "-", "paused": "-", "ready": "-", "err": "-", "buf": "-", "dur": 0}
            if renewed_at is None and ea is not None and a0 is not None and ea > a0 + 300:
                renewed_at = m
                print(f"   >>> A renewed its pass at {m:.1f} min (cookie now valid {ea} s)")
            print(f"{m:5.1f} min | A t={va['t']} paused={va['paused']} err={va['err']} pass={ea} | B t={vb['t']} paused={vb['paused']} ready={vb['ready']} err={vb['err']} pass={exp(cb)} buf={vb['buf']}", flush=True)
            if m > 15.5 and not seeked and vb["t"] != "-":
                seeked = True
                # B: the pass is now expired. Ask for a part of the video that is not buffered.
                target = max(vb["dur"] - 120, vb["t"] + 400)
                pb.evaluate(f"() => {{ document.querySelector('video').currentTime = {target}; }}")
                print(f"   >>> B: seeking to {target} s (not buffered) with an expired pass")
                pb.wait_for_timeout(15000)
                v = pb.evaluate(VIDEO)
                body = pb.evaluate("document.querySelector('main').innerText.slice(0, 400)")
                print("   B after seek:", v)
                print("   B page text:", body.replace(chr(10), " | ")[:300])
                pb.screenshot(path="shots/t_pass_B_after_expiry.png")
        va = pa.evaluate(VIDEO)
        a_ok = va is not None and va["err"] is None and va["t"] > 15 * 60 - 120 and len(posts_a) >= 2
        print("\nRESULT A (renewal on):", "PASS: video played through the 15-minute mark" if a_ok else f"FAIL {va} posts={len(posts_a)}", f"| renewal at {renewed_at and round(renewed_at, 1)} min, /video-access calls: {len(posts_a)}")
        # B: does it recover on its own, and does a reload fix it?
        pb.wait_for_timeout(65000)
        v1 = pb.evaluate(VIDEO)
        print("B 65 s later without any action:", v1)
        stuck = v1 is None or v1["err"] is not None or v1["ready"] < 3
        print("RESULT B (no renewal): learner sees", "a stuck/broken video" if stuck else "playback continues", f"(error code {v1 and v1['err']}, readyState {v1 and v1['ready']})")
        pb.unroute("**/video-access")
        pb.reload(wait_until="networkidle")
        pb.wait_for_selector("video", timeout=40000)
        pb.evaluate("() => { const v = document.querySelector('video'); v.muted = true; return v.play(); }")
        pb.wait_for_timeout(8000)
        v2 = pb.evaluate(VIDEO)
        print("B after a page reload:", v2, "| pass now", exp(cb), "s")
        browser.close()


main()
