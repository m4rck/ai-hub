#!/usr/bin/env bash
# Commits (and pushes, if a remote exists) any change in the memory repo.
# Installed as a launchd job by scripts/setup.sh; safe to run by hand.
set -euo pipefail
MEM="$(cd "$(dirname "$0")/.." && pwd)/memory"
cd "$MEM"
[ -d .git ] || exit 0
git add -A
git diff --cached --quiet && exit 0
files="$(git diff --cached --name-only | sed 's#\.md$##' | paste -sd ', ' -)"
git commit -q -m "memoria: ${files}"
if git remote get-url origin >/dev/null 2>&1; then
  git push -q origin HEAD 2>/dev/null || echo "push falló; se reintentará en la próxima ejecución" >&2
fi
