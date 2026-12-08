#!/usr/bin/env bash
set -euo pipefail

# Installer for the review framework. Run from a target repo, or pass the repo path.
#   bash install.sh [TARGET_REPO]    (TARGET_REPO defaults to $PWD)
# RMA-517: the plugin adds a capability; it never changes what a project already has. This script
# creates only what the review needs locally and the project does not have yet — the config seed and
# the config schema — and prints everything else (the pre-push hook, the CI check, settings, MCP) for
# the project to wire in itself. It never edits an existing file and never creates a CI workflow.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MARKET_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
TARGET="$(cd "${1:-$PWD}" && pwd)"
MARKET_NAME="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).name)' "$MARKET_ROOT/.claude-plugin/marketplace.json")"
REPO="$(git -C "$MARKET_ROOT" remote get-url origin 2>/dev/null | sed -E 's#\.git$##; s#^.*[:/]([^/]+/[^/]+)$#\1#')"
CLONE="\$HOME/.claude/plugins/marketplaces/$MARKET_NAME/plugins/review"
CONFIG="$TARGET/.claude/review.config.json"
created=()
todo=()

mkdir -p "$TARGET/.claude"
if [ ! -f "$CONFIG" ]; then
  cp "$SCRIPT_DIR/templates/starter.review.config.json" "$CONFIG"
  created+=(".claude/review.config.json (starter config)")
fi
if [ ! -f "$TARGET/.claude/review.config.schema.json" ]; then
  cp "$SCRIPT_DIR/review.config.schema.json" "$TARGET/.claude/review.config.schema.json"
  created+=(".claude/review.config.schema.json")
elif ! cmp -s "$SCRIPT_DIR/review.config.schema.json" "$TARGET/.claude/review.config.schema.json"; then
  todo+=("The config schema is older than the plugin's. To refresh it:
    cp \"$SCRIPT_DIR/review.config.schema.json\" \"$TARGET/.claude/review.config.schema.json\"")
fi

trigger=$(node -e 'try{console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).trigger||"pr")}catch{console.log("pr")}' "$CONFIG")

if [ "$trigger" = manual ]; then
  todo+=("This project's config says \"trigger\": \"manual\": its review stays as the project set it up. Nothing else to wire.")
else
  # The hook git actually runs: core.hooksPath respected, husky included.
  hook=$(git -C "$TARGET" rev-parse --path-format=absolute --git-path hooks/pre-push 2>/dev/null || echo "$TARGET/.git/hooks/pre-push")
  [ -f "$TARGET/.husky/pre-push" ] && hook="$TARGET/.husky/pre-push"
  lines="npx -y -p bladeforge-review-harness@0.3.2 review-gate --secrets-only
bash \"$CLONE/bin/review-push.sh\" \"\$1\""
  if [ -f "$hook" ] && grep -q 'review-push.sh' "$hook"; then
    :
  elif [ -f "$hook" ] && grep -q 'review-gate' "$hook"; then
    todo+=("The pre-push hook $hook still blocks every push on review-gate. For the background review, replace that line with:
$(printf '%s\n' "$lines" | sed 's/^/    /')
  (it reads the pushed refs from stdin, so put it where no earlier command consumes them)")
  else
    todo+=("To start the background review on push, add to the pre-push hook ($hook):
$(printf '%s\n' "$lines" | sed 's/^/    /')
  A ready-made hook: $SCRIPT_DIR/templates/husky-pre-push")
  fi
  todo+=("To require the attestation at merge, add a CI check like $SCRIPT_DIR/templates/review-gate.yml to your workflows, then make it a required check. Your CI is yours: this script does not add it.")
fi

if ! node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.exit(s.enabledPlugins?.["review@"+process.argv[2]]?0:1)' "$TARGET/.claude/settings.json" "$MARKET_NAME" 2>/dev/null; then
  todo+=("To share the plugins with the team, add to .claude/settings.json:
    \"extraKnownMarketplaces\": { \"$MARKET_NAME\": { \"source\": { \"source\": \"github\", \"repo\": \"$REPO\" } } },
    \"enabledPlugins\": { \"review@$MARKET_NAME\": true, \"review-workflow@$MARKET_NAME\": true }")
fi

if [ -f "$TARGET/sfdx-project.json" ] && ! grep -qs '"salesforce-dx"' "$TARGET/.mcp.json"; then
  todo+=("A Salesforce project: the salesforce:dx_mcp skill expects the salesforce-dx MCP server. To add it, put in .mcp.json under mcpServers:
    \"salesforce-dx\": { \"command\": \"npx\", \"args\": [\"-y\", \"@salesforce/mcp\", \"--orgs\", \"DEFAULT_TARGET_ORG\", \"--toolsets\", \"orgs,metadata,data,testing\"] }")
fi

echo "------------------------------------------------------------------"
echo " Review framework in: $TARGET"
echo "------------------------------------------------------------------"
if [ "${#created[@]}" -gt 0 ]; then
  echo " Created (nothing existed there):"
  printf '   - %s\n' "${created[@]}"
else
  echo " Created nothing: every file this script may create already exists."
fi
echo " Changed nothing that already existed."
if [ "${#todo[@]}" -gt 0 ]; then
  echo ""
  echo " Yours to wire in, if you want it:"
  for item in "${todo[@]}"; do echo ""; echo " - $item"; done
fi
echo ""
echo " Then, inside Claude Code in this project, say \"set up the review gate\" (skill review:setup) to"
echo " tailor the config to the project."
echo "------------------------------------------------------------------"
