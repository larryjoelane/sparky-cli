#!/usr/bin/env bash
# Starts run.mjs on Linux and macOS. On Windows, use run.ps1.
exec node "$(dirname "$0")/run.mjs" "$@"
