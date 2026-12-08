#!/usr/bin/env node
// Unit tests for checkout-guard.mjs (RMA-507): which commands move HEAD.
// Run: node plugins/git/hooks/tests/checkout-guard.test.mjs
import { movesHead } from '../checkout-guard.mjs';

let pass = 0;
let fail = 0;
const check = (command, expected) => {
  const ok = movesHead(command) === expected;
  console.log(`  ${ok ? 'ok' : 'FAIL'}: ${expected ? 'moves' : 'keeps'} HEAD — ${command}`);
  ok ? pass++ : fail++;
};

check('git switch main', true);
check('git switch -c feature', true);
check('git checkout main', true);
check('git checkout -b feature', true);
check('git fetch -q && git checkout release', true);
check('gh pr checkout 160', true);
check('git checkout -- src/a.ts', false);
check('git checkout HEAD -- src/a.ts', false);
check('git checkout -p', false);
check('git checkout', false);
check('git -C ../other switch main', false);
check('git status && git log --oneline', false);
check('echo git switch', false);
check('GIT_TRACE=1 git switch main', true);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
