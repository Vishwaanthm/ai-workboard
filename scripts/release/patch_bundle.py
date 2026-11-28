#!/usr/bin/env python3
"""Patch a deployed (built) site copy and write the result to a new folder.

    python scripts/release/patch_bundle.py SRC_DIR OUT_DIR SPEC.py

SRC_DIR is a copy of the live site (see pull_live.py). OUT_DIR must not exist. SPEC.py is a small Python file
that describes the edits (see specs/ for a worked example and README.md for the format).

Why this exists: the live bundle is minified and its file names carry a content hash and are cached for a year
("immutable"). Changing one file therefore means giving it a new name, and every file that mentions it needs a new
name too (and so on up the import tree). This tool does that: it applies the edits, finds every file that has to be
renamed, derives the new names from the new contents (so the same edits always give the same names), rewrites every
reference, and rewrites index.html. Nothing is ever edited in place in SRC_DIR.
"""
import base64, hashlib, os, re, shutil, sys

NAME = re.compile(r"^(.*)-([A-Za-z0-9_-]{8})\.(js|css)$")


def load_spec(path):
    scope = {"os": os, "re": re, "__file__": os.path.abspath(path)}
    with open(path, encoding="utf-8") as f:
        exec(compile(f.read(), path, "exec"), scope)
    return scope


def apply_edits(names, texts, edits):
    """Apply {(file-name prefix, extension): [(old, new, expected_count), ...]}. Returns the edited file names."""
    patched = []
    for (prefix, ext), items in edits.items():
        hits = [n for n in names if n.startswith(prefix) and n.endswith("." + ext)]
        if len(hits) != 1:
            sys.exit(f"spec error: '{prefix}*.{ext}' must match exactly one file, found {hits}")
        name = hits[0]
        text = texts[name]
        for old, new, count in items:
            found = text.count(old)
            if found != count:
                sys.exit(f"spec error: {old[:60]!r} occurs {found} time(s) in {name}, expected {count}. The live code may have changed.")
            text = text.replace(old, new)
        texts[name] = text
        patched.append(name)
    return patched


def rename_closure(names, texts, patched):
    """Every file that must get a new name: the edited ones and everything that (transitively) mentions them."""
    refs = {n: [m for m in names if m != n and m in texts[n]] for n in names}
    renamed, stack = set(patched), list(patched)
    while stack:
        current = stack.pop()
        for n in names:
            if current in refs[n] and n not in renamed:
                renamed.add(n)
                stack.append(n)
    return renamed


def new_names(renamed, texts):
    """Content-derived names: hash each file with its renamed references replaced by stable tokens."""
    # prefix and extension only: the tokens must not contain the old hash, or the new names would depend on the old ones
    parts = lambda n: (NAME.match(n).group(1), NAME.match(n).group(3))
    token = {n: f"@@{parts(n)[0]}@@.{parts(n)[1]}" for n in renamed}
    order = sorted(renamed, key=len, reverse=True)

    def normalise(text):
        for n in order:
            text = text.replace(n, token[n])
        return text

    normalised = {n: normalise(texts[n]) for n in renamed}
    whole = hashlib.sha256("".join(normalised[n] for n in sorted(renamed)).encode()).digest()
    h8 = lambda n: base64.urlsafe_b64encode(hashlib.sha256(normalised[n].encode() + whole).digest()).decode()[:8]
    result = {n: f"{parts(n)[0]}-{h8(n)}.{parts(n)[1]}" for n in renamed}
    if len(set(result.values())) != len(result):
        sys.exit("internal error: two files got the same new name")
    return result, order


def main(argv):
    if len(argv) != 4:
        sys.exit(__doc__)
    src, out, spec_path = argv[1:]
    if os.path.exists(out):
        sys.exit(f"{out} already exists; choose a new output folder (the old one is never overwritten)")
    spec = load_spec(spec_path)
    assets = os.path.join(src, "assets")
    names = [n for n in os.listdir(assets) if n.endswith((".js", ".css"))]
    texts = {n: open(os.path.join(assets, n), encoding="utf-8").read() for n in names}

    edits = spec["EDITS"](texts) if callable(spec.get("EDITS")) else spec.get("EDITS", {})
    patched = apply_edits(names, texts, edits)
    renamed = rename_closure(names, texts, patched)
    rename_to, order = new_names(renamed, texts)

    shutil.copytree(src, out, ignore=shutil.ignore_patterns("assets"))
    os.makedirs(os.path.join(out, "assets"))
    for n in names:
        text = texts[n]
        for old in order:
            text = text.replace(old, rename_to[old])
        with open(os.path.join(out, "assets", rename_to.get(n, n)), "w", encoding="utf-8", newline="") as f:
            f.write(text)
    for f in os.listdir(assets):
        if not f.endswith((".js", ".css")):
            shutil.copy2(os.path.join(assets, f), os.path.join(out, "assets", f))

    index_path = os.path.join(out, "index.html")
    with open(index_path, encoding="utf-8") as f:
        html = f.read()
    for old in order:
        html = html.replace(old, rename_to[old])
    for old, new, count in spec.get("INDEX_EDITS", []):
        if html.count(old) != count:
            sys.exit(f"spec error: {old[:60]!r} occurs {html.count(old)} time(s) in index.html, expected {count}")
        html = html.replace(old, new)
    with open(index_path, "w", encoding="utf-8", newline="") as f:
        f.write(html)

    for relative, source in spec.get("ADD_FILES", {}).items():
        target = os.path.join(out, *relative.split("/"))
        os.makedirs(os.path.dirname(target), exist_ok=True)
        shutil.copy2(source, target)

    print(f"patched {len(patched)} file(s): {', '.join(patched)}")
    print(f"renamed {len(renamed)} file(s) in total (edited ones and everything that imports them)")
    for relative in spec.get("ADD_FILES", {}):
        print(f"added {relative}")
    print(f"wrote {out}")


if __name__ == "__main__":
    main(sys.argv)
