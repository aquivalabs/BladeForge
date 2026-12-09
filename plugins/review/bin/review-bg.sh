#!/usr/bin/env bash
# The background review job for one pushed branch head (RMA-16, docs/plans/review-v2.md).
# Started detached by the pre-push hook. Waits for the push to land, reviews the head in a built-in
# Claude Code worktree, runs up to two fix rounds, and on a pass commits and pushes the attestation.
# Models judge and edit; this script does every commit, push, lock and notification.
# Usage: review-bg.sh <remote> <branch> <sha> [<pushing checkout>]
set -uo pipefail
# Started from a git hook, this process inherits GIT_DIR and friends; left set, every git command
# after `cd` into the job's worktree would still act on the checkout that pushed.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX GIT_COMMON_DIR GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_QUARANTINE_PATH
REMOTE=$1
BRANCH=$2
SHA=$3
PUSHER=${4:-}
# "pr" (default): attestation, journal and fixups are pushed to the branch, findings go on the PR.
# "local" (RMA-518): nothing leaves this machine; the result lands in the pushing checkout and the session.
DELIVERY=pr
BIN=$(cd "$(dirname "$0")" && pwd)
# The main checkout's root, even when the push came from a linked worktree: `claude -w` puts its
# worktrees under the main root's .claude/worktrees/.
COMMON="$(cd "$(git rev-parse --git-common-dir)" && pwd)"
ROOT=$(dirname "$COMMON")
[ -n "$PUSHER" ] || PUSHER=$ROOT
STATE="$COMMON/review"
SAFE=${BRANCH//\//-}
LOCK="$STATE/$SAFE.lock"
QUEUE="$STATE/.machine.lock"
# Claude Code caps a worktree name at 64 characters: 7 + 48 + 1 + 7. The SHA keeps it unique per head.
NAME="review-${SAFE:0:48}-${SHA:0:7}"
WT="$ROOT/.claude/worktrees/$NAME"
mkdir -p "$STATE"
# Run from a snapshot: the developer's checkout may switch branches while this job runs.
SNAP="$STATE/run.$$"
# Only the scripts: the reviewer itself is the marketplace clone's main copy, never the branch's, and
# run-copy finds skill texts by the layout around it.
mkdir -p "$SNAP" && cp -R "$BIN" "$SNAP/bin" && BIN="$SNAP/bin"

cfg() { node -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const v=process.argv[2].split(".").reduce((o,k)=>o?.[k],c);console.log(Array.isArray(v)?v.join("\n"):(v??process.argv[3]))' "$CONFIG" "$1" "$2"; }
say() { echo "$(date '+%F %T') $*"; }
# The progress beacon the status line shows (the format every background queue on this machine uses):
# which branch, which review run, what it is doing now, and the log to open (RMA-524).
BEACON="$HOME/.claude/progress/current.json"
PHASE=""
beacon() {
  PHASE=$1
  mkdir -p "${BEACON%/*}" 2>/dev/null &&
    node -e 'const [b, run, item, log] = process.argv.slice(1); process.stdout.write(JSON.stringify({ task: `review ${b} · run`, step: Number(run), total: 3, item, log, eta: "~5-10 min a run", updated_epoch: Math.floor(Date.now() / 1000) }))' \
      "$BRANCH" "${run:-0}" "$1" "$STATE/$SAFE.log" > "$BEACON.$$" 2>/dev/null && mv "$BEACON.$$" "$BEACON"
}
# While a model session runs, the beacon counts its minutes, so the status line shows it is alive.
tick() {
  local since=$1 pid=$2 phase=$PHASE
  while kill -0 "$pid" 2>/dev/null; do
    sleep 15
    kill -0 "$pid" 2>/dev/null && beacon "$phase · $(( ($(date +%s) - since) / 60 )) min" && PHASE=$phase
  done
}
# Pushed from a cmux terminal: a pane beside it follows this job's log live, and stays until a key.
watch_pane() {
  command -v cmux >/dev/null 2>&1 && [ -n "${CMUX_WORKSPACE_ID:-}" ] || return 0
  cmux new-split right --focus false --command "bash -c 'tail -n 40 -f \"$STATE/$SAFE.log\" & t=\$!; while kill -0 $$ 2>/dev/null; do sleep 2; done; sleep 1; kill \$t; echo; echo \"review of $BRANCH finished — press a key to close\"; read -n 1'" >/dev/null 2>&1 || true
}
# Every model session of the job: none of the developer's own settings, plugins, hooks or MCP servers,
# so the review judges the same way on every machine (as scripts/hillclimb/sandbox-lib.mjs isolates).
ISOLATION=(--setting-sources project --strict-mcp-config)
# Runs a command for at most what is left of the job's time limit; a hung model session is killed.
bounded() {
  local left=$(( LIMIT - ($(date +%s) - START) ))
  [ "$left" -gt 0 ] || return 124
  "$@" &
  local pid=$!
  ( sleep "$left"; pkill -TERM -P "$pid" 2>/dev/null; kill -TERM "$pid" 2>/dev/null ) &
  local dog=$!
  tick "$(date +%s)" "$pid" &
  local ticker=$!
  wait "$pid"
  local code=$?
  kill "$dog" "$ticker" 2>/dev/null
  return "$code"
}
notify() {
  say "NOTIFY: $1"
  # Text goes in as arguments, never into the AppleScript source: a ref name may hold a quote.
  osascript -e 'on run argv' -e 'display notification (item 1 of argv) with title (item 2 of argv)' -e 'end run' \
    "$1" "review: $BRANCH" >/dev/null 2>&1 ||
    notify-send "review: $BRANCH" "$1" >/dev/null 2>&1 || true
}
# The job's last word, for the session (plugins/review/hooks/session-results.sh prints it once).
result() {
  { echo "# review of $BRANCH at ${SHA:0:7}: $1"; echo; echo "$(date '+%F %T')"; echo
    [ -n "${2:-}" ] && [ -s "$2" ] && cat "$2"; } > "$STATE/$SAFE.result.md"
}
# Every stop but a pass: notify and record it; with delivery "pr" a findings file also goes on the PR.
stop() {
  result "$1" "${2:-}"
  if [ "$DELIVERY" = pr ] && [ -n "${2:-}" ] && [ -s "$2" ]; then
    gh pr comment "$BRANCH" --body-file "$2" >/dev/null 2>&1
    gh pr edit "$BRANCH" --add-label needs-maintainer >/dev/null 2>&1
  fi
  notify "$1"
  exit 1
}
# A stop that carries this run's blocking findings, under a one-line heading.
stop_with_findings() {
  { echo "$2"; echo; cat .review/tmp/problems.md; } > .review/tmp/left.md
  stop "$1" .review/tmp/left.md
}
# Back to HEAD: what a check wrote, or a refused fixer edit. .review/tmp/ is ignored, so it stays, and so
# does a config the job copied in because the project keeps it out of git.
reset_tree() { git checkout -q -- . && git clean -qfd -e .claude/review.config.json; }
# This run's .review/ records, committed: the next fix round starts on a clean tree.
commit_review() { git add -A .review/ && git commit -q -m "$1" || true; }
# Pushes only when the remote branch is still an ancestor of HEAD; otherwise a newer job owns it.
# `push_checked records` pushes only the job's own .review/ commits (attestation, journal) and skips the
# project's pre-push hook, whose lint and tests have nothing to judge there (RMA-522); `push_checked code`
# carries the fixer's edits and goes through the hook, like any other push of code to the branch.
push_checked() {
  local remote_head verify=()
  remote_head=$(git ls-remote "$REMOTE" "refs/heads/$BRANCH" | cut -f1)
  if ! git merge-base --is-ancestor "$remote_head" HEAD 2>/dev/null; then
    say "the branch moved on the remote; leaving it to the newer job"
    exit 0
  fi
  [ "$1" = records ] && verify=(--no-verify)
  REVIEW_BG=1 git push -q ${verify[@]+"${verify[@]}"} "$REMOTE" "HEAD:refs/heads/$BRANCH"
}

# One job per branch: a newer push stops the older job.
if [ -f "$LOCK" ]; then
  read -r OLD_PID _ < "$LOCK" || true
  # Only a live review job: a lock left by a crash may name a PID the system has since reused.
  if [ -n "${OLD_PID:-}" ] && ps -p "$OLD_PID" -o command= 2>/dev/null | grep -q 'review-bg\.sh'; then
    pkill -TERM -P "$OLD_PID" 2>/dev/null || true
    kill -TERM "$OLD_PID" 2>/dev/null || true
  fi
fi
echo "$$ $SHA" > "$LOCK"

cleanup() {
  pkill -TERM -P $$ 2>/dev/null || true
  if [ -d "$WT" ]; then
    git -C "$ROOT" worktree remove --force --force "$WT" >/dev/null 2>&1 || true
    git -C "$ROOT" branch -D "worktree-$NAME" >/dev/null 2>&1 || true
  fi
  if [ -f "$LOCK" ] && [ "$(cut -d' ' -f1 < "$LOCK")" = "$$" ]; then rm -f "$LOCK"; fi
  # Only the job that holds the machine queue releases it.
  if [ "$(cat "$QUEUE/pid" 2>/dev/null)" = "$$" ]; then rm -rf "$QUEUE"; fi
  # The beacon goes with the job that wrote it; another queue's beacon stays.
  grep -qF "\"task\":\"review $BRANCH · run\"" "$BEACON" 2>/dev/null && rm -f "$BEACON"
  rm -rf "$SNAP"
}
trap cleanup EXIT
trap 'say "stopped by a newer push"; exit 0' TERM

# Did the push land?
landed=""
for _ in $(seq 1 120); do
  if [ "$(git ls-remote "$REMOTE" "refs/heads/$BRANCH" | cut -f1)" = "$SHA" ]; then landed=1; break; fi
  sleep 5
done
[ -n "$landed" ] || stop "review not started: the push of ${SHA:0:7} did not land"

# Trigger "pr" (the default): only a branch with an open PR, draft included. Checked here, not in the
# pre-push hook, so the push never waits on the network.
{ git show "$SHA:.claude/review.config.json" 2>/dev/null || cat "$ROOT/.claude/review.config.json" 2>/dev/null; } > "$SNAP/config.json"
CONFIG="$SNAP/config.json"
trigger=$(cfg trigger pr 2>/dev/null || echo pr)
# A branch's first push always comes before its PR (gh pr create needs the branch on the remote), so
# the job waits for the PR as it waits for the push.
if [ "$trigger" = "pr" ]; then
  for _ in $(seq 1 60); do
    gh pr view "$BRANCH" --json state -q .state 2>/dev/null | grep -q OPEN && break
    sleep 10
  done
  if ! gh pr view "$BRANCH" --json state -q .state 2>/dev/null | grep -q OPEN; then
    say "no open PR for $BRANCH within 10 minutes; nothing to review"
    exit 0
  fi
fi

# One job at a time on this machine. A queue whose holder died (crash, reboot, SIGKILL) is taken over.
until mkdir "$QUEUE" 2>/dev/null; do
  holder=$(cat "$QUEUE/pid" 2>/dev/null)
  if [ -n "$holder" ] && ! kill -0 "$holder" 2>/dev/null; then rm -rf "$QUEUE"; continue; fi
  sleep 10
done
echo $$ > "$QUEUE/pid"

START=$(date +%s)
watch_pane

# The built-in worktree lives inside the checkout, and the run's scratch inside the worktree: keep both
# out of every `git add -A` (the developer's, and this job's own) where .gitignore does not.
for ignored in .claude/worktrees/ .review/tmp/; do
  if ! git -C "$ROOT" check-ignore -q "${ignored}x"; then
    mkdir -p "$COMMON/info" && echo "$ignored" >> "$COMMON/info/exclude"
  fi
done
# Its errors go to the log: "no worktree" alone hid a name over Claude Code's 64-character limit.
# `claude -w` rewrites a relative core.hooksPath to an absolute one in the shared git config, which then
# runs the main checkout's hook in every worktree; the project's setting is put back as it was.
hooks_path=$(git -C "$ROOT" config --local --get core.hooksPath)
(cd "$ROOT" && claude -w "$NAME" -p "exit" --model claude-haiku-5-5 "${ISOLATION[@]}" --allowedTools "" < /dev/null >/dev/null) || true
if [ "$(git -C "$ROOT" config --local --get core.hooksPath)" != "$hooks_path" ]; then
  if [ -n "$hooks_path" ]; then git -C "$ROOT" config --local core.hooksPath "$hooks_path"; else git -C "$ROOT" config --local --unset core.hooksPath; fi
fi
[ -d "$WT" ] || stop "review not started: no worktree"
cd "$WT" || exit 1
git switch -q -C "worktree-$NAME" "$SHA" && [ "$(git rev-parse HEAD)" = "$SHA" ] || stop "review not started: cannot check out ${SHA:0:7}"
# A worktree left by a crashed job for the same head may hold its last run's findings.
rm -rf .review/tmp
# The reviewed commit's own config, not the developer's checkout — unless the project keeps its config
# out of git: then the main checkout's, copied in where review-prepare.mjs reads it.
CONFIG="$WT/.claude/review.config.json"
FIXER=on
if [ ! -f "$CONFIG" ]; then
  mkdir -p "$WT/.claude" && cp "$SNAP/config.json" "$CONFIG" 2>/dev/null
  # The copied file is untracked in the worktree: a fixer round would see it as an edit and commit it.
  FIXER=off
fi
[ -s "$CONFIG" ] || stop "review not started: no .claude/review.config.json in the commit or the main checkout"
DELIVERY=$(cfg delivery pr)
[ "$DELIVERY" = local ] && FIXER=off
# The base (RMA-519): the config's `base`, else the open PR's base branch, else main. review-info, the
# secret scan and review-attest all resolve it from @{upstream}, so HEAD's branch tracks it.
BASE=$(cfg base "")
# The schema allows a remote ref (origin/develop); the fetch below wants the branch name.
BASE=${BASE#"$REMOTE"/}
[ -n "$BASE" ] || BASE=$(gh pr view "$BRANCH" --json baseRefName -q .baseRefName 2>/dev/null)
[ -n "$BASE" ] || BASE=main
git fetch -q "$REMOTE" "$BASE" && git branch -q --set-upstream-to="$REMOTE/$BASE" ||
  stop "review not started: cannot fetch the base $BASE"
say "base $REMOTE/$BASE"
BUDGET=$(cfg budget.perRunUsd 5)
MAX_LINES=$(cfg fixer.maxLinesPerFinding 40)
PROTECTED=()
while IFS= read -r path; do [ -n "$path" ] && PROTECTED+=("$path"); done < <(cfg fixer.protectedPaths "")
LIMIT=$(( $(cfg budget.jobMinutes 60) * 60 ))

# Read-only and inside the worktree: no Bash at all — `git diff --no-index` reads and `--output` writes
# any path, and a lens reads diff text an author controls. The diff is in .review/tmp/diff.txt.
LENS_TOOLS=(Workflow "Read(./**)" "Grep(./**)" "Glob(./**)" Skill)
run=1
while :; do
  [ $(( $(date +%s) - START )) -le "$LIMIT" ] || stop "review stopped: over the time limit"
  say "review run $run on $(git rev-parse --short HEAD)"
  beacon "reviewing $(git rev-parse --short HEAD)"
  prep=$(node "$BIN/review-prepare.mjs") || {
    code=$?
    [ "$code" = 3 ] && stop "review stopped: the secret scan found a secret"
    stop "review stopped: inputs failed (exit $code)"
  }
  # A check or gate may write files (a catalog generator does): undo it, or it rides into a fixup commit.
  reset_tree
  hash=$(node -e 'console.log(JSON.parse(process.argv[1]).hash)' "$prep")
  say "reviewer $(node -e 'console.log(JSON.parse(process.argv[1]).reviewer)' "$prep"), diff ${hash:0:12}"
  bounded claude -p "Run the Workflow tool with scriptPath ./.review/tmp/wf.js. Wait for it to complete, then print only its return value as one JSON object, nothing else." \
    "${ISOLATION[@]}" --permission-mode default --allowedTools "${LENS_TOOLS[@]}" --max-budget-usd "$BUDGET" \
    --output-format json < /dev/null > .review/tmp/session.json 2> .review/tmp/session.err
  node -e '
    const s = JSON.parse(require("fs").readFileSync(".review/tmp/session.json", "utf8"));
    const text = String(s.result || "");
    const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
    require("fs").writeFileSync(".review/tmp/result.json", json);
  ' 2>/dev/null || true
  verdict=$(node "$BIN/review-record.mjs" --result .review/tmp/result.json --hash "$hash" --branch "$BRANCH" --run "$run")
  # Every lens's verdict and each finding, so the log tells what the run saw, not only how it ended.
  node -e '
    const r = JSON.parse(require("fs").readFileSync(".review/tmp/result.json", "utf8"));
    for (const a of r.perAgent || []) {
      console.log(`  ${a.name}: ${a.verdict}${a.blockAt ? ` (blocks at ${a.blockAt})` : ""}`);
      for (const f of a.findings || []) console.log(`    ${f.severity} ${f.where || ""} — ${String(f.problem || f.title || "").split("\n")[0].slice(0, 200)}`);
    }
    for (const g of r.failedGates || []) console.log(`  gate ${g.name || g}: red`);
  ' 2>/dev/null
  say "run $run verdict: $verdict"

  case "$verdict" in
    pass)
      node -e '
        const r = JSON.parse(require("fs").readFileSync(".review/tmp/result.json", "utf8"));
        const per = {}; for (const a of r.perAgent) per[a.name] = { score: a.score, verdict: a.verdict };
        console.log(JSON.stringify(per));
      ' > .review/tmp/per.json
      node "$BIN/harness.mjs" attest "$(cat .review/tmp/per.json)" >/dev/null
      if [ "$DELIVERY" = local ]; then
        # Uncommitted, in the checkout that pushed: the local gate reads it there, and it goes nowhere else.
        mkdir -p "$PUSHER/.review/attestations" && cp .review/attestations/*.json "$PUSHER/.review/attestations/"
        result "review passed — attestation in $PUSHER/.review/attestations/" .review/tmp/advice.md
      else
        commit_review "chore: review attestation"
        push_checked records || stop "review passed, but pushing the attestation failed"
        [ -s .review/tmp/advice.md ] && gh pr comment "$BRANCH" --body-file .review/tmp/advice.md >/dev/null 2>&1
        result "review passed" .review/tmp/advice.md
      fi
      notify "review passed"
      exit 0
      ;;
    fail)
      if [ "$FIXER" = off ]; then
        stop_with_findings "review failed: blocking findings" "Background review: blocking findings (no fixer rounds with delivery \"$DELIVERY\" or a config kept out of git)."
      fi
      commit_review "chore: review journal"
      ;;
    stuck)
      node -e '
        const r = JSON.parse(require("fs").readFileSync(".review/tmp/result.json", "utf8"));
        const fence = "`".repeat(3);
        console.log(`Background review: failed with no finding the fixer can act on. Needs the maintainer.\n\n${fence}text\n${String(r.report || "").slice(0, 60000)}\n${fence}`);
      ' > .review/tmp/left.md 2>/dev/null
      stop "needs maintainer: the review failed with no finding the fixer can act on (a red gate or a refused criterion)" .review/tmp/left.md
      ;;
    *) stop "review stopped: the review run returned no result" ;;
  esac

  if [ "$run" -ge 3 ]; then
    push_checked records || true
    stop_with_findings "needs maintainer: still failing after two fix rounds" "Background review: still failing after two fix rounds. Needs the maintainer."
  fi

  # A fix round, on a clean tree: everything left dirty after it is the fixer's.
  say "fix round $run"
  beacon "fixing findings"
  # The guard's allow-list is a copy outside the worktree: the fixer may write anything inside it.
  cp .review/tmp/findings.json "$SNAP/findings.json"
  bounded claude -p "$(cat "$BIN/fixer-prompt.md")" \
    "${ISOLATION[@]}" --permission-mode acceptEdits --allowedTools "Read(./**)" "Grep(./**)" "Glob(./**)" "Edit(./**)" "Write(./**)" \
    --max-budget-usd "$BUDGET" --output-format json < /dev/null > .review/tmp/fixer.json 2> .review/tmp/fixer.err
  # What the fixer says it did, per finding, and what it actually changed.
  node -e '
    let fixes = {};
    try { fixes = JSON.parse(require("fs").readFileSync(".review/tmp/fixes.json", "utf8") || "{}"); } catch {}
    for (const [key, f] of Object.entries(fixes)) console.log(`  fixer ${f.status || "?"}: ${key}${f.files?.length ? ` (${f.files.join(", ")})` : ""}${f.reason ? ` — ${String(f.reason).split("\n")[0].slice(0, 200)}` : ""}`);
    if (!Object.keys(fixes).length) console.log("  fixer: no fixes.json");
  ' 2>/dev/null
  git status --porcelain | sed 's/^/  changed: /'
  if [ $(( $(date +%s) - START )) -ge "$LIMIT" ]; then
    reset_tree
    stop "review stopped: the fixer ran out of the time limit"
  fi
  if ! "$BIN/fixer-guard.sh" "$SNAP/findings.json" "$MAX_LINES" ${PROTECTED[@]+"${PROTECTED[@]}"}; then
    reset_tree
    stop_with_findings "needs maintainer: the fixer's edits were refused" "Background review: the fixer's edits were refused by the guard. Needs the maintainer."
  fi
  node -e '
    const fixes = JSON.parse(require("fs").readFileSync(".review/tmp/fixes.json", "utf8") || "{}");
    const seen = new Set();
    for (const [key, f] of Object.entries(fixes)) {
      if (f.status !== "fixed") continue;
      const files = (f.files || []).filter((p) => !seen.has(p));
      files.forEach((p) => seen.add(p));
      if (files.length) console.log([key, ...files].join("\t"));
    }
  ' | while IFS=$'\t' read -r key files; do
    # shellcheck disable=SC2086
    git add -- $files && git commit -q -m "fixup(${key%%:*}): $key"
  done
  if [ -n "$(git status --porcelain --untracked-files=all)" ]; then
    git add -A && git commit -q -m "fixup(review): unattributed edits"
  fi
  push_checked code || stop "fixups could not be pushed (the project's pre-push hook may have refused them; see the log)"
  run=$((run + 1))
done
