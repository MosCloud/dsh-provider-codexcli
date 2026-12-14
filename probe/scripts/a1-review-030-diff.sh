#!/bin/sh
# Reviewer helper (rev-glm, 0.3.0 review): per-package diffstat between two fetched DSH package
# versions under /tmp/dsh-diff/{old,new} (see a0-review-030-fetch.sh). Read-only.
ROOT="${ROOT:-/tmp/dsh-diff}"
for p in $(ls "$ROOT/new" | sort); do
  [ -d "$ROOT/old/$p/src-root" ] || { echo "$p: no old copy"; continue; }
  n=$(diff -rq "$ROOT/old/$p/src-root" "$ROOT/new/$p/src-root" 2>/dev/null | grep -c "differ\|Only in")
  echo "$p: $n changed entries"
  diff -rq "$ROOT/old/$p/src-root" "$ROOT/new/$p/src-root" 2>/dev/null | grep "differ\|Only in" | sed 's/^/    /' | cut -c1-150
done
