import tempfile, time, shutil, os, re, json
from playwright.sync_api import sync_playwright
from helpers import *
NL=chr(10)
EXT=os.path.abspath(os.environ.get("GHOST_CURSOR_DIR", "../../../ghost-cursor-aws"))
def hostpath(u): return re.sub(r"[?#].*","",u)
def shot(pg,path,**k):
    try: pg.bring_to_front(); pg.screenshot(path=path,timeout=15000,**k)
    except Exception as e: print("shot fail",path,str(e)[:60])
def lab(pg): 
    try: return pg.evaluate("document.querySelector('main').innerText")
    except Exception as e: return "ERR"
prof=tempfile.mkdtemp(prefix="e2e_prof_")
try:
  with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context(prof,headless=False,viewport={"width":1366,"height":900},args=["--headless=new",f"--disable-extensions-except={EXT}",f"--load-extension={EXT}","--autoplay-policy=no-user-gesture-required"])
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker",timeout=20000)
    sw.evaluate("() => { globalThis.__spoken = []; const o = chrome.tts.speak.bind(chrome.tts); chrome.tts.speak = (t, opt, cb) => { globalThis.__spoken.push(String(t)); return o(t, opt, cb); }; }")
    pg=ctx.pages[0] if ctx.pages else ctx.new_page()
    login(pg)
    pg.goto("https://www.fdeinaws.com/labs/bedrock-lab",wait_until="networkidle"); pg.wait_for_timeout(2500)
    print("ext marker on page:",pg.evaluate("document.documentElement.dataset.aiwbExt"))
    t=lab(pg); print("idle has old-tab guidance:", "Close any AWS Console tab left over" in t)
    print("buttons:",pg.evaluate("()=>[...document.querySelectorAll('main button')].map(b=>b.innerText.trim()).filter(x=>x)"))
    shot(pg,"shots/e1_lab_idle_ext.png",full_page=True)
    # ---- E: state check (lab was already started in previous run)
    run=lab(pg); i=run.find("Try it in the real AWS Console"); print("RESTORED STATE PANEL:",run[i:i+500].replace(NL," | "))
    print("buttons now:",pg.evaluate("()=>[...document.querySelectorAll('main button')].map(b=>b.innerText.trim()).filter(x=>x&&x!='Copy')"))
    # ---- F: guided
    pg.bring_to_front()
    print("buttons now:",pg.evaluate("()=>[...document.querySelectorAll('main button')].map(b=>b.innerText.trim()).filter(x=>x)"))
    sel=pg.locator("main select"); print("guide select options:",pg.evaluate("()=>[...document.querySelectorAll('main select option')].map(o=>o.value+':'+o.innerText)"))
    t1=time.time()
    with ctx.expect_page(timeout=90000) as pi2:
        pg.get_by_role("button",name=re.compile("Start guided lab|Open console again with the guide")).first.click()
    con2=pi2.value; print("guided console opened after %.1fs"%(time.time()-t1))
    ok=False
    for k in range(40):
        con2.wait_for_timeout(2000)
        try:
            n=con2.locator("#aiwb-ghost-root").count()
        except Exception: n=0
        if n: ok=True; break
    print("ghost root present:",ok,"url:",hostpath(con2.url))
    con2.wait_for_timeout(3000)
    pill=con2.locator(".aiwb-pill"); print("pill count",pill.count(),"text:",pill.first.inner_text() if pill.count() else None)
    shot(con2,"shots/f1_guided.png")
    st=sw.evaluate("() => chrome.storage.local.get('aiwbGuide')"); print("guide state:",st)
    print("spoken count:",len(sw.evaluate("() => globalThis.__spoken")),"first:",(sw.evaluate("() => globalThis.__spoken") or [''])[0][:150])
    # which element does the cursor target? report geometry only
    print("ghost info:",con2.evaluate("""()=>{const r=document.querySelector('#aiwb-ghost-root');return r?{html:r.innerHTML.slice(0,200),cls:[...r.querySelectorAll('*')].slice(0,8).map(e=>e.className)}:null}"""))
    # does the target element exist? look for 'Model catalog' in nav
    print("Model catalog link in console DOM:",con2.evaluate("[...document.querySelectorAll('a,button,span')].some(e=>e.innerText&&e.innerText.trim()==='Model catalog')"))
    con2.wait_for_timeout(8000)
    print("pill after 8s:",pill.first.inner_text() if pill.count() else None)
    shot(con2,"shots/f2_guided_later.png")
    print("spoken now:",len(sw.evaluate("() => globalThis.__spoken")))
    con2.close()
    # ---- End lab
    pg.bring_to_front(); pg.wait_for_timeout(500)
    pg.get_by_role("button",name="End lab").click(); pg.wait_for_timeout(5000)
    try:
        al=pg.get_by_role("button",name=re.compile("End lab|Confirm|Yes",re.I)); 
    except Exception: pass
    end=lab(pg); i=end.find("Try it in the real AWS Console"); print("AFTER END:",end[i:i+700].replace(NL," | "))
    lk=pg.get_by_role("link",name=re.compile("Sign out of the AWS Console")); print("signout link count",lk.count(),"href host:",hostpath(lk.first.get_attribute("href")) if lk.count() else None)
    shot(pg,"shots/e4_lab_ended.png",full_page=True)
    ctx.close()
finally:
    shutil.rmtree(prof,ignore_errors=True)
