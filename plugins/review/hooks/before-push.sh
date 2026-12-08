#!/usr/bin/env bash
# PreToolUse hook (RMA-16): before a Bash call that runs `git push`, rebase the current branch onto
# the background review's own commits on its remote, so the push is not refused as non-fast-forward.
# A git pre-push hook cannot do this: git refuses a non-fast-forward push before it runs the hook.
# Only commits the job writes (`fixup(…)`, `chore: review …`) are pulled in; anything else is left to
# the developer. Never blocks the call.
# `read` from fd 0, as cerberus's on-git-push.sh explains: a hook's stdin may be a socket.
IFS= read -r -d '' input || true
[[ $input == *"git push"* ]] || exit 0
cwd=$(node -e 'try{const d=JSON.parse(process.argv[1]);console.log(d.cwd||"")}catch{console.log("")}' "$input")
[ -n "$cwd" ] && cd "$cwd" 2>/dev/null || exit 0
branch=$(git symbolic-ref -q --short HEAD) || exit 0
remote=$(git config "branch.$branch.remote") || exit 0
merge=$(git config "branch.$branch.merge") || exit 0
git fetch -q "$remote" "$merge" 2>/dev/null || exit 0
git merge-base --is-ancestor FETCH_HEAD HEAD && exit 0
others=$(git log --format=%s HEAD..FETCH_HEAD | grep -vE '^(fixup\(|chore: review )' || true)
if [ -z "$others" ] && git rebase -q --autostash FETCH_HEAD >/dev/null 2>&1; then
  echo "review: rebased $branch onto the background review's commits before the push" >&2
else
  git rebase --abort >/dev/null 2>&1 || true
fi
exit 0
