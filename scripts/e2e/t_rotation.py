"""Signing-key rotation, proven on the live site. Two-slot rotation: add the new key, switch signing to it, retire the old key.

  python t_rotation.py            # waits for two flag files that the operator creates after each AWS step

BEFORE   a learner signs in, opens a lesson and gets a pass; a copy of that pass (signed by the OLD key) is kept.
 flag 1  .creds/rotation_switched.flag   the new key is in the key group and ActiveSlot has been switched to it
SWITCHED the OLD pass must STILL work (overlap: nobody mid-lesson is cut off); reloading gets a NEW pass signed by
         the new key (a different key id) and the video plays.
 flag 2  .creds/rotation_retired.flag    the old key has been removed
RETIRED  the OLD pass must no longer fetch any video bytes; the new pass still works; no pass at all gets nothing.
"""
import json, os, sys, time
from playwright.sync_api import sync_playwright
from helpers import login

BASE = "https://www.fdeinaws.com"
URL = BASE + "/videos/e01/en.mp4"
FLAG1 = ".creds/rotation_switched.flag"
FLAG2 = ".creds/rotation_retired.flag"
OLD = ".creds/old_pass.json"
VIDEO = "() => { const v = document.querySelector('video'); return v ? { t: Math.round(v.currentTime), paused: v.paused, ready: v.readyState, err: v.error ? v.error.code : null } : null; }"
RESULTS = []


def rec(ok, name, detail=""):
    RESULTS.append(ok)
    print(("PASS " if ok else "FAIL ") + name + (f"  [{detail}]" if detail else ""), flush=True)


def fetch(req, cookies=None):
    """Range request for the first bytes of a video; returns (status, content-type, is_video)."""
    headers = {"Range": "bytes=0-1023"}
    if cookies:
        headers["Cookie"] = "; ".join(f"{c['name']}={c['value']}" for c in cookies)
    r = req.get(URL, headers=headers, max_redirects=0)
    ct = r.headers.get("content-type", "")
    return r.status, ct, ct.startswith("video/") and r.status in (200, 206)


def pass_cookies(ctx):
    return [c for c in ctx.cookies() if c["name"].startswith("CloudFront-")]


def key_id(cookies):
    return next((c["value"] for c in cookies if c["name"] == "CloudFront-Key-Pair-Id"), None)


def wait_for(flag, what):
    print(f"waiting for {flag} ({what})...", flush=True)
    for _ in range(360):
        if os.path.exists(flag):
            time.sleep(5)
            return
        time.sleep(5)
    print("no flag after 30 minutes; giving up")
    sys.exit(2)


def reload_and_play(pg):
    pg.reload(wait_until="networkidle")
    pg.wait_for_selector("video", timeout=40000)
    pg.evaluate("() => { const v = document.querySelector('video'); v.muted = true; return v.play(); }")
    pg.wait_for_timeout(8000)
    return pg.evaluate(VIDEO)


def retired_only():
    """python t_rotation.py retired: run the RETIRED checks alone, using the old pass saved by an earlier run."""
    old = json.load(open(OLD))
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
        ctx = browser.new_context(viewport={"width": 1280, "height": 800})
        pg = ctx.new_page()
        login(pg)
        anon = browser.new_context()
        s, ct, ok = fetch(anon.request, old)
        rec(not ok, f"RETIRED: the OLD pass (key {key_id(old)}) no longer fetches video bytes", f"{s} {ct}")
        pg.goto(BASE + "/learn/1", wait_until="networkidle")
        pg.wait_for_selector("video", timeout=40000)
        pg.evaluate("() => { const v = document.querySelector('video'); v.muted = true; return v.play(); }")
        pg.wait_for_timeout(8000)
        cur = pass_cookies(ctx)
        s, ct, ok = fetch(ctx.request)
        rec(ok, f"RETIRED: a fresh pass (key {key_id(cur)}) fetches video bytes", f"{s} {ct}")
        s, ct, ok = fetch(anon.request)
        rec(not ok, "RETIRED: no pass at all still gets nothing", f"{s} {ct}")
        v = pg.evaluate(VIDEO)
        rec(v is not None and v["err"] is None and v["t"] >= 1, "RETIRED: the lesson plays", str(v))
        browser.close()
    if os.path.exists(OLD):
        os.remove(OLD)
    bad = RESULTS.count(False)
    print(f"\n{len(RESULTS) - bad} passed, {bad} failed")
    sys.exit(1 if bad else 0)


def main():
    if "retired" in sys.argv:
        retired_only()
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
        ctx = browser.new_context(viewport={"width": 1280, "height": 800})
        pg = ctx.new_page()
        login(pg)
        pg.goto(BASE + "/learn/1", wait_until="networkidle")
        pg.wait_for_selector("video", timeout=40000)
        pg.evaluate("() => { const v = document.querySelector('video'); v.muted = true; return v.play(); }")
        pg.wait_for_timeout(5000)
        old = pass_cookies(ctx)
        old_id = key_id(old)
        rec(len(old) == 3, "BEFORE: the learner holds a 3-cookie pass", f"key id {old_id}")
        s, ct, ok = fetch(ctx.request)
        rec(ok, "BEFORE: the pass fetches video bytes", f"{s} {ct}")
        json.dump(old, open(OLD, "w"))
        print("BEFORE: open lesson", pg.evaluate(VIDEO), flush=True)

        wait_for(FLAG1, "new key added and ActiveSlot switched")
        anon = browser.new_context()
        s, ct, ok = fetch(anon.request, old)
        rec(ok, "SWITCHED: the OLD pass still works during the overlap (nobody is cut off mid-lesson)", f"{s} {ct}")
        v = pg.evaluate(VIDEO)
        print("SWITCHED: the open lesson", v, flush=True)
        rec(v is not None and v["err"] is None, "SWITCHED: the lesson that was open is not broken", str(v))
        v = reload_and_play(pg)
        new = pass_cookies(ctx)
        new_id = key_id(new)
        rec(new_id is not None and new_id != old_id, "SWITCHED: reloading gets a NEW pass signed by the new key", f"{old_id} -> {new_id}")
        s, ct, ok = fetch(ctx.request)
        rec(ok, "SWITCHED: the new pass fetches video bytes", f"{s} {ct}")
        rec(v is not None and v["err"] is None and v["t"] >= 1, "SWITCHED: the video plays after the reload", str(v))

        wait_for(FLAG2, "old key retired")
        s, ct, ok = fetch(anon.request, old)
        rec(not ok, "RETIRED: the OLD pass no longer fetches video bytes", f"{s} {ct}")
        s, ct, ok = fetch(ctx.request)
        rec(ok, "RETIRED: the new pass still fetches video bytes", f"{s} {ct}")
        s, ct, ok = fetch(anon.request)
        rec(not ok, "RETIRED: no pass at all still gets nothing", f"{s} {ct}")
        v = reload_and_play(pg)
        rec(v is not None and v["err"] is None and v["t"] >= 1, "RETIRED: the lesson still plays after a reload", str(v))
        browser.close()
    if os.path.exists(OLD):
        os.remove(OLD)
    bad = RESULTS.count(False)
    print(f"\n{len(RESULTS) - bad} passed, {bad} failed")
    sys.exit(1 if bad else 0)


main()
