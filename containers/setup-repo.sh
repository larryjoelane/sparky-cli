#!/usr/bin/env bash
# Prepares a fresh container for work on a real GitHub repository.
# Usage: GH_TOKEN=... setup-repo.sh owner/name branch "git name" git-email
set -euo pipefail
S=/settings P=/workspace/project
install -D -m 644 "$S/claude/settings.json" ~/.claude/settings.json
install -D -m 644 "$S/claude/hooks/stay-in-folder.js" ~/.claude/hooks/stay-in-folder.js
git config --global user.name "$3"
git config --global user.email "$4"
# git asks gh, and gh reads GH_TOKEN, so the token is never written to disk.
git config --global credential.https://github.com.helper '!gh auth git-credential'
git clone -q "https://github.com/$1.git" "$P"
cd "$P"
for f in .claude/settings.json scripts/release-gate.js; do
  [ -f "$f" ] || { echo "$1 has no $f. Install agentic-settings there first."; exit 1; }
done
git checkout -q -b "$2"
