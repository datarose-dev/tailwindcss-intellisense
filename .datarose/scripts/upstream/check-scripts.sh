#!/usr/bin/env bash
set -euo pipefail

base=$(git merge-base HEAD origin/upstream)
git diff --exit-code "$base" -- scripts
