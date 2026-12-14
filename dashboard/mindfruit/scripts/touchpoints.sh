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

# Upstream modules we replace with full copies (marked "replaces upstream js/..." in mindfruit/js/main.js): upstream's
# file is untouched, so a merge never conflicts there, but its upstream changes don't reach us. Port what matters.
echo
echo "replaced upstream modules (upstream changes since the merge base, not in our copies):"
echo "  commits  +add  -del  file"
grep -o "replaces upstream js/[^ ]*" dashboard/mindfruit/js/main.js | sed 's#replaces upstream #dashboard/#' | while read -r f; do
  n="$(git rev-list --count "$base..$ref" -- "$f")"
  git diff --numstat "$base" "$ref" -- "$f" | awk -v n="$n" -v f="$f" '{ a=$1; d=$2 } END { printf "%9s %5s %5s  %s\n", n, (a==""?0:a), (d==""?0:d), f }'
done
