#!/usr/bin/env bash
# The background review in the Claude Code status line (RMA-524). Prints one line while a review job runs —
#   ⚙ review <branch> · run 1/3 · reviewing abc1234 · 3 min · ETA ~5-10 min a run
# — with the branch as a link to the job's log (a click opens it where the terminal supports links), and
# nothing otherwise. The job writes ~/.claude/progress/current.json; a beacon older than 15 minutes is
# ignored.
# Use: no status line yet → in ~/.claude/settings.json, "statusLine": {"type": "command", "command":
# "bash <this file>", "refreshInterval": 15}. A status line of your own → call this file from it.
node -e '
  const fs = require("fs");
  let b;
  try { b = JSON.parse(fs.readFileSync(`${process.env.HOME}/.claude/progress/current.json`, "utf8")); } catch { process.exit(0); }
  if (!String(b.task || "").startsWith("review ") || Date.now() / 1000 - (b.updated_epoch || 0) > 900) process.exit(0);
  const name = b.log ? `\u001b]8;;file://${b.log}\u001b\\⚙ ${b.task}\u001b]8;;\u001b\\` : `⚙ ${b.task}`;
  const parts = [`${name} ${b.step}/${b.total}`, b.item, b.eta && `ETA ${b.eta}`].filter(Boolean);
  console.log(`\u001b[2m${parts.join(" · ")}\u001b[0m`);
' 2>/dev/null
