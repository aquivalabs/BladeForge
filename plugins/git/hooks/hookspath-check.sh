#!/usr/bin/env bash
# core.hooksPath check (RMA-523). `claude -w` rewrites a relative core.hooksPath (`hooks`, husky's
# `.husky/_`) into an absolute path in the shared git config; from then on every linked worktree runs the
# main checkout's hook — from whatever branch is checked out there — instead of its own. When the value
# is an absolute path inside the main checkout, say so in one line with the command that puts the
# relative path back. Edits nothing: the project decides. Silent otherwise, and outside git.
ROOT="${CLAUDE_PROJECT_DIR:-$PWD}"
path=$(git -C "$ROOT" config --get core.hooksPath 2>/dev/null) || exit 0
case "$path" in /*) ;; *) exit 0 ;; esac
common=$(git -C "$ROOT" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || exit 0
main=$(dirname "$common")
case "$path" in "$main"/*) ;; *) exit 0 ;; esac
relative=${path#"$main"/}
node -e '
  const [path, relative] = process.argv.slice(1);
  console.log(JSON.stringify({
    systemMessage: `\ngit: core.hooksPath is ${path}, the main checkout hooks — every worktree runs the hook of the branch checked out there, not its own (claude -w rewrites a relative path this way). To put the relative one back: git config core.hooksPath ${relative}`,
  }));
' "$path" "$relative"
