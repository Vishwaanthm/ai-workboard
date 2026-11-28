"""Starts a guided lab with extension 0.6.2, follows the E01 guide by clicking what the pill points at, then ends the lab."""
import os, re, shutil, tempfile, time
from playwright.sync_api import sync_playwright
from helpers import login

EXT = os.path.abspath(os.environ.get("GHOST_CURSOR_DIR", "../../../ghost-cursor-aws"))
prof = tempfile.mkdtemp(prefix="e2e_prof_")
try:
    with sync_playwright() as p:
        ctx = p.chromium.launch_persistent_context(prof, headless=False, viewport={"width": 1366, "height": 900},
                                                   args=["--headless=new", f"--disable-extensions-except={EXT}", f"--load-extension={EXT}"])
        pg = ctx.pages[0] if ctx.pages else ctx.new_page()
        login(pg)
        pg.goto("https://www.fdeinaws.com/labs/bedrock-lab", wait_until="networkidle"); pg.wait_for_timeout(2500)
        print("extension marker:", pg.evaluate("document.documentElement.dataset.aiwbExt"))
        with ctx.expect_page(timeout=90000) as pi:
            pg.get_by_role("button", name=re.compile("Start guided lab")).first.click()
        con = pi.value
        for _ in range(40):
            con.wait_for_timeout(2000)
            if con.locator(".aiwb-pill").count(): break
        pill = lambda: (con.locator(".aiwb-pill").first.inner_text() if con.locator(".aiwb-pill").count() else "")
        def settled(timeout_s=30):
            for _ in range(timeout_s):
                t = pill()
                if "'" in t: return t
                con.wait_for_timeout(1000)
            return pill()
        seen = [settled()]; print("step 1 instruction:", seen[-1])
        advanced = 0
        for step in range(1, 6):
            m = re.search(r"'([^']+)'", seen[-1])
            if not m: print("  (no quoted target in this instruction, stopping):", seen[-1][:70]); break
            target = m.group(1)
            clicked = False
            for loc in (con.get_by_role("link", name=target, exact=True), con.get_by_role("button", name=target, exact=True), con.get_by_text(target, exact=True)):
                try:
                    if loc.count():
                        loc.first.scroll_into_view_if_needed(timeout=4000); loc.first.click(timeout=6000); clicked = True; break
                except Exception:
                    continue
            if not clicked: print(f"  could not click '{target}' in the console DOM"); break
            changed = False
            for _ in range(12):
                con.wait_for_timeout(1000)
                now = pill()
                if now and now != seen[-1]: changed = True; break
            if not changed: print(f"  clicked '{target}', guide did not move on:", seen[-1][:70]); break
            seen.append(settled()); advanced += 1; print(f"step {step + 1} instruction:", seen[-1])
        print(f"RESULT: guide advanced {advanced} time(s) by following its own instructions")
        con.close(); pg.bring_to_front(); pg.wait_for_timeout(500)
        pg.get_by_role("button", name="End lab").click(); pg.wait_for_timeout(4000)
        print("lab ended:", "Your lab has ended" in pg.evaluate("document.querySelector('main').innerText"))
        ctx.close()
finally:
    shutil.rmtree(prof, ignore_errors=True)
