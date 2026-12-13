---
description: Run the configured reviewer lenses and the secret scan over the branch's diff, in the foreground, print a results table, and on a pass commit the review attestation. The same pipeline the background review runs after a push.
---

**This file IS the gate. Reaching for it through the Skill tool does not fail — it silently runs a
different, built-in reviewer that returns real-looking findings and cannot attest.** The tell is
mechanical: a run that wrote no `.review/lens-stats/<diffHash>.jsonl` was not this command, whatever
it reported, and nothing may merge on it. `review:review` is a one-page redirect to this file.

This is the manual, foreground form of the background review (RMA-16,
`docs/mechanisms/review-background.md` in the marketplace repository). Both run one pipeline: the
scripts in `${CLAUDE_PLUGIN_ROOT}/bin/` gather the inputs and record the run, the Workflow script
`review-workflow/workflow.js` from the marketplace clone judges it. The reviewer is always the
marketplace's `main` copy, never the branch's own: a change to the reviewer is judged by the reviewer
it replaces, and proven by its own tests in CI.

Run every step from the repository under review. Confirm it with `pwd` first: a lens runs `git` in
whatever directory the session is in.

## Step 0 — already green?

Run `node ${CLAUDE_PLUGIN_ROOT}/bin/harness.mjs info`. If `.review/attestations/<hash>.json`
exists for its `hash` with `overall: "PASS"`, this exact diff is already reviewed: say so and stop.

## Step 1 — the inputs

`node ${CLAUDE_PLUGIN_ROOT}/bin/review-prepare.mjs` writes everything under `.review/tmp/` and prints
`{"wf", "hash", "base", "reviewer", "parts"}`:

- the diff and the changed files against the base `review-info` resolves;
- the secret scan — exit 3 means a secret was found: report it and stop, nothing else runs;
- each enabled lens's `checks` and the repository's `gates`, run once, with `REVIEW_CHANGED_FILES`
  and `REVIEW_BASE` in their environment. Tests run only for what the change touches; the whole
  suite is the repository's own required CI check and is never re-run here;
- the run copy of `workflow.js` with every lens's skill texts embedded.

Exit 2 means the review-workflow plugin is not installed: say which path was tried and stop.

## Step 2 — the run

Invoke the Workflow tool with `scriptPath` set to the printed `wf` and no `args`. It runs in the
background and notifies on completion; wait for it. A run that never returns is a failed review.

Write its return value, as JSON, to `.review/tmp/result.json`.

## Step 3 — the record

`node ${CLAUDE_PLUGIN_ROOT}/bin/review-record.mjs --result .review/tmp/result.json --hash <hash> --branch <current branch> --run 1`
writes `.review/lens-stats/<hash>.jsonl`, appends the outcome journal `.review/outcomes/<branch>.jsonl`,
and prints `pass`, `fail` or `broken`.

## The rules the run applies

- A lens **fails** when one of its findings with a `file:line` and evidence is at or above its
  `blockAt` severity (default `major`; `minor` for the safety lenses), or when it ran without one of
  its skills. A blocking-level finding without a location or evidence is demoted one level.
  `blocking: false` makes a lens advisory.
- A lens with `samples: n` is run n times independently and judged on the union of what the runs
  found: one LLM run is one draw, and a defect one draw misses another may see.
- A change over 2 000 changed lines is reviewed in parts of at most 2 000 (`parts`, one
  `diff-part-N.txt` each): every lens runs on every part, and its parts are judged together like
  samples, so a lens fails when it fails in any part.
- Every finding is checked by the evidence critic before it counts; a refuted one does not.
- The deterministic gates and the secret scan refuse the attestation whatever the lenses say.

## Results table

Print first, whatever the outcome: one row per lens in `perAgent` order, then the secret scan, then a
bold OVERALL row.

| # | Lens | Blocker | Major | Minor | Verdict |
|---|------|:-:|:-:|:-:|:-:|
| 1 | docs | 0 | 0 | 1 | PASS |
| - | secret-scan | - | - | - | CLEAN / N found |
| - | **OVERALL** | | | | **PASS / FAIL** |

Then each lens's findings as `severity  where — problem`, then the report's disputed pairs, straight
from the return's `report`, never re-derived.

## On fail

Say the gate is red and stop. This command edits no code. Fix the class of each blocking finding, not
only the cited line, then run `/review` again: every run is a full round.

## On pass, attest at once

Before any other edit, write and commit the attestation:

1. Build `{"<lens>": {"score": N, "verdict": "PASS"}, …}` from `perAgent` and run
   `node ${CLAUDE_PLUGIN_ROOT}/bin/harness.mjs attest '<that JSON>'`.
2. `git add -A .review/ && git commit -m "chore: review attestation"`.

Any edit between the green verdict and this commit changes the diff hash and voids the review.
`.review/` is excluded from the hash, so the attestation commit itself does not.
