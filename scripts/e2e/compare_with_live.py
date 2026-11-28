"""Compares a local build of the site with the live site, so a release built from the source can be checked against
what learners see today before anything is uploaded. Two checks, both on the same pages at the same width:

  python compare_with_live.py http://127.0.0.1:4500            # text of every page, line by line
  python compare_with_live.py http://127.0.0.1:4500 --pixels   # a picture of every page, at desktop and phone width

Serve the build first (for example: npx vite preview --outDir OUT_DIR --port 4500 --strictPort). The signed-in pages
(dashboard, lessons, quizzes, lab, certificate) are compared by giving BOTH sites the same pretend signed-in browser
state, so no real account is needed. A brief network hiccup is retried. Exit code 1 if anything differs.
Animated or time-based parts of the home page are left out of the picture check; the text check covers the home page.
"""
import difflib, io, re, sys
from playwright.sync_api import sync_playwright

LIVE = "https://www.fdeinaws.com"
PUBLIC = ["/", "/course", "/labs", "/login", "/register", "/no-such-page"]
SIGNED_IN = ["/dashboard", "/learn/1", "/learn/3", "/learn/5", "/quiz/episode-1", "/quiz/final", "/labs/bedrock-lab", "/certificate"]
PICTURE_PAGES = ["/login", "/register", "/course", "/labs", "/no-such-page", "/dashboard", "/quiz/episode-1", "/certificate"]
SEED = """(() => { const e='asha@example.com'; localStorage.setItem('awb:v1:accounts', JSON.stringify({[e]:{name:'Asha Raman',email:e,salt:'a'.repeat(32),passwordHash:'b'.repeat(64),createdAt:'2026-10-28T09:00:00.000Z'}})); localStorage.setItem('awb:v1:session', JSON.stringify({email:e})); })()"""


def open_page(browser, base, path, width):
    ctx = browser.new_context(viewport={"width": width, "height": 900})
    pg = ctx.new_page()
    pg.add_init_script(SEED)
    for attempt in range(6):
        try:
            pg.goto(base + path, wait_until="networkidle")
            break
        except Exception as e:  # a brief network hiccup: wait and try again
            if not any(k in str(e) for k in ("ERR_NAME_NOT_RESOLVED", "Timeout", "ERR_CONNECTION", "ERR_NETWORK")) or attempt == 5:
                raise
            pg.wait_for_timeout(3000)
    pg.wait_for_timeout(2500)
    return ctx, pg


def page_lines(browser, base, path):
    ctx, pg = open_page(browser, base, path, 1280)
    text = pg.evaluate("document.body.innerText")
    ctx.close()
    return [re.sub(r"\s+", " ", line).strip() for line in text.split("\n") if line.strip()]


def text_check(browser, local):
    total = 0
    for path in PUBLIC + SIGNED_IN:
        live_lines, local_lines = page_lines(browser, LIVE, path), page_lines(browser, local, path)
        diff = [l for l in difflib.unified_diff(live_lines, local_lines, "live", "local", lineterm="", n=0) if not l.startswith(("---", "+++", "@@"))]
        total += len(diff)
        print(f"{path:20} {len(diff)} differing line(s)  (live {len(live_lines)}, local {len(local_lines)})")
        for line in diff[:12]:
            print("    ", line[:150])
    return total


def picture_check(browser, local):
    from PIL import Image, ImageChops
    differing = 0
    for width in (1280, 390):
        for path in PICTURE_PAGES:
            images = []
            for base in (LIVE, local):
                ctx, pg = open_page(browser, base, path, width)
                pg.add_style_tag(content="*{animation:none!important;transition:none!important}")
                pg.evaluate("window.scrollTo(0,0)")
                images.append(Image.open(io.BytesIO(pg.screenshot(full_page=True))).convert("RGB"))
                ctx.close()
            a, b = images
            if a.size != b.size:
                differing += 1
                print(f"{width}px {path:18} sizes differ {a.size} vs {b.size}")
                continue
            box = ImageChops.difference(a, b).getbbox()
            if box:
                differing += 1
            print(f"{width}px {path:18} {'identical' if not box else 'DIFFERENT, inside ' + str(box)}")
    return differing


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    local = sys.argv[1].rstrip("/")
    with sync_playwright() as p:
        browser = p.chromium.launch()
        problems = picture_check(browser, local) if "--pixels" in sys.argv else text_check(browser, local)
        browser.close()
    print("\nNO DIFFERENCES: the local build matches the live site" if not problems else f"\n{problems} difference(s) found")
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    main()
