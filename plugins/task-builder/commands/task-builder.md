---
description: Turn a short request into a precise, project-aware task that is ready to execute. Builds the task only; implements nothing.
argument-hint: <short request, e.g. "write tests for the order service">
---

# Task builder

Turn the request below into a precise, actionable task for this project. The task is for whoever
executes it next: this session, a subagent, another session, or an issue in a tracker. Do not
implement anything.

**Request:** $ARGUMENTS

If the request is empty, take the last request the user made in this conversation. If there is none,
ask for one in a single line and stop.

## The one rule: expand the instructions, not the scope

The task does what the request asks, and nothing more. "Write tests" gets precise instructions for
writing those tests. It never grows a refactor, a migration, a rename, a dependency upgrade or a
rewrite, however much the code invites one. If you notice such a problem while reading, leave it out
of the task; mention it to the user in one line after the task, if at all.

## Before writing the task

1. **Intent.** Read the request against the conversation so far. Decide what the user wants done and
   what they did not ask for.
2. **Project rules.** Find the instructions that govern this work: `CLAUDE.md` and `AGENTS.md` at the
   root and in the touched directories, contributor docs, and any skill whose description covers this
   kind of change.
3. **Code.** Open the files the task will touch and their nearest neighbours of the same kind: the
   existing tests next to the code, a similar component, the helper that already does half the job.
   Note the patterns they follow and the utilities they reuse.
4. **Risk.** Name the edge cases this change must handle and the behaviour it must not break.
5. **Validation.** Find how the project proves this kind of change: the test command, the type
   check, the linter, a gate script. Use the command the repository defines, never a generic one.

When the reading spans many files, hand steps 2 and 3 to a read-only `Explore` subagent and ask it for
paths and the patterns found, not file dumps. You keep the conversation; it reads the repository.

## Rules for the content

- **Never invent a convention.** Every rule in the task names where it comes from: a file path with a
  line, or a skill id. A rule you cannot point to does not go in.
- **A verified pattern from this repository beats a generic best practice.** Leave out general advice
  the executor would follow anyway.
- **Only the rules that apply to this task.** Do not copy the whole style guide.
- **Scale the detail to the task.** A one-file change gets a short task; a change across modules gets
  the full sections.
- **Do not ask what the repository answers.** Ask the user only when the request can mean two
  different jobs and nothing in the conversation or the code decides between them, and then ask one
  question.

## Output

Return only the task, in this shape. Leave out a section that has nothing in it.

```markdown
## Objective
One or two sentences: what changes and why.

## Scope
In: what this task covers.
Out: the nearby work it must not touch.

## Context
- `path/to/file` — why it matters to this task.

## Requirements
1. A concrete instruction, one action each.

## Project rules
- The rule — `source/file:line` or `plugin:skill`.

## Constraints
- What must not change: public APIs, files, behaviour, dependencies.

## Acceptance criteria
- A checkable statement about the result.

## Validation
1. `the exact command` → what a pass looks like.
```

Write the task in the language the project keeps its own docs and issues in, unless the user asks for
another. Then stop: do not start the work until the user asks for it.
