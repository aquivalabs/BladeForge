#!/usr/bin/env bash
# The push-time half of the background review (RMA-16), called by a pre-push hook with the pushed
# refs on stdin. For each eligible branch it starts review-bg.sh detached and returns at once.
# Pulling in the job's own commits before a push is plugins/review/hooks/before-push.sh: git refuses a
# non-fast-forward push before any pre-push hook runs.
# Usage: printf '%s\n' "$REFS" | review-push.sh <remote>
set -uo pipefail
REMOTE=$1
BIN=$(cd "$(dirname "$0")" && pwd)
ROOT=$(git rev-parse --show-toplevel)

# The job's own pushes start nothing.
[ -n "${REVIEW_BG:-}" ] && exit 0
trigger=$(node -e 'try{console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).trigger||"pr")}catch{console.log("pr")}' "$ROOT/.claude/review.config.json")
[ "$trigger" = "manual" ] && exit 0

while read -r local_ref local_sha remote_ref _; do
  case "$remote_ref" in refs/heads/*) ;; *) continue ;; esac
  branch=${remote_ref#refs/heads/}
  case "$branch" in main|release*) continue ;; esac
  [ "$local_sha" = "0000000000000000000000000000000000000000" ] && continue

  # Whether the branch has an open PR (trigger "pr") is the job's first check: the push never waits on it.
  log="$(git rev-parse --git-common-dir)/review/${branch//\//-}.log"
  mkdir -p "$(dirname "$log")"
  nohup "$BIN/review-bg.sh" "$REMOTE" "$branch" "$local_sha" >>"$log" 2>&1 </dev/null &
  echo "review: background job for ${local_sha:0:7} started (with trigger \"pr\" it reviews only a branch with an open PR) — log: $log" >&2
done
