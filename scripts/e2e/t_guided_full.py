"""Drives EVERY step of one guided-lab guide (E01, E02, E04 or E05) on the REAL AWS console with the ghost cursor extension.

  python t_guided_full.py 1        (or 2, 4, 5)

What it does, as a learner would: sign in on the live site as that episode's throwaway user (.creds/cred_guide<one|two|four|five>.txt),
choose the guide on the lab page, press "Start guided lab", then loop over the guide. For each step it reads the extension's state in the
console tab (step index, state, pill text, cursor point), clicks WHERE THE CURSOR POINTS with a real mouse click, types what the step
asks, does manual steps by hand and presses the bar's Next. A step counts as passed only when the extension really moved on because of the
action. A step that does not advance after about 40 s and one retry is recorded as a FAILURE (with a screenshot) and Skip step is pressed so
the run can go on. The lab is always ended through the site's End lab button.

Output: out/t_guided_eNN.txt (table of every step), shots/t_guided_eNN_stepNN.png for every failing step.
Set T_HELP=1 to let the run pause on a step it cannot do and wait for a one-off python snippet in C:/tmp/guided/cmd.py
(used while this driver was being written; a normal run never needs it).

Never prints the password. Does nothing outside what the guide tells a learner to do.
"""
import os, re, sys, json, time, random, subprocess, tempfile, shutil, traceback
from playwright.sync_api import sync_playwright

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

EP = int(sys.argv[1]) if len(sys.argv) > 1 else 1
GID = f"e{EP:02d}"
USER = {1: "one", 2: "two", 4: "four", 5: "five"}[EP]
HELP = os.environ.get("T_HELP") == "1"
HELP_DIR = "C:/tmp/guided"
EXT = os.path.abspath(os.environ.get("GHOST_CURSOR_DIR", "../../../ghost-cursor-aws"))
HERE = os.path.dirname(os.path.abspath(__file__))
os.makedirs(f"{HERE}/out", exist_ok=True)
os.makedirs(f"{HERE}/shots", exist_ok=True)
os.makedirs(HELP_DIR, exist_ok=True)
CREDS = open(f"{HERE}/.creds/cred_guide{USER}.txt").read().split("\n")
EMAIL, PASSWORD = CREDS[0].strip(), CREDS[1].strip()
LAB_URL = "https://www.fdeinaws.com/labs/bedrock-lab"
T_RUN0 = time.time()


def log(*a):
    print(f"[{time.time() - T_RUN0:6.0f}s]", *a, flush=True)


# ------------------------------------------------------------------------------------------------ the guide (read from the extension source)
def load_guide():
    js = (
        "global.window={};const fs=require('fs');"
        f"eval(fs.readFileSync(process.argv[1],'utf8'));"
        f"const g=window.AIWB_GUIDES['{GID}'];"
        "console.log(JSON.stringify({title:g.title,steps:g.steps.map((s,i)=>({n:i+1,kind:s.kind||null,match:s.match===undefined?[]:[].concat(s.match),"
        "exact:!!s.exact,row:!!s.row,optional:!!s.optional,manual:!!s.manual,tick:!!s.tick,untilGone:!!s.untilGone,crumb:!!s.crumb,"
        "notOnPath:s.notOnPath||null,skipIfNextVisible:!!s.skipIfNextVisible,label:s.label}))}))"
    )
    out = subprocess.run(["node", "-e", js, f"{EXT}/guides/{GID}.js"], capture_output=True, text=True, encoding="utf-8")
    if out.returncode:
        raise SystemExit("cannot parse guide: " + out.stderr[:300])
    return json.loads(out.stdout)


GUIDE = load_guide()
STEPS = GUIDE["steps"]
NSTEPS = len(STEPS)

# ------------------------------------------------------------------------------------------------ JS helpers
JS_UI = """() => {
 const r = document.getElementById('aiwb-ghost-root'); if (!r) return null;
 const cur = r.querySelector('.aiwb-cursor');
 const m = /translate\\(\\s*(-?[\\d.]+)px,\\s*(-?[\\d.]+)px/.exec(cur.style.transform || '');
 const q = s => r.querySelector(s);
 const vis = s => { const e = q(s); return !!e && !e.hidden; };
 return {step: +r.dataset.step, state: r.dataset.state || '', pill: q('.aiwb-pill').textContent, status: q('.aiwb-status-text').textContent,
   on: cur.classList.contains('aiwb-on'), x: m ? +m[1] : null, y: m ? +m[2] : null, next: vis('.aiwb-next'), skip: vis('.aiwb-skip'),
   jump: vis('.aiwb-jump'), back: vis('.aiwb-back'), banner: q('.aiwb-banner').textContent, url: location.href};
}"""
JS_AT = """([x, y]) => {
 const e = document.elementFromPoint(x, y); if (!e) return null;
 const t = (e.innerText || e.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 45);
 return e.tagName.toLowerCase() + (e.getAttribute('role') ? '[role=' + e.getAttribute('role') + ']' : '') +
   (e.getAttribute('aria-label') ? '[aria=' + e.getAttribute('aria-label') + ']' : '') + ':' + t;
}"""
JS_TOUR = """() => {
 const out = [];
 for (const root of document.querySelectorAll('[class*="globalNav" i]')) {
   for (const b of root.querySelectorAll('button')) {
     const t = (b.innerText || '').trim();
     const r = b.getBoundingClientRect();
     if (/^(Done|Next|Got it|Dismiss|Okay|OK)$/i.test(t) && r.width > 0 && r.height > 0 && getComputedStyle(b).visibility !== 'hidden') {
       out.push([t, r.left + r.width / 2, r.top + r.height / 2]);
     }
   }
 }
 return out;
}"""

rows = []          # one dict per step
done_steps = set()


def ui(page):
    try:
        return page.evaluate(JS_UI)
    except Exception:
        return None


def alive(page):
    try:
        return not page.is_closed()
    except Exception:
        return False


# ------------------------------------------------------------------------------------------------ interactive help (only with T_HELP=1)
CMD_LOG = f"{HELP_DIR}/cmds_used_{GID}.py"


def need_help(why, step_n, page, ns):
    """Pause and wait for a one-off snippet. Returns True when one was run."""
    if not HELP:
        return False
    shot = f"{HELP_DIR}/help_{GID}_{step_n}.png"
    try:
        page.screenshot(path=shot, timeout=15000)
    except Exception as e:
        shot = "(no screenshot: %s)" % str(e)[:50]
    try:
        modal = page.evaluate("""() => { const m=[...document.querySelectorAll('[role=dialog],[aria-modal=true]')].filter(e=>e.getBoundingClientRect().width>0);
          return m.map(e=>(e.innerText||'').replace(/\\s+/g,' ').slice(0,400)); }""")
    except Exception:
        modal = []
    open(f"{HELP_DIR}/help.txt", "w", encoding="utf-8").write(json.dumps({"ep": GID, "step": step_n, "why": why, "ui": ui(page), "shot": shot, "modal": modal, "url": page.url}, indent=1))
    log(f"HELP NEEDED step {step_n}: {why}  (screenshot {shot})")
    cmd = f"{HELP_DIR}/cmd.py"
    end = time.time() + 1500
    while time.time() < end:
        if os.path.exists(cmd):
            time.sleep(0.5)
            code = open(cmd, encoding="utf-8").read()
            os.replace(cmd, f"{HELP_DIR}/cmd_done_{GID}_{step_n}.py")
            try:
                os.remove(f"{HELP_DIR}/help.txt")
            except OSError:
                pass
            with open(CMD_LOG, "a", encoding="utf-8") as f:
                f.write(f"\n# ---- step {step_n}\n{code}\n")
            try:
                exec(code, ns)
            except Exception:
                log("cmd error:", traceback.format_exc()[-400:])
            log("cmd done")
            return True
        time.sleep(1)
    return False


# ------------------------------------------------------------------------------------------------ run state
class Ctx:
    pass


C = Ctx()
C.name = None      # guardrail / function name we create
C.cw = None        # the CloudWatch tab (E05)
C.feedback_modal = False
C.lab = {}         # text scraped from the lab page (prompts, code, test event)


def rand_suffix(n=4):
    return "".join(random.choice("0123456789") for _ in range(n))


def pending_text(n, st):
    """What a learner types in this step (None = nothing to type)."""
    lab = st["label"]
    if n_is(n, ("e04", 3)):
        C.name = C.name or f"lab-guard-gf{rand_suffix(3)}"
        return C.name
    if n_is(n, ("e05", 12)):
        C.name = C.name or os.environ.get("T_NAME") or f"bedrock-demo-gf{rand_suffix(4)}"
        return C.name
    if n_is(n, ("e02", 43)):
        return C.lab.get("clear_prompt") or "You are a helpful assistant.\nGive three benefits of cloud storage for a small business,\neach in one sentence, as bullet points."
    if n_is(n, ("e04", 64)):
        return "delete"
    if n_is(n, ("e05", 53)):
        return "confirm"
    if st["kind"] not in ("placeholder", "label"):
        return None
    m = re.search(r"\btype:? (.+)$", lab, re.I)
    if not m:
        return None
    return m.group(1).strip()


def n_is(n, key):
    return (GID, n) == key


# ------------------------------------------------------------------------------------------------ small page actions
def real_click(page, x, y):
    page.mouse.move(x - 6, y - 6)
    page.mouse.move(x, y, steps=4)
    page.wait_for_timeout(80)
    page.mouse.click(x, y)


def global_step():
    try:
        g = SW.evaluate("() => chrome.storage.local.get('aiwbGuide')").get("aiwbGuide") or {}
        return g.get("step"), g.get("on")
    except Exception:
        return None, None


def dismiss_tour(page, why=""):
    """AWS's 'Service menu' / 'Unified Settings' tour cards: click their Done / Next."""
    n = 0
    for _ in range(6):
        try:
            btns = page.evaluate(JS_TOUR)
        except Exception:
            break
        if not btns:
            break
        t, x, y = btns[0]
        log(f"   tour card: clicking '{t}' {why}")
        real_click(page, x, y)
        page.wait_for_timeout(600)
        n += 1
    return n


def close_feedback_modal(page):
    """AWS asks 'Feedback for Bedrock Create Guardrail' right after a guardrail is created: a learner presses Cancel."""
    try:
        h = page.get_by_role("heading", name=re.compile("^Feedback for Bedrock"))
        if h.count() and h.first.is_visible():
            page.get_by_role("button", name="Cancel").last.click(timeout=3000)
            log("   closed AWS's 'Feedback for Bedrock' survey modal (Cancel)")
            C.feedback_modal = True
            return True
    except Exception:
        pass
    return False


def close_cookie_or_popup(page):
    for sel in ("button:has-text('Decline')", "button:has-text('Accept')"):
        try:
            b = page.locator(f"#awsccc-cb-content {sel}")
            if b.count() and b.first.is_visible():
                b.first.click(timeout=2000)
                log("   closed the cookie banner")
                return True
        except Exception:
            pass
    return False


def loc_candidates(page, st):
    out = []
    for w in st["match"]:
        rx = re.compile(r"^\s*" + re.escape(w) + (r"\s*$" if st["exact"] else ""), re.I) if st["exact"] else re.compile(re.escape(w), re.I)
        if st["kind"] == "text":
            for role in ("button", "link", "tab", "option", "menuitem", "radio", "checkbox", "combobox", "switch", "menuitemradio", "treeitem"):
                out.append((f"role={role}:{w}", page.get_by_role(role, name=rx)))
            out.append((f"text:{w}", page.get_by_text(w, exact=bool(st["exact"]))))
        elif st["kind"] == "placeholder":
            out.append((f"placeholder:{w}", page.get_by_placeholder(w)))
            out.append((f"aria:{w}", page.locator(f'[aria-label*="{w}" i]')))
        elif st["kind"] == "label":
            out.append((f"label:{w}", page.get_by_label(re.compile(re.escape(w), re.I))))
            out.append((f"aria:{w}", page.locator(f'[aria-label*="{w}" i]')))
    return out


def loc_click(page, st):
    """Learner-style click by the visible words (fallback when the cursor point did not work)."""
    for name, loc in loc_candidates(page, st):
        try:
            cnt = loc.count()
        except Exception:
            continue
        for i in range(min(cnt, 4)):
            el = loc.nth(i)
            try:
                if not el.is_visible():
                    continue
                el.scroll_into_view_if_needed(timeout=3000)
                el.click(timeout=4000)
                return name
            except Exception:
                continue
    return None


def type_text(page, text):
    if text is None:
        return
    page.keyboard.press("Control+A")
    if "\n" in text:
        page.keyboard.insert_text(text)
    else:
        page.keyboard.type(text, delay=15)


def wait_run_done(page, secs=14):
    """After Run: wait until the playground has answered (the Run button is back and enabled)."""
    page.wait_for_timeout(1500)
    end = time.time() + secs
    while time.time() < end:
        try:
            ok = page.evaluate("""() => { const b=[...document.querySelectorAll('button')].filter(x=>x.innerText.trim()==='Run');
               return b.length>0 && b.every(x=>!x.disabled && x.getAttribute('aria-disabled')!=='true'); }""")
            if ok:
                page.wait_for_timeout(800)
                return True
        except Exception:
            pass
        page.wait_for_timeout(1000)
    return False


def extra_runs(page, k=2):
    """'Click Run (do it three times)': the guide advances on the first click; the learner clicks twice more."""
    done = 0
    for _ in range(k):
        wait_run_done(page)
        try:
            b = page.get_by_role("button", name="Run", exact=True)
            if b.count():
                b.first.scroll_into_view_if_needed(timeout=3000)
                b.first.click(timeout=5000)
                done += 1
        except Exception as e:
            log("   extra run failed:", str(e)[:60])
    wait_run_done(page)
    return done


# ------------------------------------------------------------------------------------------------ the slider (E04 steps 12, 15)
def set_slider(page, aria, want):
    """Move a Cloudscape slider to `want` (None/Low/Medium/High) with the arrow keys; returns the value seen."""
    el = page.locator(f'[aria-label="{aria}"]').first
    order = ["none", "low", "medium", "high"]
    def cur():
        vt = page.evaluate("(e)=>e.getAttribute('aria-valuetext')||e.getAttribute('aria-valuenow')||e.value||''", el.element_handle())
        return str(vt).split(":")[-1].strip().lower()
    for _ in range(8):
        v = cur()
        if v == want.lower():
            return v
        if v not in order:
            break
        page.keyboard.press("ArrowLeft" if order.index(v) > order.index(want.lower()) else "ArrowRight")
        page.wait_for_timeout(250)
    return cur()


# ------------------------------------------------------------------------------------------------ step specific actions
# AFTER the click at the cursor (the step has usually advanced already; the field / list is still there).
def after_click(page, n, st, ns):
    key = (GID, n)
    typed = pending_text(n, st)
    if st["kind"] in ("placeholder", "label") and typed is not None and not st["manual"]:
        type_text(page, typed)
        if st["kind"] == "label" and re.search(r"Temperature|Top P|Maximum output tokens", st["label"]):
            page.keyboard.press("Tab")          # leave the number box so the value is committed
        return f"typed {typed[:40]!r}"
    if key == ("e05", 34):
        # Timeout = two boxes (min, sec); the cursor is on the first. min=0, then Tab to sec=30.
        page.keyboard.press("Control+A"); page.keyboard.type("0", delay=15)
        page.keyboard.press("Tab"); page.keyboard.press("Control+A"); page.keyboard.type("30", delay=15)
        return "typed min 0, sec 30"
    if key in (("e04", 12),):
        return "slider -> " + str(set_slider(page, "Insults slider for prompt", "Medium"))
    if key in (("e04", 15),):
        return "slider -> " + str(set_slider(page, "Prompt attack slider for prompt", "Medium"))
    return ""


def post_advance(page, n, st):
    """Things a learner does AFTER the step counted: wait for the model answer; 'Run (do it three times)' = two more clicks."""
    if not st["label"].startswith("Click 'Run'"):
        return ""
    wait_run_done(page)
    if (GID, n) == ("e04", 60):
        t = page.evaluate("document.body.innerText")
        blocked = re.search(r"cannot answer|can't answer|blocked|sorry", t, re.I)
        return "waited for the answer; guardrail " + ("BLOCKED the prompt (message seen: %r)" % blocked.group(0) if blocked else "did NOT visibly block it (no blocked message on the page)")
    if (GID, n) in (("e02", 23), ("e02", 25), ("e02", 27)):
        return f"waited for the answer + extra runs: {extra_runs(page)}"
    return "waited for the answer"


# Manual steps: what the learner does by hand BEFORE pressing Next. Return a short description.
def do_manual(page, n, st, ns):
    key = (GID, n)
    H = MANUAL.get(key)
    if H:
        try:
            return H(page, st)
        except Exception as e:
            why = "manual handler failed: " + str(e)[:150]
            if need_help(why, n, page, ns):
                return "by hand (help snippet) after: " + why[:80]
            return "NOT DONE (" + why + ")"
    if need_help(f"manual step without a handler: {st['label']}", n, page, ns):
        return "by hand (help snippet)"
    return "NOT DONE (no handler)"


def m_pick_option(text_re):
    def f(page, st):
        o = page.get_by_role("option", name=re.compile(text_re))
        o.first.click(timeout=8000)
        return f"clicked option {text_re}"
    return f


def m_rival(page, st):
    page.get_by_text("word or phrase", exact=True).last.click(timeout=8000)
    page.wait_for_timeout(600)
    page.keyboard.type("RivalApp", delay=15)
    page.keyboard.press("Enter")
    return "typed RivalApp in the new row"


def m_pii_mask(page, st):
    # the Input action dropdown shows the current action (Block); open it and choose Mask
    page.get_by_text("Input action", exact=True).first.locator("xpath=following::*[normalize-space(text())='Block'][1]").click(timeout=6000)
    page.get_by_role("option", name=re.compile(r"Mask")).first.click(timeout=6000)
    return "Input action -> Mask"


def m_pick_guardrail(page, st):
    hdr = page.locator("[role=button][aria-label=Guardrails]").first
    hdr.scroll_into_view_if_needed(timeout=4000)
    if hdr.get_attribute("aria-expanded") == "false":
        hdr.click(timeout=4000)          # the section is folded: a learner opens it first
        page.wait_for_timeout(800)
    dd = hdr.locator("xpath=following::button[1]")
    dd.click(timeout=6000)
    page.get_by_role("option", name=re.compile(re.escape(C.name))).first.click(timeout=6000)
    page.wait_for_timeout(800)
    # a version list appears next to the guardrail: take the first numbered version if there is one
    note = ""
    try:
        vd = hdr.locator("xpath=following::button[2]")
        vd.click(timeout=3000)
        opts = page.get_by_role("option")
        names = [o.inner_text().strip() for o in opts.all()[:6]]
        pick = [o for o in opts.all() if re.match(r"^\s*\d+", o.inner_text())]
        (pick[0] if pick else opts.first).click(timeout=3000)
        note = " + version (options seen: %s)" % names
    except Exception as e:
        note = " (no version list handled: %s)" % str(e)[:50]
    return f"opened Guardrails, picked {C.name}" + note


def m_select_row(page, st):
    row = page.get_by_role("row").filter(has_text=C.name)
    row.get_by_role("radio").first.click(timeout=8000)
    return f"selected the radio of {C.name}"


def frame_loc(page, selector, timeout=8000):
    """First visible match of `selector` in the page or in any of its (cross-origin) frames."""
    end = time.time() + timeout / 1000
    while time.time() < end:
        for fr in page.frames:
            try:
                l = fr.locator(selector)
                if l.count() and l.first.is_visible():
                    return l.first, fr
            except Exception:
                continue
        page.wait_for_timeout(500)
    raise RuntimeError("not found in any frame: " + selector)


def m_console_search(word, link_re):
    def f(page, st):
        last = None
        for attempt in range(3):
            dismiss_tour(page, "(before searching)")
            box = page.locator("#awsc-concierge-input").first
            box.click(timeout=6000)
            page.keyboard.press("Control+A")
            page.keyboard.type(word, delay=40)
            try:
                res = page.locator("#awsc-concierge-dropdown a").filter(has_text=re.compile(r"^\s*" + re.escape(word) + r"(\s|$)"))
                res.first.wait_for(timeout=7000)
                res.first.click(timeout=5000)
                return f"searched {word} and opened it"
            except Exception as e:
                last = e
                page.keyboard.press("Escape")
                page.wait_for_timeout(800)
        raise last
    return f


def m_runtime_python(page, st):
    page.get_by_role("option", name=re.compile(r"^\s*Python")).first.click(timeout=8000)
    return "chose the first Python runtime"


def m_role_link(page, st):
    link = page.get_by_role("link", name=re.compile("ai-workboard-lab-lambda-exec")).first
    try:
        with CTX.expect_page(timeout=8000) as pi:
            link.click(timeout=6000)
        newp = pi.value
        page.wait_for_timeout(1500)
        newp.close()
        return "opened the role link (new tab, closed again, nothing edited)"
    except Exception:
        return "clicked the role link (no new tab seen)"


def paste_into(fr, selector, text):
    """Paste `text` the way Ctrl+V does (a paste event with clipboard data), without touching the real clipboard."""
    fr.evaluate("""([sel, code]) => { const ta = document.querySelector(sel) || document.querySelector('textarea'); ta.focus();
      const dt = new DataTransfer(); dt.setData('text/plain', code);
      ta.dispatchEvent(new ClipboardEvent('paste', {clipboardData: dt, bubbles: true, cancelable: true})); }""", [selector, text])


def m_paste_code(page, st):
    code = C.lab.get("code")
    if not code:
        raise RuntimeError("code block not scraped from the lab page")
    ed, fr = frame_loc(page, ".monaco-editor .view-lines", 10000)
    ed.click(timeout=5000)
    page.keyboard.press("Control+A")
    page.keyboard.press("Delete")
    paste_into(fr, ".monaco-editor textarea", code)       # a real learner pastes; insert_text would be auto-indented by Monaco
    page.wait_for_timeout(1200)
    txt = fr.locator(".monaco-editor .view-lines").first.inner_text().replace(" ", " ")
    ok = "lambda_handler" in txt and "converse" in txt
    return "pasted the code from the lab page" + ("" if ok else " (editor text does not look right!)")


def m_deploy(page, st):
    btn, fr = frame_loc(page, "a.monaco-button:has-text('Deploy'), a:has-text('Deploy')", 8000)
    btn.click(timeout=5000)
    page.wait_for_timeout(4000)
    cur = fr.locator("text=Current").count()
    return "clicked Deploy" + (" (editor says Current)" if cur else " (no 'Current' seen)")


def _set_event_json(page, text):
    ace, fr = frame_loc(page, "textarea.ace_text-input", 8000)
    fr.locator(".ace_content").first.click(timeout=5000)
    page.keyboard.press("Control+A")
    page.keyboard.press("Delete")
    paste_into(fr, "textarea.ace_text-input", text)
    page.wait_for_timeout(800)


def m_event_json(page, st):
    _set_event_json(page, C.lab.get("event") or '{"queryStringParameters": {"topic": "cloud storage"}}')
    return "pasted the test event"


def m_event_json2(page, st):
    ev = C.lab.get("event") or '{"queryStringParameters": {"topic": "cloud storage"}}'
    _set_event_json(page, ev.replace("cloud storage", "machine learning"))
    return "changed the topic to machine learning"


def m_read_result(page, st):
    for _ in range(25):
        t = page.evaluate("document.body.innerText")
        if re.search(r"Executing function: ?succeeded", t, re.I):
            try:
                page.get_by_text("Details", exact=True).first.click(timeout=3000)
                page.wait_for_timeout(1200)
                t = page.evaluate("document.body.innerText")
            except Exception:
                pass
            d = re.search(r"Duration\s+([\d.]+ ?ms)", t)
            return "result: 'Executing function: succeeded', duration " + (d.group(1) if d else "?")
        if re.search(r"Executing function: ?failed", t, re.I):
            return "result: FUNCTION FAILED (not succeeded)"
        page.wait_for_timeout(1000)
    raise RuntimeError("no execution result on the page")


def m_select_own_row(page, st):
    row = page.get_by_role("row").filter(has_text=C.name)
    box = row.get_by_role("radio")
    if not box.count():
        box = row.get_by_role("checkbox")
    box.first.click(timeout=8000)
    return f"selected only {C.name}"


def m_open_log_stream(page, st):
    link, fr = frame_loc(page, "a:has-text('[$LATEST]')", 45000)
    link.click(timeout=5000)
    for _ in range(25):
        for f in page.frames:
            try:
                if "REPORT" in f.evaluate("document.body?document.body.innerText:''"):
                    return "opened the newest log stream; REPORT line is on screen"
            except Exception:
                pass
        page.wait_for_timeout(1000)
    return "opened the newest log stream (no REPORT line seen)"


def m_filter_log_groups(page, st):
    box, fr = frame_loc(page, "input[placeholder*='Filter log groups' i], input[placeholder*='pattern search' i]", 15000)
    box.click(timeout=5000)
    page.keyboard.type("/aws/lambda/" + C.name, delay=15)
    page.wait_for_timeout(2500)
    return "typed /aws/lambda/" + C.name


def m_delete_log_group(page, st):
    name = "/aws/lambda/" + C.name
    row, fr = frame_loc(page, f"tr:has-text('{name}')", 15000)
    n = fr.locator("tr", has_text=name).count()
    if n != 1:
        raise RuntimeError(f"expected exactly 1 row for {name}, found {n}")
    row.locator("input[type=checkbox]").first.click(timeout=5000)
    fr.get_by_role("button", name=re.compile(r"^\s*Actions")).first.click(timeout=5000)
    fr.get_by_text(re.compile(r"Delete log group")).first.click(timeout=5000)
    page.wait_for_timeout(1000)
    fr.get_by_role("button", name="Delete", exact=True).last.click(timeout=5000)
    page.wait_for_timeout(2500)
    return f"ticked only {name}, Actions > Delete log group(s) > Delete"


MANUAL_E05 = {
    ("e05", 48): m_open_log_stream,
    ("e05", 58): m_filter_log_groups,
    ("e05", 59): m_delete_log_group,
    ("e05", 8): m_console_search("Lambda", r"^Lambda"),
    ("e05", 14): m_runtime_python,
    ("e05", 31): m_role_link,
    ("e05", 37): m_paste_code,
    ("e05", 38): m_deploy,
    ("e05", 41): m_event_json,
    ("e05", 43): m_read_result,
    ("e05", 44): m_event_json2,
    ("e05", 50): m_select_own_row,
    ("e05", 55): m_console_search("CloudWatch", r"^CloudWatch"),
}


MANUAL = {
    ("e04", 7): m_pick_option(r'Use "lab"'),
    ("e04", 9): m_pick_option(r'Use "bedrock-lab"'),
    ("e04", 29): m_rival,
    ("e04", 34): m_pii_mask,
    ("e04", 58): m_pick_guardrail,
    ("e04", 62): m_select_row,
}
MANUAL.update(MANUAL_E05)


# ------------------------------------------------------------------------------------------------ the loop
def record(n, st, action, result, secs, note=""):
    rows.append({"n": n, "label": st["label"], "action": action, "result": result, "secs": round(secs, 1), "note": note})
    done_steps.add(n)
    log(f"step {n:2d} [{result}] {st['label'][:70]} | {action[:60]} {('| ' + note[:80]) if note else ''} ({secs:.0f}s)")
    write_partial()


def fail(page, n, st, why, action):
    shot = f"{HERE}/shots/t_guided_{GID}_step{n:02d}.png"
    try:
        page.bring_to_front()
        page.screenshot(path=shot, timeout=15000)
    except Exception as e:
        log("   screenshot failed:", str(e)[:60])
    return shot


def press_bar(page, which):
    """Real click on the bar's Next / Skip step button."""
    try:
        b = page.locator(f"#aiwb-ghost-root .aiwb-{which}")
        b.first.click(timeout=4000)
        return True
    except Exception as e:
        log(f"   cannot press {which}: {str(e)[:60]}")
        return False


def wait_step_change(idx, secs):
    end = time.time() + secs
    while time.time() < end:
        s, on = global_step()
        if s is not None and s != idx:
            return s
        if s is None and on is False and idx == NSTEPS - 1:
            return NSTEPS            # the guide finished and switched itself off
        time.sleep(0.25)
    return None


def pick_page(idx, st):
    """Which console tab holds this step."""
    if GID == "e05" and C.cw and alive(C.cw) and st["n"] == 48:
        return C.cw
    return C.con


def run_step(idx):
    st = STEPS[idx]
    n = st["n"]
    page = pick_page(idx, st)
    page.bring_to_front()
    t0 = time.time()
    action = ""
    notes = []
    ns = {"pg": C.pg, "con": C.con, "page": page, "ctx": CTX, "st": st, "n": n, "C": C, "log": log, "re": re, "time": time, "type_text": type_text, "real_click": real_click}
    deadline = t0 + 40
    if GID == "e05" and n in (49, 50) and C.cw and alive(C.cw):
        u2 = ui(C.cw)
        notes.append("CloudWatch tab shows: " + (f"state={u2['state']} '{u2['status'][:70]}'" if u2 else "no guide overlay"))
    settled = False
    tries = 0
    toured = 0
    while time.time() < deadline + (25 if HELP else 0):
        s, on = global_step()
        if s is not None and s != idx:
            # the guide moved on by itself (optional step / skipIfNextVisible helper step, or a step the learner "already did")
            if not action:
                return ("auto-skipped (engine)" if (st["optional"] or st["skipIfNextVisible"]) else "engine moved past it by itself (no action of mine)"), "-", "the guide moved on by itself", s, t0
            break
        u = ui(page)
        if u is None:
            page.wait_for_timeout(500)
            continue
        if u["step"] != idx:
            page.wait_for_timeout(300)
            continue
        state = u["state"]
        # ---- tip card over the target: close it like a learner would
        if state == "waiting" and ("tip box" in u["status"] or u["status"].startswith("Scroll to find")):
            if dismiss_tour(page, "(tip hint on the bar)") == 0:
                # no tour card to close: the target may sit under a sticky bar of the page (E01 step 3: the filter bar). A learner scrolls.
                scrolls = locals().get("scrolls", 0) + 1
                if scrolls == 1:
                    notes.append("bar said %r and no tour card was open: scrolled the page like a learner (target under a sticky bar?)" % u["status"][:45])
                page.mouse.move(950, 500)
                page.mouse.wheel(0, -300 if scrolls % 2 else 600)
                page.wait_for_timeout(900)
            page.wait_for_timeout(800)
            continue
        # ---- manual steps
        if st["manual"]:
            if state != "manual":
                page.wait_for_timeout(500)
                continue
            act = do_manual(page, n, st, ns)
            action = "by hand: " + act
            if act.startswith("NOT DONE"):
                notes.append("no handler")
            page.wait_for_timeout(600)
            if not press_bar(page, "next"):
                notes.append("Next button not pressable")
            r = wait_step_change(idx, 6)
            if r is not None:
                return ("FAILURE manual step not done by the driver" if act.startswith("NOT DONE") else "manual"), action, "; ".join(notes), r, t0
            notes.append("Next did not advance")
            break
        # ---- the engine says it is elsewhere (CloudWatch tab quirk)
        if state == "elsewhere":
            page.wait_for_timeout(500)
            continue
        # ---- pointing: click where the cursor is
        if state == "pointing" and u["on"] and u["x"] is not None:
            if not settled and not st["skipIfNextVisible"]:
                settled = True          # let the cursor glide and the page finish its layout, then read the point again
                page.wait_for_timeout(900)
                continue
            tries += 1
            try:
                at = page.evaluate(JS_AT, [u["x"], u["y"]])
            except Exception:
                at = None
            if tries == 1 or tries == 3:
                notes.append(f"cursor on {at}")
            if tries <= 2:
                if (GID, n) == ("e05", 47):
                    try:
                        with CTX.expect_page(timeout=12000) as pi:
                            real_click(page, u["x"], u["y"])
                        C.cw = pi.value
                        notes.append("CloudWatch opened in a new tab: " + re.sub(r"[?#].*", "", C.cw.url)[:60])
                    except Exception as e:
                        notes.append("no new CloudWatch tab seen after the click")
                else:
                    real_click(page, u["x"], u["y"])
                action = f"click at cursor ({int(u['x'])},{int(u['y'])}) on {str(at)[:50]}"
                try:
                    msg = after_click(page, n, st, ns)
                except Exception as e:
                    msg = "after-click error " + str(e)[:80]
                if msg:
                    action += " + " + msg
                r = wait_step_change(idx, 7 if tries == 1 else 9)
                if r is not None:
                    if r < NSTEPS:
                        action += " + " + post_advance(page, n, st)
                    return ("advanced" if tries == 1 else "advanced (2nd click)"), action, "; ".join(notes), r, t0
                ui_now = ui(page)
                if ui_now and ui_now["banner"]:
                    notes.append("banner: " + ui_now["banner"][:50])
                continue
            # third attempt: learner-style click by the words
            name = loc_click(page, st)
            action += f" | fallback click by words ({name})"
            try:
                msg = after_click(page, n, st, ns)
                if msg:
                    action += " + " + msg
            except Exception:
                pass
            r = wait_step_change(idx, 8)
            if r is not None:
                return "advanced only by fallback click", action, "; ".join(notes), r, t0
            tries += 1
            continue
        # ---- waiting / timeout / ambiguous: give the page time, then try to help it
        if state in ("timeout", "ambiguous", "waiting"):
            age = time.time() - t0
            if age > 6 and toured < 3:
                if dismiss_tour(page, f"(state {state})"):
                    toured += 1
                close_cookie_or_popup(page)
            if state == "timeout" and age > 10 and u.get("back") and "back_used" not in ns:
                # the bar offers "Go back to 'Logs'": the way a learner recovers when the guide moved past a folded menu
                ns["back_used"] = True
                if press_bar(page, "back"):
                    notes.append("bar said %r; used its 'Go back' button" % u["status"][:80])
                    page.wait_for_timeout(1500)
                    s2, _ = global_step()
                    if s2 is not None and s2 < idx:
                        return "guide had to go BACK to an earlier step (engine skipped it wrongly)", "pressed 'Go back'", "; ".join(notes), s2, t0
            if age > 4 and close_feedback_modal(page):
                notes.append("AWS survey modal 'Feedback for Bedrock' was covering the page; the guide only said \"Can't find ...\"; closed with Cancel")
            if st["optional"] and state == "timeout" and age > 10:
                pass  # the engine moves on by itself when the next control is on screen
        page.wait_for_timeout(700)
    # ---- no progress in time
    u = ui(page) or {}
    why = f"state={u.get('state')} status={str(u.get('status'))[:90]!r}"
    if HELP:
        if need_help("step did not advance: " + why, n, page, ns):
            r = wait_step_change(idx, 5)
            if r is not None:
                return "advanced after help snippet (driver limitation)", action + " | help", "; ".join(notes), r, t0
    fail(page, n, st, why, action)
    # try the loc click once more then the Skip step button
    name = loc_click(page, st) if not st["manual"] else None
    if name:
        r = wait_step_change(idx, 6)
        if r is not None:
            return "advanced only by fallback click", action + f" | late fallback ({name})", "; ".join(notes), r, t0
    pressed = press_bar(page, "skip") or press_bar(page, "next")
    if not pressed:
        try:
            page.evaluate("() => { const b = document.querySelector('#aiwb-ghost-root .aiwb-skip'); if (b) b.click(); }")
            pressed = True
            notes.append("Skip step could not be clicked with the mouse (4 s timeout); used a script click")
        except Exception:
            pass
    r = wait_step_change(idx, 5)
    notes.append("pressed Skip step" if pressed else "could not press Skip")
    return "FAILURE skipped: " + why, action, "; ".join(notes), (r if r is not None else None), t0


def is_pass(r):
    """Passed = the extension really moved on because of the learner-style action at the cursor / by hand (or the guide skipped an optional step itself)."""
    res = r["result"]
    return res in ("advanced", "advanced (2nd click)", "manual", "auto-skipped (engine)")


def write_partial(final=False, extra=""):
    ok = sum(1 for r in rows if is_pass(r))
    lines = [f"Guided lab test {GID} ({GUIDE['title']}) - {time.strftime('%Y-%m-%d %H:%M')}", "",
             f"Steps recorded: {len(rows)} / {NSTEPS}; passed (advanced because of the action, or optional step skipped by the guide): {ok}", ""]
    lines.append(f"{'#':>3} | {'result':<28} | {'secs':>5} | step / action / note")
    for r in rows:
        lines.append(f"{r['n']:>3} | {r['result'][:28]:<28} | {r['secs']:>5} | {r['label']}  ||  {r['action']}  ||  {r['note']}")
    if extra:
        lines += ["", extra]
    open(f"{HERE}/out/t_guided_{GID}{'' if final else '.partial'}.txt", "w", encoding="utf-8").write("\n".join(lines))


# ------------------------------------------------------------------------------------------------ site: login, start lab, end lab
def login(pg):
    for attempt in range(1, 4):
        try:
            pg.goto("https://www.fdeinaws.com/login", wait_until="networkidle", timeout=60000)
            btn = pg.get_by_role("button", name=re.compile("Continue with email"))
            if btn.count():
                btn.click()
            else:
                pg.get_by_role("link", name=re.compile("Continue with email")).click()
            pg.wait_for_selector("input[name=username]:visible", timeout=30000)
            pg.locator("input[name=username]:visible").fill(EMAIL)
            pg.locator("input[name=password]:visible").fill(PASSWORD)
            pg.locator("input[name=signInSubmitButton]:visible").click(no_wait_after=True)
            pg.wait_for_url(re.compile(r"https://www\.fdeinaws\.com/(?!login)"), timeout=60000)
            pg.wait_for_load_state("networkidle")
            pg.wait_for_timeout(3500)
            return True
        except Exception as e:
            log(f"sign-in attempt {attempt} failed: {str(e)[:90]}")
    return False


def scrape_lab_page(pg):
    """Prompts, code and test event written on the lab page (the learner copies them from there)."""
    try:
        blocks = pg.evaluate("""() => [...document.querySelectorAll('main pre, main code')].map(e => e.innerText)""")
    except Exception:
        blocks = []
    for b in blocks:
        if "each in one sentence" in b and "Give three benefits" in b:
            C.lab["clear_prompt"] = b.split("Clear prompt:")[-1].strip()
        if "def lambda_handler" in b:
            C.lab["code"] = b.rstrip("\n") + "\n"
        if "queryStringParameters" in b and "def " not in b:
            C.lab["event"] = b.strip()
    if "clear_prompt" not in C.lab:
        try:
            t = pg.evaluate("document.querySelector('main').innerText")
            m = re.search(r"Clear prompt:\n(.+?)\n(?:Copy|12\.)", t, re.S)
            if m:
                C.lab["clear_prompt"] = m.group(1).strip()
        except Exception:
            pass
    log("scraped from lab page:", {k: (len(v)) for k, v in C.lab.items()})


def lab_text(pg):
    try:
        return pg.evaluate("document.querySelector('main').innerText")
    except Exception:
        return "ERR"


def start_guided(pg):
    pg.goto(LAB_URL, wait_until="networkidle")
    pg.wait_for_timeout(2500)
    ext = pg.evaluate("document.documentElement.dataset.aiwbExt")
    log("extension marker on the site:", ext)
    scrape_lab_page(pg)
    if pg.get_by_role("button", name="End lab").count():
        log("a lab from an earlier attempt is still running: pressing End lab first")
        pg.get_by_role("button", name="End lab").first.click()
        pg.wait_for_timeout(5000)
        pg.goto(LAB_URL, wait_until="networkidle")
        pg.wait_for_timeout(2500)
    opts = pg.evaluate("()=>[...document.querySelectorAll('main select option')].map(o=>o.value+':'+o.innerText.trim())")
    log("guide selector options:", opts)
    sel = pg.locator("main select")
    if sel.count():
        want = [o for o in opts if o.lower().startswith(GID) or f"E0{EP}" in o]
        if want:
            sel.first.select_option(value=want[0].split(":")[0])
            log("selected guide:", want[0])
        else:
            log("WARNING: no option for", GID)
    with CTX.expect_page(timeout=90000) as pi:
        pg.get_by_role("button", name=re.compile("Start guided lab")).first.click()
    return pi.value


def end_lab(pg):
    try:
        pg.bring_to_front()
        pg.goto(LAB_URL, wait_until="networkidle")
        pg.wait_for_timeout(2500)
        b = pg.get_by_role("button", name="End lab")
        if not b.count():
            return "no End lab button (lab already ended?)"
        b.first.click()
        for attempt in range(2):
            for _ in range(10):
                pg.wait_for_timeout(1500)
                t = lab_text(pg)
                if "Your lab has ended" in t:
                    return "ended" if attempt == 0 else "ended (needed a second click on End lab)"
            b = pg.get_by_role("button", name="End lab")
            if b.count():
                b.first.click()
        return "End lab pressed; page text: " + re.sub(r"\s+", " ", t[:200])
    except Exception as e:
        return "End lab error: " + str(e)[:100]


# ------------------------------------------------------------------------------------------------ main
def main():
    global CTX, SW
    prof = tempfile.mkdtemp(prefix="e2e_prof_")
    final_extra = []
    reached_done = False
    endres = "not attempted"
    try:
        with sync_playwright() as p:
            CTX = p.chromium.launch_persistent_context(
                prof, headless=False, viewport={"width": 1366, "height": 900},
                args=["--headless=new", f"--disable-extensions-except={EXT}", f"--load-extension={EXT}", "--autoplay-policy=no-user-gesture-required"])
            SW = CTX.service_workers[0] if CTX.service_workers else CTX.wait_for_event("serviceworker", timeout=20000)
            C.pg = CTX.pages[0] if CTX.pages else CTX.new_page()
            if not login(C.pg):
                final_extra.append("BLOCKED: sign-in failed 3 times")
                log("BLOCKED: sign-in failed")
                CTX.close()
                return finish(rows, final_extra, False, "not started")
            try:
                C.con = start_guided(C.pg)
            except Exception as e:
                log("console tab did not open:", str(e)[:100])
                try:
                    C.con = start_guided(C.pg)       # one retry
                except Exception as e2:
                    final_extra.append("BLOCKED: guided console tab did not open twice: " + str(e2)[:100])
                    endres = end_lab(C.pg)
                    CTX.close()
                    return finish(rows, final_extra, False, endres)
            C.con.wait_for_load_state("domcontentloaded")
            # wait for the guide to start (the first step needs a Sydney page)
            for _ in range(45):
                C.con.wait_for_timeout(2000)
                u = ui(C.con)
                if u:
                    break
            log("console url:", re.sub(r"[?#].*", "", C.con.url), "| first ui:", {k: u[k] for k in ("step", "state", "pill")} if u else None)
            if not u:
                final_extra.append("BLOCKED: the extension's cursor never appeared in the console tab")
            else:
                C.con.wait_for_timeout(2500)
                close_cookie_or_popup(C.con)
                cur = 0
                attempts = {}
                while True:
                    s, on = global_step()
                    if s is None:
                        nones = locals().get("nones", 0) + 1
                        if nones > 8:
                            final_extra.append("the guide session switched itself off (no step in storage); stopped after step %d" % cur)
                            break
                        time.sleep(1)
                        continue
                    nones = 0
                    if s >= NSTEPS:
                        break
                    if not on:
                        final_extra.append(f"guide session switched off at step {s + 1}")
                        break
                    # steps the engine passed by itself
                    for j in range(cur, s):
                        if (j + 1) not in done_steps:
                            record(j + 1, STEPS[j], "-", "auto-skipped (engine)" if STEPS[j]["optional"] or STEPS[j]["skipIfNextVisible"] else "engine moved past it (not by me)", 0,
                                   "optional / helper step: the guide moved on by itself" if STEPS[j]["optional"] or STEPS[j]["skipIfNextVisible"] else "the guide advanced without an action of mine")
                    cur = s
                    if time.time() - T_RUN0 > 56 * 60 + 0:
                        final_extra.append(f"STOPPED: the 57 minute lab limit is close, reached step {s + 1}")
                        break
                    attempts[s] = attempts.get(s, 0) + 1
                    if attempts[s] > 2:
                        final_extra.append(f"STOPPED: the guide stayed on step {s + 1} after two attempts (Skip step did not move it)")
                        break
                    result, action, note, newstep, t0 = run_step(s)
                    if attempts[s] > 1:
                        result = result + " (2nd attempt)" if not result.startswith("advanced") else "advanced (2nd attempt after a failure)"
                    record(s + 1, STEPS[s], action, result, time.time() - t0, note)
                    cur = s + 1
                    if newstep is not None and newstep > s + 1:
                        for j in range(s + 1, newstep):
                            if (j + 1) not in done_steps:
                                record(j + 1, STEPS[j], "-", "auto-skipped (engine)", 0, "the guide moved on by itself" + (" (optional)" if STEPS[j]["optional"] else ""))
                        cur = newstep
                s, on = global_step()
                if s is not None and s >= NSTEPS:
                    for pg_ in list(CTX.pages):
                        u = ui(pg_) if alive(pg_) else None
                        if u and u["state"] == "done":
                            reached_done = True
                            final_extra.append("final pill: " + u["status"])
                            break
                    if not reached_done:
                        time.sleep(1.5)
                        for pg_ in list(CTX.pages):
                            u = ui(pg_) if alive(pg_) else None
                            if u and u["state"] == "done":
                                reached_done = True
                                break
                    if not reached_done:
                        # the session may already be closed 16 s after the last step: the step counter at the end is the evidence
                        final_extra.append("step counter reached the end; the 'All steps complete' pill was not seen (it disappears 16 s later)")
                        reached_done = True if s >= NSTEPS else False
                try:
                    post_checks(final_extra)
                except Exception as e:
                    final_extra.append("post checks error: " + str(e)[:100])
            for pg_ in list(CTX.pages):
                if pg_ is not C.pg and alive(pg_):
                    try:
                        pg_.close()
                    except Exception:
                        pass
            endres = end_lab(C.pg)
            log("End lab:", endres)
            CTX.close()
    except Exception:
        final_extra.append("DRIVER CRASH: " + traceback.format_exc()[-500:])
        log("CRASH", traceback.format_exc()[-800:])
        try:
            endres = end_lab(C.pg)
            log("End lab after crash:", endres)
        except Exception:
            pass
    finally:
        shutil.rmtree(prof, ignore_errors=True)
    return finish(rows, final_extra, reached_done, endres)


def post_checks(extra):
    """Did the guide's own clean-up really happen? (E04: guardrail gone; E05: function and log group gone.)"""
    if GID == "e04" and C.name:
        C.con.goto("https://ap-southeast-2.console.aws.amazon.com/bedrock/home?region=ap-southeast-2#/guardrails", wait_until="domcontentloaded")
        C.con.wait_for_timeout(9000)
        for _ in range(6):            # the delete is asynchronous (status "Deleting"): give it up to ~30 s
            t = C.con.evaluate("document.body.innerText")
            if C.name not in t:
                break
            C.con.wait_for_timeout(5000)
            C.con.reload(wait_until="domcontentloaded")
            C.con.wait_for_timeout(8000)
        extra.append(f"CLEANUP CHECK guardrail {C.name}: " + ("STILL LISTED after 30+ s" if C.name in t else "not in the Guardrails list (deleted)"))
    if GID == "e05" and C.name:
        C.con.goto("https://ap-southeast-2.console.aws.amazon.com/lambda/home?region=ap-southeast-2#/functions", wait_until="domcontentloaded")
        C.con.wait_for_timeout(9000)
        n_links = C.con.get_by_role("link", name=C.name, exact=True).count()
        extra.append(f"CLEANUP CHECK function {C.name}: " + ("STILL LISTED (link in the function table)" if n_links else "no link for it in the function list (deleted)"))
        C.con.goto("https://ap-southeast-2.console.aws.amazon.com/cloudwatch/home?region=ap-southeast-2#logsV2:log-groups", wait_until="domcontentloaded")
        C.con.wait_for_timeout(9000)
        found = None
        for fr in C.con.frames:
            try:
                tt = fr.evaluate("document.body ? document.body.innerText : ''")
                if "Log groups" in tt:
                    found = C.name in tt or ("/aws/lambda/" + C.name) in tt
                    break
            except Exception:
                continue
        if found is None:
            extra.append(f"CLEANUP CHECK log group /aws/lambda/{C.name}: could not read the log group list")
        else:
            extra.append(f"CLEANUP CHECK log group /aws/lambda/{C.name}: " + ("STILL LISTED (first page of list)" if found else "not on the first page of the log group list (deleted)"))


def finish(rows, extra, reached_done, endres):
    ok = sum(1 for r in rows if is_pass(r))
    fails = [r for r in rows if not is_pass(r)]
    other = []
    summary = [f"RESULT {GID}: {ok}/{NSTEPS} passed, {len(fails)} failure(s), {len(other)} other; reached 'all steps complete': {'yes' if reached_done else 'no'}; "
               f"End lab: {endres}; total {int(time.time() - T_RUN0)} s",
               f"user: guide{USER}; created name (if any): {C.name}"] + extra
    write_partial(final=True, extra="\n".join(summary))
    print("\n".join(summary))
    return 0


if __name__ == "__main__":
    sys.exit(main())
