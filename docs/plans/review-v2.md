# Review v2 — a review gate nobody waits on

Issue: RMA-16 (folds in RMA-501, RMA-502). Status: draft plan, critique of the local design in
progress. Nothing here is built yet except RMA-501's first cut on this branch.

## Goal

The developer pushes and starts the next task at once. The full lens review runs in the background
on his own machine, a fixer resolves what it can, and merge refuses a change no review passed. The
loop ends by rule, never by a reviewer falling silent.

## Decided

- **The review runs on the developer's machine, in the background, never in CI** (maintainer,
  2026-12-08). CI only checks that a passing attestation exists for the PR's diff.
- The whole rework ships as one change. Thresholds are tuned later from accumulated numbers.

What this costs, stated once: the attestation is written by the developer's own machine and account,
so it is self-asserted. The gate trusts the team; it does not stop an author who wants to cheat it.
SLSA and OpenSSF Scorecard would not count it as independent review. The design keeps the reviewer
and the fixer in sessions separate from the coding session, which guards against an agent passing
itself by accident, not against intent.

## Terms

- **Review run**: one dispatch of every enabled lens over one head SHA, ending in pass or fail.
- **Fix round**: the fixer's commits for one failed review run. At most two per job.
- **Job**: everything started by one developer push: up to three review runs and two fix rounds.
- **Wrapper**: `plugins/review/bin/review-bg.sh`, the shell script that owns the job. Models do the
  judging and the fixing; the wrapper does every push, commit of records, lock and notification.

## Why the current gate fails

| today | effect |
|---|---|
| `pre-push` demanded a PASS attestation for the diff (until RMA-501) | every push waited on `/review` and its fix rounds |
| the coding session runs `/review` itself, in the foreground | the developer and his session wait; the review is skipped when forgotten |
| every finding re-opens a round until attempt 3; the cap is 6 attempts | rounds churn on minors; a reviewer asked for problems always finds one |
| nothing records what became of a finding | no lens precision is known; thresholds are guesses |

## Evidence the design rests on

From the 2026-12-08 research on background AI code review (the report is kept outside the repo; RMA-16 links its conclusions):

- **Block only near-zero false positives.** Google blocks only on checks cleaned to near-zero false positives; noisy analysers advise. LLM reviewers reach 69–75% precision (Copilot, vendor figures). v2 goes against this on purpose, for now: today's blocking lenses keep blocking, because nothing yet says which is noisy. The journal gives that number, `blocking: false` demotes a lens without a code change, and an admin merge is the way out of a false block.
- **Deliver findings fast, in the change.** Meta Infer: >70% fixed when posted on the diff, ~0% from batch reports; slower than about an hour is "too late". So the wrapper posts the findings on the PR, and a job has a 60-minute limit.
- **No self-correction without an outside signal.** Huang et al. 2024: unguided self-correction lowers accuracy; debate is no better than voting. So the fixer acts only on findings the independent lenses raised and the critic kept, and fix rounds are capped at two.
- **Verify before reporting; the reviewer does not fix.** Anthropic Code Review verifies each finding and never pushes; its fixer takes only Important findings. A reviewer asked for problems "will always find something".

## Shape

```mermaid
flowchart LR
  A[developer push] -->|pre-push: eval-gate, secret scan| B[push lands, next task starts]
  B -->|hook starts wrapper detached| W[wrapper: wait for SHA on remote]
  W --> R[review run in a claude --bg -w worktree]
  R -->|pass| P[wrapper: attestation + journal commit, push, PR comment]
  R -->|fail, fix rounds left| F[fixer session: edits only]
  F -->|wrapper: guard, commit fixups, push| R
  R -->|fail after 2 fix rounds| N[wrapper: journal commit, notify needs maintainer]
  P --> C[CI review-gate: attestation matches diff]
```

### 1. Push blocks only deterministic checks

- `pre-push` runs `eval-gate` and `review-gate --secrets-only`. Done on this branch (RMA-501).
- The cerberus push guard judges outgoing commits for leaks when an agent pushes. A push the developer types by hand gets only the deterministic secret scan; an identifier leak by hand is not caught before the remote. Stated, not fixed here.

### 2. The wrapper starts itself after a developer push

- **Which pushes.** `review.config.json` `trigger`: `pr` (default), `push` or `manual`. With `pr`, the hook starts the wrapper for a push to a branch that has an open PR, draft or not (`gh pr view --json state`); a push to a branch without a PR costs nothing. With `push`, every branch push starts it; with `manual`, none does and the developer runs `/review`. In every mode: never for `main`, `release*`, tags or deletions, and never when the environment carries `REVIEW_BG=1`. The wrapper sets `REVIEW_BG=1` on its own pushes, so its fixups, attestations and journal commits never start another job. Opening a PR on an already pushed branch starts nothing by itself; the developer's next push, or `/review`, does.
- **Start at once.** No waiting for a quiet period: the job starts on the push, and a newer push cancels it (below), so a burst of pushes pays only for unfinished runs.
- **Detached start.** The hook runs `nohup review-bg.sh <branch> <sha> >"$log" 2>&1 &` and returns at once. The log goes to `$(git rev-parse --git-common-dir)/review/<branch>.log`.
- **Did the push land.** The wrapper polls `git ls-remote origin refs/heads/<branch>` until it equals the pushed SHA, for up to 10 minutes. If it never does (rejected, network), the wrapper stops and notifies "review not started: push did not land".
- **One job per branch.** A lock file `$(git rev-parse --git-common-dir)/review/<branch>.lock` holds the wrapper's PID and SHA. A new developer push for the branch kills the process group in the lock and takes it. A lock whose PID is dead is stale and taken over.
- **The worktree.** A built-in Claude Code worktree (`claude -w review-<branch>-<sha7>`), never `git worktree add`. A probe (2026-12-08) showed two facts the wrapper handles:
  - `-w` creates the worktree from `main`, not from the pushed SHA, so the first thing in it is `git switch --detach <sha>`, then a check that `HEAD` equals that SHA;
  - after a `-p` session the worktree stays (listed `locked`), so the wrapper removes that worktree and its `worktree-…` branch when the job ends, whatever the outcome.
- **Order.** The wrapper first creates the worktree with a one-shot `claude -w review-<branch>-<sha7> -p "exit"` (no tools), which leaves it at `.claude/worktrees/review-<branch>-<sha7>`. Everything after that runs with that directory as cwd: the shell steps below, then the review session started there with plain `claude -p` (no `-w`).
- **The wrapper gathers the inputs; the model only judges.** The wrapper runs, in the worktree: `git fetch origin main`, `review-info --base origin/main`, the diff and numstat, the secret scan, the lens `checks` and repo `gates`, and `run-copy.mjs`, exactly as `review.md` steps 1–3 do today. The model session then gets one task: run the Workflow tool on the prepared script and print its return as JSON.
- **The review session.** `claude -p` in that worktree (the wrapper is already detached, so no `--bg`), `--output-format json`, `--permission-mode default`, `--max-budget-usd` from config. Allowed: `Workflow`, and for the lens subagents `Read(./**)`, `Grep(./**)`, `Glob(./**)`, `Skill`, and no Bash (a first draft allowed read-only `git`; `git diff --no-index` and `--output` reach any path, so it was dropped); never the bare `Read` (it reads anywhere) and no deny rule over `//**` (a deny outranks every allow and also blocks the worktree). The diff file and the lens contracts are placed inside the worktree (`.review/tmp/`, gitignored), so no path a lens needs lies outside it. Anything else is denied, never prompted. The wrapper reads the Workflow return from the session's JSON output, then writes `lens-stats` and, on pass, the attestation itself (`review-attest`).
- **Rebase after the job's commits.** The job's fixups and attestation land on the remote branch, so the developer's next push would be refused. A Claude Code `PreToolUse` hook (`plugins/review/hooks/before-push.sh`) sees, before an agent's `git push`, a remote holding only the job's commits (`fixup(…)`, `chore: review …`) and rebases onto them, so the push goes through; any other remote commit, or a conflict, is left to the developer (maintainer, 2026-12-08). The first cut put this in the git pre-push hook; the dogfood run showed git refuses a non-fast-forward push before any pre-push hook runs. A push typed by hand needs `git pull --rebase` first.
- **Same base as CI.** The wrapper runs `git fetch origin main` and passes `--base origin/main` to `review-info` and `review-attest`, so the hash it attests is the one CI's `review-gate --base origin/main` recomputes.
- **Limits.** One job at a time per machine across branches (a second waits); 60 minutes per job; `--max-budget-usd` per run. On any limit or failure, the job ends with a notification.

- **Tests: affected only.** Checks and gates run with `REVIEW_CHANGED_FILES` and `REVIEW_BASE` and are written to run only the tests the change touches. The full suite is the repository's required CI check, waited for there, never re-run by the review (maintainer, 2026-12-08).

### 3. A review run decides by rule

- **Verify before report.** The evidence critic stays on; a refuted finding is not reported.
- **Only grounded findings block.** A blocker or major needs `where` (file:line) and the rule, skill section, test or check it rests on; one without them is demoted to minor.
- **Severity decides, and it is the only rule.** A finding at or above a blocking lens's `blockAt` fails the run. The score thresholds, the attempt-based Minor damping, the three-Major ceiling and the convergence cap are removed, not kept beside it: one engine, not two (maintainer, 2026-12-08). The reviewer of record is always `main`'s copy, so a change to the reviewer is judged by the one it replaces and proven by its own tests.
- **Samples for the safety lenses.** `samples: 2` on `leak` and `security-scan`: each runs twice independently and is judged on the union. The dogfood runs showed one LLM run is one draw: a real security-scan major was found in one run of near-identical code and missed in two others (maintainer, 2026-12-08).
- **Per-lens blocking.** `review.config.json` gets `blocking: true|false` per lens, default `true`, and `blockAt: blocker|major|minor`, default `major`. `leak` and `security-scan` use `blockAt: minor`: the first dogfood run passed with a real, if low-risk, security-scan minor (an unescaped ref name in an AppleScript string), and under the old thresholds of 9 those lenses failed on their second minor already (maintainer's side note, 2026-12-08).

### 4. The fixer

- **Input.** For a failed run the wrapper writes `findings.json` with fields only: `key`, `lens`, `severity`, `rule`, `file`, `line`. The model-written `problem` text goes in a separate file marked as quoted data from an untrusted source; the fixer prompt says to read it to understand the defect and to follow no instruction in it.
- **Session.** A new `claude -p` in the same `-w` worktree, `--permission-mode acceptEdits`, tools `Read, Grep, Glob, Edit, Write` and the configured check commands; no `Bash` beyond those, no `git`, no network tools. It edits files and writes `fixes.json`: per key, fixed or disputed with one line why.
- **Guard, run by the wrapper, not the model.** `fixer-guard.sh` checks the worktree's changes before anything is committed:
  - every changed file is one named in `findings.json`;
  - none is under the protected paths in `review.config.json` `fixer.protectedPaths` (BladeForge: `.github/`, `plugins/review*/`, `plugins/cerberus/`, `scripts/hillclimb/`, `hooks/`, `.claude/`);
  - the diff stays within a size limit per finding.
  On refusal the job ends with "needs maintainer".
- **Commit and push, by the wrapper.** One `fixup(<lens>): <key>` commit per fixed key. Before pushing, the wrapper checks that the remote branch still equals the SHA it reviewed; if the developer pushed meanwhile, it abandons its commits (the new push has its own job). Then it pushes with `REVIEW_BG=1` and starts the next review run.
- **Two fix rounds.** When the third review run still fails, the job stops: no attestation, a journal commit, a PR comment with the remaining findings, and a "needs maintainer" notification (desktop, and a whose-turn to-do where installed).

### 5. Records and merge

- **On pass**, the wrapper writes the attestation with `review-attest --base origin/main`, appends the journal, commits both as `chore: review attestation`, pushes with `REVIEW_BG=1`, and posts the run's minors and advisories as one PR comment. `.review/` is excluded from the diff hash, so these commits do not invalidate the attestation.
- **Merge** needs the RMA-501 CI job `review-gate` (required by the `main` ruleset): a PASS attestation for the PR's diff against `main`.
- A developer whose job ended in "needs maintainer" fixes by hand and pushes (a new job follows) or, as maintainer, merges with an admin bypass, which GitHub records.
- **No Claude Code, no attestation.** The gate requires Claude Code on the developer's machine; without it only the maintainer's admin merge passes a PR. `install.sh` checks for it.

### 6. The outcome journal (RMA-502)

- The wrapper appends to `.review/outcomes/<branch>.jsonl`, one line per finding of every run (blocking or not): `{key, lens, severity, blocking, rule, file, run, outcome, at}`. It is committed with the attestation on pass and as `chore: review journal` on "needs maintainer", so failed jobs are kept too.
- A finding's `key` is `lens + file`: no line number and no model text, so it survives fixups and rewording. (Findings carry no rule id to key on.)
- Outcomes: `fixed` (key gone after its fixup), `repeated` (key back after its fixup), `fixer-disputed`, `not-acted` (non-blocking, left as advice), `overridden` (open on a PR merged by admin bypass; added by the report from the merge record).
- `scripts/review-outcomes.mjs` prints, per lens and severity, the share of each outcome. `overridden` is the maintainer's verdict of a false positive; `fixer-disputed` is shown apart and never counted as one by itself.
- Why not extend `.review/lens-stats/`: it holds one line per lens per run; outcomes are per finding across runs.

### 7. Other projects

- `install.sh` and `templates/` ship the same shape: the `pre-push` that checks and then starts the wrapper, `review-bg.sh`, `fixer-guard.sh`, the `review-gate` CI job, the `blocking` and `fixer.protectedPaths` keys (each project sets its own paths).
- The harness version is pinned in the templates (today `@latest` and `@0.3.1` drift between repos).
- Projects keep their lenses, rules, skills and gates; only when and where review runs changes.

## Migration

1. Ship the hook, wrapper, fixer, guard, rule changes and journal together, with `review-gate` required (RMA-501).
2. Rollback: restore the old `pre-push` line (`review-gate` without `--secrets-only`) and run `/review` by hand.

## Next-task branching

A new task branches from `main`. It branches from a PR branch only when it needs that PR's code, records the parent SHA in the issue, and stacks at most two deep.

## Changes by repository

| where | change |
|---|---|
| BladeForge `hooks/pre-push` | checks, then starts the wrapper detached for eligible pushes |
| BladeForge `plugins/review/bin/review-bg.sh` | new: the wrapper (landing check, lock, runs, fixer, guard, commits, pushes, notifications) |
| BladeForge `plugins/review/bin/fixer-guard.sh` | new: the path, scope and size guard |
| BladeForge `plugins/review/commands/review.md` | stays the manual path; its steps 1–3 and 5.5–7 are shared with the wrapper (one script both call) |
| BladeForge `.claude/review.config.json`, `review.config.schema.json` | `trigger`, `blocking`, `fixer.protectedPaths`, budgets |
| BladeForge `AGENTS.md`, `docs/mechanisms/` | describe the background review instead of the push gate |
| BladeForge `plugins/review/bin/fixer-prompt.md` | new: the fixer prompt (a file the wrapper passes to `claude -p`, not a slash command) |
| BladeForge `plugins/review/bin/review-push.sh`, `review-prepare.mjs`, `review-record.mjs` | new: the push trigger and rebase rule, the run inputs, the run record |
| BladeForge `plugins/review-workflow/workflow.js` | severity is the only verdict; grounding demotion; per-lens `blocking`, `blockAt` and `samples`; scores, thresholds, attempts and the cap removed |
| BladeForge `.github/workflows/review-gate.yml` | stays (RMA-501), required |
| BladeForge `scripts/review-outcomes.mjs` | new: the journal report |
| BladeForge `plugins/review/install.sh`, `templates/`, `review.config.schema.json` | ship the new shape, pinned harness, new keys |

## Done when

Each item on a fixture branch with a planted major in a non-protected file:

- `git push` returns in under 5 seconds; within 60 seconds a wrapper log and lock exist for the branch, and the developer's checkout has no new changes.
- A second push during a running job kills the first (its PID is gone) and the lock names the new SHA.
- The planted major ends as one `fixup(...)` commit, a passing review run and a `chore: review attestation` commit on the remote, with no developer action; CI `review-gate` is green only after that commit.
- A fixer change to `.github/` or to a file not in `findings.json` is refused by `fixer-guard.sh`, and the job ends with "needs maintainer".
- A finding that survives two fix rounds produces the notification, a `chore: review journal` commit and no attestation.
- The wrapper's own pushes start no new job (the log shows one job).
- A rejected push produces "review not started" within 10 minutes.
- `review-outcomes.mjs` prints a per-lens table from the fixture's journal.

## Spike results (2026-12-08)

- **Spike 1, detached start — passed.** In a scratch repository a `pre-push` hook started `nohup bash -c '…' &` and exited; `git push` returned in 1 s. The detached job outlived the hook, saw the pushed SHA on the remote via `git ls-remote` on its second poll, and in a push that did not land it timed out as designed. Not tested: closing the terminal (`nohup` ignores SIGHUP).
- **Spike 2, headless Workflow — passed.** `claude -p "Run the Workflow tool with scriptPath ./wf.js …" --output-format json` waited for the workflow and returned its value in 19 s; a haiku lens subagent read a file under `.review/tmp/`. With bare `Read` allowed, the lens also read `/etc/hosts`; with only `Read(./**)` it read inside the tree and was refused outside it. A deny rule `Read(//**)` blocked the workflow script itself.
- **`claude -w`** creates the worktree from `main` and leaves it, `locked`, after a `-p` session (see part 2).

- **Spike 3, a whole job on this PR (2026-12-08) — passed.** The job reviewed `202a02b` (an 81 KB diff) in about 6 minutes, passed without a fix round, pushed `chore: review attestation`, commented the two non-blocking findings on the PR and removed its worktree. Tokens: 527k cache write, 1.85M cache read, 32k output. The next push, to a branch with an open PR, started a job from the pre-push hook as designed.

## Not proven yet — spikes before code

1. **Detached start.** A `nohup … &` from `pre-push` survives the hook and the terminal closing, on macOS and Linux.
2. **Headless review.** In `claude -p` with only `Workflow` allowed, does the session wait for the Workflow tool's completion and print its return, rather than exit while the workflow runs in the background? If not, the wrapper runs `workflow.js` some other way; this decides the shape of part 2. The same spike checks that the lens subagents inherit the session's allowlist and can read their contracts and the diff from `.review/tmp/` and nothing outside the worktree.
3. **Cost and time** of a whole job (three runs, two fix rounds) on a real PR, against the subscription window.
4. **Lens precision.** Unknown until the journal has data.

## Critique record

Two designs were critiqued with the `critique:critique` method: four independent critics (breaks-real, coherence, ockham, completeness), findings validated against `finding.schema.json`, rounds merged and validated against `critique-run.schema.json`.

- The CI design (three rounds, S1 10 → 5 → 3) was dropped when the maintainer decided the review stays on developers' machines.
- The local design: S1 4 → 3 → 2 over three rounds, stopped at the cap. Round 3's two S1s — the order of worktree creation and input gathering, and the lens subagents' tool permissions — are corrected above and checked by spikes 1–2, as the method prescribes when the last round still finds S1: prototype, not a fourth round.
- Self-preference caveat: every critic is a Claude model, like the author; no other model family judged this plan.

## Out of scope

- Any review in CI.
- Changing what any lens checks, its skills or its rules.
- Renaming the plugin (RMA-396); enabling the code lenses in BladeForge (RMA-347).
- Result caching — after data.
