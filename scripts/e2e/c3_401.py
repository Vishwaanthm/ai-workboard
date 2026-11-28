from playwright.sync_api import sync_playwright
from helpers import *
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_context().new_page(); bad=[]
    pg.on("response",lambda r:bad.append((r.status,re.sub(r"\?.*","",r.url)[:110])) if r.status>=400 else None)
    login(pg,pw_override="WrongPass!123x"); print(bad); b.close()
