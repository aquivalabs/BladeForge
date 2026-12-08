#!/usr/bin/env bash
# Background review results into the session (RMA-518). The job writes
# <git-common-dir>/review/<branch>.result.md when it ends; on the next prompt in any session in this
# repository, each result not yet shown is printed once — to the person and into the model's context —
# and then marked seen. Runs on every prompt, so it stays silent and cheap when there is nothing new.
ROOT="${CLAUDE_PROJECT_DIR:-$PWD}"
common=$(git -C "$ROOT" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || exit 0
dir="$common/review"
fresh=()
for result in "$dir"/*.result.md; do
  [ -f "$result" ] || continue
  [ "$result.seen" -nt "$result" ] && continue
  fresh+=("$result")
done
[ "${#fresh[@]}" -gt 0 ] || exit 0
text=$(for result in "${fresh[@]}"; do cat "$result"; echo; done)
# Marked seen only once printed: a failed print leaves the result for the next prompt.
node -e '
  const text = process.argv[1].slice(0, 20000);
  console.log(JSON.stringify({
    systemMessage: "\n" + text.split("\n").filter((line) => line.startsWith("# review of ")).join("\n"),
    hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "Background review results since the last prompt (tell the user):\n\n" + text },
  }));
' "$text" && for result in "${fresh[@]}"; do touch "$result.seen"; done
