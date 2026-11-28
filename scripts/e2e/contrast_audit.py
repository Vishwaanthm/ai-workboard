"""Measures the real colour contrast of every piece of text axe-core could not judge on its own.

    python contrast_audit.py

axe-core reports "color-contrast: needs review" when text sits over an image, gradient or overlapping layer and it
cannot tell what the background is. For each such text this script hides just that text, takes a picture of the
space behind it, and compares the text colour with the weak spots of the background (the 2nd-percentile pixel, so textured or
animated backgrounds are judged near their weakest but one stray decoration cannot decide the result). WCAG AA needs 4.5:1, or 3:1 for large text (24px, or 18.66px and bold).
Prints a line per text that falls short, then a summary. Exit code 1 if any does.
Signs in as the enrolled test user from .creds/cred.txt for the signed-in pages. The audit browser skips the page's
content-security policy, because axe-core is injected as an inline script.
"""
import io, re, sys
from PIL import Image
from playwright.sync_api import sync_playwright
from helpers import login

AXE = open("../../node_modules/axe-core/axe.min.js", encoding="utf8").read()
B = "https://www.fdeinaws.com"
PUBLIC = ["/", "/course", "/labs", "/login", "/register"]
SIGNED_IN = ["/dashboard", "/learn/1", "/quiz/episode-1", "/labs/bedrock-lab", "/certificate"]

FIND = r"""axe.run(document,{runOnly:{type:'rule',values:['color-contrast']}}).then(r=>r.incomplete.flatMap(i=>i.nodes.map(n=>({target:n.target[n.target.length-1],key:(n.any[0]&&n.any[0].data&&n.any[0].data.messageKey)||''}))))"""
INFO = r"""sel=>{const e=document.querySelector(sel);if(!e)return null;const c=getComputedStyle(e);const r=e.getBoundingClientRect();
return {text:(e.innerText||'').trim().slice(0,40),color:c.color,size:parseFloat(c.fontSize),weight:parseInt(c.fontWeight)||400,x:r.left+scrollX,y:r.top+scrollY,w:r.width,h:r.height}}"""
HIDE = r"""sel=>{const e=document.querySelector(sel);window.__hid=[e,...e.querySelectorAll('*')].map(n=>[n,n.getAttribute('style')]);
for(const [n] of window.__hid){n.style.setProperty('color','transparent','important');n.style.setProperty('text-shadow','none','important');n.style.setProperty('-webkit-text-fill-color','transparent','important')}}"""
SHOW = r"""()=>{for(const [n,s] of window.__hid){if(s===null)n.removeAttribute('style');else n.setAttribute('style',s)}window.__hid=[]}"""


def lin(c):
    c /= 255
    return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4


def lum(r, g, b):
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)


def ratio(a, b):
    hi, lo = max(a, b), min(a, b)
    return (hi + 0.05) / (lo + 0.05)


def parse_color(css):
    nums = [float(x) for x in re.findall(r"[\d.]+", css)]
    return (nums[0], nums[1], nums[2], nums[3] if len(nums) > 3 else 1.0)


def worst_ratio(png, fg):
    """The 2nd-percentile contrast over all background pixels: the weak spots count, but one stray decoration
    (an accent mark inside the box) cannot decide the result on its own."""
    im = Image.open(io.BytesIO(png)).convert("RGB")
    pixels = list(im.get_flattened_data() if hasattr(im, "get_flattened_data") else im.getdata())
    r, g, b, a = fg
    ratios = []
    for px in pixels:
        blended = (a * r + (1 - a) * px[0], a * g + (1 - a) * px[1], a * b + (1 - a) * px[2]) if a < 1 else (r, g, b)
        ratios.append(ratio(lum(*blended), lum(*px)))
    ratios.sort()
    return ratios[min(len(ratios) - 1, int(len(ratios) * 0.02))]


def audit(pg, path, report):
    pg.goto(B + path, wait_until="networkidle")
    pg.wait_for_timeout(1500)
    pg.add_script_tag(content=AXE)
    for item in pg.evaluate(FIND):
        if item["key"] in ("nonBmp",):  # decorative symbols, not text
            report["skipped"] += 1
            continue
        info = pg.evaluate(INFO, item["target"])
        if not info or not info["text"] or info["w"] < 2 or info["h"] < 2:
            report["skipped"] += 1
            continue
        pg.evaluate(f"window.scrollTo(0, {max(0, info['y'] - 300)})")
        pg.wait_for_timeout(900)  # let reveal-on-scroll fades finish before reading the colour
        info = pg.evaluate(INFO, item["target"]) or info
        box = pg.evaluate(f"(()=>{{const r=document.querySelector({item['target']!r}).getBoundingClientRect();return {{x:r.left,y:r.top,w:r.width,h:r.height}}}})()")
        pad = min(3, box["w"] / 4, box["h"] / 4)
        clip = {"x": max(0, box["x"] + pad), "y": max(0, box["y"] + pad), "width": max(2, box["w"] - 2 * pad), "height": max(2, box["h"] - 2 * pad)}
        pg.evaluate(HIDE, item["target"])
        try:
            png = pg.screenshot(clip=clip)
        finally:
            pg.evaluate(SHOW)
        large = info["size"] >= 24 or (info["size"] >= 18.66 and info["weight"] >= 700)
        need = 3.0 if large else 4.5
        got = worst_ratio(png, parse_color(info["color"]))
        report["checked"] += 1
        if got < need:
            report["fails"].append((path, info["text"], round(got, 2), need))
            print(f"SHORT  {path:20} {got:5.2f}:1 (needs {need}) | {info['text']!r} {info['color']} {info['size']}px")


def main():
    report = {"checked": 0, "skipped": 0, "fails": []}
    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(viewport={"width": 1280, "height": 900}, bypass_csp=True)
        pg = ctx.new_page()
        for path in PUBLIC:
            audit(pg, path, report)
        login(pg)
        for path in SIGNED_IN:
            audit(pg, path, report)
        b.close()
    print(f"\nchecked {report['checked']} pieces of text axe could not judge (skipped {report['skipped']} decorative or empty); {len(report['fails'])} fall short")
    sys.exit(1 if report["fails"] else 0)


if __name__ == "__main__":
    main()
