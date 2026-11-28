from playwright.sync_api import sync_playwright
from helpers import *
import time
R=[]
def rec(k,v): R.append((k,v)); print(k,"=>",v)
with sync_playwright() as p:
    b=p.chromium.launch(); ctx=b.new_context(viewport={"width":1280,"height":800}); pg=ctx.new_page()
    cons=[]; pg.on("console",lambda m:cons.append((m.type,m.text[:160])) if m.type in("error",) else None)
    # (2) wrong password
    login(pg,pw_override="WrongPass!123x")
    err=pg.evaluate("()=>[...document.querySelectorAll('.errorMessage-customizable,[class*=error],[role=alert]')].filter(e=>e.getBoundingClientRect().height>0).map(e=>e.innerText.trim())")
    rec("wrong-pw url",re.sub(r"\?.*","",pg.url)); rec("wrong-pw error text",err)
    pg.screenshot(path="shots/c2_wrongpw.png")
    # no session on site?
    pg.goto("https://www.fdeinaws.com/dashboard",wait_until="networkidle"); pg.wait_for_timeout(1000); rec("after wrong pw /dashboard ->",pg.url)
    # (3) correct login
    t=time.time(); login(pg); rec("login final url",pg.url); rec("login secs",round(time.time()-t,1))
    pg.screenshot(path="shots/c3_dashboard.png")
    hdr=pg.locator("header").inner_text().replace("\n"," | "); rec("header text",hdr)
    rec("Log out visible",pg.get_by_role("button",name=re.compile("Log out",re.I)).count()+pg.get_by_role("link",name=re.compile("Log out",re.I)).count())
    # (4) reload
    pg.reload(wait_until="networkidle"); pg.wait_for_timeout(1500); rec("reload url",pg.url); rec("reload header",pg.locator("header").inner_text().replace("\n"," | "))
    # storage keys (names only)
    rec("localStorage keys",pg.evaluate("Object.keys(localStorage)")); rec("sessionStorage keys",pg.evaluate("Object.keys(sessionStorage)"))
    rec("cookies",[(c['name'],c['domain'],c['secure'],c['httpOnly'],c['sameSite']) for c in ctx.cookies()])
    # (5) logout
    lo=pg.get_by_role("button",name=re.compile("Log out",re.I))
    if lo.count()==0: lo=pg.get_by_role("link",name=re.compile("Log out",re.I))
    lo.first.click(); pg.wait_for_load_state("networkidle"); pg.wait_for_timeout(2500); rec("after logout url",re.sub(r"\?.*","?..",pg.url)); rec("header after logout",pg.locator("header").inner_text().replace("\n"," | "))
    pg.screenshot(path="shots/c5_loggedout.png")
    for path in ["/dashboard","/learn/1","/labs/bedrock-lab","/certificate"]:
        pg.goto("https://www.fdeinaws.com"+path,wait_until="networkidle"); pg.wait_for_timeout(1000); rec("signed-out again "+path,pg.url)
    # SSO cookie check: does Cognito auto-sign-in w/o password after logout?
    pg.goto("https://www.fdeinaws.com/login",wait_until="networkidle")
    pg.get_by_role("button",name=re.compile("Continue with email")).click(); pg.wait_for_load_state("networkidle"); pg.wait_for_timeout(2500)
    rec("after logout, clicking email goes to",re.sub(r"\?.*","?..",pg.url))
    # (7) Google
    pg.goto("https://www.fdeinaws.com/login",wait_until="networkidle")
    pg.get_by_role("button",name=re.compile("Continue with Google")).click(); pg.wait_for_load_state("domcontentloaded"); pg.wait_for_timeout(4000)
    rec("google url",re.sub(r"\?.*","?..",pg.url)); rec("google title",pg.title()); rec("google body",pg.evaluate("document.body.innerText.slice(0,200)").replace("\n"," | "))
    pg.screenshot(path="shots/c7_google.png"); 
    # (8) microsoft
    pg.goto("https://www.fdeinaws.com/login",wait_until="networkidle")
    rec("MS button on /login",pg.get_by_text(re.compile("microsoft",re.I)).count())
    pg.get_by_role("button",name=re.compile("Continue with email")).click(); pg.wait_for_selector("input[name=username]:visible")
    rec("MS text on cognito page",pg.get_by_text(re.compile("microsoft",re.I)).count()); 
    rec("cognito idp buttons",pg.evaluate("()=>[...document.querySelectorAll('button')].filter(e=>e.getBoundingClientRect().height>0).map(e=>e.innerText.trim())"))
    # (9) register
    pg.goto("https://www.fdeinaws.com/register",wait_until="networkidle")
    cta=pg.get_by_role("button",name=re.compile("email|create|sign up",re.I))
    print("register buttons",[cta.nth(i).inner_text() for i in range(cta.count())])
    pg.screenshot(path="shots/c9_register_site.png")
    b.close()
print("CONSOLE ERR",cons)
