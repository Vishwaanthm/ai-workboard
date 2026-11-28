from playwright.sync_api import sync_playwright
from helpers import *
import json
with sync_playwright() as p:
    b=p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"]); ctx=b.new_context(viewport={"width":1280,"height":900}); pg=ctx.new_page()
    cons=[];bad=[]
    pg.on("console",lambda m:cons.append((pg.url[-8:],m.type,m.text[:160])) if m.type in("error","warning") else None)
    pg.on("response",lambda r:bad.append((r.url[:110],r.status)) if r.status>=400 else None)
    pg.on("requestfailed",lambda r:bad.append((r.url[:110],r.failure)))
    login(pg)
    for n in range(1,6):
        pg.goto(f"https://www.fdeinaws.com/learn/{n}",wait_until="networkidle"); pg.wait_for_timeout(2000)
        v=pg.evaluate("""()=>{const v=document.querySelector('video');return {src:v.currentSrc,poster:v.poster,dur:v.duration,w:v.videoWidth,h:v.videoHeight,rs:v.readyState,tracks:[...v.textTracks].map(t=>[t.kind,t.language,t.label,t.mode,t.cues&&t.cues.length])}}""")
        txt=pg.evaluate("document.querySelector('main').innerText")
        ph=re.findall(r"goes here|lorem|TODO|placeholder|TBD",txt,re.I)
        chap=[c.replace(chr(10)," ") for c in re.findall(r"(?m)^[0-9]+:[0-9][0-9]"+chr(10)+"[^"+chr(10)+"]+",txt)]
        h1=pg.evaluate("document.querySelector('h1').innerText")
        print(f"\nEP{n} h1={h1!r} placeholder={ph} chapters={chap}\n  video={v}")
        # transcript
        tr=pg.get_by_role("button",name=re.compile("Transcript"))
        if tr.count():
            tr.first.click(); pg.wait_for_timeout(500)
            t=pg.evaluate("document.querySelector('main').innerText")
            i=t.find("Transcript"); print("  transcript chars after open:",len(t)-i, "sample:",t[i+10:i+160].replace("\n"," | "))
        # play muted
        pg.evaluate("()=>{const v=document.querySelector('video'); v.muted=true; return v.play()}")
        pg.wait_for_timeout(500); t0=pg.evaluate("document.querySelector('video').currentTime"); pg.wait_for_timeout(5000)
        t1=pg.evaluate("document.querySelector('video').currentTime"); paused=pg.evaluate("document.querySelector('video').paused")
        print(f"  play: t0={t0:.2f} t1={t1:.2f} advanced={t1-t0:.2f}s paused={paused}")
        # seek
        pg.evaluate("document.querySelector('video').currentTime=120"); pg.wait_for_timeout(2500)
        t2=pg.evaluate("document.querySelector('video').currentTime"); print("  seek to 120 ->",round(t2,2))
        # chapter click
        ch=pg.locator("main").get_by_text(re.compile(r"^\d+:\d\d$")).nth(1)
        try:
            ch.click(timeout=3000); pg.wait_for_timeout(2000); print("  chapter2 click -> t=",round(pg.evaluate("document.querySelector('video').currentTime"),2))
        except Exception as e: print("  chapter click err",str(e)[:100])
        # speed
        sel=pg.locator("main select")
        if sel.count():
            sel.first.select_option("2"); pg.wait_for_timeout(300); print("  speed rate ->",pg.evaluate("document.querySelector('video').playbackRate"))
        pg.evaluate("document.querySelector('video').pause()")
        pg.screenshot(path=f"shots/d1_ep{n}.png")
    print("\nCONSOLE",cons); print("BAD/FAILED",bad)
    b.close()
