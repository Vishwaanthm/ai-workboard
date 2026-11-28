from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_context(viewport={"width":1280,"height":800}).new_page()
    pg.goto("https://www.fdeinaws.com/",wait_until="networkidle"); pg.wait_for_timeout(1000)
    seq=[]
    for i in range(8):
        pg.keyboard.press("Tab"); seq.append(pg.evaluate("()=>{const e=document.activeElement;const cs=getComputedStyle(e);const r=e.getBoundingClientRect();return (e.innerText||e.getAttribute('aria-label')||e.tagName).trim().slice(0,22)+' outline='+cs.outlineStyle+'/'+cs.outlineWidth+' vis='+(r.width>0&&r.top>=0)}"))
    print(seq)
    pg.keyboard.press("Enter") 
    print("after Enter on",seq[-1][:20],"->",pg.url)
    b.close()
