def scroll_all(pg):
    h=pg.evaluate("document.documentElement.scrollHeight")
    y=0
    while y<h:
        pg.evaluate(f"window.scrollTo(0,{y})"); pg.wait_for_timeout(250); y+=500
        h=pg.evaluate("document.documentElement.scrollHeight")
    pg.evaluate("window.scrollTo(0,0)"); pg.wait_for_timeout(500)

import re
def creds():
    L=open(".creds/cred.txt").read().split("\n"); return L[0].strip(), L[1].strip()
def login(pg, pw_override=None, next_path=None):
    em,pw=creds()
    if pw_override: pw=pw_override
    pg.goto("https://www.fdeinaws.com/login"+(f"?next={next_path}" if next_path else ""),wait_until="networkidle")
    btn=pg.get_by_role("button",name=re.compile("Continue with email"))
    if btn.count(): btn.click()
    else: pg.get_by_role("link",name=re.compile("Continue with email")).click()
    pg.wait_for_selector("input[name=username]:visible",timeout=30000)
    pg.locator("input[name=username]:visible").fill(em)
    pg.locator("input[name=password]:visible").fill(pw)
    pg.locator("input[name=signInSubmitButton]:visible").click()
    pg.wait_for_load_state("networkidle"); pg.wait_for_timeout(2500)
