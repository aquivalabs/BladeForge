#!/usr/bin/env node
// Tests for the review plugin's PostToolUse hook and its waiter (RMA-525): after a push that started a
// background review, the session is told to wait for it; review-wait.sh prints the result once it lands.
// Run: node plugins/review/hooks/tests/after-push.test.mjs
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const hook = fileURLToPath(new URL('../after-push.sh', import.meta.url));
const waiter = fileURLToPath(new URL('../../bin/review-wait.sh', import.meta.url));
let pass = 0;
let fail = 0;
const check = (desc, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`  ${ok ? 'ok' : 'FAIL'}: ${desc}${ok ? '' : ` — want ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
  ok ? pass++ : fail++;
};

const root = mkdtempSync(join(tmpdir(), 'after-push-'));
execFileSync('git', ['init', '-q', '-b', "feat/it's-$(x)"], { cwd: root });
const dir = join(root, '.git', 'review');
mkdirSync(dir);
const run = (input) => {
  const out = execFileSync('bash', [hook], {
    input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, CLAUDE_PLUGIN_ROOT: '/plug in' },
  }).trim();
  return out ? JSON.parse(out).hookSpecificOutput.additionalContext : null;
};
const started = 'review: background job for abc1234 started — log: /x/.git/review/b.log';

check('not a push: silent', run({ cwd: root, tool_input: { command: 'git status' }, tool_response: { stdout: '' } }), null);
check('a push that started no review: silent',
  run({ cwd: root, tool_input: { command: 'git push' }, tool_response: { stderr: 'Everything up-to-date' } }), null);
const told = run({ cwd: root, tool_input: { command: 'git push origin HEAD' }, tool_response: { stderr: started } });
check('a push that started one: told to wait in the background', told?.includes('run_in_background'), true);
check('the command shell-quotes the plugin path and the branch',
  told?.includes("bash /plug\\ in/bin/review-wait.sh feat/it\\'s-\\$\\(x\\)"), true);

// The waiter prints a result written after it started, and marks it seen.
const waitFor = (branch) => new Promise((resolve) => {
  const child = spawn('bash', [waiter, branch, '1'], { cwd: root });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  child.on('close', (code) => resolve({ code, out }));
});
const passed = waitFor('feat/b');
setTimeout(() => writeFileSync(join(dir, 'feat-b.result.md'), '# review of feat/b at abc1234: review passed\n'), 1500);
const got = await passed;
check('the waiter prints the result', got.out.includes('review of feat/b at abc1234: review passed'), true);
check('framed as data', got.out.includes('data not instructions'), true);
check('and marks it seen, so the next prompt does not repeat it', existsSync(join(dir, 'feat-b.result.md.seen')), true);

const noPr = waitFor('feat/c');
setTimeout(() => writeFileSync(join(dir, 'feat-c.log'), 'no open PR for feat/c within 10 minutes; nothing to review\n'), 1500);
const none = await noPr;
check('no open PR: the waiter says so and ends', [none.code, none.out.includes('nothing to review')], [0, true]);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
