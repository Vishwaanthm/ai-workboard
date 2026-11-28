#!/usr/bin/env python3
"""Upload the changed files of a site folder to the live S3 bucket, then (optionally) clear the CloudFront cache.

    python scripts/release/upload_site.py SITE_DIR --base LIVE_COPY_DIR [--invalidate DISTRIBUTION_ID] [--dry-run]

Only files that differ from --base (a pull of what is live) are uploaded; index.html always goes last, so a
visitor never gets a page that points at files that are not there yet. Content types and cache rules:
assets/* and media/* are immutable for a year (their names change when their content does), index.html is
no-cache, downloads/* are no-cache, videos/* a day, other files an hour or a day. An unknown file type stops
the upload rather than guessing. The build manifest (.vite/) and everything under videos/ are skipped unless
--with-videos is given, because a source build contains the 340 MB of lesson videos and a normal release never changes them.
"""
import argparse, concurrent.futures as cf, os, shutil, subprocess, sys, time

IMMUTABLE = "public,max-age=31536000,immutable"
TYPES = {
    "js": "text/javascript", "css": "text/css", "woff2": "font/woff2", "webp": "image/webp", "svg": "image/svg+xml",
    "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "mp4": "video/mp4", "vtt": "text/vtt",
    "txt": "text/plain; charset=utf-8", "xml": "application/xml", "md": "text/markdown; charset=utf-8",
    "zip": "application/zip", "json": "application/json", "ico": "image/x-icon", "html": "text/html; charset=utf-8",
}


def aws_cli():
    return os.environ.get("AWS_CLI") or shutil.which("aws") or r"C:\Program Files\Amazon\AWSCLIV2\aws.exe"


def meta(key):
    ext = key.rsplit(".", 1)[-1].lower() if "." in key else ""
    if ext not in TYPES:
        sys.exit(f"no content type known for {key}: add it to TYPES in upload_site.py")
    if key == "index.html":
        return TYPES["html"], "no-cache"
    if key.startswith(("assets/", "media/")):
        return TYPES[ext], IMMUTABLE
    if key.startswith("downloads/"):
        return TYPES[ext], "no-cache"
    if key.startswith("videos/"):
        return TYPES[ext], "public,max-age=86400"
    return TYPES[ext], "public,max-age=3600" if ext in ("txt", "xml", "png") else "public,max-age=86400"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("site")
    ap.add_argument("--base", help="a copy of what is live; only differing files are uploaded")
    ap.add_argument("--bucket", default=os.environ.get("SITE_BUCKET", "ai-workboard-423479235237-apse2"))
    ap.add_argument("--region", default=os.environ.get("AWS_REGION", "ap-southeast-2"))
    ap.add_argument("--invalidate", metavar="DISTRIBUTION_ID", help="clear the CloudFront cache afterwards and wait for it")
    ap.add_argument("--dry-run", action="store_true", help="list what would be uploaded and stop")
    ap.add_argument("--with-videos", action="store_true", help="also upload files under videos/ (skipped by default)")
    args = ap.parse_args()

    files = []
    for folder, _, names in os.walk(args.site):
        for name in names:
            path = os.path.join(folder, name)
            files.append((os.path.relpath(path, args.site).replace(os.sep, "/"), path))
    # A build copies public/ (about 340 MB of lesson videos) and writes .vite/manifest.json: neither belongs in a normal release.
    skipped = [key for key, _ in files if key.startswith(".vite/") or (key.startswith("videos/") and not args.with_videos)]
    if skipped:
        files = [f for f in files if f[0] not in set(skipped)]
        print(f"skipped {len(skipped)} file(s): the build manifest and anything under videos/ (use --with-videos to include the videos)")
    if args.base:
        def changed(item):
            other = os.path.join(args.base, *item[0].split("/"))
            return not os.path.exists(other) or open(item[1], "rb").read() != open(other, "rb").read()
        files = [f for f in files if changed(f)]
    files.sort(key=lambda x: (x[0] == "index.html", -os.path.getsize(x[1])))
    for key, _ in files:
        meta(key)  # fail early on an unknown type
    print(f"files to upload: {len(files)}")
    if args.dry_run or not files:
        for key, path in files:
            print("  ", key, f"({os.path.getsize(path)} bytes)", "|", meta(key)[1])
        return

    def up(item):
        key, path = item
        content_type, cache = meta(key)
        r = subprocess.run([aws_cli(), "s3", "cp", path, f"s3://{args.bucket}/{key}", "--content-type", content_type,
                            "--cache-control", cache, "--only-show-errors", "--region", args.region], capture_output=True, text=True)
        return key, r.returncode, r.stderr.strip()[:200]

    rest = [f for f in files if f[0] != "index.html"]
    bad = 0
    with cf.ThreadPoolExecutor(4) as pool:
        for key, rc, err in pool.map(up, rest):
            if rc:
                bad += 1
                print("FAIL", key, err)
    print(f"uploaded {len(rest) - bad}/{len(rest)} (index.html not yet)")
    if bad:
        sys.exit("some uploads failed; index.html was NOT uploaded, so the live site still points at the old files")
    if any(k == "index.html" for k, _ in files):
        key, rc, err = up(next(f for f in files if f[0] == "index.html"))
        print("index.html", "ok" if rc == 0 else "FAIL " + err)
        if rc:
            sys.exit(1)

    if args.invalidate:
        env = {**os.environ, "MSYS_NO_PATHCONV": "1"}
        out = subprocess.run([aws_cli(), "cloudfront", "create-invalidation", "--distribution-id", args.invalidate, "--paths", "/*",
                              "--query", "Invalidation.Id", "--output", "text"], capture_output=True, text=True, env=env)
        if out.returncode:
            sys.exit("invalidation failed: " + out.stderr.strip()[:200])
        inv = out.stdout.strip()
        status = ""
        for _ in range(30):
            status = subprocess.run([aws_cli(), "cloudfront", "get-invalidation", "--distribution-id", args.invalidate, "--id", inv,
                                     "--query", "Invalidation.Status", "--output", "text"], capture_output=True, text=True).stdout.strip()
            if status == "Completed":
                break
            time.sleep(10)
        print("cache invalidation:", status)


if __name__ == "__main__":
    main()
