import tempfile, time, shutil, os, re, json
from playwright.sync_api import sync_playwright
from helpers import *
NL=chr(10)
EXT=os.path.abspath(os.environ.get("GHOST_CURSOR_DIR", "../../../ghost-cursor-aws"))
def hostpath(u): return re.sub(r"[?#].*","",u)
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
    pg.screenshot(path="shots/e1_lab_idle_ext.png",full_page=True)
    # ---- E: Start lab
    t0=time.time()
    with ctx.expect_page(timeout=90000) as pi:
        pg.get_by_role("button",name="Start lab",exact=True).click()
    con=pi.value; t_open=time.time()-t0
    print("console tab opened after %.1fs"%t_open)
    try: pg.wait_for_function("()=>/lab is ready|running|left/i.test(document.querySelector('main').innerText)",timeout=60000)
    except Exception as e: print("no running text",e)
    print("start-lab total to running state %.1fs"%(time.time()-t0))
    time.sleep(1)
    run=lab(pg); i=run.find("Try it in the real AWS Console"); print("RUNNING PANEL:",run[i:i+700].replace(NL," | "))
    pg.screenshot(path="shots/e2_lab_running.png",full_page=True)
    # console
    try: con.wait_for_load_state("load",timeout=60000)
    except Exception as e: print("console load wait:",str(e)[:80])
    for k in range(12):
        con.wait_for_timeout(2500)
        u=hostpath(con.url)
        if "console.aws.amazon.com" in u and "signin" not in u: break
    print("console url (no query):",u,"| title:",con.title()); 
    con.wait_for_timeout(6000)
    con.screenshot(path="shots/e3_console.png")
    print("console captcha/mfa?",con.evaluate("/captcha|verification code|MFA/i.test(document.body.innerText)"))
    # read account menu label without clicking resources
    lab_txt=con.evaluate("""()=>{const e=[...document.querySelectorAll('[data-testid=awsc-nav-account-menu-button],#nav-usernameMenu,button[aria-label*=ccount]')][0];return e?e.innerText:'(no account menu found)'}""")
    print("account menu label:",lab_txt.replace(NL," | ")[:200])
    try:
        em=con.locator("[data-testid=awsc-nav-account-menu-button],#nav-usernameMenu").first; em.click(timeout=5000); con.wait_for_timeout(1500)
        panel=con.evaluate("document.body.innerText"); m=re.findall(r"(ai-workboard[^\s]*|Account ID[^\n]*|\d{4}-\d{4}-\d{4})",panel); print("account panel hits:",m[:6])
        con.screenshot(path="shots/e3_console_account.png"); con.keyboard.press("Escape")
    except Exception as e: print("account menu click err",str(e)[:100])
    print("region shown:",con.evaluate("(document.body.innerText.match(/Sydney|ap-southeast-2/)||['none'])[0]"))
    ctx_pages=[x.url[:60] for x in ctx.pages]; 
    # ---- F: guided
    con.close()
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
    con2.screenshot(path="shots/f1_guided.png")
    st=sw.evaluate("() => chrome.storage.local.get('aiwbGuide')"); print("guide state:",st)
    print("spoken count:",len(sw.evaluate("() => globalThis.__spoken")),"first:",(sw.evaluate("() => globalThis.__spoken") or [''])[0][:150])
    # which element does the cursor target? report geometry only
    print("ghost info:",con2.evaluate("""()=>{const r=document.querySelector('#aiwb-ghost-root');return r?{html:r.innerHTML.slice(0,200),cls:[...r.querySelectorAll('*')].slice(0,8).map(e=>e.className)}:null}"""))
    # does the target element exist? look for 'Model catalog' in nav
    print("Model catalog link in console DOM:",con2.evaluate("[...document.querySelectorAll('a,button,span')].some(e=>e.innerText&&e.innerText.trim()==='Model catalog')"))
    con2.wait_for_timeout(8000)
    print("pill after 8s:",pill.first.inner_text() if pill.count() else None)
    con2.screenshot(path="shots/f2_guided_later.png")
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
    pg.screenshot(path="shots/e4_lab_ended.png",full_page=True)
    ctx.close()
finally:
    shutil.rmtree(prof,ignore_errors=True)
