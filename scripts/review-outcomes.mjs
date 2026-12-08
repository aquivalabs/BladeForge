#!/usr/bin/env node
// The outcome journal report (RMA-16, RMA-502): per lens and severity, what became of the findings the
// background review raised, read from .review/outcomes/*.jsonl. A key's outcome is its last event:
// fixed, repeated or fixer-disputed after a fix round; a key that blocked its run (the record's
// `blocking`, which already applies the lens's blockAt) and was never resolved is open; the rest is advice. The numbers decide which lens keeps `blocking: true`.
// Usage: node scripts/review-outcomes.mjs [dir]
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUTCOMES = ['fixed', 'repeated', 'fixer-disputed', 'open', 'advice'];

/** Every key's final outcome, from one branch's journal lines in order. */
export function finalOutcomes(lines) {
  const keys = new Map();
  for (const line of lines) {
    const known = keys.get(line.key) || { lens: line.lens, severity: line.severity, blocking: line.blocking, outcome: null };
    if (line.outcome === 'raised') {
      known.lens = line.lens;
      known.severity = line.severity;
      known.blocking = line.blocking;
      if (!known.outcome || known.outcome === 'open' || known.outcome === 'advice') {
        known.outcome = line.blocking ? 'open' : 'advice';
      }
    } else {
      known.outcome = line.outcome;
    }
    keys.set(line.key, known);
  }
  return [...keys.values()];
}

/** Counts per lens and severity across journals. */
export function tally(journals) {
  const table = new Map();
  for (const lines of journals) {
    for (const entry of finalOutcomes(lines)) {
      const row = `${entry.lens}\t${entry.severity}`;
      const counts = table.get(row) || Object.fromEntries(OUTCOMES.map((outcome) => [outcome, 0]));
      counts[entry.outcome] = (counts[entry.outcome] || 0) + 1;
      table.set(row, counts);
    }
  }
  return table;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2] || join('.review', 'outcomes');
  if (!existsSync(dir)) {
    console.log(`no journal at ${dir}`);
    process.exit(0);
  }
  const journals = readdirSync(dir)
    .filter((name) => name.endsWith('.jsonl'))
    .map((name) => readFileSync(join(dir, name), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)));
  const table = tally(journals);
  console.log(['lens', 'severity', ...OUTCOMES].join('\t'));
  for (const [row, counts] of [...table.entries()].sort()) {
    console.log([row, ...OUTCOMES.map((outcome) => counts[outcome])].join('\t'));
  }
}
