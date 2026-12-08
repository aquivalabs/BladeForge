#!/usr/bin/env bash
# The push-time half of the background review (RMA-16), called by a pre-push hook with the pushed
# refs on stdin. For each eligible branch it either asks for a rebase onto the background review's
# own commits, or starts review-bg.sh detached and returns at once.
# Usage: printf '%s\n' "$REFS" | review-push.sh <remote>
set -uo pipefail
REMOTE=$1
BIN=$(cd "$(dirname "$0")" && pwd)
ROOT=$(git rev-parse --show-toplevel)

# The job's own pushes start nothing.
[ -n "${REVIEW_BG:-}" ] && exit 0
trigger=$(node -e 'try{console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).trigger||"pr")}catch{console.log("pr")}' "$ROOT/.claude/review.config.json")
[ "$trigger" = "manual" ] && exit 0

status=0
while read -r local_ref local_sha remote_ref _; do
  case "$remote_ref" in refs/heads/*) ;; *) continue ;; esac
  branch=${remote_ref#refs/heads/}
  case "$branch" in main|release*) continue ;; esac
  [ "$local_sha" = "0000000000000000000000000000000000000000" ] && continue

  # The background review pushed commits since: rebase onto them and ask for the push again.
  remote_sha=$(git ls-remote "$REMOTE" "$remote_ref" | cut -f1)
  if [ -n "$remote_sha" ] && ! git merge-base --is-ancestor "$remote_sha" "$local_sha" 2>/dev/null; then
    git fetch -q "$REMOTE" "$remote_ref"
    others=$(git log --format=%s "$local_sha..FETCH_HEAD" | grep -vE '^(fixup\(|chore: review )' || true)
    if [ -z "$others" ] && [ "$local_ref" = "$(git symbolic-ref -q HEAD)" ] && git rebase -q FETCH_HEAD; then
      echo "review: rebased onto the background review's commits on $branch — run git push again." >&2
    else
      echo "review: $branch has commits on $REMOTE you do not have; pull --rebase and push again." >&2
    fi
    status=1
    continue
  fi

  if [ "$trigger" = "pr" ] && ! gh pr view "$branch" --json state -q .state 2>/dev/null | grep -q OPEN; then
    continue
  fi
  log="$(git rev-parse --git-common-dir)/review/${branch//\//-}.log"
  mkdir -p "$(dirname "$log")"
  nohup "$BIN/review-bg.sh" "$REMOTE" "$branch" "$local_sha" >>"$log" 2>&1 </dev/null &
  echo "review: background review of ${local_sha:0:7} started — log: $log" >&2
done
exit "$status"
