#!/usr/bin/env bash
# Commits (and pushes, if a remote exists) any change in the memory repo.
# Installed as a launchd job by scripts/setup.sh; safe to run by hand.
set -euo pipefail
MEM="$(cd "$(dirname "$0")/.." && pwd)/memory"
cd "$MEM"
[ -d .git ] || exit 0
git add -A
if ! git diff --cached --quiet; then
  files="$(git diff --cached --name-only | sed 's#\.md$##' | paste -sd, - | sed 's/,/, /g')"
  git commit -q -m "memory: update ${files}"
fi
if git remote get-url origin >/dev/null 2>&1 && [ -n "$(git log '@{u}..' --oneline 2>/dev/null)" ]; then
  git push -q origin HEAD 2>/dev/null || echo "push failed; will retry on the next run" >&2
fi
