from playwright.sync_api import sync_playwright
from helpers import *
def tr(pg): return pg.evaluate("()=>{const b=[...document.querySelectorAll('button')].find(x=>x.innerText.includes('Transcript'));return (document.getElementById(b.getAttribute('aria-controls'))||{innerText:'?'}).innerText.slice(0,160).split(String.fromCharCode(10)).join(' | ')}")
with sync_playwright() as p:
    b=p.chromium.launch(channel="chrome",args=["--autoplay-policy=no-user-gesture-required"]); ctx=b.new_context(viewport={"width":1280,"height":900}); pg=ctx.new_page()
    errs=[]; pg.on("console",lambda m:errs.append(m.text[:200]) if m.type=="error" else None); pg.on("pageerror",lambda e:errs.append("PAGEERR "+str(e)[:200]))
    login(pg)
    for ch in ["chromium"]:
        pg.goto("https://www.fdeinaws.com/learn/3",wait_until="domcontentloaded")
        pg.get_by_role("button",name=re.compile("Transcript")).click()   # open early
        pg.wait_for_timeout(5000); print("open early, 5s:",tr(pg))
        pg.evaluate("document.querySelector('video').muted=true;document.querySelector('video').play()"); pg.wait_for_timeout(4000); print("while playing:",tr(pg))
        pg.evaluate("document.querySelector('video').pause()")
        # collapse and reopen
        btn=pg.get_by_role("button",name=re.compile("Transcript")); btn.click(); pg.wait_for_timeout(300); btn.click(); pg.wait_for_timeout(3000); print("reopen:",tr(pg))
        # navigate client-side from ep3 to ep4 via episode list
        pg.get_by_role("link",name=re.compile("Guardrails")).first.click(); pg.wait_for_timeout(2500)
        btn=pg.get_by_role("button",name=re.compile("Transcript")); 
        if btn.get_attribute("aria-expanded")!="true": btn.click()
        pg.wait_for_timeout(3000); print("ep4 via client nav:",tr(pg))
    print("errs",errs)
    b.close()
