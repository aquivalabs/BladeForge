#!/usr/bin/env node
// Tests for the git plugin's core.hooksPath check (RMA-523).
// Run: node plugins/git/hooks/tests/hookspath-check.test.mjs
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../hookspath-check.sh', import.meta.url));
let pass = 0;
let fail = 0;
const check = (desc, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`  ${ok ? 'ok' : 'FAIL'}: ${desc}${ok ? '' : ` — want ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
  ok ? pass++ : fail++;
};

// Real paths: git reports /private/var on macOS where tmpdir() says /var.
const main = realpathSync(mkdtempSync(join(tmpdir(), 'hookspath-')));
const git = (...args) => execFileSync('git', ['-C', main, ...args], { encoding: 'utf8' });
git('init', '-q');
git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
const worktree = join(realpathSync(mkdtempSync(join(tmpdir(), 'hookspath-wt-'))), 'wt');
git('worktree', 'add', '-q', worktree);
const say = (dir) => {
  const out = execFileSync('bash', [script], { encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: dir } }).trim();
  return out ? JSON.parse(out).systemMessage.trim() : '';
};
const set = (value) => (value === null ? git('config', '--unset', 'core.hooksPath') : git('config', 'core.hooksPath', value));

set('hooks');
check('a relative path is silent', say(worktree), '');
set(join(main, '.husky/_'));
check(
  'an absolute path into the main checkout names the fix, from a worktree',
  say(worktree).endsWith('To put the relative one back: git config core.hooksPath .husky/_'),
  true
);
check('and from the main checkout itself', say(main).includes(`core.hooksPath is ${join(main, '.husky/_')}`), true);
set('/usr/local/share/git-hooks');
check('an absolute path outside the repository is the project\'s own choice: silent', say(worktree), '');
set(null);
check('no hooks path: silent', say(worktree), '');
check('outside git: silent', say(realpathSync(tmpdir())), '');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
