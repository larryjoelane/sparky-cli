#!/usr/bin/env bash
# Puts an agent's commits next to the code they started from, without running any of it.
# Prints the agent's last commit.
# Usage: setup-look.sh default-branch base-commit
set -euo pipefail
# Repositories have one of two formats, which show in the length of a commit's name.
format=sha1
[ "${#2}" -eq 64 ] && format=sha256
git init -q --bare --object-format="$format" /tmp/look.git
cd /tmp/look.git
git fetch -q /tmp/base.bundle "refs/heads/$1:refs/heads/base"
[ "$(git rev-parse refs/heads/base)" = "$2" ] || { echo "the starting point is not $2"; exit 1; }
git -c fetch.fsckObjects=true fetch -q /tmp/work.bundle HEAD:refs/heads/work
git merge-base --is-ancestor refs/heads/base refs/heads/work || { echo "the work does not continue from $2"; exit 1; }
git rev-parse refs/heads/work
