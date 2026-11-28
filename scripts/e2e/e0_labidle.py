from playwright.sync_api import sync_playwright
from helpers import *
NL=chr(10)
with sync_playwright() as p:
    b=p.chromium.launch(); ctx=b.new_context(viewport={"width":1280,"height":900}); pg=ctx.new_page()
    login(pg)
    pg.goto("https://www.fdeinaws.com/labs",wait_until="networkidle"); pg.wait_for_timeout(1000); print("LABS:",pg.evaluate("document.querySelector('main').innerText").replace(NL," | ")[:500])
    pg.goto("https://www.fdeinaws.com/labs/bedrock-lab",wait_until="networkidle"); pg.wait_for_timeout(2500)
    t=pg.evaluate("document.querySelector('main').innerText"); print(t[:3500])
    pg.screenshot(path="shots/e0_lab_idle.png",full_page=True)
    b.close()
