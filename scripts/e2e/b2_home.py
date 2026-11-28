from playwright.sync_api import sync_playwright
from helpers import scroll_all
with sync_playwright() as p:
    b=p.chromium.launch(); ctx=b.new_context(viewport={"width":1280,"height":800}); pg=ctx.new_page()
    cons=[]; pg.on("console",lambda m:cons.append((m.type,m.text[:200])) if m.type in("error","warning") else None)
    pg.goto("https://www.fdeinaws.com/",wait_until="networkidle")
    scroll_all(pg)
    pg.screenshot(path="shots/b2_home_d_full.png",full_page=True)
    print(pg.evaluate("document.body.innerText"))
    print("CONSOLE",cons)
    b.close()
