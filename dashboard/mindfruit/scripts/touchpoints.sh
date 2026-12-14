#!/usr/bin/env bash
# Upstream files this fork modifies (or deletes), measured against the merge base with upstream/main.
# Everything else of ours should live under dashboard/mindfruit/ (new files never conflict on merge).
#   dashboard/mindfruit/scripts/touchpoints.sh [upstream-ref]   (default upstream/main)
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
ref="${1:-upstream/main}"
base="$(git merge-base HEAD "$ref")"
echo "merge base: $(git log -1 --format='%h %ad %s' --date=short "$base")"
echo "  +add  -del  file"
git diff --numstat --diff-filter=MD "$base" HEAD | awk '{ printf "%6s %5s  %s\n", $1, $2, $3; n++; a+=$1; d+=$2 } END { printf "%d upstream files touched, +%d -%d lines\n", n, a, d }'
