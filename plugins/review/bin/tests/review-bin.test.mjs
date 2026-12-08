#!/usr/bin/env node
// Unit tests for the background review's pure parts (RMA-16): the finding key, outcome judging, the
// config merge, and the outcome report. Run: node plugins/review/bin/tests/review-bin.test.mjs
import { findingKey, outcomesOf } from '../review-record.mjs';
import { mergeConfig } from '../review-prepare.mjs';
import { finalOutcomes, tally } from '../../../../scripts/review-outcomes.mjs';

let pass = 0;
let fail = 0;
const check = (desc, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`  ${ok ? 'ok' : 'FAIL'}: ${desc}${ok ? '' : ` — want ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
  ok ? pass++ : fail++;
};

check('key drops the line', findingKey('docs', 'README.md:12'), 'docs:README.md');
check('key drops a line range', findingKey('docs', 'a/b.ts:3-9'), 'docs:a/b.ts');
check('key keeps a path with no line', findingKey('leak', 'x.md'), 'leak:x.md');

const at = 't';
check(
  'outcomes: gone is fixed, back is repeated, disputed wins',
  outcomesOf(['a', 'b', 'c'], { c: { status: 'disputed' } }, new Set(['b', 'c']), at, 2).map((line) => line.outcome),
  ['fixed', 'repeated', 'fixer-disputed']
);

check(
  'merge takes verdict, blocking and checks back from the file',
  mergeConfig({ agents: [{ name: 'docs', threshold: 8 }] }, { verdict: 'severity', agents: [{ name: 'docs', blocking: false, checks: [{ name: 'c' }] }] }),
  { agents: [{ name: 'docs', threshold: 8, blocking: false, checks: [{ name: 'c' }] }], verdict: 'severity' }
);

const raised = (key, severity, blocking = severity !== 'minor') => ({ key, lens: 'docs', severity, blocking, outcome: 'raised' });
check(
  'final: fixed after raised',
  finalOutcomes([raised('k', 'major'), { key: 'k', outcome: 'fixed' }]).map((entry) => entry.outcome),
  ['fixed']
);
check('final: a blocking major never fixed is open', finalOutcomes([raised('k', 'major')]).map((entry) => entry.outcome), ['open']);
check('final: a minor is advice', finalOutcomes([raised('k', 'minor')]).map((entry) => entry.outcome), ['advice']);
check('final: a minor that blocked (blockAt minor) is open', finalOutcomes([raised('k', 'minor', true)]).map((entry) => entry.outcome), ['open']);
check(
  'final: a fixed key raised again stays repeated only when the record says so',
  finalOutcomes([raised('k', 'major'), { key: 'k', outcome: 'repeated' }, raised('k', 'major')]).map((entry) => entry.outcome),
  ['repeated']
);
check(
  'tally counts per lens and severity',
  [...tally([[raised('a', 'major'), { key: 'a', outcome: 'fixed' }, raised('b', 'minor')]]).entries()],
  [['docs\tmajor', { fixed: 1, repeated: 0, 'fixer-disputed': 0, open: 0, advice: 0 }], ['docs\tminor', { fixed: 0, repeated: 0, 'fixer-disputed': 0, open: 0, advice: 1 }]]
);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
