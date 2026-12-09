#!/usr/bin/env node
// Tests for the review plugin's SessionStart check (RMA-514): which projects get a line, which stay silent.
// Run: node plugins/review/hooks/tests/session-check.test.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../session-check.sh', import.meta.url));
let pass = 0;
let fail = 0;
const check = (desc, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`  ${ok ? 'ok' : 'FAIL'}: ${desc}${ok ? '' : ` — want ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
  ok ? pass++ : fail++;
};

const project = ({ config = true, hook = null, localHook = null, trigger = null, configuredFor = '99.0.0' }) => {
  const root = mkdtempSync(join(tmpdir(), 'session-check-'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  mkdirSync(join(root, '.claude'));
  mkdirSync(join(root, '.husky'));
  if (config) writeFileSync(join(root, '.claude', 'review.config.json'), JSON.stringify({ agents: [], ...(trigger && { trigger }), ...(configuredFor && { configuredFor }) }));
  if (hook) writeFileSync(join(root, '.husky', 'pre-push'), hook);
  if (localHook) {
    // A hook that lives under .git and is never committed, found through core.hooksPath.
    mkdirSync(join(root, '.git', 'local-hooks'));
    writeFileSync(join(root, '.git', 'local-hooks', 'pre-push'), localHook);
    execFileSync('git', ['config', 'core.hooksPath', '.git/local-hooks'], { cwd: root });
  }
  return root;
};
// A fake gh on PATH: present and logged in, present and logged out, or absent.
const ghDir = (state) => {
  const dir = mkdtempSync(join(tmpdir(), 'gh-'));
  if (state !== 'absent') writeFileSync(join(dir, 'gh'), `#!/bin/sh\nexit ${state === 'in' ? 0 : 1}\n`, { mode: 0o755 });
  return dir;
};
// Only the tools the check needs, by link: a system gh (Ubuntu keeps one in /usr/bin) must not leak in.
const tools = mkdtempSync(join(tmpdir(), 'tools-'));
for (const name of ['bash', 'git', 'grep']) {
  symlinkSync(execFileSync('bash', ['-c', `command -v ${name}`], { encoding: 'utf8' }).trim(), join(tools, name));
}
symlinkSync(process.execPath, join(tools, 'node'));
const sayWhole = (root, gh = 'in') => {
  const PATH = `${ghDir(gh)}:${tools}`;
  const out = execFileSync('bash', [script], { encoding: 'utf8', env: { PATH, CLAUDE_PROJECT_DIR: root } }).trim();
  return out ? JSON.parse(out).systemMessage.split('\n').filter(Boolean) : [];
};
// Each line cut at its first ; or , — enough to tell the lines apart.
const say = (root, gh = 'in') => sayWhole(root, gh).map((line) => line.split(';')[0].split(',')[0]);

const OLD = 'npx -y -p bladeforge-review-harness@latest review-gate\n';
const NEW = 'node "$HOME/x/harness.mjs" gate --secrets-only\nbash "$HOME/x/review-push.sh" "$1"\n';

{
  const [line] = say(project({ hook: OLD }));
  check('an old blocking husky hook gets a replace line naming it', line.startsWith('review: the pre-push hook /') && line.endsWith('.husky/pre-push still blocks every push until a manual /review'), true);
}
check('an upgraded hook is silent', say(project({ hook: NEW })), []);
check('no hook at all is silent', say(project({})), []);
check('a project without review config is silent, old hook or not', say(project({ config: false, hook: OLD })), []);
check('gh logged out gets its line', say(project({ hook: NEW }), 'out'), ['review: gh is not logged in']);
check('gh missing gets its line', say(project({ hook: NEW }), 'absent'), ['review: gh is not installed']);
check(
  'an old local hook under core.hooksPath gets a replace line naming it',
  say(project({ localHook: OLD }))[0].startsWith('review: the pre-push hook /') && say(project({ localHook: OLD }))[0].includes('.git/local-hooks/pre-push'),
  true
);
check('an upgraded local hook is silent', say(project({ localHook: NEW })), []);
check('trigger "manual" keeps a deliberately blocking local hook silent', say(project({ localHook: OLD, trigger: 'manual' }), 'out'), []);
check('both problems, one line each', say(project({ hook: OLD }), 'out').length, 2);

// RMA-524: settings newer than the project's configuredFor are named, with the way to walk through them.
{
  const [line] = sayWhole(project({ hook: NEW, configuredFor: null }));
  check('a config from before configuredFor names the new settings', /new settings since .*delivery.*lensDirs.*update the review settings/.test(line), true);
  check('and the per-reviewer ones', line.includes('model (per reviewer)'), true);
}
check('a config walked through at the current version is silent', say(project({ hook: NEW, configuredFor: '99.0.0' })), []);
check(
  'trigger "manual" still hears about new settings',
  say(project({ localHook: OLD, trigger: 'manual', configuredFor: null }), 'out').map((line) => line.slice(0, 'review: new settings'.length)),
  ['review: new settings']
);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
