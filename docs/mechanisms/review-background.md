# Mechanism: the background review

The full lens review runs on the developer's machine after a push, without the developer waiting on
it. Merge needs the attestation it writes. Plan and decisions: [docs/plans/review-v2.md](../plans/review-v2.md) (RMA-16).

## The arrangement

| piece | role |
|---|---|
| `hooks/pre-push` (here), `plugins/review/templates/husky-pre-push` (other projects) | `eval-gate` (here only) and the secret scan block the push; then `review-push.sh` |
| `plugins/review/bin/review-push.sh` | per pushed branch: if `trigger` allows, starts `review-bg.sh` detached and returns |
| `plugins/review/hooks/before-push.sh` (Claude Code `PreToolUse` on `Bash`) | before an agent's `git push`: when the branch's remote holds only the background review's own commits (`fixup(…)`, `chore: review …`), rebases onto them so the push is not refused. A git pre-push hook cannot do this — git refuses a non-fast-forward push before it runs the hook. A push typed by hand needs `git pull --rebase` first |
| `plugins/review/bin/review-bg.sh` | the job: waits until the pushed SHA is on the remote, takes the per-branch lock (a newer push stops the older job) and the machine queue, creates a built-in `claude -w` worktree and moves it to the SHA, then loops review run → fix round, at most two fix rounds; removes the worktree at the end |
| `plugins/review/bin/review-prepare.mjs` | the inputs of one review run, as `/review` steps 1–3: `review-info`, diff, secret scan, lens `checks`, repo `gates`, `run-copy.mjs`; everything under `.review/tmp/` (gitignored) |
| the reviewer of record | always the marketplace clone's `main` copy of `review-workflow/` and the lens contracts, never the branch's own: a change to the reviewer is judged by the reviewer it replaces, and proven by its own tests in CI. Before each run `review-prepare.mjs` fetches the clone and fast-forwards it when it is clean and on `main`, as `/plugin marketplace update` would; otherwise it warns. The job's log names the reviewer's SHA for every run |
| `plugins/review/commands/review.md` | the same pipeline in the foreground: `review-prepare.mjs`, the Workflow tool, `review-record.mjs`, then the attestation |
| the review session | `claude -p` that only runs the Workflow tool on `.review/tmp/wf.js`; lenses may use `Read(./**)`, `Grep(./**)`, `Glob(./**)`, `Skill` and read-only `git` |
| `plugins/review/bin/review-record.mjs` | writes `.review/lens-stats/<hash>.jsonl`, appends `.review/outcomes/<branch>.jsonl`, and writes the fixer's `findings.json` (fields) and `problems.md` (model text, quoted as untrusted) |
| the fixer session | `claude -p` with `plugins/review/bin/fixer-prompt.md`, edit tools only inside the worktree; writes `fixes.json` |
| `plugins/review/bin/fixer-guard.sh` | before any commit: every changed file is named by a finding, none is under `.review/` or `fixer.protectedPaths`, and the edit is within `fixer.maxLinesPerFinding` per finding. Its list of findings is the wrapper's copy outside the worktree, taken before the fixer runs, because the fixer can write anything inside it |
| `.github/workflows/review-gate.yml` | on a PR: a PASS attestation must exist for the PR's diff against `main` |
| `scripts/review-outcomes.mjs` | per lens and severity: fixed, repeated, fixer-disputed, open, advice |

## Rules

- **The job clears the git hook environment first.** Git runs hooks with `GIT_DIR` and related variables set; inherited by the detached job, they made its git commands act on the pushing checkout instead of the job's worktree (a dogfood run detached the developer's HEAD). `review-bg.sh` unsets them before anything else.
- **The job does not read the developer's checkout after it starts.** It copies its own scripts into `<git-common-dir>/review/run.<pid>/` (not the workflow dir: `run-copy.mjs` finds skill texts by the layout around it) and reads `.claude/review.config.json` from the worktree of the commit it reviews. A second dogfood run failed when another session switched the checkout's branch mid-job and the guard script vanished; it failed closed, as designed.

- **Tests: affected only here, the full suite in CI.** A check or gate in `review.config.json` runs with `REVIEW_CHANGED_FILES` (a file listing the changed paths) and `REVIEW_BASE`, and should run only the tests the change touches, e.g. `vitest related $(cat "$REVIEW_CHANGED_FILES")`. The whole suite is the repository's own required CI check; the review never runs it on the developer's machine.

- **Verdict** (the only rule since RMA-16; scores, thresholds, attempts and the convergence cap are gone): a lens fails only on a finding at or above its `blockAt` that has a `file:line` and evidence; one without them is demoted one level. `blocking: false` makes a lens advisory. `blockAt` sets the lowest severity that fails a lens (default `major`); `leak` and `security-scan` use `minor`, so every finding of theirs blocks and goes to the fixer, as their score thresholds of 9 did before. In any other lens a minor never fails a run.
- **Samples** (`samples: n` per lens): the lens runs n times independently and is judged on the union of what the runs found, deduplicated by location. `leak` and `security-scan` use 2: on this repository a security-scan major appeared in one run and not in two others on nearly the same code, because one LLM run is one draw.
- **Trigger** (`trigger`): `pr` starts a job for a push to a branch with an open PR, `push` for every branch push, `manual` never. Never for `main`, `release*`, tags, deletions, or a push carrying `REVIEW_BG=1` (the job's own).
- **Pushes by the job** happen only when the remote branch is still an ancestor of the job's head; if the developer pushed meanwhile, the job stops and the newer job takes over.
- **End states**: a pass commits `chore: review attestation` and posts minors and advisories as one PR comment; two failed fix rounds commit `chore: review journal`, label the PR `needs-maintainer`, comment the remaining findings, and notify; any other stop (push never landed, secret found, no result, time or budget limit, guard refusal) notifies and writes no attestation.
- **Trust**: the attestation is written by the developer's own machine; the gate trusts the team (see the plan's "Decided").

## Change trigger

Editing anything under `plugins/review/bin/` or `plugins/review/hooks/`, `hooks/pre-push`, the templates, or the `verdict`, `trigger`, `budget` and `fixer` config keys updates this page in the same PR.
