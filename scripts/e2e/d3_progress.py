from playwright.sync_api import sync_playwright
from helpers import *
def T(pg): return pg.evaluate("document.querySelector('main').innerText")
with sync_playwright() as p:
    b=p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"]); ctx=b.new_context(viewport={"width":1280,"height":900}); pg=ctx.new_page()
    cons=[]; pg.on("console",lambda m:cons.append((pg.url[-14:],m.type,m.text[:160])) if m.type in("error","warning") else None)
    login(pg)
    # fresh state dashboard & certificate
    pg.goto("https://www.fdeinaws.com/dashboard",wait_until="networkidle"); pg.wait_for_timeout(1500)
    print("DASH fresh:\n",T(pg)[:1200]); pg.screenshot(path="shots/d3_dash0.png",full_page=True)
    pg.goto("https://www.fdeinaws.com/certificate",wait_until="networkidle"); pg.wait_for_timeout(1500)
    print("\nCERT fresh:",T(pg)[:700].replace("\n"," | ")); pg.screenshot(path="shots/d3_cert0.png",full_page=True)
    # learn1 chapter + transcript
    pg.goto("https://www.fdeinaws.com/learn/1",wait_until="networkidle"); pg.wait_for_timeout(2000)
    pg.get_by_role("button",name=re.compile("Transcript")).click(); pg.wait_for_timeout(3000)
    t=T(pg); i=t.find("Transcript"); print("\nTRANSCRIPT after 3s:",t[i:i+500].replace("\n"," | "))
    pg.screenshot(path="shots/d3_transcript.png")
    ch=pg.get_by_role("button",name=re.compile("Paying and getting in"))
    print("chapter btn count",ch.count())
    if ch.count()==0: ch=pg.get_by_text("Paying and getting in").first
    pg.evaluate("document.querySelector('video').muted=true")
    ch.first.click(); pg.wait_for_timeout(2500); print("chapter2 click -> currentTime",round(pg.evaluate("document.querySelector('video').currentTime"),1),"(expect ~228)")
    # captions button
    cap=pg.get_by_role("button",name=re.compile("Captions"))
    st=lambda: pg.evaluate("[...document.querySelector('video').textTracks].map(t=>t.mode)")
    print("captions mode before",st(),"pressed",cap.first.get_attribute("aria-pressed")); cap.first.click(); pg.wait_for_timeout(300); print("after click",st(),cap.first.get_attribute("aria-pressed"))
    cap.first.click()
    pg.evaluate("document.querySelector('video').pause()")
    # check yourself
    pg.get_by_role("button",name="Reveal answer").click(); pg.wait_for_timeout(300); print("reveal ->",T(pg)[T(pg).find("Check yourself"):][:200].replace("\n"," | "))
    # Mark complete
    pg.get_by_role("button",name=re.compile("Mark complete")).click(); pg.wait_for_timeout(800)
    print("after mark complete:",T(pg)[T(pg).find("Mark")-80 if "Mark" in T(pg) else 0:][:150].replace("\n"," | "), "| status block:", re.findall(r"(Not started|In progress|Complete[d]?|\d+%)",T(pg))[:4])
    pg.screenshot(path="shots/d3_marked.png")
    # up next
    pg.get_by_role("link",name=re.compile("Next, E02|Talking to a model")).last.click(); pg.wait_for_load_state("networkidle"); pg.wait_for_timeout(1000); print("Up next ->",pg.url)
    # quiz
    pg.goto("https://www.fdeinaws.com/learn/1",wait_until="networkidle"); pg.wait_for_timeout(1500)
    q=pg.get_by_role("link",name=re.compile("Take the E01 quiz")); print("quiz href",q.get_attribute("href")); q.click(); pg.wait_for_load_state("networkidle"); pg.wait_for_timeout(1500)
    print("QUIZ url",pg.url); print(T(pg)[:900]); pg.screenshot(path="shots/d3_quiz.png",full_page=True)
    # reload persistence
    pg.goto("https://www.fdeinaws.com/dashboard",wait_until="networkidle"); pg.wait_for_timeout(1500)
    print("\nDASH after mark:\n",T(pg)[:900]); pg.screenshot(path="shots/d3_dash1.png",full_page=True)
    pg.reload(wait_until="networkidle"); pg.wait_for_timeout(1500); print("\nDASH after reload same? ",T(pg)[:300].replace("\n"," | "))
    pg.goto("https://www.fdeinaws.com/learn/1",wait_until="networkidle"); pg.wait_for_timeout(1500); print("learn1 after reload:",re.findall(r"(Not started|In progress|Completed?)",T(pg))[:3])
    print("CONSOLE",cons)
    b.close()
