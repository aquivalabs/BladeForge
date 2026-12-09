---
description: Install, target or update the pre-push review framework in a repo. Use when a repo has the review plugin but no .claude/review.config.json, when the user asks to set up the review gate / pre-push review / secret-scan CI, when adopting the /review system in a new project, or when the review plugin was updated and its configuration needs explaining and choosing — the new settings since the project set it up, what delivery local versus pr means. Do NOT use to run a review on a branch or attest one (that is the /review command).
---

# Review framework setup

Installs the stack-agnostic review (nine reviewer lenses + `/review` + a background review after push +
secret scan + attestation) into the current repo, tailors it to the project, and walks an existing
project through settings a plugin update added.

## Contract

**In:** a repo that carries the review plugin but has no `.claude/review.config.json`; or one whose
config predates the installed plugin (the session-start hint names the new settings); or a request to
set up or update the review.

**Out:** the person knows what the review will do, and `.claude/review.config.json` holds THEIR answer to
every setting it covers — tailored lenses, the shape they chose (background or manual, results in the
PR or only locally) — and `configuredFor` set to the installed plugin version. Nothing else in the
project changed. The checkable expectations are in `evals/rubric.json`.

---

## When to offer

- No `.claude/review.config.json` and the user starts review/quality work: *"This repo has no review
  config — want me to install the review and set it up with you?"* Only on a yes.
- The session-start hint said "new settings since this project last set up the review", or the user asks
  what changed: go to **Update** below.

## First, say what will happen

Before any question, tell the person in plain words (adapt to their answers later):

- After each push to a branch that has an open pull request, a review runs **in the background on their
  own machine** — the push itself does not wait. Several reviewer agents read the change; it takes about
  5–10 minutes and costs model tokens on their account (one reviewer, `correctness`, runs on opus).
- If they add it to their status line (question 7), it shows there while it runs, and the result
  appears in their next message to Claude Code; the full log is in `<git-common-dir>/review/<branch>.log`.
- With the default delivery, the review adds commits to their branch (an attestation, a journal, and
  fixes it made itself) and comments on the pull request; a pull request needs a passing review to merge
  if the project adds the CI check. With `local`, nothing of this leaves their machine.
- It changes none of the project's hooks, settings or CI; it prints what to add, and they decide.

## Ask, one question at a time

Read each setting's `x-explain` from `review.config.schema.json` (beside this skill's plugin) and ask in
those words, with the default first. One question, wait, then the next:

1. **When** — `trigger`: background after a push to a PR (default), after every push, or only manually.
2. **Where the result goes** — `delivery`: in the branch and the PR (default) or only on this machine.
3. **What it checks** — the stack questionnaire under *Tailor the config*; then each lens's subject.
4. **How strict** — `blockAt` per lens, only if the defaults do not fit; `samples` where a miss is costly.
5. **Cost** — `budget.perRunUsd`, `budget.jobMinutes`; `model` for a lens if they want it cheaper.
6. **Their own reviewers** — `lensDirs`, if the project keeps private lens contracts.
7. **Progress in the status line** — a personal choice, not the project's: a running review shows as
   `⚙ review <branch> · run 1/3 · reviewing … · 3 min`, its branch a link to the log. On a yes, wire
   `templates/statusline-review.sh` (beside this plugin) into THEIR `~/.claude/settings.json`: as the
   `statusLine` command when they have none, or as one line called from the status-line script they
   already have. It is their file — change it only with that yes, and show the change.

Write only `.claude/review.config.json`, with their answers, and `configuredFor` = the installed plugin
version (`.claude-plugin/plugin.json` of the review plugin). Leave unasked keys at their defaults.

## Update

An existing config: read its `configuredFor` (missing means never walked through: every setting is new). In the schema, the keys whose
`x-since` is newer are the ones to explain and ask about — top-level and per lens. Say what each one
does in its `x-explain` words, ask, write the answers, keep every other value as it is, and set
`configuredFor` to the installed version. A key the schema marks newer in a later release is asked the
same way: nothing in this skill names the keys, so a new setting needs no change here. If their status
line does not show the review yet, offer question 7 too.

## Install

From the root of the target repo (needs the GitHub CLI, `gh auth login`):

```bash
bash <(gh api repos/aquivalabs/BladeForge/contents/plugins/review/bootstrap.sh -H "Accept: application/vnd.github.raw")
```

`bootstrap.sh` shallow-clones this marketplace and runs `install.sh` against the repo; with the plugin
installed, run it directly: `bash "${CLAUDE_PLUGIN_ROOT}/install.sh"`.

**The installer changes nothing the project already has.** It creates only what does not exist yet and
the review needs locally — `.claude/review.config.json` (a starter) and `.claude/review.config.schema.json`
— and prints the rest for the project to wire in itself: the pre-push hook lines, the CI check to copy
from `templates/review-gate.yml`, the `.claude/settings.json` entries, and in a Salesforce project the
salesforce-dx MCP server. Hooks, settings and CI are the project's own; the plugin never edits them.

## Finish the setup

Ask which shape the project wants, then wire only that:

1. **Background (default).** Add the two printed lines to the pre-push hook the repo actually runs
   (`git rev-parse --git-path hooks/pre-push` names it; husky, a `core.hooksPath` dir, or `.git/hooks`):
   the secret scan blocks the push, and the full review runs after it on the developer's machine, for a
   branch with an open PR. Needs `gh` logged in.
2. **Manual and blocking.** Keep a hook that runs `harness.mjs gate` (no `--secrets-only`), so a push
   waits for a passing `/review`; set `"trigger": "manual"` in the config.

For the attestation at merge, the project adds the CI check itself from `templates/review-gate.yml`
and makes it a required check; it compares against the PR's base branch.

## Tailor the config

**Fastest path — ask the stack, then wire skills.** Before hand-editing, ASK the adopter what the repo
uses (a multi-select question is ideal): JS/TS, SCSS, CSS (plain), Tailwind, React, Salesforce/Apex,
i18n, Node/BFF. Then fill each agent's `skills` from this map — MARKETPLACE skills only (every repo
with the org plugins enabled has them; a project-local hyphen-id skill is NOT safe to auto-wire):

| Answer | skills → dimension |
|---|---|
| JS/TS | `frontend-js:conventions` → craft · `frontend:fe-check` → tests |
| SCSS | `frontend-css:scss-modules`, `frontend-css:rem` → craft |
| CSS (plain) | `frontend-css:rem` → craft |
| Tailwind | `frontend-css:rem` → craft |
| React | `frontend-react:component-structure`, `frontend-react:hooks-registry`, `frontend-react:storybook-stories` → craft |
| Salesforce / Apex | `tests:apex` → tests · `salesforce:security_review-rules` → security |
| i18n | `i18n:ui-strings` → craft |
| always | `meta:solid` → craft · `meta:ockham` → craft · `no-code-prose:policy` → craft |

After wiring from the answers, REMIND the adopter to add their PROJECT-LOCAL skills (their own
`.claude/skills/`, hyphen ids) on top — those encode repo-specific rules a generic map can't know.

For anything the questionnaire doesn't cover, hand-edit `.claude/review.config.json`
(schema: `./review.config.schema.json`). **Nine lenses ship built in.** Six are on by default —
`craft`, `architecture`, `tests`, `docs`, `security`, and `correctness` (runs on opus; walks each
changed method through every state it can reach). Three are for repositories that publish skills and
must be enabled deliberately:

| lens | judges | enable when |
|---|---|---|
| `skill` | what a `SKILL.md` declares — contract, acceptance file, a description that routes rather than narrates | the repo contains skills |
| `leak` | a real class, org, person or path from a work codebase reaching a published repository | the repo is published, or may be |
| `security-scan` | a skill unsafe to whoever installs it — the eight-point checklist (injection, exfiltration, secrets, dangerous commands, obfuscation, external fetches, credential access, privilege escalation) | the repo publishes skills that run on other machines |

A project adds its own lens by keeping `review-<name>.md` contracts in a directory named in `lensDirs`
(inside the repo, e.g. `.git/local-review/lenses`) and naming the lens in `agents`; a contract with a
built-in's name replaces it for this project. For each agent, fill in what is project-specific:

- **blockAt** — the lowest severity that fails the lens: `major` by default, `minor` for the safety
  lenses (`leak`, `security`, `security-scan`). Set it only to change that; `blocking: false` makes a
  lens advisory. A finding blocks only with a `file:line` and evidence.
- **samples** — `2` runs the lens twice and judges the union; worth it where a miss is costly.
- **model** — `opus`, `sonnet` or `haiku`; `sonnet` when unset (except `correctness`, on opus).
- **checks** — deterministic commands run once per review and handed to the lens as machine-verified
  facts, e.g. `{"name": "docs-check", "command": "python3 scripts/docs-check.py"}` on the docs lens.
  They get `REVIEW_CHANGED_FILES` and `REVIEW_BASE` and should run only what the change touches; the
  whole suite is the repo's own CI check. A failing check is evidence the lens weighs, never a gate.
  A **self-consistency script** for a large design document — one that recomputes every count the prose
  states and scans for vocabulary a decision retired — saves a docs lens finding that class two lines
  at a time (measured: eight rounds on one change set).
- **skills** — project skill ids that encode its rules; the lens loads each.
- **rules** — deterministic `{id, pattern, severity}` greps (forbidden patterns, required namespaces).
- **pairedDocs** (docs lens) — `{code, doc, severity}`: when code matching `code` changes, `doc` must too.

**`gates` (top-level)** — the repo's own deterministic oracle (`bash scripts/eval-gate.sh`, a typecheck,
the affected tests): a non-zero exit refuses the attestation outright, like the secret scan. Wire the
same command the push or CI already trusts, so the review never attests a diff that is then rejected.

`checks`, `gates` and `lensDirs` are read from the base branch's config, never the branch under review,
so a branch cannot choose what runs or what judges it; a change to them takes effect from the next PR.

Background-review keys: `trigger` (`pr` default, `push`, `manual`), `delivery` (`pr` default; `local`
keeps everything on the machine — no commit, push, PR comment or fixer round — and reports into the
session), `base` (else the PR's base branch, else `main`), `skipBranches` (globs never reviewed besides
the default branch), `budget` (`perRunUsd`, `jobMinutes`), `fixer` (`maxLinesPerFinding`,
`protectedPaths`). `threshold` is ignored since RMA-16.

**A built-in you do not want must be switched off explicitly** — a missing `enabled` counts as ON:
`{"name": "tests", "enabled": false}` for each one the repo has no subject for.

After editing, run `/review` to confirm the review runs end-to-end.

## What `.review/` holds

Content-addressed stores, committed on the branch (with `delivery: "pr"`), never edited by hand:
`attestations/<diffHash>.json` — one per reviewed diff; `lens-stats/<diffHash>.jsonl` — one line per
dispatched lens, the non-redundancy record; and `outcomes/<branch>.jsonl` — what became of each finding
(`scripts/review-outcomes.mjs` in the marketplace reads it). One file per hash or branch is what lets two
branches never touch the same path. `.review/tmp/` is scratch and stays out of git.

## Compatibility with older installs

**Update the plugin first, then edit the config.** A config naming `conventions` or `scavenger`, or
carrying `zones`, is from before `review@1.6.0`: rename `conventions` to `craft`, delete `scavenger`
and every `zones` array, and add `review-workflow@<marketplace>` to `enabledPlugins` beside `review`.
**Plugin pins are per project:** `/plugin update review` updates the project the session is open in
only (`~/.claude/plugins/installed_plugins.json` has one entry per project path).

A hook from before RMA-16 runs the full `review-gate` and blocks every push until a manual `/review`;
the review plugin says so at session start, with the line to swap in for the background review.

---

## Before you finish

1. `.claude/review.config.json` exists and names only the lenses this repo has a subject for — a
   built-in lens with no subject here is disabled explicitly, not left implicitly on.
2. The config is TAILORED to the repo (`blockAt` where the default does not fit, `pairedDocs`, skills),
   not the seeded template verbatim.
3. The shape the project chose is wired and proven once: with the background review, a push to a branch
   with an open PR starts a job (`<git-common-dir>/review/<branch>.log`); with the manual one, a push
   with no valid attestation is refused.
4. If the project wants the attestation at merge, its CI runs the check from `templates/review-gate.yml`.
5. If the repo has its own deterministic oracle, it is wired into `gates` — or `gates` is deliberately
   omitted because the repo has none.
6. Any line fails? Fix it and re-check. Full expectations → `evals/rubric.json`.
