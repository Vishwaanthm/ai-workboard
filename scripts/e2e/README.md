# End-to-end tests against the live site

Browser tests that drive https://www.fdeinaws.com like a learner would: sign in, watch, take quizzes, finish the
course, start a real lab. They are not part of `npm test` (those are fast and offline). Run them after every release
and after any AWS change. Most scripts print what they saw; read the output, and `gaps.py` and `harden_live.py`
print PASS/FAIL lines.

Needs: Python 3 with `playwright` (and `playwright install chromium`) and `Pillow`, Node, and the AWS CLI signed in
(`aws login`) for the test users.

## Run it

```
cd scripts/e2e
bash users.sh snapshot            # once, while the pool holds ONLY your real learners (remembers who they are)
bash users.sh create enrolled     # throwaway learner in the lab-learners group (also becomes .creds/cred.txt)
bash users.sh create plain no     # throwaway learner who is NOT enrolled
bash users.sh create cert         # a second enrolled learner for the finish-the-course journey
bash run_all.sh                   # about 15 minutes; or: bash run_all.sh gaps harden_live
bash users.sh delete-all          # ALWAYS: deletes the throwaway users, checks the pool equals the snapshot, removes .creds
```

Output goes to `out/` (one file per script, plus `out/_summary.txt`) and screenshots to `shots/`; both are git-ignored,
and so is `.creds/`. `users.sh` never touches a real learner (it only deletes `e2e-<hex>@example.com` users it created)
and removes credential files only after every deletion is confirmed.

Real lab sessions (they start a short real AWS lab; run them on purpose, with the `enrolled` user in place):

```
python lab_guide_progress.py      # starts a guided lab with the extension, follows the guide, ends the lab
python ef_lab.py ; python ef_lab2.py   # start, restore in a fresh browser, guided mode, end
```

The extension is loaded from `../../../ghost-cursor-aws` (the sibling project); set `GHOST_CURSOR_DIR` to use another
copy, for example an unzipped download.

## What each script checks

| Script | Checks |
|---|---|
| `a_transport.py` | DNS, TLS, security headers, cache headers, redirects, soft 404s |
| `b_public.py`, `b2_home.py`, `b4_game.py`, `b5_mobile.py` | public pages at desktop and phone width, the home page, the balance game, mobile menu and tap targets |
| `c1_signin.py`, `c3_401.py` | wrong password, sign in, reload, log out, protected pages redirect, Google hand-off |
| `d1_episodes.py`, `d4_transcript_quiz.py`, `d5_transcript2.py`, `chapters_retest.py` | all 5 videos (play, seek, speed, captions), transcripts, every chapter click lands on its second |
| `d3_progress.py`, `quiz_live.py` | progress, dashboard, certificate gating, the real quizzes (fail path, pass path, final) |
| `lock_live.py` | the video lock: enrolled plays, not-enrolled is turned away, direct file requests |
| `gaps.py` | 55 PASS/FAIL checks: anonymous access to lesson files, sign-up and reset entry points, invalid addresses, expired sign-in, dropped network, keyboard on a lesson, signed-in phone journeys, a video completing itself, finishing the course and the certificate incl. print view, a not-enrolled learner |
| `harden_live.py` | Log out clears the video pass, the pass is renewed at 60%, the pass API without a token, security headers, content-security-policy violations |
| `axe_detail.py`, `h2_axe_seo.py`, `contrast_audit.py`, `h3_kbd.py` | accessibility (axe-core), head tags per page, the real contrast of every text axe could not judge, keyboard focus |
| `h1_perf.py` | load timings and layout shift |
| `e0_labidle.py` | the lab page before a lab starts |
| `extension_download.py` | the extension the site offers: version and where it runs |
| `compare_with_live.py` | a local build vs the live site, text and pixels (used by the release steps) |

## Gotchas

- **Content security policy.** The live site enforces one, so a test browser cannot run text as code or inject an inline
  script: use polling instead of `wait_for_function("string")`, and `bypass_csp=True` only for the axe audits (they inject
  axe-core). A script failing with "violates the following Content Security Policy" is the test tool, not the site.
  `run_all.sh` ends by listing any output that mentions a policy block: it should say none.
- **Intermittent network.** Cognito's hosted sign-in or this computer's DNS now and then stalls for 30 seconds. If one
  script fails at sign-in or with `ERR_NAME_NOT_RESOLVED`, run it again before suspecting the site. The site's own
  availability alarm (`ai-workboard-site-monitor-site-down`) and the pass function's metrics show real trouble.
- **Progress lives in the browser** (`localStorage`), so a new browser has none: journeys run in one browser context.
- The sign-in token lasts 24 hours; the video pass 1 hour (renewed while a lesson is open).
- `gaps.py` and `lock_live.py` need all of `enrolled`, `plain` and `cert` users; `run_all.sh` checks they exist.

## Not covered (known gaps)

Whether ending a lab really cuts off console access, the guided lab beyond its first steps (48 in all), a pass expiring
mid-video, key rotation, real phones and screen readers, registration with email verification (email is not set up
yet), a completed Google login (needs a real Google account) and Microsoft sign-in (not connected yet).
