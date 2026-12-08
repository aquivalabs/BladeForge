#!/usr/bin/env bash
# PreToolUse entry for checkout-guard.mjs (RMA-507): decides "no git here" with bash builtins alone, so
# the common Bash call starts no process. `read` from fd 0: a hook's stdin may be a socket (see
# plugins/cerberus/hooks/on-git-push.sh).
IFS= read -r -d '' input || true
[[ $input == *git* || $input == *"gh pr checkout"* ]] || exit 0
exec node "$(dirname "$0")/checkout-guard.mjs" guard <<<"$input"
