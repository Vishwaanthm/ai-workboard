import json
from playwright.sync_api import sync_playwright
from helpers import *
AXE = open("../../node_modules/axe-core/axe.min.js", encoding="utf8").read()
JS = r"""axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}}).then(r=>{
 const pick=(arr,id)=>arr.filter(x=>x.id===id).flatMap(x=>x.nodes.map(n=>({html:n.html.slice(0,230),target:n.target.join(' '),data:(n.any[0]&&n.any[0].data)||(n.all[0]&&n.all[0].data)||null,msg:(n.any[0]||n.all[0]||{}).message})));
 return {lm:pick(r.violations,'landmark-unique'),cc:pick(r.incomplete,'color-contrast')}})"""
def run(pg, name):
    pg.add_script_tag(content=AXE); r = pg.evaluate(JS)
    print(f"\n=== {name}: landmark-unique x{len(r['lm'])}, color-contrast needs-review x{len(r['cc'])}")
    for x in r["lm"]: print("  LANDMARK", x["target"], "|", x["html"], "|", json.dumps(x["data"])[:200])
    for x in r["cc"][:12]: print("  CONTRAST", x["target"][:70], "|", (x["msg"] or "")[:110], "|", json.dumps(x["data"])[:160] if x["data"] else "")
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_context(viewport={"width":1280,"height":900}, bypass_csp=True).new_page()
    for path in ("/", "/login", "/register"):
        pg.goto("https://www.fdeinaws.com"+path, wait_until="networkidle"); pg.wait_for_timeout(1500); run(pg, path)
    login(pg)
    for path in ("/dashboard", "/labs/bedrock-lab"):
        pg.goto("https://www.fdeinaws.com"+path, wait_until="networkidle"); pg.wait_for_timeout(2000); run(pg, path+" (signed in)")
    b.close()
