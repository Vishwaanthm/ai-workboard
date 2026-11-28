import json, sys
from playwright.sync_api import sync_playwright
BASE="https://www.fdeinaws.com"
out={}
with sync_playwright() as p:
    b=p.chromium.launch()
    # http redirect test
    ctx=b.new_context(); pg=ctx.new_page()
    try:
        r=pg.goto("http://www.fdeinaws.com/course",wait_until="load",timeout=30000)
        print("HTTP->",pg.url, r.status if r else None)
    except Exception as e: print("HTTP test err",repr(e)[:200])
    try:
        r=pg.goto("http://fdeinaws.com/",wait_until="load",timeout=30000); print("APEX http->",pg.url, r.status if r else None)
    except Exception as e: print("apex err",repr(e)[:200])
    try:
        r=pg.goto("https://fdeinaws.com/",wait_until="load",timeout=30000); print("APEX https->",pg.url, r.status if r else None, pg.title())
    except Exception as e: print("apex https err",repr(e)[:200])
    ctx.close()
    for vw,(w,h) in {"d":(1280,800),"m":(390,844)}.items():
        for name,path in [("home","/"),("course","/course"),("labs","/labs"),("login","/login"),("register","/register"),("unknown","/no-such-page-xyz")]:
            ctx=b.new_context(viewport={"width":w,"height":h}); pg=ctx.new_page()
            cons=[];fails=[];bad=[]
            pg.on("console",lambda m,c=cons:c.append((m.type,m.text[:200])) if m.type in("error","warning") else None)
            pg.on("pageerror",lambda e,c=cons:c.append(("pageerror",str(e)[:200])))
            pg.on("requestfailed",lambda r,f=fails:f.append((r.url[:120],r.failure)))
            pg.on("response",lambda r,f=bad:f.append((r.url[:120],r.status)) if r.status>=400 else None)
            pg.goto(BASE+path,wait_until="networkidle",timeout=45000)
            pg.wait_for_timeout(800)
            info=pg.evaluate("""()=>({url:location.href,title:document.title,h1:[...document.querySelectorAll('h1')].map(e=>e.innerText.trim()),
              sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth,
              goes:(document.body.innerText.match(/goes here/gi)||[]).length,
              ph:(document.body.innerText.match(/lorem|TODO|placeholder|coming soon|TBD|xxx/gi)||[]),
              brokenImg:[...document.images].filter(i=>i.complete&&i.naturalWidth===0).map(i=>i.src),
              nImg:document.images.length,
              links:[...document.querySelectorAll('a')].map(a=>[a.innerText.trim().slice(0,30),a.getAttribute('href')]).slice(0,60),
              text:document.body.innerText.slice(0,700)})""")
            pg.screenshot(path=f"shots/b_{name}_{vw}.png",full_page=True)
            out[f"{name}_{vw}"]=dict(info=info,console=cons,failed=fails)
            print(f"\n### {name} {vw}: {info['url']} title={info['title']!r} h1={info['h1']} scrollW={info['sw']}/{info['cw']} goes={info['goes']} ph={info['ph']} broken={info['brokenImg']} imgs={info['nImg']}")
            print("   console:",cons,"\n   failed/4xx:",fails)
            if vw=="d": print("   links:",info['links'])
            ctx.close()
    b.close()
json.dump(out,open("b_public.json","w"),indent=1)
