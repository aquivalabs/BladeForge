---
description: Turn a short request into a precise, project-aware task that is ready to execute. Builds the task only; implements nothing.
argument-hint: <short request, e.g. "write tests for the order service">
---

# Task builder

Turn the request below into a precise, actionable task for this project. The task is for whoever
executes it next: this session, a subagent, another session, or an issue in a tracker. That executor
may never see this conversation, so the task must stand on its own.

This is not plan mode: nothing is approved and nothing is started here. It decides what the task
says, not how its prose reads; the task follows the project's own style for docs and issues.

## Contract

**In:** a request, typed after the command or still open in this conversation, and a repository to
read.

**Out:** one task block in the shape under Output. Its scope is the request plus marked
prerequisites. Every path and rule in it exists in the repository, and no tracked file changed and no
new file appeared while it was built. Or, when one of the cases in When to ask the user holds, one question and no task.

You only read. Do not implement anything, and run only commands that change nothing: reading files,
searching, `git status`, `git log`. Never install, write, migrate or update snapshots.

**Request:** $ARGUMENTS

If the request is empty, take the last request the user made in this conversation that has not been
done and was not declined. If there is none, ask (When to ask the user).

## The one rule: expand the instructions, not the scope

The task does what the request asks, and nothing more. "Write tests" gets precise instructions for
writing those tests. It never grows a refactor, a migration, a dependency change or a rewrite,
however much the code invites one.

One kind of unnamed work belongs inside the scope: a **prerequisite**, meaning work without which the
requested result is impossible, not merely harder. A rename includes every import, test, story and
snapshot that would break without it. A test that must import a module which does not exist yet
includes creating that module. List each prerequisite in Requirements and mark it `(prerequisite)`.

A prerequisite is never a refactor, a migration, a new dependency or a rewrite. If the request truly
cannot be done without one, for example the tests need the service split first, or the user asked
for tests and the project has no test runner, do not put that work in the task. If part of the
request can still be done, build the task for that part and put the blocker in Open questions,
marked `(blocking)`. If nothing can be done without it, ask instead (When to ask the user).

Everything else you notice, such as a bug nearby or a reference that does not break, goes into Open
questions without the mark. It never goes into Requirements.

## When to ask the user

Ask one question in one line and stop, without building a task, when one of the cases below holds.
Under the question, at most two lines may say what you searched; nothing else.

- there is no request: the command came with none, and the conversation holds none that is still
  open, or you are not sure which one it is;
- the request can mean two different jobs and nothing in the conversation or the code makes one of
  them more likely;
- you cannot find what the request is about (step 2);
- a blocker, such as a design decision nobody has made, leaves no part of the request that can be
  done.

Do not ask what the repository answers. If the conversation or the code makes one reading more likely,
take it and write `Interpreted as:` in the Objective.

## Before writing the task

0. **Baseline.** Run `git status --porcelain`, then `git hash-object` on every file it lists, and keep both
   outputs; the final check compares against them. Outside a git repository, skip this step and
   step 4 of Before you finish, and say so after the task.
1. **Intent.** Read the request against the conversation so far. Note the decisions and preferences
   the user already stated.
2. **Subject.** Find what the request is about: the service, the component, the failing behaviour.
   For a bug, look for its symptom in the conversation, in failing tests and in the recent `git log`.
   If you still cannot find it, ask. Copy the symptom you found, such as an error text or a failing
   test's output, into Context word for word. When the cause is not confirmed, Requirements start
   with reproducing the symptom and confirming the cause, then the fix. The cause you suspect goes
   into Context marked `(assumed)`, never into Requirements as fact.
3. **Size.** If the request holds several independent parts, build the task for the first part only
   and list the other parts in Open questions. Read the code and rules only for that part.
4. **Code.** Open the files the task will touch and their nearest neighbours of the same kind: the
   existing tests next to the code, a similar component, the helper that already does half the job.
   Note the patterns they follow and the utilities they reuse. Read the current branch and the base
   it came from.
5. **Project rules.** For each directory the task touches, read the `CLAUDE.md` and `AGENTS.md` from
   the repository root down to that directory, the contributor docs, and any skill whose description
   covers this kind of change. Where a nearer file overrides a root one, say which applies to which
   path.
6. **Risk.** Name the edge cases of the requested change and the behaviour it must not break.
7. **Validation.** Find how the project proves this kind of change: the test command, the type
   check, the linter, a gate script. Use the command the repository defines, never a generic one. If
   the repository defines none, say so in Validation and name a manual check the executor can run.
   A missing test runner blocks only a request for tests; that case is in The one rule.

When the reading spans many files, hand steps 4 and 5 to a read-only `Explore` subagent and ask it for
paths and the patterns found, not file dumps. You keep the conversation; it reads the repository.

## Rules for the content

- **Every item in Project rules cites its source:** a path with the heading or a short quote, or a
  skill id with its rule in one line, because the executor may not have that skill. A rule you cannot
  point to does not go in. A pattern you saw in neighbouring code goes into Context with the file it
  came from.
- **Requirements, Constraints and Acceptance criteria come from the request and the code you read.**
  They invent no convention.
- **A verified pattern from this repository beats a generic best practice.** Leave out general advice
  the executor would follow anyway.
- **Only the rules that apply to this task.** Do not copy the whole style guide.
- **Scale the detail to the task.** A one-file change gets a short task; a change across modules gets
  the full sections.
- **Never carry a secret.** Quote a symptom word for word, but replace any token, key, password,
  connection string or personal data such as an email or a customer name with `<redacted>`. Never
  copy the contents of `.env` or a credential file. The task may leave this machine.
- **Tell a fact from an assumption.** A command goes in only if you found it in the repository; mark
  it `(not run)`, since you only read. Mark anything you did not check yourself `(assumed)`,
  including a claim from an `Explore` report about a file you did not open.

## Output

Return either the one question alone, or the task alone as one block in this shape. Leave out a section that has nothing in it, except
Validation, which is always there and says so when the project has no check, and While doing it, which
is always there unchanged.

```markdown
# <the task in one line>

## Objective
One or two sentences: what changes and why.
Original request: <the request as the user wrote it>
Interpreted as: <only when you chose one reading>

## Scope
What this task covers.

## Decided
- A decision or preference the user already stated; do not reopen it.

## Context
- Start from: <current branch and base>, branch naming rule if the project has one.
- `path/to/file` — why it matters to this task.
- Symptom: <an error text or test output from the conversation, word for word>

## Requirements
1. A concrete instruction, one action each.

## Project rules
- The rule — `path/to/source` § heading, or `plugin:skill`: the rule in one line.

## Constraints
- What must not change: public APIs, behaviour, dependencies, files outside the scope.

## Acceptance criteria
- A checkable statement about the result, edge cases included.

## Validation
1. `the exact command` (not run) → what a pass looks like.

## Open questions
- (blocking) A question the executor must return to the user, unanswered, before starting.
- A part of a larger request, or something noticed outside the scope; it does not stop the work.

## While doing it
- Work only on this task. Every change traces to a Requirements item or to fixing what one of them broke.
- A finding that breaks the requested result, or that this change itself caused, is fixed here.
- Anything else, a reviewer's note or your own idea included, is cut: name it in one line at the end,
  or file it as its own issue, and leave the code alone.
- No extras the requester did not ask for. An improvement that seems obvious is a question, not a change.
```

The `While doing it` section goes into every task word for word. Do not shorten or adapt it: the
executor may never have seen this command, and scope grows during the work, not in the task.

Write the task in the language the project keeps its own docs and issues in, unless the user asks for
another.

## Before you finish

1. Open every path the task names → each exists. Search for every rule's source → each says what the
   task claims. Find each Validation command in the repository's scripts or config → it exists. Remove
   any that fails; if none is left, Validation says the project defines no check and keeps the
   manual check from step 7.
2. Write each Requirements item next to the words of the original request it comes from → each has
   such words, or carries `(prerequisite)`. For each prerequisite, ask whether the result is possible
   without it, and whether it is a refactor, a migration, a new dependency or a rewrite. An item with
   no source in the request, or a prerequisite that fails either question, moves to Open questions;
   a failed prerequisite gets `(blocking)`.
3. Search the task text for tokens, keys, passwords, emails and URLs that carry credentials → each
   is `<redacted>`.
4. Run both baseline commands from step 0 again → both outputs are identical to the baseline.
5. A line fails? Fix the task and start again from 1.
