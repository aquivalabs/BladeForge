#!/usr/bin/env bash
# install.sh (RMA-517): creates only the config seed and schema where none exist; edits nothing a
# project already has; never creates a hook, a CI workflow, settings or MCP config — it prints them.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
T="$(mktemp -d)"
SF="$(mktemp -d)"
trap 'rm -rf "$T" "$SF"' EXIT
fail() { echo "FAIL: $1"; exit 1; }

git -C "$T" init -q
out=$(bash "$HERE/install.sh" "$T")

# A fresh project: the config seed and the schema, and nothing else.
for p in .claude/review.config.schema.json .claude/review.config.json; do
  [ -f "$T/$p" ] || fail "missing $p"
done
for p in .husky/pre-push .github/workflows/review-gate.yml .claude/settings.json .mcp.json .git/hooks/pre-push; do
  [ -e "$T/$p" ] && fail "created $p"
done
grep -q 'review-push.sh' <<< "$out" || fail "the hook lines are not printed"
grep -q 'templates/review-gate.yml' <<< "$out" || fail "the CI example is not pointed to"
grep -q 'enabledPlugins' <<< "$out" || fail "the settings to add are not printed"

# An existing project: nothing it has is changed, byte for byte.
mkdir -p "$T/.husky" "$T/.github/workflows"
printf 'npm test\nnpx -y -p bladeforge-review-harness@latest review-gate\n' > "$T/.husky/pre-push"
printf 'name: ci\n' > "$T/.github/workflows/ci.yml"
printf '{"custom":true}\n' > "$T/.claude/review.config.json"
printf '{"enabledPlugins":{"other@x":true}}\n' > "$T/.claude/settings.json"
printf '{"old":true}\n' > "$T/.claude/review.config.schema.json"
before=$(cd "$T" && find . -path ./.git -prune -o -type f -print | sort | xargs shasum)
out=$(bash "$HERE/install.sh" "$T")
after=$(cd "$T" && find . -path ./.git -prune -o -type f -print | sort | xargs shasum)
[ "$before" = "$after" ] || fail "an existing file changed or a new one appeared: $(diff <(echo "$before") <(echo "$after"))"
grep -q 'still blocks every push' <<< "$out" || fail "the old blocking hook is not pointed out"
grep -q 'schema is older' <<< "$out" || fail "the stale schema is not pointed out"

# trigger manual: only a note, no hook or CI suggestions.
printf '{"trigger":"manual"}\n' > "$T/.claude/review.config.json"
out=$(bash "$HERE/install.sh" "$T")
grep -q 'trigger": "manual"' <<< "$out" || fail "manual trigger not noted"
grep -q 'review-push.sh' <<< "$out" && fail "manual trigger still got hook lines"

# A Salesforce project: the MCP server is suggested, never written.
git -C "$SF" init -q
touch "$SF/sfdx-project.json"
out=$(bash "$HERE/install.sh" "$SF")
[ -e "$SF/.mcp.json" ] && fail "created .mcp.json"
grep -q 'salesforce-dx' <<< "$out" || fail "the MCP server is not suggested"

echo "INSTALL TEST PASS"
