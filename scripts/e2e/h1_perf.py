from playwright.sync_api import sync_playwright
import json
INIT="""
window.__cls=0;window.__shifts=[];window.__lcp=null;
new PerformanceObserver(l=>{for(const e of l.getEntries()){if(!e.hadRecentInput){window.__cls+=e.value;window.__shifts.push({v:+e.value.toFixed(3),t:Math.round(e.startTime),src:(e.sources||[]).map(s=>{const n=s.node;return n?(n.tagName+'.'+(n.className&&n.className.toString().slice(0,50))):'?'})})}}}).observe({type:'layout-shift',buffered:true});
new PerformanceObserver(l=>{const e=l.getEntries().pop();window.__lcp={t:Math.round(e.startTime),el:e.element?e.element.tagName+'.'+(e.element.className||'').toString().slice(0,40):'?'}}).observe({type:'largest-contentful-paint',buffered:true});
"""
with sync_playwright() as p:
    b=p.chromium.launch()
    for vp,(w,h,mob) in {"desktop":(1280,800,False),"mobile":(390,844,True)}.items():
        for path in ["/","/course"]:
            ctx=b.new_context(viewport={"width":w,"height":h},is_mobile=mob); pg=ctx.new_page(); pg.add_init_script(INIT)
            sizes=[]
            pg.on("response",lambda r:sizes.append(r))
            pg.goto("https://www.fdeinaws.com"+path,wait_until="networkidle"); pg.wait_for_timeout(2500)
            m=pg.evaluate("""()=>{const n=performance.getEntriesByType('navigation')[0];const fcp=performance.getEntriesByName('first-contentful-paint')[0];const res=performance.getEntriesByType('resource');
              return {ttfb:Math.round(n.responseStart),dcl:Math.round(n.domContentLoadedEventEnd),load:Math.round(n.loadEventEnd),fcp:fcp?Math.round(fcp.startTime):null,lcp:window.__lcp,cls:+window.__cls.toFixed(3),shifts:window.__shifts.slice(0,6),
              nres:res.length+1,transfer:res.reduce((a,r)=>a+r.transferSize,0)+n.transferSize,encoded:res.reduce((a,r)=>a+r.encodedBodySize,0),decoded:res.reduce((a,r)=>a+r.decodedBodySize,0),
              byType:Object.entries(res.reduce((o,r)=>{o[r.initiatorType]=(o[r.initiatorType]||0)+r.transferSize;return o},{}))}}""")
            print(vp,path,json.dumps(m)[:1100]); ctx.close()
    b.close()
