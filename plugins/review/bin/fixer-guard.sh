#!/usr/bin/env bash
# Checks the fixer's uncommitted edits before the wrapper commits them (RMA-16). Run in the review
# worktree, which the wrapper leaves clean before the fixer starts, so every dirty file is the fixer's.
# Refuses when a changed file is not one the findings name, sits under a protected path, or the edit
# is larger than the per-finding limit.
# Usage: fixer-guard.sh <findings.json> <max-lines-per-finding> <protected-path>...
set -euo pipefail
findings=$1
limit=$2
shift 2

named=$(node -e 'for (const f of JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))) console.log(String(f.where).replace(/:\d.*$/, ""))' "$findings" | sort -u)
count=$(printf '%s\n' "$named" | grep -c . || true)
changed=$(git status --porcelain --untracked-files=all | sed -E 's/^.. //; s/^.* -> //')

if [ -z "$changed" ]; then
  echo "fixer-guard: no edits"
  exit 0
fi
while IFS= read -r file; do
  if ! printf '%s\n' "$named" | grep -qxF "$file"; then
    echo "fixer-guard: refused — $file is not named by any finding"
    exit 1
  fi
  # .review/ holds the attestations and journals: never the fixer's, whatever the config says.
  for protected in .review/ "$@"; do
    case "$file" in
      "$protected"*)
        echo "fixer-guard: refused — $file is under protected $protected"
        exit 1
        ;;
    esac
  done
done <<< "$changed"
lines=$(git diff --numstat | awk '{ total += $1 + $2 } END { print total + 0 }')
# A file the fixer created is not in the diff above: count its lines too.
while IFS= read -r file; do
  [ -n "$file" ] && lines=$((lines + $(wc -l < "$file")))
done < <(git ls-files --others --exclude-standard)
if [ "$lines" -gt $((limit * count)) ]; then
  echo "fixer-guard: refused — $lines changed lines for $count finding(s), limit $limit each"
  exit 1
fi
echo "fixer-guard: ok — $(printf '%s\n' "$changed" | grep -c .) file(s), $lines line(s)"
