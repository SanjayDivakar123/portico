#!/bin/zsh
# Every end-to-end check, one after the other. Prints totals and failures.
cd ${0:h}/../..; bad=0
for f in run release update peek import history logins save disk parallel cards extensions sync port ${=EXTRA}; do out=$(perl -e 'alarm 420; exec @ARGV' node test/e2e/$f.mjs 2>&1) || bad=1; echo "$f: $(print -r -- "$out" | tail -1)"; print -r -- "$out" | grep -A6 '^FAIL'; done; exit $bad
