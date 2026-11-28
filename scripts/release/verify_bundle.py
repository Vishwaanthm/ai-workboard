#!/usr/bin/env python3
"""Check a site folder (a patched copy, or a pull of the live site) before it is uploaded.

    python scripts/release/verify_bundle.py SITE_DIR [--contains TEXT]... [--absent TEXT]...

Checks: every hashed file name mentioned in index.html or in any script or stylesheet exists in assets/, every
script passes `node --check`, and (optionally) that some text is present or absent in the scripts. Exit code 1 on any problem.
"""
import argparse, os, re, subprocess, sys

REF = re.compile(r"[A-Za-z0-9_.$-]+-[A-Za-z0-9_-]{8}\.(?:js|css)")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("site")
    ap.add_argument("--contains", action="append", default=[], help="text that must appear in the scripts")
    ap.add_argument("--absent", action="append", default=[], help="text that must NOT appear in the scripts")
    args = ap.parse_args()

    assets = os.path.join(args.site, "assets")
    names = set(os.listdir(assets))
    problems = []
    sources = {n: open(os.path.join(assets, n), encoding="utf-8").read() for n in names if n.endswith((".js", ".css"))}
    sources["../index.html"] = open(os.path.join(args.site, "index.html"), encoding="utf-8").read()
    for where, text in sources.items():
        for ref in sorted(set(REF.findall(text))):
            if ref not in names:
                problems.append(f"{where} mentions {ref}, which is not in assets/")

    scripts = [n for n in sources if n.endswith(".js")]
    for n in sorted(scripts):
        result = subprocess.run(["node", "--check", os.path.join(assets, n)], capture_output=True, text=True)
        if result.returncode != 0:
            problems.append(f"{n} fails node --check: {result.stderr.strip().splitlines()[0] if result.stderr else ''}")

    everything = "".join(sources[n] for n in scripts)
    for text in args.contains:
        if text not in everything:
            problems.append(f"expected text not found: {text[:70]!r}")
    for text in args.absent:
        if text in everything:
            problems.append(f"text that should be gone is still there: {text[:70]!r}")

    print(f"{len(scripts)} scripts, {len(sources) - len(scripts) - 1} stylesheets checked")
    if problems:
        print("PROBLEMS:")
        for p in problems:
            print("  -", p)
        sys.exit(1)
    print("OK: all references resolve and every script parses")


if __name__ == "__main__":
    main()
