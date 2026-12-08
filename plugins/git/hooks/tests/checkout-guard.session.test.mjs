#!/usr/bin/env node
// Integration test for checkout-guard.mjs (RMA-507): two sessions in one throwaway repository.
// Both register with the test's own live ancestor as their PID, so both count as live.
// Run: node plugins/git/hooks/tests/checkout-guard.session.test.mjs
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const GUARD = join(import.meta.dirname, '..', 'checkout-guard.mjs');
const repo = mkdtempSync(join(tmpdir(), 'checkout-guard-'));
execFileSync('git', ['init', '-q'], { cwd: repo });
execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: repo });

const hook = (mode, session, command) =>
  spawnSync('node', [GUARD, mode], {
    input: JSON.stringify({ session_id: session, cwd: repo, tool_input: { command } }),
    encoding: 'utf8',
  }).status;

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
} finally {
  rmSync(repo, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
