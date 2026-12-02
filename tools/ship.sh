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
# The API suite runs with at most 3 worker processes: with crews or a test lab loading the machine, the default
# pool loses workers or times out with no failed test (2026-12-02 14:05: plain `npm test` red here, the same commit
# 550/294/73 green a minute later with these flags). Web and shared run as they are.
npm test -w apps/api -- --poolOptions.forks.maxForks=3 --poolOptions.forks.minForks=1 >/dev/null 2>&1 || { echo "API tests RED: not shipping"; exit 1; }
npm test -w apps/web >/dev/null 2>&1 || { echo "web tests RED: not shipping"; exit 1; }
npm test -w packages/shared >/dev/null 2>&1 || { echo "shared tests RED: not shipping"; exit 1; }
bash tools/publish-snapshot.sh "$msg"
echo
echo "POST IN DISCORD (Skynet Capital #ai), by hand:"
echo "Build update on The Commons: $msg. Repo: https://github.com/Wentinkjason/the-commons"
