from playwright.sync_api import sync_playwright
from helpers import scroll_all
with sync_playwright() as p:
    b=p.chromium.launch(); ctx=b.new_context(viewport={"width":1280,"height":800}); pg=ctx.new_page()
    pg.goto("https://www.fdeinaws.com/",wait_until="networkidle"); scroll_all(pg)
    g=pg.locator("section",has_text="Keep the agent balanced")
    g.get_by_role("button",name="Start",exact=True).click(); pg.wait_for_timeout(500)
    for rnd in range(8):
        txt=g.inner_text().replace("\n"," | ")
        print("R",rnd,txt[100:520])
        nxt=g.get_by_role("button",name="Next round")
        if nxt.count()==0:
            en=g.locator("button:not([disabled])")
            if en.count()==0: break
            n=en.first.inner_text()
            if n.strip().lower() in ("start","play again","restart"): print("END button:",n); break
            en.first.click(); pg.wait_for_timeout(600)
            print("   answer ->",g.inner_text().replace("\n"," | ")[-260:])
        else:
            nxt.click(); pg.wait_for_timeout(500)
    pg.screenshot(path="shots/b4_game_end.png",clip={"x":0,"y":0,"width":1280,"height":800})
    print("FINAL:",g.inner_text().replace("\n"," | ")[:500])
    for href in ["/course","/labs","/dashboard"]:
        pg.goto("https://www.fdeinaws.com"+href); pg.wait_for_timeout(1500); print("goto",href,"->",pg.url)
    b.close()
