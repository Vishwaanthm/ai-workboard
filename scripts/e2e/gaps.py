"""Extra live checks for the journeys the first E2E pass skipped. Prints PASS/FAIL lines.
Users: cred_cert.txt (enrolled, used for the journeys), cred_plain.txt (not enrolled). Never prints a password."""
import json, pathlib, re, sys, urllib.error, urllib.request
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
Q = json.load(open(HERE / "quizzes.json", encoding="utf-8"))
B = "https://www.fdeinaws.com"
results = []


def rec(name, ok, detail=""):
    results.append(ok)
    print(("PASS " if ok else "FAIL ") + name + ((" | " + detail) if detail else ""), flush=True)


def login(pg, label):
    em, pw = (HERE / ".creds" / f"cred_{label}.txt").read_text(encoding="utf-8").split("\n")[:2]
    pg.goto(B + "/login", wait_until="domcontentloaded")
    pg.get_by_role("button", name="Continue with email").click()
    pg.wait_for_selector('input[name="username"]:visible', timeout=30000)
    pg.locator('input[name="username"]:visible').first.fill(em)
    pg.locator('input[name="password"]:visible').first.fill(pw)
    pg.locator('input[name="password"]:visible').first.press("Enter")
    pg.wait_for_url("**/dashboard", timeout=45000)


def text(pg):
    return pg.evaluate("document.querySelector('main') ? document.querySelector('main').innerText : document.body.innerText")


def section(title):
    print(f"\n== {title}", flush=True)


# ---------------------------------------------------------------- A. anonymous visitor
section("A. anonymous visitor cannot get any lesson file")
def anon(path, rng=None):
    req = urllib.request.Request(B + path, headers={"User-Agent": "anon", **({"Range": rng} if rng else {})})
    try:
        r = urllib.request.urlopen(req, timeout=30); r.read(200000); return r.status, r.headers.get("Content-Type") or ""
    except urllib.error.HTTPError as e: return e.code, e.headers.get("Content-Type") or ""
for n in range(1, 6):
    for f, ok_type in (("en.mp4", "video"), ("en.vtt", "text/vtt"), ("poster.jpg", "image/jpeg")):
        s, ct = anon(f"/videos/e0{n}/{f}", "bytes=0-99" if f == "en.mp4" else None)
        rec(f"anonymous /videos/e0{n}/{f}", ok_type not in ct, f"HTTP {s} {ct}")

with sync_playwright() as p:
    b = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])

    # ------------------------------------------------------------ H. sign-up / password reset entry points
    section("H. sign-up and password reset entry points (nothing is submitted)")
    ctx = b.new_context(); pg = ctx.new_page()
    pg.goto(B + "/register", wait_until="domcontentloaded")
    try:
        pg.get_by_role("button", name=re.compile("Sign up with email")).click(); pg.wait_for_timeout(3000)
        rec("register reaches the Cognito sign-up page", "amazoncognito.com" in pg.url, re.sub(r"\?.*", "?..", pg.url))
        rec("sign-up form has an email and a password field", pg.locator("input[name=email]:visible, input[name=username]:visible").count() >= 1 and pg.locator("input[type=password]:visible").count() >= 1)
    except Exception as e:
        rec("register reaches the Cognito sign-up page", False, str(e)[:80])
    pg.goto(B + "/login", wait_until="domcontentloaded")
    pg.get_by_role("button", name="Continue with email").click(); pg.wait_for_selector("input[name=username]:visible", timeout=30000)
    rec("hosted sign-in offers password reset", pg.get_by_text(re.compile("Forgot your password", re.I)).count() >= 1)
    ctx.close()

    # ------------------------------------------------------------ B/C/D. enrolled learner journeys
    ctx = b.new_context(viewport={"width": 1280, "height": 900}); pg = ctx.new_page(); errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)[:100]))
    login(pg, "cert")

    section("B. invalid lesson, lab and quiz addresses")
    for path in ("/learn/99", "/learn/abc", "/learn/0", "/labs/nope", "/quiz/nope", "/learn/1/extra"):
        pg.goto(B + path, wait_until="domcontentloaded"); pg.wait_for_timeout(900)
        t = text(pg)
        rec(f"{path} shows a clear not-found page, no crash", "Page not found" in t or "not found" in t.lower(), t[:40].replace("\n", " "))
    rec("no page errors on those addresses", not errs, str(errs[:2]))

    section("C. expired sign-in on a lesson")
    pg.goto(B + "/learn/1", wait_until="domcontentloaded"); pg.wait_for_selector("video[data-testid=episode-video]", timeout=30000)
    rec("lesson opens normally while signed in", True)
    pg.evaluate("sessionStorage.removeItem('awb:oauth:idToken')")
    pg.goto(B + "/learn/2", wait_until="domcontentloaded"); pg.wait_for_timeout(1800)
    alert = pg.evaluate("(document.querySelector('[role=alert]')||{}).innerText||''")
    rec("without a saved token the lesson asks to log in again", "log in again" in alert.lower(), alert[:50])
    rec("and no video element is created", pg.locator("video").count() == 0)
    pg.locator("main").get_by_role("button", name="Log out").click(); pg.wait_for_timeout(2500)
    rec("Log out returns to a signed-out site", pg.get_by_role("link", name="Log in").count() >= 1, pg.url.replace(B, ""))
    login(pg, "cert")

    section("D. network drops while moving between lessons")
    pg.goto(B + "/learn/1", wait_until="domcontentloaded"); pg.wait_for_selector("video[data-testid=episode-video]", timeout=30000)
    link = pg.locator('a[href="/learn/2"]').first
    ctx.set_offline(True)
    link.click(); pg.wait_for_timeout(2500)
    alert = pg.evaluate("(document.querySelector('[role=alert]')||{}).innerText||''")
    rec("offline: the lesson says the video could not be prepared", "could not be prepared" in alert.lower(), alert[:50])
    ctx.set_offline(False)
    pg.get_by_role("button", name="Try again").click(); pg.wait_for_timeout(3000)
    rec("back online: Try again brings the video", pg.locator("video[data-testid=episode-video]").count() == 1)

    section("F. keyboard on a lesson")
    pg.goto(B + "/learn/1", wait_until="domcontentloaded"); pg.wait_for_selector("video[data-testid=episode-video]", timeout=30000); pg.wait_for_timeout(800)
    seen = []
    for _ in range(40):
        pg.keyboard.press("Tab")
        d = pg.evaluate("(()=>{const e=document.activeElement;if(!e||e===document.body)return null;const s=getComputedStyle(e);return {tag:e.tagName,name:(e.getAttribute('aria-label')||e.innerText||e.getAttribute('href')||'').trim().slice(0,28),outline:s.outlineStyle+'/'+s.outlineWidth}})()")
        if d: seen.append(d)
        if d and d["tag"] == "VIDEO": break
    rec("Tab reaches the video", any(x["tag"] == "VIDEO" for x in seen), f"after {len(seen)} stops")
    rec("every focus stop shows a focus outline", all(not x["outline"].startswith("none") for x in seen), str([x["name"] for x in seen if x["outline"].startswith("none")][:3]))
    pg.evaluate("document.querySelector('video').muted=true")
    t0 = pg.evaluate("document.querySelector('video').currentTime"); pg.keyboard.press("Space"); pg.wait_for_timeout(2500)
    playing = pg.evaluate("!document.querySelector('video').paused")
    rec("Space plays the focused video", playing)
    pg.keyboard.press("Space")
    pg.keyboard.press("ArrowRight"); pg.wait_for_timeout(500)
    rec("Arrow keys seek", pg.evaluate("document.querySelector('video').currentTime") > t0 + 3)
    ctx.close()

    # ------------------------------------------------------------ E. phone, signed in
    section("E. signed-in journeys on a phone (390 px)")
    ctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    pg = ctx.new_page(); login(pg, "cert")
    SMALL = "(()=>[...document.querySelectorAll('button,input,select,summary,[role=button],[role=tab],[role=radio]')].filter(e=>{const t=(e.tagName==='INPUT'&&e.closest('label'))||e;const r=t.getBoundingClientRect();const s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility!=='hidden'&&(r.width<24||r.height<24)&&!e.closest('[hidden]')}).map(e=>e.tagName+':'+(e.getAttribute('aria-label')||e.innerText||'').slice(0,20)).slice(0,4))()"
    for path in ("/dashboard", "/course", "/learn/1", "/quiz/episode-1", "/labs", "/labs/bedrock-lab", "/certificate"):
        pg.goto(B + path, wait_until="domcontentloaded"); pg.wait_for_timeout(1800)
        sw, cw = pg.evaluate("[document.documentElement.scrollWidth, document.documentElement.clientWidth]")
        small = pg.evaluate(SMALL)
        extra = ""
        if path == "/learn/1": extra = f" | video present: {pg.locator('video[data-testid=episode-video]').count() == 1}"
        rec(f"phone {path}: no sideways scroll, no tiny controls", sw <= cw + 1 and not small, f"scroll {sw}/{cw} small={small}{extra}")
    ctx.close()

    # ------------------------------------------------------------ G. finishing the course and the certificate
    section("G. a video finishes itself, then the whole course and the certificate")
    ctx = b.new_context(viewport={"width": 1280, "height": 900}); pg = ctx.new_page(); login(pg, "cert")
    pg.goto(B + "/learn/2", wait_until="domcontentloaded"); pg.wait_for_selector("video[data-testid=episode-video]", timeout=30000)
    for _ in range(60):
        if pg.evaluate("document.querySelector('video').duration > 0"): break
        pg.wait_for_timeout(500)
    pg.evaluate("(()=>{const v=document.querySelector('video');v.muted=true;v.playbackRate=16;v.currentTime=v.duration*0.88;v.play().catch(()=>0)})()")
    done = False
    for _ in range(60):
        pg.wait_for_timeout(1000)
        if pg.get_by_role("button", name=re.compile(r"Completed \(undo\)")).count() or pg.get_by_text("Watched", exact=True).count():
            done = True; break
    rec("watching past 90% marks the episode complete by itself", done)
    for n in (1, 3, 4, 5):
        pg.goto(B + f"/learn/{n}", wait_until="domcontentloaded"); pg.wait_for_selector("video[data-testid=episode-video]", timeout=30000)
        pg.get_by_role("button", name=re.compile("Mark complete")).click(); pg.wait_for_timeout(500)

    def take(quiz):
        pg.goto(B + "/quiz/" + quiz["id"], wait_until="domcontentloaded"); pg.wait_for_timeout(1200)
        groups = pg.get_by_role("group")
        for i, qn in enumerate(quiz["questions"]): groups.nth(i).get_by_label(qn["options"][qn["answerIndex"]], exact=True).check()
        pg.get_by_role("button", name="Submit answers").click(); pg.wait_for_timeout(800)
        return pg.evaluate("(document.querySelector('#result-heading')||{}).innerText||''")
    rec("all five episode quizzes pass", all(take(qz) == "Passed" for qz in Q[:5]))
    rec("the final assessment passes", take(Q[5]) == "Passed")
    pg.goto(B + "/certificate", wait_until="domcontentloaded"); pg.wait_for_timeout(3500)
    t = text(pg)
    rec("the certificate is issued", "Your certificate" in t or "Issued" in t, t[:60].replace("\n", " "))
    rec("it names the course and has a certificate id", "Amazon Bedrock for Beginners" in t and bool(re.search(r"AWB-[A-Z0-9]{4}-[A-Z0-9]{4}", t)))
    pg.emulate_media(media="print"); pg.wait_for_timeout(500)
    hidden = pg.evaluate("[...document.querySelectorAll('.no-print')].every(e=>getComputedStyle(e).display==='none')")
    area = pg.evaluate("(()=>{const e=document.querySelector('.print-only-area');if(!e)return null;const r=e.getBoundingClientRect();return Math.round(r.width)})()")
    rec("print view hides the page chrome and shows the certificate", hidden and bool(area), f"certificate width in print = {area}px")
    pg.emulate_media(media="screen")
    pg.goto(B + "/dashboard", wait_until="domcontentloaded"); pg.wait_for_timeout(1500)
    d = text(pg); rec("the dashboard shows everything finished", "5 / 5" in d and "Final assessment" in d, re.sub(r"\s+", " ", d[d.find("Certificate"):][:80]))
    ctx.close()

    # ------------------------------------------------------------ not-enrolled learner
    section("I. a signed-in learner who is not enrolled")
    ctx = b.new_context(viewport={"width": 1280, "height": 900}); pg = ctx.new_page(); reqs = []
    pg.on("request", lambda r: reqs.append(r.url) if "/videos/" in r.url else None)
    login(pg, "plain")
    for n in (1, 3, 5):
        pg.goto(B + f"/learn/{n}", wait_until="domcontentloaded"); pg.wait_for_timeout(2200)
        rec(f"lesson {n}: told they are not enrolled, no video", pg.evaluate("(document.querySelector('[role=alert]')||{}).innerText||''").startswith("Your account is not enrolled") and pg.locator("video").count() == 0)
    rec("no /videos request was ever made", not reqs, str(reqs[:1]))
    r = pg.evaluate("fetch('/videos/e03/en.mp4',{headers:{Range:'bytes=0-99'}}).then(r=>r.headers.get('content-type'))")
    rec("fetching a video directly gives them the site page, not video", "video" not in (r or ""), r)
    pg.goto(B + "/labs/bedrock-lab", wait_until="domcontentloaded"); pg.wait_for_timeout(2500)
    pg.get_by_role("button", name="Start lab", exact=True).click(); pg.wait_for_timeout(3000)
    rec("their lab start is refused as not enrolled", "not enrolled" in text(pg).lower())
    ctx.close()
    b.close()

print(f"\nSUMMARY: {sum(results)} passed, {len(results) - sum(results)} failed, of {len(results)}")
