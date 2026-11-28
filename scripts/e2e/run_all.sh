#!/usr/bin/env bash
# Runs the live end-to-end suite against https://www.fdeinaws.com and writes one output file per script to out/,
# plus out/_summary.txt (script, exit code, seconds). Read the outputs: most scripts print what they saw, they do
# not assert, so a quick look through them is part of the test. gaps.py and harden_live.py print PASS/FAIL lines.
#
#   ./run_all.sh                  # everything (about 15 minutes)
#   ./run_all.sh a_transport gaps # only the named scripts
#
# Before: ./users.sh create enrolled ; ./users.sh create plain no ; ./users.sh create cert
# After:  ./users.sh delete-all
# The lab scripts (lab_guide_progress.py, ef_lab.py, ef_lab2.py) start a REAL AWS lab session: run them on purpose.
set -u
cd "$(dirname "$0")"
export PYTHONIOENCODING=utf-8
for f in .creds/cred.txt .creds/cred_plain.txt .creds/cred_cert.txt; do
  [ -e "$f" ] || { echo "missing $f: create the test users first (see users.sh)"; exit 1; }
done
mkdir -p out shots
node export_quizzes.mjs || exit 1
rm -f out/_summary.txt

ALL="a_transport b_public b2_home b4_game b5_mobile c1_signin c3_401 d1_episodes d3_progress d4_transcript_quiz d5_transcript2 chapters_retest quiz_live lock_live axe_detail e0_labidle h1_perf h2_axe_seo h3_kbd gaps harden_live"
LIST="${*:-$ALL}"
for name in $LIST; do
  [ -e "$name.py" ] || { echo "no such script: $name.py"; continue; }
  start=$(date +%s)
  timeout 600 python "$name.py" > "out/$name.txt" 2>&1
  rc=$?
  echo "$name rc=$rc $(( $(date +%s) - start ))s lines=$(wc -l < "out/$name.txt")" | tee -a out/_summary.txt
done
echo "ALLDONE" | tee -a out/_summary.txt
echo "Policy blocks (should be none):"; grep -l -i "Content Security Policy\|violates the following\|Refused to" out/*.txt 2>/dev/null || echo "  none"
