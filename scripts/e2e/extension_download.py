"""Downloads the extension zip the live site offers and checks it (the check the old f0_zip script did on a stale local copy).

    python extension_download.py            # prints the version and where the bridge runs; exits 1 on a problem
    python extension_download.py 0.6.2      # also requires that version
"""
import io, json, sys, urllib.request, zipfile

SITE = "https://www.fdeinaws.com"
expected = sys.argv[1] if len(sys.argv) > 1 else None
data = urllib.request.urlopen(SITE + "/downloads/ghost-cursor-aws.zip", timeout=60).read()
z = zipfile.ZipFile(io.BytesIO(data))
manifest = json.loads(z.read("ghost-cursor-aws/manifest.json"))
bridge = manifest["content_scripts"][1]["matches"]
problems = []
if z.testzip() is not None:
    problems.append("the zip is damaged")
if expected and manifest["version"] != expected:
    problems.append(f"version is {manifest['version']}, expected {expected}")
if bridge != [SITE + "/*"]:
    problems.append(f"the bridge runs on {bridge}, expected only {SITE}/*")
print(f"live extension: {len(data)} bytes, version {manifest['version']}, {len(z.namelist())} files, bridge on {bridge}")
if problems:
    print("PROBLEMS:", *problems, sep="\n  - ")
    sys.exit(1)
print("OK")
