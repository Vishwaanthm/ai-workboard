# Edits of the 2026-11-25 video hardening, applied to the live bundle (see ../../README.md for the format).
# Source of the same behaviour: src/lib/videoAccess.ts, src/components/video/VideoAccessGate.tsx, src/context/AppState.tsx.
# Run against the live copy as it was BEFORE this release (the one that had gate_old.js in its lesson chunk).
import os

HERE = os.path.dirname(__file__)
read = lambda name: open(os.path.join(HERE, name), encoding="utf-8").read().strip()

OLD_GATE = read("gate_old.js")   # the first version of the lesson page's video gate
NEW_GATE = read("gate_new.js")   # renews the pass at 60%, treats anything but the pass service's JSON as an error
CLEAR_JS = "function _vaClear(){try{fetch(`/video-access/clear`,{method:`POST`,credentials:`same-origin`,keepalive:!0}).catch(()=>void 0)}catch{}}"
LOGOUT_OLD = "E=(0,m.useCallback)(()=>{let e=a?.provider===`cognito`?ee():null;Qe(),o(null)"
LOGOUT_NEW = "E=(0,m.useCallback)(()=>{_vaClear();let e=a?.provider===`cognito`?ee():null;Qe(),o(null)"

EDITS = {
    ("LessonPage-", "js"): [(OLD_GATE, NEW_GATE, 1)],
    ("PageHeading-", "js"): [("var _seoOrigin=", CLEAR_JS + "var _seoOrigin=", 1), (LOGOUT_OLD, LOGOUT_NEW, 1)],
}

# Optional: add the extension download when GHOST_CURSOR_ZIP points at a built zip.
if os.environ.get("GHOST_CURSOR_ZIP"):
    ADD_FILES = {"downloads/ghost-cursor-aws.zip": os.environ["GHOST_CURSOR_ZIP"]}
