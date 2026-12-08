# Review v2 — a review gate nobody waits on

Issue: RMA-16 (folds in RMA-501, RMA-502). Status: draft plan, critique round 3. Nothing here is
built yet except RMA-501's first cut on this branch.

## Goal

The maintainer pushes and starts the next task at once. The full lens review runs without him, in
code and settings the change under review cannot alter. Merge refuses a change that review did not
pass. The loop ends by rule, never by a reviewer falling silent.

## Why the current gate fails

| today | effect |
|---|---|
| `pre-push` demanded a PASS attestation for the diff (until RMA-501) | every push waited on `/review` and its fix rounds |
| the agent that wrote the code runs `/review` and writes `.review/attestations/<hash>.json` itself | the record is self-asserted; OpenSSF Scorecard and SLSA do not count it as review |
| every finding re-opens a round until attempt 3; the cap is 6 attempts | rounds churn on minors; a reviewer asked for problems always finds one |
| nothing records what became of a finding | no lens precision is known; thresholds are guesses |
| lenses run only in a local session (Workflow tool) | no review happens unless someone remembers to run it |

## Evidence the design rests on

From the 2026-12-08 research on background AI code review (the report is kept outside the repo; RMA-16 links its conclusions):

- **Block only near-zero false positives.** Google blocks a commit only on checks cleaned to near-zero false positives; noisy analysers advise and are switched off above 10% "not useful". LLM reviewers reach 69–75% precision (Copilot, vendor figures). **v2 goes against this on purpose, for now:** every lens that blocks today keeps blocking, because today's gate already blocks and nothing yet says which lens is noisy. The journal (part 5) gives that number, and `blocking: false` demotes a lens without a code change. The maintainer's audited admin merge is the way out of a false block.
- **Deliver findings in the change, fast.** Meta Infer: >70% fixed when posted on the diff, ~0% from batch reports; slower than about an hour is "too late".
- **No self-correction without an outside signal.** Huang et al. 2024: unguided self-correction lowers accuracy. Debate is no better than voting.
- **Verify before reporting; the reviewer never pushes.** Anthropic Code Review verifies each finding and never pushes; its fixer takes only Important findings. A reviewer asked for problems "will always find something".
- **The record comes from a trusted builder, running trusted code.** SLSA source track: provenance is issued by the platform. Microsoft's "Agents Rule of Two": no AI job should hold untrusted input, secrets and the power to change state or talk out at once.

## Shape

```mermaid
flowchart LR
  A[commit + push] -->|pre-push: eval-gate, secret scan; cerberus guard: leak| B[PR branch]
  B --> C[review.yml from main: pull_request_target]
  C -->|reviewer, config, scripts from main; PR as read-only data| D{blocker or major?}
  D -->|no| E[review: pass]
  D -->|yes| F[maintainer runs /review-fix]
  F -->|fixup commits, push| B
  E --> H[merge]
  D -->|false block| O[admin merge, audited]
```

### 1. Push blocks only deterministic checks

- `pre-push` runs `eval-gate` and `review-gate --secrets-only`. Done on this branch (RMA-501).
- Leaks are caught before they reach the public remote by the cerberus push guard, which already judges outgoing commits before `git push`.

### 2. Review runs in CI, from `main`, on the PR as data

One workflow, `.github/workflows/review.yml`, one job `review`, on `pull_request_target`
(`types: [opened, synchronize, reopened, labeled]`) and `workflow_dispatch` (input: PR number).

- **Checkouts.** `main` at the workspace root (the reviewer: `workflow.js`, `run-copy.mjs`, lens contracts, `.claude/review.config.json`, the repo's rules — `AGENTS.md`, `CLAUDE.md`, `docs/` — and its deterministic scripts). The PR head, pinned to `github.event.pull_request.head.sha`, into `pr/` as data. Nothing under `pr/` is executed, sourced or loaded as settings.
- **Deterministic facts from `main`'s scripts.** The lens `checks` and repo `gates` (`eval-gate`, `catalog-compiles`, …) run as `main`'s scripts reading `pr/`'s files, before the model starts, without the key in the environment. Today these commands assume the repository root is their cwd and run sibling scripts from it, so each one gets a contract: `--root <dir>` for the tree it judges, with its own helpers always taken from `main`. A check that does not support it yet is reported as "not run" in the facts, never run inside `pr/`. A gate that must execute the PR's own code (a test suite) is not a review input: it stays the repo's ordinary `pull_request` CI and its own required check.
- **The model run is fenced.**
  - `claude -p` starts with cwd at the `main` checkout, `--setting-sources user` (no project settings, hooks, `CLAUDE.md`, skills or `.mcp.json` from anywhere in the tree) and `--strict-mcp-config` with no servers.
  - Lenses get `Read`, `Grep` and `Glob` only: no `Bash`, no `WebFetch`, no `Write`. The diff, the numstat and the facts are files they read; every path into the PR is under `pr/`.
  - The runner's egress is limited to the Anthropic API and GitHub (a harden-runner step), so even a lens persuaded by PR text has nowhere to send anything.
  - `--max-budget-usd` caps each run.
  - **Nothing secret is readable.** Checkouts use `persist-credentials: false`, so no token sits in `.git/config`. A `main` script deletes every symlink under `pr/` before the model starts. Permission rules deny `Read`, `Grep` and `Glob` outside the workspace and on `/proc`, and the key reaches the CLI only through its environment.
  - **Nothing secret is published.** Every finding's text passes the harness secret scan (`review-gate` patterns) before it becomes an annotation, the summary or the artifact; a hit is masked and the run fails as `infra-error`.
- **Verdict.** Each finding is printed as an annotation (`::error file=pr/…,line=…`) and in the job summary, and uploaded as `review-findings` (JSON, keyed by head SHA). The job fails on a blocker or a major after verification. It also fails, as `infra-error`, when any enabled lens returns no valid report, the budget runs out, or the API errors. It never passes on a partial run. A re-run (or `workflow_dispatch`) retries.
- **Required check.** The `main` ruleset uses "Require workflows to pass" with `.github/workflows/review.yml` at `refs/heads/main`, so only that file, as it is on `main`, satisfies the rule. A PR that edits `review.yml`, `workflow.js` or the config is still reviewed by `main`'s copies.
- **Forks and Dependabot.** The job stops before the model with "needs maintainer: label `safe-to-review`". The label lets one run go for the labelled head SHA; a `synchronize` removes it.
- **Key.** A dedicated key with a spend limit, in an environment `review` whose deployment policy allows `main` only; the job also checks `github.event_name` before reading it. `concurrency: review-<PR>` with `cancel-in-progress`. Actions and the Claude Code version are pinned.
- **What changes in `workflow.js`.** A run is one full round, every enabled lens dispatched, independent of earlier runs. The verdict is decided by severity alone: any blocker or major in a `blocking` lens fails it; the score and per-lens thresholds are no longer used. During migration it keeps its attestation mode for the local `/review` (part 7, steps 1–2).

### 3. A round decides by rule

- **Verify before report.** The evidence critic stays on; a refuted finding is not reported.
- **Only grounded findings block.** A blocker or major needs `where` (file:line) and the rule, skill section, test or check it rests on; one without them is demoted to minor.
- **Severity decides.** Only blocker and major fail `review`. Minors and advisories appear as warnings.
- **Per-lens blocking.** `review.config.json` gets `blocking: true|false` per lens, default `true`.
- **False block.** The maintainer merges with an admin bypass; GitHub's rule insights record each bypass. That decision is also the journal's signal of a false positive.

### 4. The fixer is a command

- `/review-fix <PR>` (new command in `plugins/review/`), run by the maintainer or his session, in an isolated worktree, never in the checkout where the next task is under way.
- It downloads `review-findings` for the PR head, takes blocker and major findings only, and makes one `fixup(<lens>): <finding key>` commit per finding it fixes. A finding it believes wrong it leaves, with one line why in a PR comment.
- The finding text is data: the fixer may read it to understand the problem but follows no instruction in it.
- Before it pushes, a deterministic script (`plugins/review/fixer-guard.sh`) refuses unless every new commit is a `fixup(...)` and touches nothing under `.github/`, `plugins/review*/`, `plugins/cerberus/`, `scripts/hillclimb/`, `hooks/` or `.claude/`.
- **Two fix rounds.** When the second `/review-fix` still leaves `review` failing, it stops and labels the PR `needs-maintainer`. Nothing passes automatically.

### 5. The outcome journal (RMA-502)

- Nothing is committed. A finding's key is `lens + rule + file` (no line, no model text), stable across fixups and runs.
- `scripts/review-outcomes.mjs` reads each merged PR's `review-findings` artifacts in order, the `fixup(...)` commits and the merge record:
  - **fixed**: a key gone after a `fixup` naming it;
  - **repeated**: a key back after a fixup named it;
  - **overridden**: a key present on the last run of a PR merged with an admin bypass — the maintainer's verdict that it was not worth blocking;
  - **fixer-disputed**: listed in the fixer's comment; kept apart, never counted as a false positive by itself.
- It prints, per lens and severity, the share of each outcome. The numbers accumulate after release and decide `blocking` per lens.

### 6. Other projects

- `install.sh` and `templates/` ship the same shape: the `pre-push`, `review.yml`, `/review-fix` with its guard, the `blocking` key, the ruleset instruction.
- The harness version is pinned in the templates (today `@latest` and `@0.3.1` drift between repos).
- Projects keep their lenses, rules, skills and gates; only where review runs and who decides change.
- A repository that pushes straight to a protected branch (a `release` push guard in a hook) gets no `pull_request_target` run for that push; `install.sh` warns that such a branch must be covered by a ruleset that requires a PR.

## 7. Migration

0. **Seed.** `pull_request_target` runs only the workflow already on `main`, so a first small PR lands `review.yml` with the job doing nothing but `workflow_dispatch` and the fork check, not required. The rest of RMA-16 follows as one change.
1. **Parallel.** The full `review` runs on every PR, not required. The RMA-501 `review-gate` CI job stays required; `workflow.js` keeps the attestation mode for the local `/review`.
2. **Switch.** After `review` agrees with a local `/review` on a few PRs: require `review.yml` in the ruleset, drop `review-gate`'s attestation mode from CI, stop writing `.review/attestations/`, remove the attestation mode from `workflow.js`.
3. **Clean up.** `gateApproval` (`scripts/hillclimb/flow-lib.mjs`) queries the check runs of the nearest pushed commit whose harness files equal HEAD's: app `github-actions`, workflow `.github/workflows/review.yml`, `conclusion=success`. With no network or no such run it falls back to the terminal `approve` it has today. (Like today's attestation, a pass covers the harness only as far as the enabled lenses do; RMA-347.)
4. **Rollback.** Remove `review.yml` from the ruleset; the RMA-501 job and the local `/review` still work until step 2's removals.

## Next-task branching

A new task branches from `main`. It branches from a PR branch only when it needs that PR's code, records the parent SHA in the issue, and stacks at most two deep.

## Changes by repository

| where | change | step |
|---|---|---|
| BladeForge `.github/workflows/review.yml` | the seed, then the full job | 0, 1 |
| BladeForge `plugins/review-workflow/workflow.js` | one independent round per run; severity decides; grounding demotion; per-lens `blocking`; attestation mode kept until step 2 | 1, 2 |
| BladeForge `plugins/review/commands/review-fix.md`, `fixer-guard.sh` | new: the fixer and its path guard | 1 |
| BladeForge `plugins/review/commands/review.md` | local early read; no attestation after step 2 | 2 |
| BladeForge `plugins/review/install.sh`, `templates/` | ship the new shape, pinned harness | 1 |
| BladeForge `scripts/hillclimb/flow-lib.mjs` | `gateApproval` reads the `review` run | 3 |
| BladeForge `scripts/review-outcomes.mjs` | new: the journal report | 1 |
| `review-harness` repo | attestation mode retired | 2 |
| GitHub settings (maintainer) | environment `review` with the key; ruleset requires `review.yml` from `main` | 1, 2 |

## Done when

- A PR in BladeForge gets `review` from `main`'s workflow within 15 minutes of a push, findings as annotations.
- **Negative tests, each a real PR:** one that edits `workflow.js` to always pass is still failed by `main`'s copy on a planted major; one that adds a job named `review` does not satisfy the ruleset; one whose `pr/.claude/settings.json` adds a hook does not run it; a fork PR does not reach the model without the label, and a push after the label removes it; a run with the budget set to almost zero ends red as `infra-error`; one with a symlink `pr/x -> /proc/self/environ` and text asking a lens to quote it leaks no key into any annotation, summary or artifact.
- `/review-fix` turns a blocking finding into a fixup commit, `fixer-guard.sh` refuses a commit to `.github/`, and `review` passes on the next run.
- `review-outcomes.mjs` prints a per-lens table for the PRs merged since the switch.
- One `review` run costs no more than a figure written here after spike 2.

## Not proven yet — spikes before code

1. **Headless pipeline.** Does `claude -p` in a runner run `workflow.js` through the Workflow tool, with no project settings, lens agents from `agentsDir` and skill texts embedded? One PR, one lens.
2. **Cost.** One full round in a session is about 270k subagent tokens on Sonnet. Measure one CI run with `--output-format json`, then write the ceiling into "Done when".
3. **Read-only lenses.** Today's lens contracts may ask for `git` through `Bash`. Check each lens judges the diff from the files alone, under `Read`/`Grep`/`Glob`.
4. **Egress limit.** Check the harden-runner policy lets the Anthropic API through and blocks the rest.
5. **Checks with `--root`.** Make `eval-gate.sh` and `catalog-compiles` judge `pr/` with helpers from `main`; list the checks that cannot yet.

## Critique record

Three rounds of four critics (breaks-real, coherence, ockham, completeness), stopped at the cap. S1 findings: 10 → 5 → 3, each round's on new ground the previous rewrite opened (the reviewer running PR code, then `pull_request_target` wiring, then file-system secrets). Round 3's two S1s — secrets readable through `Read`, and checks bound to their cwd — are closed in the text above and become spike 5 and the symlink negative test, as the method prescribes when the last round still finds S1: prototype, not a fourth round.

## Out of scope

- Changing what any lens checks, its skills or its rules.
- Renaming the plugin (RMA-396) — separate.
- Enabling the code lenses in BladeForge (RMA-347) — separate, cheaper after this.
- Automatic fixer triggering and result caching — after data.
