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
# Each gate's output is kept in a temp log and its failing lines are printed when it goes red (2026-12-02 19:29: the
# web suite went red here once with its output thrown away, then passed 333/333 by hand a minute later, so nobody
# could say which test it was). A red gate gets ONE rerun; a pass on the rerun ships and says "passed on rerun".
shiplog="$(mktemp -d)"
gate() { # gate <name> <command...>
  local name="$1"; shift
  local log="$shiplog/${name// /-}.log"
  if "$@" >"$log" 2>&1; then return 0; fi
  echo "$name RED on the first run; failing lines:"
  grep -E "FAIL|×|✗|Error:|timed out|AssertionError|error TS" "$log" | sed 's/\x1b\[[0-9;]*m//g' | head -15 || true
  if "$@" >"$log.rerun" 2>&1; then echo "$name passed on rerun (first run's log: $log)"; return 0; fi
  echo "$name RED twice: not shipping (logs: $log, $log.rerun)"; exit 1
}
# The shared package is used through its built output (packages/shared/dist), which git does not carry. After a merge
# that adds an export there, every gate reads the OLD build and goes red for a reason that is not in the code
# (2026-12-03 03:08, the card-moves merge: "has no exported member 'keysSpread'", 5 API tests and typecheck red, all
# green after one build). So build it first, every time.
gate "shared build" npm run build -w packages/shared
gate "typecheck" npm run typecheck
# The API suite runs with at most 3 worker processes: with crews or a test lab loading the machine, the default
# pool loses workers or times out with no failed test (2026-12-02 14:05: plain `npm test` red here, the same commit
# 550/294/73 green a minute later with these flags). Web and shared run as they are.
gate "API tests" npm test -w apps/api -- --poolOptions.forks.maxForks=3 --poolOptions.forks.minForks=1
gate "web tests" npm test -w apps/web
gate "shared tests" npm test -w packages/shared
bash tools/publish-snapshot.sh "$msg"
echo
echo "POST IN DISCORD (Skynet Capital #ai), by hand:"
echo "Build update on The Commons: $msg. Repo: https://github.com/Wentinkjason/the-commons"
