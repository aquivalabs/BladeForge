#!/usr/bin/env node
// Keeps two Claude Code sessions from moving HEAD under each other in one checkout (RMA-507).
// A session records itself in the checkout where it runs git, and only there; a session that then tries
// to switch branches while another live session holds the same checkout is refused and told to use a
// worktree. A session that ran no git there for IDLE_MS no longer holds it.
// Usage (hooks.json): checkout-guard.mjs register | unregister | guard, with the hook's JSON on stdin.
// Exit 2 with a message on stderr refuses the tool call; any error inside the guard lets the call through.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** True when a shell command switches the branch of the checkout it runs in. */
export function movesHead(command) {
  return String(command || '')
    .split(/&&|\|\||;|\|/)
    .map((part) => part.trim())
    .some((part) => {
      const words = part.split(/\s+/);
      // git must be the command itself, after any VAR=value assignments, not an argument of another.
      const at = words.findIndex((word) => !/^\w+=/.test(word));
      if (words[at] !== 'git') return /^gh\s+pr\s+checkout\b/.test(part);
      const rest = words.slice(at + 1);
      if (rest[0] === '-C') return false;
      if (rest[0] === 'switch') return true;
      if (rest[0] !== 'checkout') return false;
      const args = rest.slice(1);
      return args.length > 0 && args[0] !== '--' && !args.includes('--') && args[0] !== '-p';
    });
}

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** The Claude Code process this hook belongs to: the nearest ancestor named claude. */
function sessionPid() {
  let pid = process.ppid;
  for (let hop = 0; hop < 8 && pid > 1; hop += 1) {
    const [ppid, ...name] = execFileSync('ps', ['-o', 'ppid=,comm=', '-p', String(pid)], { encoding: 'utf8' }).trim().split(/\s+/);
    if (basename(name.join(' ')) === 'claude') return pid;
    pid = Number(ppid);
  }
  return process.ppid;
}

/** A session holds a checkout only while its process lives and it ran git there within this window. */
export const IDLE_MS = 2 * 60 * 60 * 1000;

const alive = (pid) => {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
};

/** True when a recorded session still holds the checkout. */
export const holds = (path, now = Date.now(), isAlive = alive) =>
  isAlive(readFileSync(path, 'utf8')) && now - statSync(path).mtimeMs < IDLE_MS;

function placeOf(cwd) {
  const top = git(cwd, 'rev-parse', '--show-toplevel');
  const common = git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  const key = createHash('sha1').update(top).digest('hex').slice(0, 12);
  return { top, root: join(common, 'claude-sessions'), dir: join(common, 'claude-sessions', key) };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
    const session = String(input.session_id || '');
    const mode = process.argv[2];
    if (!session || !input.cwd) process.exit(0);

    if (mode === 'unregister') {
      const { root } = placeOf(input.cwd);
      if (existsSync(root)) for (const key of readdirSync(root)) rmSync(join(root, key, session), { force: true });
      process.exit(0);
    }

    // A session holds only the checkout it is in now: moving to a worktree frees the one it left.
    const { top, root, dir } = placeOf(input.cwd);
    for (const key of existsSync(root) ? readdirSync(root) : []) {
      if (join(root, key) !== dir) rmSync(join(root, key, session), { force: true });
    }
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, session), String(sessionPid()));
    if (mode !== 'guard' || !movesHead(input.tool_input?.command)) process.exit(0);

    const others = readdirSync(dir).filter((name) => name !== session && holds(join(dir, name)));
    if (others.length > 0) {
      process.stderr.write(
        `checkout-guard: another live Claude session (${others.length}) is working in ${top}; switching branches here would change its files under it. ` +
          'Use a built-in worktree for this work (EnterWorktree), or finish in the other session first.\n'
      );
      process.exit(2);
    }
  } catch {
    process.exit(0);
  }
}
