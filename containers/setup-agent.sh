#!/usr/bin/env bash
# Prepares the project for an agent that has no access to GitHub, from /tmp/base.bundle.
# Usage: setup-agent.sh default-branch "git name" git-email
set -euo pipefail
git config --global user.name "$2"
git config --global user.email "$3"
git clone -q -b "$1" /tmp/base.bundle /workspace/project
cd /workspace/project
git remote set-url origin /sparky-pushes-after-checking
git checkout -q -b work
