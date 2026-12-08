---
description: Run the configured pre-push reviewer lenses + secret scan over the cumulative diff via the review-workflow script, always print a results table, and on all-pass write the review attestation.
---

**This file IS the gate. Reaching for it through the Skill tool does not fail — it silently runs a
different, built-in reviewer that returns real-looking findings and cannot attest.** The tell is
mechanical: a run that wrote no `.review/lens-stats/<diffHash>.jsonl` was not this command, whatever
it reported, and nothing may merge on it. `review:review` is a one-page redirect that says only this
and points back here; it is not a second copy of these steps.

Run the mandatory pre-push review. The harness is the published `bladeforge-review-harness` package, invoked via `npx` — nothing is vendored in the repo. Lens dispatch, scoring, and the eight-criterion gate live in a separate Workflow script, `review-workflow/workflow.js`; this command resolves everything that script needs, invokes it, and persists whatever it returns. The script itself reads nothing and writes nothing.

First gather inputs with ONE call: `npx -y -p bladeforge-review-harness@latest review-info` → JSON `{ base, hash, config }` (the base ref, the current diff hash over `base..HEAD`, and the merged review config).

## Step 0 — short-circuit on an unchanged diff

Read the branch's attestation FIRST, so an unchanged diff never pays for a full re-run. Using `hash` from review-info, read the content-addressed `.review/attestations/<hash>.json` (committed on the branch by a prior PASS):

- **Already green** — attestation exists, `overall` is `PASS`, and its `diffHash` equals the current hash → this exact change set is already reviewed. Run only the secret scan (step 2); if clean, print the results table from the stored `perAgent`, state the gate is green, and STOP — do not invoke the Workflow script.
- **Anything else** — no attestation, `overall` was `FAIL` last time, or the hash differs → proceed to step 1. Whether the round is FULL or DELTA is decided by `priorPerAgent`, per the round shape below: a first look at a change set is full, a round following a FAIL you have just fixed is delta.

## The round shape: one lens at a time, then one full run

**A round dispatches only the lenses that failed the previous one.** Pass `priorPerAgent` and the
script carries every prior PASS forward, provisionally, and re-judges only what was red. Drive that
lens green, then the next, then pay for ONE full round — and only that full round can attest.

Why, measured: a five-lens round costs roughly 820k subagent tokens. Three rounds where a single lens
failed each time spent 2.4M re-judging four lenses that had already passed. The delta round is a fifth
of the price for the same guarantee, because the guarantee lives in the final full round rather than in
repeating every round.

**A carried verdict can never be attested.** The script refuses on its own — `attest` is false while
any entry is `carried`, however green the table looks — and the report names which lenses were carried.
So the cheap rounds cannot leak into the record: an attestation always rests on every enabled lens judging one
diff.

**Two things make a round full**, and both are about not trusting a stale verdict: omitting
`priorPerAgent`, which is what you do deliberately for the final round; and a lens present in
`config.agents` that `priorPerAgent` does not name, which is dispatched rather than assumed passing.

**A changed diff does NOT reset the delta.** It resets the `round` COUNTER — the per-hash clock; `attempt`, the cumulative one, is what damps Minors —
but the prior verdicts stay usable, because fixing a docs finding does not un-pass the security lens.
That is the point: fixing findings changes the hash every time, so a rule that discarded prior verdicts
on a hash change would make every round a full round. The final full round is what covers the risk that
a fix in one place broke another lens's concern.

## Step 1 — resolve the base and the change set

Base = `base` from review-info. Then:

- `git diff <base>..HEAD` — the full diff. If it is empty, tell the user there is nothing to review and stop.
- `git diff --numstat <base>..HEAD` — reshape each line into `{ path, added, removed }`. This list becomes `changedFiles`.
- Write the full diff text to a file and keep its path — a diff is too large to pass as an inline argument, and this path becomes `diffPath`.

## Step 2 — secret scan

Run the deterministic secret scan over the SAME change set: `npx -y -p bladeforge-review-harness@latest review-gate --secrets-only --base <base>`. Capture any secret findings — they BLOCK regardless of the lens scores, on every round.

## Step 2.5 — machine facts, once per round

A lens's config may carry a `checks` array: `[{ "name": "...", "command": "..." }]`. These are the
DETERMINISTIC half of that lens's subject — a paired-doc gate, a typecheck, anything a command proves
in seconds that the lens would otherwise spend judgment calls re-deriving. Measured before this
existed: one docs lens spent 25 tool calls, most of them re-proving what the repo's own `docs-check`
script had already decided.

For each enabled lens with a non-empty `checks`, run each command once, over the SAME change set,
capturing the exit code and the LAST 60 lines of combined output. Build
`machineFacts = { "<lens>": [{name, command, exitCode, output}] }` and pass it in step 3. No lens
configures checks → pass `machineFacts: null` and skip this step entirely.

Two rules, both load-bearing:

- **Run them ONCE, here — never inside a lens.** The whole point is that the fact is computed one
  time and handed to the judge; a lens re-running them is the waste this step removes, and the prompt
  the script builds tells the lens so.
- **A failing check is a fact, not a gate.** Its FAIL goes to the lens as evidence to weigh and cite;
  it does not block the run by itself. The lens decides severity — that is the judgment half.

## Step 2.6 — deterministic gates, once per round

Read the top-level `gates` array straight from `.claude/review.config.json` — `review-info` normalizes
the config and does not surface `gates` yet, so take it from the file, not from the `config` object
review-info returned. Its shape: `[{ "name": "...", "command": "..." }]`. A gate is the
opposite of a `check`: it is an **external oracle** — the repo's own `eval-gate`, a typecheck, the tests
the change touches, a mutation run — whose nonzero exit **REFUSES the attestation outright**, exactly like the secret
scan, regardless of how green every lens is. This is the layer that stops the review gate from
attesting a diff the deterministic pre-push / CI gate then rejects: the review runs the SAME oracle the
push runs, so the two can no longer disagree.

For each gate, run its command once, over the SAME change set, capturing the exit code and the LAST 60
lines of combined output. Run every check and gate with `REVIEW_CHANGED_FILES` (a file listing the
changed paths) and `REVIEW_BASE` in its environment, as `plugins/review/bin/review-prepare.mjs` does.

**Tests: only what the change touches.** A gate or check that runs tests runs the affected ones
(e.g. `vitest related $(cat "$REVIEW_CHANGED_FILES")`), never the whole suite. The whole suite is the
repository's own required CI check; the review waits for it there and never re-runs it locally
(RMA-16). A gate whose own scope is already the change, like `eval-gate`, runs as it is. Build `gateResults = [{name, command, exitCode, output}]` and pass it in step 3. No
`gates` in the config → pass `gateResults: null` and skip this step. A gate that fails BLOCKS on every
round, including the final full round — never attest over a red gate.

The line between the two: a `check` is that lens's evidence (soft, judged); a `gate` is the run's oracle
(hard, deterministic). eval-gate belongs in `gates`, not a lens's `checks`.

## Step 3 — build the args and invoke the Workflow script

Build the following object. This is the whole contract: exactly twelve keys, flat, no nested quoted keys — the shapes belong in the table beside it, not in the block itself. Write it to a file WITHOUT `skillTexts`, then run `node <review-workflow dir>/run-copy.mjs --args <that file> --agents-dir <agentsDir> --config <the project's .claude/review.config.json> --out <a scratch path>.js`: it reads every lens's skills itself, adds `skillTexts`, and writes a copy of `workflow.js` with the whole object embedded. Invoke the `Workflow` tool with that copy as `scriptPath` and no `args`. Why a copy: `skillTexts` carries each lens's SKILL.md whole, about 110 KB in this marketplace, and pasting it into the call cost about 28k output tokens a round (RMA-418). A nonzero exit from `run-copy.mjs` means a configured skill has no readable `SKILL.md`: stop and fix the config or the checkout.

```json
{
  "base": "<base ref>",
  "hash": "<diff hash>",
  "round": 1,
  "attempt": 1,
  "changedFiles": "<see table below>",
  "diffPath": "<see table below>",
  "config": "<see table below>",
  "agentsDir": "<see table below>",
  "machineFacts": "<see table below>",
  "gateResults": "<see table below>",
  "priorPerAgent": null,
  "skillTexts": "<see table below>"
}
```

| key | how `/review` resolves it |
|---|---|
| `base` | the base ref the run is measured against (step 1) |
| `hash` | the diff hash, from `review-info` |
| `round` | the round counter — 1 for a diff hash `/review` has not attempted before; incremented by one each time `/review` re-invokes the script against the SAME hash after a FAIL; reset to 1 the moment the hash changes. This is the per-hash clock and it deliberately resets on a fix; the Minor damper reads `attempt`, below |
| `attempt` | the CUMULATIVE re-review count for THIS BRANCH, and unlike `round` it does NOT reset when a fix changes the hash. Resolve it from the branch's own hash files under `.review/lens-stats/` (step 5.5): `attempt` = the number of `.review/lens-stats/<hash>.jsonl` files the branch ADDED over the base (`git diff --name-only --diff-filter=A <base>..HEAD -- .review/lens-stats/`) + 1 (this run). None yet → `1`. Counting the whole store instead is the defect this sentence replaces: the store merges to `main` and carries every merged branch's history, so a fresh branch once started at attempt 13 — the Minor damper on from its first round and the convergence cap one red round away. It is what makes the cap real: a review whose every fix resets `round` would never converge, but `attempt` counts the fix-and-re-review cycles the branch has actually spent, so the gate can stop after enough of them |
| `changedFiles` | `git diff --numstat <base>..HEAD`, reshaped to `[{path, added, removed}]` (step 1) |
| `diffPath` | the file `/review` wrote in step 1 holding `git diff <base>..HEAD`; the lens prompts the script builds name this path, and each lens reads it itself |
| `config` | the loaded config from `review-info` |
| `agentsDir` | the ABSOLUTE directory holding `review-<lens>.md`, resolved by `/review` alongside `workflow.js` in step 3 — the `agents/` sibling of whichever `plugins/review/` won there. The script cannot resolve it: it reads nothing, by design. Passing a relative path instead is the defect this key exists to close (see below) |
| `machineFacts` | the results of step 2.5's per-lens checks, `{"<lens>": [{name, command, exitCode, output}]}` — `null` when no lens configures any. Computed by `/review`, once per round; the script only renders them into the lens prompts |
| `gateResults` | the results of step 2.6's deterministic gates, `[{name, command, exitCode, output}]` — `null` when the config declares no `gates`. Computed by `/review`, once per round; a gate with a nonzero `exitCode` makes the script refuse the attestation outright (like the secret scan), whatever the lens verdicts. This is the review↔pre-push convergence: the review runs the same oracle the push runs |
| `skillTexts` | added by `run-copy.mjs` (the same reader as `node <review-workflow dir>/skill-texts.mjs --agents-dir <agentsDir> --config <the project's .claude/review.config.json>`), never written by hand: for every skill an enabled lens names, its `SKILL.md` path and whole text, which the script puts into that lens's prompt. A lens whose skill has no text here FAILS and the gate does not attest. A nonzero exit means a configured skill has no readable `SKILL.md`: stop and fix the config or the checkout, never run the round without it. See review-workflow README § Skill texts (RMA-395) |
| `priorPerAgent` | the `perAgent` array this command received on the previous round — this is what makes the round a DELTA, dispatching only the lenses that failed. Pass it WHOLE, findings included: a re-dispatched lens is prompted to verify its own prior findings rather than cold-review the diff again, which is where repeat rounds mint noise. Pass `null` for the final, attestable full round. It survives a hash change on purpose (see the round shape above): a fix that changes the diff does not un-pass an unrelated lens |

**Launch from the repository under review.** A lens runs in whatever working directory the session's
shell holds when the Workflow starts — the script passes no repository path, by design. `cd` into the
repository and confirm it with `pwd` in the same command before invoking the script. Measured: a
session that had just merged a sibling repository launched the next gate without moving, and the docs
lens ran `git` in that other checkout, found its attested commit, and returned a Major against a diff
that was not stale — the whole round void.

Resolve `workflow.js` before calling anything. Two layouts hold it, and a single relative hop from `${CLAUDE_PLUGIN_ROOT}` reaches neither — that path points at the versioned install cache, `…/cache/<marketplace>/review/<version>/`, whose sibling directory is another version of `review`, not another plugin. Try these in order and use the first that exists:

1. `~/.claude/plugins/marketplaces/<marketplace>/plugins/review-workflow/workflow.js` — the marketplace clone. It holds the whole repository, so the two plugins really do sit side by side here, and `/plugin marketplace update` keeps it current. Take `<marketplace>` from the plugin id in the project's `.claude/settings.json` — the part after `@` in `review@<marketplace>`.
2. `${CLAUDE_PLUGIN_ROOT}/../../review-workflow/<version>/workflow.js` — the install cache, two hops up and a version segment down. Take the highest version present.

**Resolve `agentsDir` in the same step, from the same winner.** The lens contracts sit in `plugins/review/agents/`, the sibling of `review-workflow` in layout 1 and a sibling version tree in layout 2. Pass the ABSOLUTE path, and never a relative one.

Why this is a key rather than something the script derives: a lens's working directory is the PROJECT repository, where no `plugins/review/agents/` exists. Handed the relative path, three lenses in one measured round went hunting for their own contract and landed in three different places — one in the marketplace clone, one in the install cache at an OLDER version, and one at a path that does not exist. That last lens judged the diff with no contract at all and returned PASS 10. Two of the three were judging against different editions of the same rules, and nothing reported either fact.

**Not-installed fallback.** If neither resolves, the `review-workflow` plugin is not available. Say so plainly, name both paths you tried, and stop — do not fall back to dispatching lenses by hand. A hand dispatch cannot force the response schema the way the script does, and an unforced dispatch is exactly the failure this script exists to close off.

## Step 4 — wait for the run

The `Workflow` tool runs in the background and notifies `/review` on completion; it does not return synchronously. `/review` waits for that notification before reading any result.

**A run that never returns is a failed review.** No attestation gets written, nothing beyond what had already printed is shown as a results table, and `/review` states which lenses, if any, had already reported before the run stopped — the failure is named, not left silent.

## Step 5 — consume the return

The script hands back exactly `{ attest, capReached, refusedCriterion, failedLenses, failedGates, perAgent, report }` and nothing else.

- Print `report` verbatim. It already carries the per-lens lines, the disputed pairs, the deferred Majors and Minors, the untouched-set section, and — when the run earned one — the below-floor notice or the deterministic-gate notice. `/review` builds no notice of its own: the one line inside `report` is the only one printed, because two authors reading the same config would print it twice.
- Build the results table (below) from `perAgent`.
- `attest` is `true` only when **every** gate opened: no lens failed its threshold, all eight criteria passed, and no deterministic gate came back red. The three answer different questions — the lens verdicts decide whether the change passes review, the criteria decide whether the run's own output is honest and well formed, and the gates decide whether the repo's own deterministic oracle (eval-gate, typecheck, the suite) accepts the diff. A blocker reported in the correct shape violates no criterion, which is exactly why the verdicts have to be checked separately.
- When `attest` is `false`, say which gate refused and go to step 6. `failedLenses` is non-empty when a lens did — name each one as `<lens> <score>/<threshold>`, with its blocker count when it has one. `refusedCriterion` is the number, 1 through 8, when a criterion did. `failedGates` is non-empty when a deterministic gate did — name each as `<gate> (exit <code>)`; this is the case the review used to MISS, attesting a diff the pre-push gate then rejected, so treat a red gate as final. Any of the three can be set; report all that are. Never read a `null` `refusedCriterion` as a pass — check `attest` itself. A run can also refuse with all three empty — that is the zero-lens case: `config.agents` was empty or every lens was disabled, so the run judged nothing and cannot attest. The `report` names it (`NO ENABLED LENS`); fix the config, do not loop.
- **`capReached` — the convergence stop.** When `true`, the branch has spent its budget of re-review cycles (see `attempt`) and the gate is still red. Do NOT invoke another round: print the `report` (it carries the `CONVERGENCE CAP REACHED` notice and every remaining finding) and hand the decision to the human — fix the remaining findings decisively, file them to the backlog, or make the deliberate call to override. `capReached` never means attest; it means the automatic per-finding loop stops here so a person decides, instead of grinding on round after round.

**The script decides; `/review` persists.** `attest`, `refusedCriterion`, `failedLenses`, `failedGates`, `perAgent`, and `report` are a verdict, not a write — the script touches no disk anywhere in its run. Step 7 below is the only step in this whole system that writes and commits an attestation.

## Step 5.5 — the uniqueness log

After every run, append one line per DISPATCHED lens to `.review/lens-stats/<diffHash>.jsonl` — one
file per judged hash, created on the hash's first round, appended to by its later rounds (create the
directory if absent):

```json
{"at":"<ISO timestamp>","hash":"<diffHash>","round":N,"lens":"docs","verdict":"PASS","score":9,"findings":2,"unique":1,"refuted":0}
```

`findings` and `unique` come straight off that lens's `perAgent` entry (`findingsTotal`,
`findingsUnique`); `refuted` is its findings carrying a `refuted` marker. Skip carried entries — they
judged nothing.

This log is the non-redundancy record: over enough rounds it answers "does this lens ever say
anything nobody else says" with a number instead of a feeling. The decision to trim or keep a lens is
made FROM THIS FILE after tens of rounds — never from one round, where a quiet lens may simply have
had no subject in the diff. Read it across hashes with `cat .review/lens-stats/*.jsonl`. The store rides
in the same `git add -A .review/` the attestation commit already does, so it accumulates on the branch
without its own commit.

One file per hash is not a filing preference: two branches never judge the same diff, so they never
touch the same path, and the store merges without a conflict. Its predecessor was one
`.review/lens-stats.jsonl` every branch appended to — a textual conflict on every merge of `main` into
a branch, measured — and the `attempt` count read that whole file, history of every merged branch
included (see the `attempt` row). Where the old file exists it stays as an archive: nothing appends
to it any more, and `.review/lens-stats.jsonl merge=union` in `.gitattributes` covers the branches
created before the switch, which still append to it until they merge.

## Rules the run must satisfy

**The round rule — counted in ATTEMPTS.** The first two attempts on a branch score normally and open on any Blocker, Major, or Minor. From the third attempt, a Minor is still reported, still recorded in `report`, and still filed, but it deducts nothing and re-opens nothing — only a Blocker or a Major still moves a score or forces another round, and at most three Majors carry into the fix round (the rest are listed as deferred-this-round, never dropped). The clock is `attempt`, the cumulative fix-and-re-review count from the branch's hash files under `.review/lens-stats/`, not `round`: `round` resets to 1 on every fix, so a rule keyed on it never damped anything — measured, eight attempts on one docs-only change set, each red round two or three fresh Minors of one class. The scoring formula, applied once per lens inside the script: `10 − 20×blocker − 3×major − 1×countedMinor`, where `countedMinor` is every Minor in attempts 1 and 2 and zero from the third attempt onward.

**The full-run rule.** A full run of every enabled lens precedes every attestation, and it is that run — never a mix of runs against different diffs — that gets attested. A delta round may carry a prior PASS forward to save re-judging it, but the script marks it `carried` and refuses to attest while any entry is; the final round, run with `priorPerAgent` omitted, is the attestable one.

**The delta rule.** After a FAIL, the next invocation passes `priorPerAgent` and re-runs ONLY the failed lens(es). Repeat until a delta round comes back clean, then run once with `priorPerAgent` omitted — that full round attests. Never attest a round whose `perAgent` holds a `carried` entry; the script already refuses, and this states the same rule where a reader looks for it.

**The reconcile duty.** `/review` groups the findings in `report` by `where` and treats a location where two lenses reached opposite conclusions as disputed rather than silently picking one. A lens proposes no remedy for its own finding — deciding what to do about it is `/review`'s job.

## Results table

Print this FIRST, whatever the outcome — one row per lens in the `perAgent` array, `craft` first, then the rest in the order the config lists them, then a secret-scan row, then a bold OVERALL row. **A row whose entry has `carried: true` is marked `PASS (carried)`** — it was not re-judged this round, and a reader who cannot see that would take a delta round for a full one:

| # | Lens | Score | Threshold | Verdict |
|---|------|:-----:|:---------:|:-------:|
| 1 | craft | 9 | 7 | PASS |
| 2 | architecture | 8 | 8 | PASS |
| 3 | tests | 7 | 7 | PASS |
| 4 | docs | 8 | 8 | PASS |
| 5 | security | 9 | 9 | PASS |
| 6 | *(any further lens the config names)* | ... | ... | PASS / FAIL |
| - | secret-scan | - | - | CLEAN / N found |
| - | **OVERALL** | - | - | **PASS / FAIL** |

On a migrated config that names only the five default built-ins, dispatched as `review:review-<name>` — `review:review-craft` for the merged lens. A config naming a further agent gets a further row scored the same way as the rest; if no `plugins/review/agents/review-<name>.md` file backs that name, the dispatch itself fails and the row reads FAIL, never PASS.

Then a **Recommendations** section: for each lens with any findings, list each as `severity  where - problem` with its `scenario`, grouped by lens. Then **Disputed**, **Deferred Majors**, **Deferred Minors**, and **Advisories** sections — all pulled straight out of `report`, never re-derived, since the script's own gate criterion 8 already checked `report` for completeness.

## Step 6 — on FAIL

State plainly that the gate is RED, then stop. Do not write an attestation and do not edit code — the lenses and the script both report only.

**If `capReached` is `true`, the loop ENDS here — do not invoke another round.** The branch has spent
its re-review budget with the gate still red; a person decides now (fix decisively, backlog, or
override), per step 5. The rounds below are for a still-red gate that has NOT hit the cap.

**Fix the CLASS, not the citation.** A lens cites two lines; the defect is usually a class — a retired term left in five other sentences, a count typed by hand where a script should compute it, a generated copy (an inlined fallback, a standalone bundle) not regenerated from its source. Before the next round, grep the whole change set for the term, recompute every number of the same kind from its data, regenerate every derived copy — and where the repository ships a consistency script, run it and wire it as a `checks` entry on the docs lens so the next round receives the fact instead of hunting for it. A fix that touches only the cited lines buys exactly one more round: the eight-attempt run above found the next two instances every time.

The next `/review` invocation is the next round, and it is a DELTA: rebuild `args` with `round`
incremented by one and `priorPerAgent` set to **this run's `perAgent`**, then invoke the script again
from step 3. It dispatches only what failed. Keep passing `priorPerAgent` across rounds — including
across the hash changes that fixing findings causes — until a delta round returns every lens green.
Then run ONE more time with `priorPerAgent` omitted; that full round is the attestable one.

A changed diff resets `round` to 1 (the per-hash clock) and leaves `priorPerAgent` alone.
`attempt`, though, keeps climbing — re-derive it from the hash files the branch added under
`.review/lens-stats/` each round (step 3), so the cap counts fix-and-re-review cycles that a `round` reset would otherwise
hide.

## Step 7 — on PASS, attest immediately

Writing and committing the attestation is the IMMEDIATE next action once `attest` is `true` — do it FIRST, before ANY other edit. **Never touch code between a green verdict and the committed attestation.** Any edit — even fixing a reported finding — changes the diff hash and VOIDS the review, forcing a re-run; address findings only AFTER the attestation is committed, as a separate change that gets its own `/review`. ALWAYS write and commit the attestation — automatically, without asking. This is not optional: the committed `.review/attestations/<diffHash>.json` is the branch anchor that lets the NEXT `/review` short-circuit (step 0) instead of re-running the whole cycle. Build the per-lens JSON `{ "<lens>": {"score":N,"verdict":"PASS"}, ... }` from `perAgent` and write it:
`npx -y -p bladeforge-review-harness@latest review-attest '<perAgentJson>'`
This stamps the current `diffHash` AND the `commitSha` (HEAD SHA the review covers) into the content-addressed `.review/attestations/<diffHash>.json`, pruning only the branch's OWN stale attestations — every file the base already tracks stays (harness 0.3.1 and later), so a branch never deletes an attestation `main` holds; that delete-versus-add pair is what git used to turn into a rename conflict with markers written inside the JSON. Then commit the store to the branch — stage additions AND the pruned deletions:
`git add -A .review/ && git commit -m "chore: review attestation"`
Tell the user the gate is green and they can push.
