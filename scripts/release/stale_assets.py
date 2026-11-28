#!/usr/bin/env python3
"""Report (read-only) which hashed files in a site folder are no longer used by the current release.

    python scripts/release/stale_assets.py SITE_DIR

Starting from index.html, follows every hashed script and stylesheet it mentions, and every file those mention in
turn. Anything else under assets/ that has a content hash in its name is left over from an older release. Each
release leaves its old files in the bucket on purpose (a browser tab opened before the release may still need
them, and they are cached for a year), so this only reports; it never deletes. Deleting is a separate decision,
best taken a few weeks after a release, on the bucket itself.
"""
import os, re, sys

REF = re.compile(r"[A-Za-z0-9_.$-]+-[A-Za-z0-9_-]{8}\.(?:js|css)")


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    site = sys.argv[1]
    assets = os.path.join(site, "assets")
    present = {n for n in os.listdir(assets) if REF.fullmatch(n)}
    text = lambda path: open(path, encoding="utf-8").read()
    reachable, stack = set(), [n for n in REF.findall(text(os.path.join(site, "index.html"))) if n in present]
    while stack:
        name = stack.pop()
        if name in reachable:
            continue
        reachable.add(name)
        stack += [n for n in REF.findall(text(os.path.join(assets, name))) if n in present and n not in reachable]
    stale = sorted(present - reachable)
    size = sum(os.path.getsize(os.path.join(assets, n)) for n in stale)
    print(f"hashed files: {len(present)} | used by the current release: {len(reachable)} | left over from older releases: {len(stale)} ({size / 1e6:.1f} MB)")
    for name in stale[:40]:
        print("  stale:", name)
    if len(stale) > 40:
        print(f"  ... and {len(stale) - 40} more")


if __name__ == "__main__":
    main()
