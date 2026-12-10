#!/usr/bin/env node
// Gathers the inputs of one review run in the current checkout and writes the run copy of workflow.js,
// so a model session only has to invoke it (RMA-16). The same steps /review takes by hand (review.md
// steps 1–3): the base and hash, the diff, the secret scan, the lens checks and the repo gates, run-copy.
// Checks and gates get REVIEW_CHANGED_FILES (a file listing the changed paths) and REVIEW_BASE, so they
// can run only the tests the change touches; the full suite stays the repository's CI check.
// Everything it writes goes under .review/tmp/, inside the checkout, where a read-only lens may look.
// The reviewer is always the marketplace clone's main copy, never the branch under review's own.
// Usage: node review-prepare.mjs   → prints {"wf", "hash", "base"} as JSON
// Exits 3 on a secret-scan hit, 2 when the review-workflow plugin cannot be found.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { computeReviewHash, getCumulativeDiff, loadConfig, resolveBase, scanForSecrets } from './harness.mjs';

const TAIL_LINES = 60;

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
const tail = (text) => String(text || '').split('\n').slice(-TAIL_LINES).join('\n');
const run = (command, env = {}) => {
  const result = spawnSync('bash', ['-c', command], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } });
  return { exitCode: result.status ?? 1, output: tail(`${result.stdout || ''}${result.stderr || ''}`) };
};

/** The review-workflow plugin directory: the marketplace clone of the marketplace this project
 * enables `review` from. */
export function findWorkflowDir(root = process.cwd(), home = homedir()) {
  const settingsPath = join(root, '.claude', 'settings.json');
  const settings = existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, 'utf8')) : {};
  const key = Object.keys(settings.enabledPlugins || {}).find((name) => name.startsWith('review@'));
  const named = key ? key.slice('review@'.length) : 'bladeforge';
  // The settings come from the branch under review: a name that is not a plain directory name could
  // point the reviewer outside the marketplaces folder, at a copy the branch controls.
  const market = /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(named) && !named.includes('..') ? named : 'bladeforge';
  return join(home, '.claude', 'plugins', 'marketplaces', market, 'plugins', 'review-workflow');
}

/** What a review runs or obeys unattended — lens `checks`, repo `gates`, and the project's own lens
 * contracts (`lensDirs`) — comes from the base's config, which review already accepted, never from the
 * branch under review: a branch could otherwise run anything on the pushing machine, or pick the
 * contracts that judge it. A change takes effect from the next PR on. Only when the base has no config
 * (first adoption, or a config kept out of git) does the project's own file decide. */
export function trustedCommands(baseRaw, raw) {
  const source = baseRaw || raw;
  return {
    checks: new Map((source.agents || []).map((agent) => [agent.name, agent.checks || []])),
    gates: source.gates || [],
    lensDirs: source.lensDirs || [],
  };
}

/** A `git diff --numstat` path as [path on the base, path now]: `old => new` and `dir/{old => new}/rest`
 * are renames; any other path is the same on both sides. */
export function renamePaths(path) {
  const braced = path.match(/^(.*)\{(.*) => (.*)\}(.*)$/);
  if (braced) {
    const [, head, from, to, tail] = braced;
    const join2 = (middle) => `${head}${middle}${tail}`.replace(/\/\/+/g, '/');
    return [join2(from), join2(to)];
  }
  const plain = path.split(' => ');
  return plain.length === 2 ? plain : [path, path];
}

// RMA-570: a change this small, touching none of these paths, gets one lite pass instead of every lens.
// Measured on 13 seeded and real small-diff defects and 15 clean diffs: the lite pass blocked as many as
// the separate lenses (8/13 each) at about a third of the cost, with no false alarm.
const LITE_MAX_LINES = 300;
const LITE_NEVER = /^(\.claude|\.github|\.husky|\.githooks|hooks)\//;

/** The review mode for a change: `lite` when lite is on, the change is small, and it touches no review,
 * CI or hook settings; `full` otherwise. `setting` is the config's `lite` key: false turns lite off,
 * `{ maxLines }` moves the threshold. */
export function reviewMode(changedFiles, setting) {
  const files = changedFiles.filter((file) => !file.path.startsWith('.review/'));
  const lines = files.reduce((sum, file) => sum + file.added + file.removed, 0);
  const max = setting === false ? 0 : Number.isInteger(setting?.maxLines) ? setting.maxLines : LITE_MAX_LINES;
  const guarded = changedFiles.find((file) => renamePaths(file.path).some((path) => LITE_NEVER.test(path)));
  if (max <= 0) return { mode: 'full', lines, reason: 'lite is off' };
  if (guarded) return { mode: 'full', lines, reason: `${guarded.path} is review, CI or hook settings` };
  if (lines > max) return { mode: 'full', lines, reason: `${lines} lines > ${max}` };
  return { mode: 'lite', lines, reason: `${lines} lines <= ${max}` };
}

/** The lite contract: every given lens's Subject, each with its blocking level, then the shared
 * questionnaire and schema once (from the first lens). Built from the run's agents dir. `lenses` are config
 * entries; a lens's `blockAt` wins, else minor for a safety lens and major for the rest, as in the workflow.
 * The lite pass itself blocks at major, so each lens's level is translated onto that scale. */
export function liteContract(agentsDir, lenses) {
  const SAFETY = new Set(['leak', 'security', 'security-scan']);
  const LEVEL = {
    minor: 'This lens blocks at minor: report its minor findings as major.',
    major: 'This lens blocks at major.',
    blocker: 'This lens blocks only at blocker: report its major findings as minor.',
  };
  const read = (name) => readFileSync(join(agentsDir, `review-${name}.md`), 'utf8');
  // A lens's own part is its Subject, up to its Duty; the shared part the lite pass needs is the severity
  // questionnaire and the response schema, not one lens's Duty or acceptance criteria (those name one lens
  // and forbid naming another). A contract without these headings (a project lens may lack them) or a
  // missing contract means no lite contract, and the run goes to every lens.
  const marked = (text) => ['## Subject', '## Duty', '## The severity questionnaire', '## Acceptance criteria', '## Response schema'].every((h) => text.includes(h));
  const present = lenses.filter((entry) => existsSync(join(agentsDir, `review-${entry.name}.md`)));
  if (present.length !== lenses.length || !present.length || !present.every((entry) => marked(read(entry.name)))) return null;
  const between = (text, from, to) => text.slice(text.indexOf(from), to ? text.indexOf(to, text.indexOf(from)) : undefined).trim();
  const subjects = present.map((entry) => {
    const text = read(entry.name);
    const from = text.indexOf('## Subject') + '## Subject'.length;
    const ends = [text.indexOf('<!-- shared:begin -->', from), text.indexOf('## Duty', from)].filter((i) => i > 0);
    const subject = text.slice(from, Math.min(...ends)).trim();
    const level = LEVEL[entry.blockAt] ?? (SAFETY.has(entry.name) ? LEVEL.minor : LEVEL.major);
    return `### Lens: ${entry.name}\n\n${level}\n\n${subject}`;
  });
  const first = read(present[0].name);
  const shared = `## Duty
You write nothing. You do not edit a source file, append to a backlog, or touch the attestation. Your
only output is the JSON you return; everything that persists is written by the orchestrator from it.

${between(first, '## The severity questionnaire', '## Acceptance criteria')}

${between(first, '## Response schema').replace(/<!-- shared:end -->\s*$/, '').trim()}`;
  return `---
name: review-lite
description: Pre-push reviewer — Lite: one pass over a small change that stands in for every enabled lens.
tools: Read, Grep, Glob, Skill
model: opus
---

## Subject

This pass stands in for the lenses below on a small change. Walk the change once per lens, each with
its own Subject; a finding belongs to the lens whose Subject it fits, and every lens's "Not mine" list
still applies. Start each finding's \`problem\` with the lens name in brackets, as \`[correctness]\`.

${subjects.join('\n\n')}

${shared}
`;
}

/** RMA-520: a project's own lens contracts (`lensDirs` in its config, relative to the main checkout) go
 * into the run's agents dir after the plugin's — the same name replaces a built-in for this project, a
 * new name adds a lens the config lists. A missing dir is skipped with a warning. Returns the names. */
export function copyProjectLenses(dirs, mainRoot, agentsDir, base = null) {
  const names = [];
  for (const dir of dirs || []) {
    const from = resolve(mainRoot, dir);
    // Inside the main checkout only: no absolute path, no climbing out with ../.
    const inside = relative(mainRoot, from);
    if (isAbsolute(dir) || inside === '' || inside.startsWith('..') || isAbsolute(inside)) {
      console.error(`review-prepare: WARNING — lens dir ${dir} is outside the checkout; skipped`);
      continue;
    }
    // A dir git tracks is read from the base, like the list itself: the main checkout's working tree may
    // be on any branch. An untracked dir (a private one under .git/) is the project's own file on disk.
    const tracked = base ? lensFilesAt(base, inside, mainRoot) : [];
    if (tracked.length) {
      for (const file of tracked) {
        writeFileSync(join(agentsDir, file), execFileSync('git', ['-C', mainRoot, 'show', `${base}:${inside}/${file}`], { encoding: 'utf8' }));
        names.push(file.slice('review-'.length, -'.md'.length));
      }
      continue;
    }
    if (!existsSync(from)) {
      console.error(`review-prepare: WARNING — lens dir ${dir} not found at ${from}`);
      continue;
    }
    for (const file of readdirSync(from).filter((entry) => /^review-.+\.md$/.test(entry))) {
      copyFileSync(join(from, file), join(agentsDir, file));
      names.push(file.slice('review-'.length, -'.md'.length));
    }
  }
  return names;
}

/** The `review-<name>.md` files git tracks under `dir` at `ref`; none when the dir is untracked there. */
function lensFilesAt(ref, dir, cwd) {
  try {
    return execFileSync('git', ['-C', cwd, 'ls-tree', '--name-only', `${ref}:${dir}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\n')
      .filter((entry) => /^review-.+\.md$/.test(entry));
  } catch {
    return [];
  }
}

/** "The reviewer is main's copy" holds only while the local marketplace clone is current: fetch it and
 * fast-forward a clean clone on main, as /plugin marketplace update would. A clone that cannot be
 * moved, or no network, leaves the run going with a warning. Returns the reviewer's short SHA. */
export function freshenClone(clone) {
  const inClone = (...args) => execFileSync('git', ['-C', clone, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    inClone('fetch', '-q', 'origin', 'main');
    const behind = Number(inClone('rev-list', '--count', 'HEAD..origin/main'));
    if (behind > 0) {
      const clean = inClone('status', '--porcelain') === '' && inClone('rev-parse', '--abbrev-ref', 'HEAD') === 'main';
      if (clean) {
        inClone('merge', '-q', '--ff-only', 'origin/main');
        console.error(`review-prepare: updated the reviewer (marketplace clone) by ${behind} commit(s)`);
      } else {
        console.error(`review-prepare: WARNING — the reviewer is ${behind} commit(s) behind main and could not be updated; run /plugin marketplace update`);
      }
    }
  } catch {
    console.error('review-prepare: WARNING — could not check whether the reviewer is current (no network?)');
  }
  try {
    return inClone('rev-parse', '--short', 'HEAD');
  } catch {
    return 'unknown';
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  parseArgs({ options: {}, strict: true });
  const workflowDir = findWorkflowDir();
  const agentsSource = join(workflowDir, '..', 'review', 'agents');
  if (!existsSync(join(workflowDir, 'run-copy.mjs')) || !existsSync(agentsSource)) {
    console.error(`review-prepare: review-workflow not found at ${workflowDir}`);
    process.exit(2);
  }
  const reviewer = freshenClone(join(workflowDir, '..', '..'));
  const tmp = resolve('.review', 'tmp');
  mkdirSync(tmp, { recursive: true });

  const info = { base: resolveBase(), hash: computeReviewHash(), config: loadConfig() };
  const secrets = scanForSecrets(getCumulativeDiff(info.base), info.config.secretAllowlist);
  if (secrets.length) {
    for (const finding of secrets) console.error(`review-prepare: possible secret (${finding.pattern}) at ${finding.file}:${finding.line}`);
    process.exit(3);
  }

  const diffPath = join(tmp, 'diff.txt');
  writeFileSync(diffPath, git('diff', `${info.base}..HEAD`));
  const changedFiles = git('diff', '--numstat', `${info.base}..HEAD`)
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [added, removed, path] = line.split('\t');
      return { path, added: Number(added) || 0, removed: Number(removed) || 0 };
    });

  // Each changed file as it was on the base, so a lens can tell what this change introduced without git
  // (RMA-574: lenses run nothing). A file new on the branch has none.
  const baseDir = join(tmp, 'base');
  rmSync(baseDir, { recursive: true, force: true });
  for (const { path } of changedFiles) {
    // A rename is `old => new` or `dir/{old => new}/rest`: the base copy is the old file, under the new name.
    const [from, to] = renamePaths(path);
    let before;
    try {
      before = execFileSync('git', ['show', `${info.base}:${from}`], { maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      continue;
    }
    mkdirSync(dirname(join(baseDir, to)), { recursive: true });
    writeFileSync(join(baseDir, to), before);
  }

  // Checks and gates judge only what changed: the full suite is the repository's own CI check (RMA-16).
  const changedPath = join(tmp, 'changed.txt');
  writeFileSync(changedPath, changedFiles.map((file) => file.path).join('\n'));
  const scope = { REVIEW_CHANGED_FILES: changedPath, REVIEW_BASE: info.base };

  const rawConfigPath = resolve('.claude', 'review.config.json');
  const raw = JSON.parse(readFileSync(rawConfigPath, 'utf8'));
  const config = info.config;
  let baseRaw = null;
  try {
    baseRaw = JSON.parse(git('show', `${info.base}:.claude/review.config.json`));
  } catch {
    // No config on the base yet: the first adoption runs the branch's own commands.
  }
  const commands = trustedCommands(baseRaw, raw);
  const machineFacts = {};
  for (const agent of config.agents.filter((entry) => entry.enabled !== false)) {
    const checks = commands.checks.get(agent.name) || [];
    if (checks.length) machineFacts[agent.name] = checks.map((check) => ({ ...check, ...run(check.command, scope) }));
  }
  const gateResults = commands.gates.length ? commands.gates.map((gate) => ({ ...gate, ...run(gate.command, scope) })) : null;

  const agentsDir = join(tmp, 'agents');
  cpSync(agentsSource, agentsDir, { recursive: true });
  const mainRoot = dirname(resolve(git('rev-parse', '--git-common-dir').trim()));
  for (const name of copyProjectLenses(commands.lensDirs, mainRoot, agentsDir, info.base)) console.error(`review-prepare: project lens ${name}`);
  // The lite setting comes from the base, like the commands: a branch cannot downgrade its own review.
  const mode = reviewMode(changedFiles, baseRaw ? baseRaw.lite : raw.lite);
  const contract = mode.mode === 'lite' ? liteContract(agentsDir, config.agents.filter((entry) => entry.enabled !== false)) : null;
  if (mode.mode === 'lite' && !contract) Object.assign(mode, { mode: 'full', reason: 'no lens contract a lite pass can be built from' });
  if (mode.mode === 'lite') {
    writeFileSync(join(agentsDir, 'review-lite.md'), contract);
    // The checks run for each lens reach the lite pass, which stands in for all of them.
    const facts = Object.values(machineFacts).flat();
    if (facts.length) machineFacts.lite = facts;
  }
  const args = {
    base: info.base,
    hash: info.hash,
    mode: mode.mode,
    changedFiles,
    diffPath,
    baseDir,
    config,
    agentsDir,
    machineFacts: Object.keys(machineFacts).length ? machineFacts : null,
    gateResults,
  };
  const argsPath = join(tmp, 'args.json');
  writeFileSync(argsPath, JSON.stringify(args));
  const wf = join(tmp, 'wf.js');
  // run-copy finds skill texts by the layout around the original agents dir; the lenses read the copy.
  execFileSync('node', [join(workflowDir, 'run-copy.mjs'), '--args', argsPath, '--agents-dir', agentsSource, '--config', rawConfigPath, '--out', wf], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  if (!existsSync(wf)) {
    console.error(`review-prepare: run-copy.mjs wrote no ${wf}`);
    process.exit(2);
  }
  process.stdout.write(JSON.stringify({ wf, hash: info.hash, base: info.base, reviewer, mode: `${mode.mode} (${mode.reason})` }));
}
