"""Does ending a lab really cut off the AWS console? Real lab, real console, throwaway user "endlab".

  python t_endlab.py

The console page can look fine while AWS refuses its calls, so this does not judge by what the page draws. It:
 1. starts lab 1 in browser A, opens the console, notes the lab session name (ai-workboard-lab-learner/lab-...),
 2. loads the Bedrock model catalog (the page then calls AWS as the lab role),
 3. presses End lab on the site and notes the time (UTC),
 4. keeps using the SAME console tab afterwards (reloads, so it keeps calling AWS), at 20 s, 60 s and 100 s after End lab,
 5. starts lab 2 in browser B (own AWS sign-in) and uses the first tab once more while lab 2 runs.
It prints the session name and the times. Then read the AWS audit log for that session (CloudTrail, appears after a few
minutes): calls with no error AFTER the End time mean ending the lab did NOT cut the old console off.
"""
import re, sys, tempfile, shutil, time, datetime
from playwright.sync_api import sync_playwright
import helpers
from helpers import login

L = open(".creds/cred_endlab.txt").read().split("\n")
helpers.creds = lambda: (L[0].strip(), L[1].strip())
CATALOG = "https://ap-southeast-2.console.aws.amazon.com/bedrock/home?region=ap-southeast-2#/model-catalog"


def now():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%H:%M:%S")


def session_name(con):
    for _ in range(30):
        try:
            m = re.search(r"ai-workboard-lab-learner/([\w.-]+)", con.evaluate("document.body ? document.body.innerText : ''"))
            if m:
                return m.group(1)
        except Exception:
            pass
        con.wait_for_timeout(2000)
    return None


def use_console(con, label, wait=25):
    """Load the catalog page (it calls AWS) and report where the tab ended up."""
    try:
        if "model-catalog" in con.url:
            con.reload(wait_until="commit", timeout=60000)  # same address: a goto would be a no-op and make no AWS calls
        else:
            con.goto(CATALOG, wait_until="commit", timeout=60000)
    except Exception as e:
        print(f"  [{now()}] {label}: navigation {str(e)[:60]}", flush=True)
    con.wait_for_timeout(wait * 1000)
    url = re.sub(r"[?#].*", "", con.url)
    txt = con.evaluate("document.body ? document.body.innerText : ''")[:80].replace("\n", " ")
    who = session_name(con) if "signin" not in url else None
    print(f"  [{now()} UTC] {label}: url={url}  signed in as {who}  text={txt!r}", flush=True)
    return "signin" not in url


def start_lab(ctx):
    pg = ctx.pages[0] if ctx.pages else ctx.new_page()
    login(pg)
    pg.goto("https://www.fdeinaws.com/labs/bedrock-lab", wait_until="networkidle")
    pg.wait_for_timeout(2500)
    with ctx.expect_page(timeout=90000) as pi:
        pg.get_by_role("button", name="Start lab", exact=True).click()
    con = pi.value
    pg.wait_for_function("()=>/lab is ready|running|left/i.test(document.querySelector('main').innerText)", timeout=60000)
    return pg, con


def end_lab(pg):
    pg.bring_to_front()
    pg.get_by_role("button", name="End lab").click()
    try:
        pg.wait_for_function("()=>document.querySelector('main').innerText.includes('Your lab has ended')", timeout=25000)
    except Exception:
        pass
    return "Your lab has ended" in pg.evaluate("document.querySelector('main').innerText")


profA, profB = tempfile.mkdtemp(prefix="e2e_profA_"), tempfile.mkdtemp(prefix="e2e_profB_")
try:
    with sync_playwright() as p:
        mk = lambda prof: p.chromium.launch_persistent_context(prof, headless=False, viewport={"width": 1366, "height": 900}, args=["--headless=new"])
        ctxA = mk(profA)
        pgA, con1 = start_lab(ctxA)
        sess1 = session_name(con1)
        print(f"[{now()} UTC] lab 1 started; session name = {sess1}", flush=True)
        use_console(con1, "while lab 1 runs", 20)
        t_end = now()
        ended = end_lab(pgA)
        print(f"[{t_end} UTC] END LAB pressed; the site says ended: {ended}", flush=True)
        for gap in (20, 40, 40):
            con1.wait_for_timeout(gap * 1000)
            use_console(con1, "AFTER End lab (same tab)", 10)
        ctxB = mk(profB)
        try:
            pgB, con2 = start_lab(ctxB)
            sess2 = session_name(con2)
            print(f"[{now()} UTC] lab 2 started in browser B (a new lab was allowed right after End lab); session name = {sess2}", flush=True)
            use_console(con1, "first tab while lab 2 runs", 20)
            print(f"[{now()} UTC] ending lab 2: {end_lab(pgB)}", flush=True)
        except Exception as e:
            print("second lab error:", str(e)[:120])
        ctxB.close()
        ctxA.close()
    print(f"\nSESSION1={sess1}\nEND_UTC={t_end}")
finally:
    shutil.rmtree(profA, ignore_errors=True)
    shutil.rmtree(profB, ignore_errors=True)
