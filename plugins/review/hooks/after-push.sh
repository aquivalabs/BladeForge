#!/usr/bin/env bash
# PostToolUse hook (RMA-525): after a `git push` in the session that started a background review, tell the
# agent to wait for it in the background. The job is the git hook's, not the session's, so nothing else
# would wake the session when it ends; a waiting command the session starts itself does.
# `read` from fd 0, as before-push.sh: a hook's stdin may be a socket.
IFS= read -r -d '' input || true
[[ $input == *"git push"* && $input == *"background job for"* ]] || exit 0
cwd=$(node -e 'try{console.log(JSON.parse(process.argv[1]).cwd||"")}catch{console.log("")}' "$input")
[ -n "$cwd" ] && cd "$cwd" 2>/dev/null || exit 0
branch=$(git symbolic-ref -q --short HEAD) || exit 0
wait="${CLAUDE_PLUGIN_ROOT:-$(cd "${0%/*}/.." && pwd)}/bin/review-wait.sh"
# Shell-quoted here: the agent runs this command line, and a branch name is the author's text.
command="bash $(printf %q "$wait") $(printf %q "$branch")"
node -e '
  const [branch, command] = process.argv.slice(1);
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext:
    `This push started a background review of ${branch}. Run \`${command}\` with run_in_background now, ` +
    "so you are told when it ends; then tell the user its result (and do not wait on it in the foreground)." } }));
' "$branch" "$command"
