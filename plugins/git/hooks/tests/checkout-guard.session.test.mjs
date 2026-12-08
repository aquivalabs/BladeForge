#!/usr/bin/env node
// Integration test for checkout-guard.mjs (RMA-507): two sessions in one throwaway repository.
// Both register with the test's own live ancestor as their PID, so both count as live.
// Run: node plugins/git/hooks/tests/checkout-guard.session.test.mjs
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, utimesSync } from 'node:fs';
import { IDLE_MS } from '../checkout-guard.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const GUARD = join(import.meta.dirname, '..', 'checkout-guard.mjs');
const repo = mkdtempSync(join(tmpdir(), 'checkout-guard-'));
execFileSync('git', ['init', '-q'], { cwd: repo });
execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: repo });

const hook = (mode, session, command, cwd = repo) =>
  spawnSync('node', [GUARD, mode], {
    input: JSON.stringify({ session_id: session, cwd, tool_input: { command } }),
    encoding: 'utf8',
  }).status;
const entries = () => {
  const root = join(repo, '.git', 'claude-sessions');
  return readdirSync(root).flatMap((key) => readdirSync(join(root, key)).map((name) => join(root, key, name)));
};

let pass = 0;
let fail = 0;
const check = (desc, actual, expected) => {
  const ok = actual === expected;
  console.log(`  ${ok ? 'ok' : 'FAIL'}: ${desc}${ok ? '' : ` — want ${expected}, got ${actual}`}`);
  ok ? pass++ : fail++;
};

try {
  check('a lone session may switch', hook('guard', 'A', 'git switch -c a'), 0);
  check('a second live session may not switch', hook('guard', 'B', 'git switch -c b'), 2);
  check('it may still restore a file', hook('guard', 'B', 'git checkout -- f'), 0);
  hook('unregister', 'A', '');
  check('once the first session ends, it may switch', hook('guard', 'B', 'git switch -c b'), 0);

  // A session that moves to a worktree frees the checkout it left.
  const tree = join(repo, 'wt');
  execFileSync('git', ['worktree', 'add', '-q', tree, '-b', 'side'], { cwd: repo });
  hook('guard', 'C', 'git status');
  check('a session in the checkout holds it', hook('guard', 'B', 'git switch -c c'), 2);
  hook('guard', 'C', 'git status', tree);
  check('after it runs git in a worktree, the checkout is free', hook('guard', 'B', 'git switch -c d'), 0);

  // A session idle past IDLE_MS no longer holds the checkout.
  hook('guard', 'D', 'git status');
  const old = new Date(Date.now() - IDLE_MS - 60_000);
  for (const path of entries().filter((path) => path.endsWith('/D'))) utimesSync(path, old, old);
  check('a session idle past the window does not hold it', hook('guard', 'B', 'git switch -c e'), 0);
} finally {
  rmSync(repo, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
