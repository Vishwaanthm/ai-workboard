from playwright.sync_api import sync_playwright
from helpers import scroll_all
with sync_playwright() as p:
    b=p.chromium.launch(); ctx=b.new_context(viewport={"width":390,"height":844},is_mobile=True,has_touch=True); pg=ctx.new_page()
    for name,path in []:
        pg.goto("https://www.fdeinaws.com"+path,wait_until="networkidle"); scroll_all(pg)
        pg.screenshot(path=f"shots/b5_{name}_m.png",full_page=True)
        print(name,"scrollW",pg.evaluate("document.documentElement.scrollWidth"))
    pg.goto("https://www.fdeinaws.com/",wait_until="networkidle")
    btns=pg.evaluate("()=>[...document.querySelectorAll('header button')].map(b=>[b.getAttribute('aria-label'),b.innerText,b.getAttribute('aria-expanded')])")
    print("header buttons",btns)
    h=pg.get_by_role("button",name="Open menu")
    h.click(); pg.wait_for_timeout(500); pg.screenshot(path="shots/b5_menu_m.png")
    print(pg.evaluate("()=>[...document.querySelectorAll('a')].filter(a=>a.getBoundingClientRect().height>0&&a.getBoundingClientRect().top<844&&a.getBoundingClientRect().top>0).map(a=>a.innerText.trim().slice(0,30)+' '+a.getAttribute('href'))"))
    # tap targets small
    small=pg.evaluate("()=>[...document.querySelectorAll('a,button')].filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&(r.width<24||r.height<24)}).map(e=>e.outerHTML.slice(0,80))")
    print("small targets",small[:8])
    b.close()
