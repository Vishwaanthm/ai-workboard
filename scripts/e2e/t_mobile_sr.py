"""Phone and screen-reader checks on the live site, as close as a computer can get to the real thing.

  python t_mobile_sr.py            # public pages only
  python t_mobile_sr.py signed-in  # also the signed-in pages (needs .creds/cred.txt, an enrolled throwaway user)

Phones: iPhone 13 on WebKit (the Safari engine), Pixel 7 on Chromium, a 320 px wide window (WCAG reflow), landscape.
Checks: no sideways scroll, tap targets, 16 px form text (iOS zooms smaller), pinch zoom allowed, the mobile menu
by touch, the lesson video's controls and captions.
Screen reader: the page structure a reader announces: language, one h1, heading order, landmarks, skip link, named
controls, live regions for results and errors, and above all what happens on a route change in this single-page
site (a reader hears nothing unless the title changes and focus or a live region moves).
This is NOT a real device and NOT a real screen reader (NVDA, VoiceOver, TalkBack): it checks the things they depend on.
"""
import re, sys
from playwright.sync_api import sync_playwright
from helpers import login

BASE = "https://www.fdeinaws.com"
PUBLIC = ["/", "/course", "/labs", "/login"]
SIGNED = ["/dashboard", "/learn/1", "/quiz/episode-1", "/labs/bedrock-lab", "/certificate"]
SIGNED_IN = "signed-in" in sys.argv
RESULTS = []


def rec(ok, name, detail=""):
    RESULTS.append(ok)
    print(("PASS " if ok else "FAIL ") + name + (f"  [{detail}]" if detail else ""))


def info(name, detail=""):
    print("INFO " + name + (f"  [{detail}]" if detail else ""))


def go(pg, path):
    for attempt in range(4):
        try:
            pg.goto(BASE + path, wait_until="networkidle")
            break
        except Exception as e:
            if attempt == 3 or not any(k in str(e) for k in ("ERR_NAME", "Timeout", "ERR_CONNECTION", "ERR_NETWORK")):
                raise
            pg.wait_for_timeout(3000)
    pg.wait_for_timeout(1500)


# Runs in the page: structure facts a screen reader depends on.
STRUCTURE = """() => {
  const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const name = (e) => (e.getAttribute('aria-label') || (e.getAttribute('aria-labelledby') ? e.getAttribute('aria-labelledby').split(' ').map(i => (document.getElementById(i) || {}).innerText || '').join(' ') : '') || e.innerText || e.getAttribute('title') || (e.querySelector('img[alt]') || {}).alt || '').trim();
  const heads = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter(vis).map(h => +h.tagName[1]);
  let skips = 0; for (let i = 1; i < heads.length; i++) if (heads[i] - heads[i - 1] > 1) skips++;
  const lm = (sel) => [...document.querySelectorAll(sel)].filter(vis).length;
  const firstFocus = [...document.querySelectorAll('a[href],button,input,select,textarea,[tabindex]')].find(vis);
  const unnamed = [...document.querySelectorAll('a[href],button,[role=button],[role=link],input:not([type=hidden]),select,textarea')].filter(vis).filter(e => !name(e) && !(e.labels && e.labels.length)).map(e => e.outerHTML.slice(0, 70));
  const noAlt = [...document.querySelectorAll('img')].filter(vis).filter(i => !i.hasAttribute('alt')).map(i => i.src.slice(-40));
  return { lang: document.documentElement.lang, title: document.title, h1: heads.filter(h => h === 1).length, headSkips: skips,
    main: lm('main,[role=main]'), nav: lm('nav,[role=navigation]'), banner: lm('header,[role=banner]'), footer: lm('footer,[role=contentinfo]'),
    skipLink: !!firstFocus && /skip|main content/i.test(name(firstFocus)), unnamed, noAlt,
    live: [...document.querySelectorAll('[role=status],[role=alert],[aria-live]')].length };
}"""

TARGETS = """() => [...document.querySelectorAll('a[href],button,[role=button],input:not([type=hidden]),select,textarea')]
  .filter(e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && !e.closest('[aria-hidden=true]'); })
  .filter(e => !(e.tagName === 'A' && e.closest('p,li') && getComputedStyle(e).display === 'inline'))
  .map(e => ({ e, box: ((e.tagName === 'INPUT' && e.closest('label')) || e).getBoundingClientRect() }))  // a radio/checkbox inside a label is tapped through the label
  .filter(x => x.box.width < 24 || x.box.height < 24)
  .map(x => (x.e.getAttribute('aria-label') || x.e.innerText || x.e.tagName).trim().slice(0, 30) + ' ' + Math.round(x.box.width) + 'x' + Math.round(x.box.height))"""

SMALL_INPUTS = """() => [...document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]),select,textarea')]
  .filter(e => e.getBoundingClientRect().width > 0 && parseFloat(getComputedStyle(e).fontSize) < 16)
  .map(e => (e.name || e.type) + ' ' + getComputedStyle(e).fontSize)"""


def phone_checks(p, label, engine, device, pages, size=None, landscape=False):
    browser = getattr(p, engine).launch()
    opts = dict(p.devices[device]) if device else {"viewport": size, "is_mobile": True, "has_touch": True}
    if landscape and device:
        opts["viewport"] = {"width": opts["viewport"]["height"], "height": opts["viewport"]["width"]}
    ctx = browser.new_context(**opts)
    pg = ctx.new_page()
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)[:80]))
    pg.on("console", lambda m: errors.append(m.text[:80]) if m.type == "error" and "ERR_BLOCKED" not in m.text else None)
    if SIGNED_IN and any(x in SIGNED for x in pages):
        login(pg)
    for path in pages:
        go(pg, path)
        tag = f"{label} {path}"
        over = pg.evaluate("document.documentElement.scrollWidth - window.innerWidth")
        rec(over <= 1, f"{tag}: no sideways scroll", f"overflow {over}px")
        small = pg.evaluate(TARGETS)
        rec(not small, f"{tag}: tap targets at least 24x24", "; ".join(small[:4]))
        tiny = pg.evaluate(SMALL_INPUTS)
        rec(not tiny, f"{tag}: form text at least 16px (iOS does not zoom)", "; ".join(tiny[:3]))
    rec(not errors, f"{label}: no page or console errors", "; ".join(errors[:3]))
    meta = pg.evaluate("document.querySelector('meta[name=viewport]')?.content || ''")
    rec("user-scalable=no" not in meta and "maximum-scale=1" not in meta.replace(" ", "").replace("maximum-scale=1.", ""), f"{label}: pinch zoom allowed", meta)
    browser.close()


def menu_by_touch(p):
    browser = p.chromium.launch()
    ctx = browser.new_context(**p.devices["Pixel 7"])
    pg = ctx.new_page()
    go(pg, "/")
    loc = pg.get_by_role("button", name=re.compile("menu", re.I)).first
    rec(loc.count() > 0, "Pixel 7: a menu button exists")
    btn = loc.element_handle()  # hold the element itself: its name changes to "Close menu" once open
    before = btn.get_attribute("aria-label") or btn.inner_text()
    loc.tap()
    pg.wait_for_timeout(600)
    expanded = btn.get_attribute("aria-expanded")
    links = pg.evaluate("[...document.querySelectorAll('nav a, [role=dialog] a')].filter(a => a.getBoundingClientRect().height > 0).map(a => a.innerText.trim()).filter(Boolean)")
    rec(expanded == "true" and len(links) >= 3, "Pixel 7: tapping the menu opens it and exposes the links", f"aria-expanded={expanded}, links={links[:5]}")
    info("menu button name", f"{before!r} -> {(btn.get_attribute('aria-label') or btn.inner_text())!r}")
    pg.keyboard.press("Escape")
    pg.wait_for_timeout(500)
    closed = btn.get_attribute("aria-expanded") in ("false", None)
    rec(closed, "Pixel 7: Escape closes the menu", f"aria-expanded={btn.get_attribute('aria-expanded')}")
    if closed:
        info("focus after Escape", pg.evaluate("(document.activeElement.getAttribute('aria-label') || document.activeElement.innerText || document.activeElement.tagName).trim().slice(0, 30)"))
    browser.close()


def reader_checks(p):
    browser = p.chromium.launch()
    pg = browser.new_context(viewport={"width": 1280, "height": 800}).new_page()
    pages = PUBLIC + ([] if not SIGNED_IN else SIGNED)
    if SIGNED_IN:
        login(pg)
    titles = {}
    for path in pages:
        go(pg, path)
        s = pg.evaluate(STRUCTURE)
        t = f"reader {path}"
        rec(bool(re.match(r"^[a-z]{2}", s["lang"] or "")), f"{t}: page language set", s["lang"])
        rec(s["h1"] == 1, f"{t}: exactly one h1", f"{s['h1']} h1")
        rec(s["headSkips"] == 0, f"{t}: heading levels do not skip", f"{s['headSkips']} skips")
        rec(s["main"] == 1, f"{t}: one main landmark", f"{s['main']}")
        rec(s["banner"] >= 1 and s["footer"] >= 1 and s["nav"] >= 1, f"{t}: banner, navigation and footer landmarks", f"banner {s['banner']}, nav {s['nav']}, footer {s['footer']}")
        rec(s["skipLink"], f"{t}: first stop is a skip link", "")
        rec(not s["unnamed"], f"{t}: every control has a name", "; ".join(s["unnamed"][:3]))
        rec(not s["noAlt"], f"{t}: every image has an alt attribute", "; ".join(s["noAlt"][:3]))
        rec(bool(s["title"]) and s["title"] != "AI Workboard" or path == "/", f"{t}: page has its own title", s["title"])
        info(f"{t}: live regions", str(s["live"]))
        titles[path] = s["title"]
    dupes = sorted({t for t in titles.values() if list(titles.values()).count(t) > 1})
    rec(not dupes, "reader: every page has a different title", "; ".join(f"{t!r} on {[k for k, v in titles.items() if v == t]}" for t in dupes))

    # What a reader hears on a route change in a single-page site.
    go(pg, "/")
    before = pg.title()
    pg.get_by_role("link", name=re.compile(r"^Labs$", re.I)).first.click()
    pg.wait_for_timeout(1500)
    after = pg.title()
    active = pg.evaluate("(() => { const a = document.activeElement; return a ? a.tagName + ':' + ((a.innerText || a.getAttribute('aria-label') || '').trim().slice(0, 30)) : 'none'; })()")
    announcer = pg.evaluate("[...document.querySelectorAll('[role=status],[role=alert],[aria-live]')].map(e => e.innerText.trim()).filter(Boolean).join(' | ')")
    rec(after != before, "route change: the page title changes (readers announce a new title)", f"{before!r} -> {after!r}")
    rec(active.startswith(("H1", "MAIN", "BODY")) or bool(announcer), "route change: focus moves to the new page or a live region announces it", f"focus={active}, announcer={announcer!r}")

    # The lesson video.
    if SIGNED_IN:
        go(pg, "/learn/1")
        v = pg.evaluate("(() => { const v = document.querySelector('video'); return v ? { label: v.getAttribute('aria-label'), controls: v.controls, tracks: [...v.querySelectorAll('track')].map(t => t.kind + ':' + t.srclang), nodl: v.getAttribute('controlslist') } : null; })()")
        rec(bool(v), "lesson: a video element is present", str(v))
        if v:
            rec(bool(v["label"]) and v["controls"], "lesson: the video is named and has controls", str(v))
            rec(any(t.startswith("captions") for t in v["tracks"]), "lesson: captions track exists", str(v["tracks"]))
            rec(v["nodl"] == "nodownload", "lesson: Download item hidden", str(v["nodl"]))
        rec(pg.get_by_role("button", name=re.compile("Captions")).count() > 0, "lesson: a Captions button is available outside the video", "")
    browser.close()


def main():
    with sync_playwright() as p:
        phone_checks(p, "iPhone 13 (WebKit)", "webkit", "iPhone 13", PUBLIC + (SIGNED if SIGNED_IN else []))
        phone_checks(p, "Pixel 7 (Chromium)", "chromium", "Pixel 7", PUBLIC + (SIGNED if SIGNED_IN else []))
        phone_checks(p, "320px window", "chromium", None, PUBLIC + (["/dashboard", "/learn/1"] if SIGNED_IN else []), size={"width": 320, "height": 640})
        phone_checks(p, "iPhone 13 landscape", "webkit", "iPhone 13", ["/", "/course"], landscape=True)
        menu_by_touch(p)
        reader_checks(p)
    bad = RESULTS.count(False)
    print(f"\n{len(RESULTS) - bad} passed, {bad} failed of {len(RESULTS)}")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
