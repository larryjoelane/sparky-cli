#!/usr/bin/env bash
# Prepares a fresh container: the sample project with a stand-in GitHub remote,
# and the agent settings from /settings, placed as its README describes.
# Usage: setup.sh [files.json]   {"path": "content"} to add or replace in the project
set -euo pipefail
S=/settings P=/workspace/project

install -D -m 644 "$S/claude/settings.json" ~/.claude/settings.json
install -D -m 644 "$S/claude/hooks/stay-in-folder.js" ~/.claude/hooks/stay-in-folder.js

cp -r /opt/sample-app "$P"
if [ -n "${1:-}" ]; then
  node -e '
    const fs = require("fs"), path = require("path");
    for (const [f, text] of Object.entries(JSON.parse(fs.readFileSync(process.argv[1], "utf8")))) {
      const p = path.join(process.argv[2], f);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, text);
    }' "$1" "$P"
fi
install -D -m 644 "$S/claude/workspace/.claude/settings.json" "$P/.claude/settings.json"
install -D -m 644 "$S/shared/scripts/release-gate.js" "$P/scripts/release-gate.js"

git config --global user.name "Test Agent"
git config --global user.email "agent@example.invalid"
git config --global init.defaultBranch main
git init -q --bare ~/origin.git
cd "$P"
git init -q
git add -A
git commit -qm "Start"
git remote add origin ~/origin.git
git push -q -u origin main
git checkout -q -b work
