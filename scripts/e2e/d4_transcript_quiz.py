from playwright.sync_api import sync_playwright
from helpers import *
def T(pg): return pg.evaluate("document.querySelector('main').innerText")
with sync_playwright() as p:
    b=p.chromium.launch(); ctx=b.new_context(viewport={"width":1280,"height":900}); pg=ctx.new_page()
    login(pg)
    reqs=[]; pg.on("response",lambda r:reqs.append((r.status,r.url[:100])) if "/videos/" in r.url or "transcript" in r.url.lower() or ".vtt" in r.url else None)
    pg.goto("https://www.fdeinaws.com/learn/2",wait_until="networkidle"); pg.wait_for_timeout(1500)
    reqs.clear()
    pg.get_by_role("button",name=re.compile("Transcript")).click(); pg.wait_for_timeout(8000)
    t=T(pg); i=t.find("Transcript"); print("T8s:",t[i:i+150].replace("\n"," | ")); print("reqs after open",reqs)
    print("details/aria:",pg.evaluate("()=>{const b=[...document.querySelectorAll('button')].find(x=>x.innerText.includes('Transcript'));return [b.getAttribute('aria-expanded'),b.getAttribute('aria-controls'), document.getElementById(b.getAttribute('aria-controls'))?.innerText.slice(0,300)]}"))
    pg.screenshot(path="shots/d4_transcript.png")
    # try the vtt directly
    import urllib.request
    for n in range(1,6):
        r=urllib.request.urlopen(f"https://www.fdeinaws.com/videos/e0{n}/en.vtt"); d=r.read().decode(); print("vtt",n,r.status,r.headers.get("content-type"),len(d),d[:60].replace("\n"," "))
    # quizzes
    for q in [f"episode-{n}" for n in range(1,6)]+["final","final-assessment","assessment"]:
        pg.goto("https://www.fdeinaws.com/quiz/"+q,wait_until="networkidle"); pg.wait_for_timeout(1000)
        t=T(pg); print("\nQUIZ",q,"->",pg.url[-30:],"| placeholder-ish:",len(re.findall(r"Question \d\?|Wrong answer|Correct answer",t)),"|",t[:200].replace("\n"," | "))
    # links from dashboard to final
    pg.goto("https://www.fdeinaws.com/dashboard",wait_until="networkidle"); pg.wait_for_timeout(1000)
    print("dash quiz links",pg.evaluate("()=>[...document.querySelectorAll('a')].map(a=>a.getAttribute('href')).filter(h=>/quiz|assess|lab|cert/.test(h))"))
    b.close()
