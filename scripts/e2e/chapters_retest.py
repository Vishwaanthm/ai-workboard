import re
from playwright.sync_api import sync_playwright
from helpers import *
def secs(t):
    p = [int(x) for x in t.split(":")]; return p[0]*60+p[1] if len(p)==2 else p[0]*3600+p[1]*60+p[2]
with sync_playwright() as p:
    b = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"]); pg = b.new_context(viewport={"width":1280,"height":900}).new_page()
    login(pg)
    for n in range(1, 6):
        pg.goto(f"https://www.fdeinaws.com/learn/{n}", wait_until="domcontentloaded"); pg.wait_for_selector("video"); pg.wait_for_timeout(1500)
        pg.evaluate("document.querySelector('video').muted=true")
        btns = pg.evaluate(r"""() => [...document.querySelectorAll('main button')].map(b => b.innerText.trim().replace(/\n+/g,' | ')).filter(t => /^\d+:\d\d/.test(t))""")
        side = pg.evaluate(r"""() => { const h=[...document.querySelectorAll('h2,h3')].find(e=>/^Episodes/.test(e.innerText)); const root=h?h.closest('section,aside,div'):null; return root?root.innerText.replace(/\n+/g,' | ').slice(0,420):null }""")
        print(f"\nEP{n} chapter buttons: {btns}")
        print(f"EP{n} sidebar: {side}")
        for t in btns:
            m = re.match(r"(\d+:\d\d)", t)
            if not m: continue
            want = secs(m.group(1))
            pg.get_by_role("button", name=re.compile("^" + re.escape(m.group(1)))).first.click(); pg.wait_for_timeout(1500)
            got = pg.evaluate("document.querySelector('video').currentTime")
            print(f"   click {t[:34]:34} want {want:4d}s got {got:7.1f}s {'OK' if abs(got-want) < 4 else 'MISMATCH'}")
    b.close()
