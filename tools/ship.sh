#!/usr/bin/env bash
# ship.sh: the "as we go" step after every merge to main (Jason, 2026-12-01 21:44: "keep the Discord updated
# and the Git as you go... set up some kind of a process").
# What it does: refuses unless the tree is clean and the gates are green, then publishes a clean snapshot to
# the public repo and prints the line to post in Discord (posting stays a hand step: Discord forbids automating
# a user account).
# Works when: it ends with "published <sha>" and `git ls-remote origin main` equals `git rev-parse public`.
# Stale when: the private history is clean enough to push main directly, or updates move to a room on The Commons.
# Usage: tools/ship.sh "one-line summary of what landed"
set -euo pipefail
msg="${1:?one-line summary of what landed}"
cd "$(git rev-parse --show-toplevel)"
[ -z "$(git status --porcelain)" ] || { echo "tree not clean: commit first"; exit 1; }
[ "$(git branch --show-current)" = "main" ] || { echo "not on main"; exit 1; }
npm run typecheck >/dev/null 2>&1 || { echo "typecheck RED: not shipping"; exit 1; }
npm test >/dev/null 2>&1 || { echo "tests RED: not shipping"; exit 1; }
bash tools/publish-snapshot.sh "$msg"
echo
echo "POST IN DISCORD (Skynet Capital #ai), by hand:"
echo "Build update on The Commons: $msg. Repo: https://github.com/Wentinkjason/the-commons"
