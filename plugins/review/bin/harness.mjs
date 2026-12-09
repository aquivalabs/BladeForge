#!/usr/bin/env node
// The review harness, in the plugin (RMA-513): what the bladeforge-review-harness npm package 0.3.2 did,
// ported line for line so the diff hash and the attestation files stay the same, and an attestation
// written by the package still passes. No dependencies; one version with the rest of the plugin.
// Usage:
//   node harness.mjs info                          → {"base", "hash", "config"} as JSON
//   node harness.mjs gate [--base <ref>] [--secrets-only]
//   node harness.mjs attest '<perAgent JSON>'      → writes .review/attestations/<hash>.json
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CONFIG_PATH = '.claude/review.config.json';
const ATTESTATIONS_DIR = '.review/attestations';
const LEGACY_ATTESTATION_PATH = '.review/attestation.json';

const lens = (name, threshold, extra = {}) => ({ name, enabled: true, threshold, skills: [], rules: [], pairedDocs: [], ...extra });
/** The lenses a project gets unless its config says otherwise. `correctness` runs on opus (RMA-511). */
const DEFAULT_CONFIG = {
  secretAllowlist: [],
  persona: 'twitch',
  agents: [lens('craft', 7), lens('architecture', 8), lens('tests', 7), lens('docs', 8), lens('security', 9), lens('correctness', 8, { model: 'opus' })],
};

/** The config with the defaults: a listed lens overrides its default field by field, others are appended. */
export function loadConfig(cwd = process.cwd()) {
  const path = join(cwd, CONFIG_PATH);
  if (!existsSync(path)) return DEFAULT_CONFIG;
  const parsed = JSON.parse(readFileSync(path, 'utf8'));
  const agents = DEFAULT_CONFIG.agents.map((base) => ({ ...base, ...(parsed.agents?.find((agent) => agent.name === base.name) || {}) }));
  const extra = (parsed.agents ?? []).filter((agent) => !DEFAULT_CONFIG.agents.some((base) => base.name === agent.name));
  return {
    base: parsed.base ?? DEFAULT_CONFIG.base,
    secretAllowlist: parsed.secretAllowlist ?? DEFAULT_CONFIG.secretAllowlist,
    persona: parsed.persona ?? DEFAULT_CONFIG.persona,
    agents: [...agents, ...extra],
  };
}

/** The diff without files under .review/: the attestation commit must not change the hash it attests. */
const stripReviewPaths = (diffText) =>
  diffText
    .split(/(?=^diff --git )/m)
    .filter((section) => {
      const header = section.split('\n')[0];
      return !header.startsWith('diff --git ') || !/ b\/\.review\//.test(header);
    })
    .join('');
export const hashDiff = (diffText) => createHash('sha256').update(stripReviewPaths(diffText)).digest('hex');

const quietGit = (cwd, ...args) => {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
};
/** The upstream when it is another branch (a branch tracking itself on origin is no base), else origin's HEAD. */
export function resolveBase(cwd) {
  // The config's `base` first (RMA-519): a branch name means origin's copy of it when there is one.
  const configured = loadConfig(cwd).base;
  if (configured) return quietGit(cwd, 'rev-parse', '--verify', '--quiet', `refs/remotes/origin/${configured}`) ? `origin/${configured}` : configured;
  const upstream = quietGit(cwd, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}');
  const branch = quietGit(cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
  if (upstream && branch && upstream.slice(upstream.indexOf('/') + 1) !== branch) return upstream;
  return quietGit(cwd, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD') ?? 'origin/main';
}
export const getCumulativeDiff = (base) => execFileSync('git', ['diff', `${base}..HEAD`], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
export const computeReviewHash = () => hashDiff(getCumulativeDiff(resolveBase()));
const trackedFilesAt = (ref, dir) => {
  try {
    return execFileSync('git', ['ls-tree', '--name-only', ref, '--', `${dir}/`], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
      .map((path) => path.slice(path.lastIndexOf('/') + 1));
  } catch {
    return [];
  }
};

/** One file per diff hash; every other file in the dir goes, except those the base already tracks. */
function writeAttestation(attestation, dir = ATTESTATIONS_DIR, protect = []) {
  mkdirSync(dir, { recursive: true });
  const keep = new Set([`${attestation.diffHash}.json`, ...protect]);
  for (const entry of readdirSync(dir)) if (!keep.has(entry)) rmSync(join(dir, entry), { recursive: true, force: true });
  writeFileSync(join(dir, `${attestation.diffHash}.json`), `${JSON.stringify(attestation, null, 2)}\n`);
}
const parse = (path) => {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
};
const readAttestationFor = (diffHash, dir = ATTESTATIONS_DIR) => parse(join(dir, `${diffHash}.json`)) ?? parse(LEGACY_ATTESTATION_PATH);
const listAttestedHashes = (dir = ATTESTATIONS_DIR) =>
  existsSync(dir) ? readdirSync(dir).filter((entry) => entry.endsWith('.json')).map((entry) => entry.slice(0, -'.json'.length)) : [];
const isAttestationValid = (attestation, currentHash) => Boolean(attestation) && attestation.overall === 'PASS' && attestation.diffHash === currentHash;
export const deriveOverall = (perAgent) => {
  const results = Object.values(perAgent);
  return results.length > 0 && results.every((result) => result.verdict === 'PASS') ? 'PASS' : 'FAIL';
};

const PATTERNS = [
  { name: 'sf-access-token', regex: /00D[A-Za-z0-9]{12,}![A-Za-z0-9._]{20,}/ },
  { name: 'bearer-token', regex: /Bearer\s+([A-Za-z0-9._-]{20,})/ },
  { name: 'private-key', regex: /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/ },
  { name: 'aws-access-key', regex: /AKIA[0-9A-Z]{16}/ },
  { name: 'api-key', regex: /\bapi[_-]?key\s*[:=]\s*['"]?([A-Za-z0-9._-]{16,})/i },
  // An assignment (`=`/`:`) is required, so prose like "secret candidate" is not flagged.
  { name: 'generic-secret', regex: /\b(?:client[_-]?secret|secret|password|passwd|pwd)\s*[:=]\s*['"]?([^\s'"]{8,})/i },
];
const ALLOWLIST = /EXAMPLE|PLACEHOLDER|SAMPLE|DUMMY|FAKE|REDACTED|CHANGEME|YOUR[_-]/i;
/** Added lines that look like a secret, with file and line; a value matching an allowlist marker is skipped. */
export function scanForSecrets(diffText, extraAllowlist = []) {
  const allowed = (value) => ALLOWLIST.test(value) || extraAllowlist.some((marker) => value.toLowerCase().includes(marker.toLowerCase()));
  const findings = [];
  let currentFile = '';
  let newLine = 0;
  for (const rawLine of diffText.split('\n')) {
    if (rawLine.startsWith('+++ ')) {
      currentFile = rawLine.replace(/^\+\+\+ (b\/)?/, '');
      continue;
    }
    if (rawLine.startsWith('--- ')) continue;
    if (rawLine.startsWith('@@')) {
      const match = /\+(\d+)/.exec(rawLine);
      newLine = match ? Number.parseInt(match[1], 10) : 0;
      continue;
    }
    if (rawLine.startsWith('-')) continue;
    if (rawLine.startsWith('+')) {
      const content = rawLine.slice(1);
      for (const pattern of PATTERNS) {
        const match = pattern.regex.exec(content);
        if (!match) continue;
        const value = match[1] ?? match[0];
        if (!allowed(value)) findings.push({ pattern: pattern.name, file: currentFile, line: newLine, excerpt: content.trim().slice(0, 80) });
      }
    }
    newLine += 1;
  }
  return findings;
}

function gate(argv) {
  const baseIndex = argv.indexOf('--base');
  const base = baseIndex >= 0 ? argv[baseIndex + 1] : resolveBase();
  const diff = getCumulativeDiff(base);
  const { secretAllowlist } = loadConfig();
  const secrets = scanForSecrets(diff, secretAllowlist);
  const hash = argv.includes('--secrets-only') ? null : hashDiff(diff);
  const attestationOk = hash === null || isAttestationValid(readAttestationFor(hash), hash);
  if (attestationOk && secrets.length === 0) {
    console.log('✓ review-gate: checks passed.');
    return 0;
  }
  const bar = '━'.repeat(62);
  console.error(`\n${bar}\n  ✖  PUSH BLOCKED by review-gate\n${bar}\n`);
  let step = 1;
  if (!attestationOk) {
    console.error(`  ${step}) Review not passed for THIS change set.`);
    console.error('     No `.review/attestations/<diffHash>.json` matching the current diff was found');
    console.error('     (missing, or stale because the diff changed since the last review).');
    const onFile = listAttestedHashes();
    if (onFile.length > 0) {
      console.error(`     On file: attestation(s) for diff ${onFile.map((hash) => hash.slice(0, 12)).join(', ')}; the current diff has changed since.`);
    }
    console.error('     → Run  /review  in Claude Code. On all-pass it writes the attestation;\n       then push again.\n');
    step += 1;
  }
  if (secrets.length > 0) {
    console.error(`  ${step}) ${secrets.length} possible secret(s) in the diff (blocks regardless of review):`);
    for (const finding of secrets) {
      console.error(`     • ${finding.pattern}  ${finding.file ? `${finding.file}:${finding.line}` : `line ${finding.line}`}`);
      console.error(`         ${finding.excerpt}`);
    }
    console.error('     → Remove the secret (use env / a secret store). If it is a false positive (test fixture / docs');
    console.error('       example), add a marker to `secretAllowlist` in .claude/review.config.json (matched as a');
    console.error('       substring of the value), make it match EXAMPLE/PLACEHOLDER/…, or keep the literal out of source.\n');
  }
  console.error('  Note: `git push --no-verify` skips this local hook, but the CI review-gate\n  will still reject the change.\n');
  return 1;
}

function attest(perAgentJson) {
  const perAgent = JSON.parse(perAgentJson ?? '{}');
  const commitSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const attestation = { diffHash: computeReviewHash(), commitSha, perAgent, overall: deriveOverall(perAgent), timestamp: new Date().toISOString() };
  writeAttestation(attestation, ATTESTATIONS_DIR, trackedFilesAt(resolveBase(), ATTESTATIONS_DIR));
  console.log(`Wrote attestation: ${attestation.overall} (${attestation.diffHash.slice(0, 12)} @ ${commitSha.slice(0, 12)})`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...rest] = process.argv.slice(2);
  if (command === 'info') process.stdout.write(JSON.stringify({ base: resolveBase(), hash: computeReviewHash(), config: loadConfig() }));
  else if (command === 'gate') process.exit(gate(rest));
  else if (command === 'attest') attest(rest[0]);
  else {
    console.error('usage: harness.mjs info | gate [--base <ref>] [--secrets-only] | attest <perAgent JSON>');
    process.exit(2);
  }
}
