#!/usr/bin/env bash
# Review session check (RMA-514). A plugin update never runs install.sh, so a project keeps its
# pre-RMA-16 pre-push hook — which blocks every push until a manual /review — until someone changes it
# there once. And without a logged-in gh the background job cannot see the open PR and does nothing.
# Says so in one line to whoever opens the project. Never edits a file; silent when all is in place.
ROOT="${CLAUDE_PROJECT_DIR:-$PWD}"
[ -f "$ROOT/.claude/review.config.json" ] || exit 0
# A project that keeps its review local and blocking on purpose says so with trigger "manual".
trigger=$(node -e 'try{console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).trigger||"pr")}catch{console.log("pr")}' "$ROOT/.claude/review.config.json")
[ "$trigger" = "manual" ] && exit 0
problems=()
# The hook git runs (core.hooksPath respected, so a local .git hook counts) and husky's own file.
active=$(git -C "$ROOT" rev-parse --path-format=absolute --git-path hooks/pre-push 2>/dev/null)
for hook in "$ROOT/.husky/pre-push" "$active"; do
  [ -n "$hook" ] && [ -f "$hook" ] || continue
  grep -q 'review-gate' "$hook" && ! grep -q 'review-push.sh' "$hook" || continue
  # The project's hook is its own (RMA-517): say what to change, change nothing.
  problems+=("the pre-push hook $hook still blocks every push until a manual /review; for the background review, replace its review-gate line with: node ~/.claude/plugins/marketplaces/bladeforge/plugins/review/bin/harness.mjs gate --secrets-only && bash ~/.claude/plugins/marketplaces/bladeforge/plugins/review/bin/review-push.sh \"\$1\" (install.sh prints the same)")
  break
done
if ! command -v gh >/dev/null 2>&1; then
  problems+=("gh is not installed, so the background review never starts (it needs gh to see the open PR)")
elif ! gh auth token >/dev/null 2>&1; then
  problems+=("gh is not logged in, so the background review never starts; run: gh auth login")
fi
[ "${#problems[@]}" -gt 0 ] || exit 0
# The first line of a hook message prints after its label, so the text starts on line two.
node -e 'console.log(JSON.stringify({ systemMessage: "\nreview: " + process.argv.slice(1).join("\nreview: ") }))' "${problems[@]}"
