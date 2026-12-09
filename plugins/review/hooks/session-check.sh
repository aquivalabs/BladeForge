#!/usr/bin/env bash
# Review session check (RMA-514, RMA-524). Says, in one line each, to whoever opens the project:
# - settings the plugin added since the project last walked through them (`configuredFor` against each
#   key's `x-since` in the schema): plugin updates arrive silently, and a new setting nobody explained
#   is one nobody chose;
# - a pre-RMA-16 pre-push hook that still blocks every push until a manual /review;
# - a missing or logged-out gh, without which the background job cannot see the open PR.
# Never edits a file; silent when all is in place. The last two stay silent with trigger "manual".
ROOT="${CLAUDE_PROJECT_DIR:-$PWD}"
CONFIG="$ROOT/.claude/review.config.json"
[ -f "$CONFIG" ] || exit 0
SCHEMA="${CLAUDE_PLUGIN_ROOT:-$(cd "${0%/*}/.." && pwd)}/review.config.schema.json"
problems=()

newer=$(node -e '
  const fs = require("fs");
  const [config, schema] = process.argv.slice(1).map((path) => { try { return JSON.parse(fs.readFileSync(path, "utf8")); } catch { return null; } });
  if (!config || !schema) process.exit(0);
  // Before configuredFor existed, a project was configured at 2.11.5 at the latest.
  const since = String(config.configuredFor || "2.11.5").split(".").map(Number);
  const later = (version) => {
    const parts = String(version).split(".").map(Number);
    for (let i = 0; i < 3; i++) if ((parts[i] || 0) !== (since[i] || 0)) return (parts[i] || 0) > (since[i] || 0);
    return false;
  };
  const keys = [
    ...Object.entries(schema.properties || {}).filter(([, spec]) => later(spec["x-since"])).map(([key]) => key),
    ...Object.entries(schema.definitions?.agent?.properties || {}).filter(([, spec]) => later(spec["x-since"])).map(([key]) => `${key} (per reviewer)`),
  ];
  if (keys.length) console.log(keys.join(", "));
' "$CONFIG" "$SCHEMA")
[ -n "$newer" ] && problems+=("new settings since this project last set up the review: $newer — say \"update the review settings\" and the review:setup skill walks you through them")

trigger=$(node -e 'try{console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).trigger||"pr")}catch{console.log("pr")}' "$CONFIG")
# A project that keeps its review local and blocking on purpose says so with trigger "manual".
if [ "$trigger" != "manual" ]; then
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
fi
[ "${#problems[@]}" -gt 0 ] || exit 0
# The first line of a hook message prints after its label, so the text starts on line two.
node -e 'console.log(JSON.stringify({ systemMessage: "\nreview: " + process.argv.slice(1).join("\nreview: ") }))' "${problems[@]}"
