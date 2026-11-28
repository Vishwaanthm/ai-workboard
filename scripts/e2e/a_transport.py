import socket, ssl, json, urllib.request, urllib.error, re, sys
H="www.fdeinaws.com"
print("DNS www:", socket.getaddrinfo(H,443,proto=socket.IPPROTO_TCP)[:6] and sorted({a[4][0] for a in socket.getaddrinfo(H,443)}))
for h in ["fdeinaws.com","d3o0u9cro3q3ya.cloudfront.net"]:
    try: print("DNS",h, sorted({a[4][0] for a in socket.getaddrinfo(h,443)}))
    except Exception as e: print("DNS",h,"ERR",e)
import subprocess
for t in ["CNAME","NS"]:
    r=subprocess.run(["nslookup","-type="+t,H],capture_output=True,text=True,timeout=20); print(r.stdout[-400:])
r=subprocess.run(["nslookup","fdeinaws.com"],capture_output=True,text=True,timeout=20); print(r.stdout[-300:])
ctx=ssl.create_default_context()
for h in [H,"fdeinaws.com"]:
    try:
        with socket.create_connection((h,443),timeout=15) as s:
            with ctx.wrap_socket(s,server_hostname=h) as ss:
                c=ss.getpeercert(); print("TLS",h,ss.version(),
                  "subject",c['subject'],"issuer",c['issuer'],"notBefore",c['notBefore'],"notAfter",c['notAfter'],
                  "SAN",c.get('subjectAltName'))
    except Exception as e: print("TLS",h,"ERR",repr(e))
def req(url,method="GET",headers=None,follow=False):
    class NR(urllib.request.HTTPRedirectHandler):
        def redirect_request(self,*a,**k): return None
    op=urllib.request.build_opener() if follow else urllib.request.build_opener(NR)
    import gzip as _gz
    rq=urllib.request.Request(url,method=method,headers=headers or {"User-Agent":"qa-e2e","Accept-Encoding":"gzip"})
    try:
        r=op.open(rq,timeout=20); body=r.read(); body=_gz.decompress(body) if r.headers.get('content-encoding')=='gzip' else body; return r.status,dict(r.headers),body
    except urllib.error.HTTPError as e:
        bb=e.read(); bb=_gz.decompress(bb) if e.headers.get("content-encoding")=="gzip" else bb; return e.code,dict(e.headers),bb
    except Exception as e:
        return "ERR",{"err":repr(e)},b""
KEYS=["strict-transport-security","x-content-type-options","referrer-policy","cache-control","content-type","content-encoding","content-security-policy","x-frame-options","permissions-policy","server","x-cache","via","location","etag","content-length","x-amz-cf-pop"]
def show(url,**k):
    st,h,b=req(url,**k); hl={a.lower():v for a,v in h.items()}
    print("\n==",url,st,len(b),"bytes"); 
    for key in KEYS:
        if key in hl: print("  ",key+":",hl[key][:200])
    return st,hl,b
st,hl,b=show("https://www.fdeinaws.com/")
html=b.decode("utf8","replace"); print(html[:1500])
assets=re.findall(r'(?:src|href)="(/assets/[^"]+)"',html); print("ASSETS",assets)
for a in assets[:3]: show("https://www.fdeinaws.com"+a)
for p in ["/course","/labs","/learn/1","/zzz-unknown-path","/robots.txt","/sitemap.xml","/favicon.ico","/favicon.svg","/downloads/ghost-cursor-aws.zip"]:
    show("https://www.fdeinaws.com"+p)
show("https://fdeinaws.com/")
show("https://d3o0u9cro3q3ya.cloudfront.net/")
show("https://ai-workboard-423479235237-apse2.s3.ap-southeast-2.amazonaws.com/index.html")
