from playwright.sync_api import sync_playwright
from helpers import *
import json
AXE=open("../../node_modules/axe-core/axe.min.js",encoding="utf8").read()
SEO="""()=>({title:document.title,desc:(document.querySelector('meta[name=description]')||{}).content,canon:(document.querySelector('link[rel=canonical]')||{}).href,h1:document.querySelectorAll('h1').length,lang:document.documentElement.lang,
 og:[...document.querySelectorAll('meta[property^="og:"],meta[name^="twitter:"]')].map(m=>(m.getAttribute('property')||m.name)+'='+m.content.slice(0,40)),robots:(document.querySelector('meta[name=robots]')||{}).content,
 landmarks:[...document.querySelectorAll('main,nav,header,footer')].map(e=>e.tagName).join(','),jsonld:document.querySelectorAll('script[type="application/ld+json"]').length,
 imgNoAlt:[...document.images].filter(i=>!i.hasAttribute('alt')).length})"""
def run(pg,name):
    pg.add_script_tag(content=AXE)
    r=pg.evaluate("axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}}).then(r=>({v:r.violations.map(v=>({id:v.id,impact:v.impact,n:v.nodes.length,help:v.help,ex:v.nodes[0].html.slice(0,120)})),passes:r.passes.length,inc:r.incomplete.map(i=>i.id)}))")
    print("\nAXE",name,"violations:",len(r["v"]),"passes",r["passes"],"incomplete",r["inc"])
    for v in r["v"]: print("  ",v["impact"],v["id"],"x"+str(v["n"]),v["help"],"|",v["ex"])
    print("SEO",name,json.dumps(pg.evaluate(SEO)))
with sync_playwright() as p:
    b=p.chromium.launch(); ctx=b.new_context(viewport={"width":1280,"height":900}, bypass_csp=True); pg=ctx.new_page()
    for path in ["/","/login","/course","/labs","/register"]:
        pg.goto("https://www.fdeinaws.com"+path,wait_until="networkidle"); pg.wait_for_timeout(1500)
        try: run(pg,path)
        except Exception as e: print("ERR",path,str(e)[:200])
    login(pg)
    for path in ["/dashboard","/learn/1","/quiz/episode-1","/labs/bedrock-lab","/certificate"]:
        pg.goto("https://www.fdeinaws.com"+path,wait_until="networkidle"); pg.wait_for_timeout(1500)
        try: run(pg,path+" (signed in)")
        except Exception as e: print("ERR",path,str(e)[:200])
    b.close()
