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


# Upstream modules ours replace or overlay, as marked in mindfruit/js/main.js:
#   "replaces upstream js/..."   our full copy; upstream's file is not loaded, so its changes don't reach us: port them.
#   "overlay on upstream js/..." upstream's file loads and ours changes it through App's public functions: its changes
#                                do reach us, so recheck the overlay against them.
modules() {
  echo
  echo "$2 (upstream changes since the merge base):"
  echo "  commits  +add  -del  file"
  grep -o "$1 js/[^ ]*" dashboard/mindfruit/js/main.js | sed "s#$1 #dashboard/#" | while read -r f; do
    n="$(git rev-list --count "$base..$ref" -- "$f")"
    git diff --numstat "$base" "$ref" -- "$f" | awk -v n="$n" -v f="$f" '{ a=$1; d=$2 } END { printf "%9s %5s %5s  %s\n", n, (a==""?0:a), (d==""?0:d), f }'
  done
}
modules "replaces upstream" "replaced upstream modules: port these changes by hand"
modules "overlay on upstream" "overlaid upstream modules: these changes reach us; recheck our overlays"
