#!/usr/bin/env bash
# The push-time half of the background review (RMA-16), called by a pre-push hook with the pushed
# refs on stdin. For each eligible branch it starts review-bg.sh detached and returns at once.
# Pulling in the job's own commits before a push is plugins/review/hooks/before-push.sh: git refuses a
# non-fast-forward push before any pre-push hook runs.
# Usage: printf '%s\n' "$REFS" | review-push.sh <remote>
# REVIEW_PUSH_DRY=1 prints the branches it would start a job for, and starts none (tests).
set -uo pipefail
REMOTE=$1
BIN=$(cd "$(dirname "$0")" && pwd)
ROOT=$(git rev-parse --show-toplevel)

# The job's own pushes start nothing.
[ -n "${REVIEW_BG:-}" ] && exit 0
# Line 1: the trigger. Then one branch pattern per line from `skipBranches` (RMA-516).
config=$(node -e '
  let c = {};
  try { c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); } catch {}
  console.log(c.trigger || "pr");
  for (const pattern of c.skipBranches || []) console.log(pattern);
' "$ROOT/.claude/review.config.json")
trigger=$(printf '%s\n' "$config" | head -1)
[ "$trigger" = "manual" ] && exit 0
skip=()
while IFS= read -r pattern; do [ -n "$pattern" ] && skip+=("$pattern"); done < <(printf '%s\n' "$config" | tail -n +2)
# The repository's default branch is never reviewed; anything else only when the project names it.
default=$(git symbolic-ref -q --short "refs/remotes/$REMOTE/HEAD" 2>/dev/null)
skip+=("${default#"$REMOTE"/}" main master)

skipped() {
  local pattern
  for pattern in "${skip[@]}"; do
    # shellcheck disable=SC2053 — the pattern is a glob on purpose.
    [[ $1 == $pattern ]] && return 0
  done
  return 1
}

while read -r local_ref local_sha remote_ref _; do
  case "$remote_ref" in refs/heads/*) ;; *) continue ;; esac
  branch=${remote_ref#refs/heads/}
  skipped "$branch" && continue
  [ "$local_sha" = "0000000000000000000000000000000000000000" ] && continue
  if [ -n "${REVIEW_PUSH_DRY:-}" ]; then
    echo "would start $branch"
    continue
  fi

  # Whether the branch has an open PR (trigger "pr") is the job's first check: the push never waits on it.
  log="$(git rev-parse --git-common-dir)/review/${branch//\//-}.log"
  mkdir -p "$(dirname "$log")"
  nohup "$BIN/review-bg.sh" "$REMOTE" "$branch" "$local_sha" "$ROOT" >>"$log" 2>&1 </dev/null &
  echo "review: background job for ${local_sha:0:7} started (with trigger \"pr\" it reviews only a branch with an open PR) — log: $log" >&2
done
