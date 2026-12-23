#!/usr/bin/env bash
# shellcheck disable=SC2016 # single-quoted conditions are expanded later (eval) on purpose
# What: infra/backup.sh keeps the newest audit seal off the box (docs/AUDIT-CHAIN-SPEC.md section 6): it reads the
# newest seal's number and first 16 hex of its hash from audit_seals, puts them in the "backup ok" line, and tags the
# night's restic snapshot `audit-seal-<n>-<hex>` (listable off the box with `restic snapshots`, no restore). A database
# without seals (before migration 0057, or nothing sealed yet), or an answer that isn't a seal, says "audit seal: none"
# and the backup still counts. `docker` is infra/test/stub-docker.sh (STUB_AUDIT_SEAL is psql's answer); restic is the
# real one on this machine (its part is skipped, and said so, when there is none).
#   bash infra/test/audit-seal.test.sh     prints "ok"/"FAIL" per check, then "audit seal tests: N passed, M failed"
# Why: a person with full access to the box can re-seal the whole chain; only a seal kept elsewhere shows it.
# How to tell it works: the last line says 0 failed. Written before the backup.sh lines: against the old script the
# line and the tag checks fail.
# What makes it stale: backup.sh's ok line, the tag's shape (audit-verify --expect reads <n>:<hex>).
# Never reads infra/.env: the scripts are copied into the temp folder, whose infra/ has no .env.
set -uo pipefail

REPO_INFRA="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/infra" "$T/home"
cp "$REPO_INFRA/test/stub-docker.sh" "$T/bin/docker"
cp "$REPO_INFRA/test/stub-flock.sh" "$T/bin/flock"
for f in backup.sh files-lib.sh dump-crypt.sh docker-compose.prod.yml; do cp "$REPO_INFRA/$f" "$T/infra/"; done
chmod +x "$T/bin/docker" "$T/bin/flock" "$T/infra/"*.sh
export PATH="$T/bin:$PATH" HOME="$T/home" STUB_LOG="$T/docker.log"
export BACKUP_DIR="$T/backups" FILES_SRV="$T/srv" STUB_FILES_ENABLED=0 STUB_DOCKER_ROOT="$T/dockerroot"
unset RESTIC_REPOSITORY RESTIC_PASSWORD AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY DUMP_PUBLIC_KEY
mkdir -p "$STUB_DOCKER_ROOT"
I="$T/infra"

passed=0 failed=0
ok() { echo "ok    $1"; passed=$((passed + 1)); }
bad() { echo "FAIL  $1"; failed=$((failed + 1)); }
check() { local what="$1"; shift; if "$@"; then ok "$what"; else bad "$what"; fi; }
has() { printf '%s' "$1" | grep -qF -- "$2"; }
run() { out="$("$@" 2>&1)"; code=$?; }
SEAL="412:3f9a0c1d2e3b4a59"

echo "== a seal, no repository"
run env STUB_AUDIT_SEAL="$SEAL" "$I/backup.sh"
check "exits 0" [ "$code" = 0 ]
check "the ok line names the seal" has "$out" "audit seal #412 3f9a0c1d2e3b4a59"
check "LAST-OK keeps it too" grep -qF "audit seal #412 3f9a0c1d2e3b4a59" "$BACKUP_DIR/LAST-OK"
check "it was read with psql from audit_seals, newest first" grep -qE "psql: SELECT seq \|\| ':' \|\| left\(hash, 16\) FROM audit_seals ORDER BY seq DESC LIMIT 1" "$STUB_LOG"

echo "== no seals (before 0057, or nothing sealed yet), and an answer that isn't a seal"
run env STUB_AUDIT_SEAL="" "$I/backup.sh"
check "exits 0 and says none" eval '[ "$code" = 0 ] && has "$out" "audit seal: none"'
run env STUB_AUDIT_SEAL="ERROR: relation \"audit_seals\" does not exist" "$I/backup.sh"
check "garbage: exits 0 and says none" eval '[ "$code" = 0 ] && has "$out" "audit seal: none"'
run env STUB_AUDIT_SEAL="412:3f9a" "$I/backup.sh"
check "a short hash: none" has "$out" "audit seal: none"
run env STUB_AUDIT_SEAL="$SEAL" STUB_PSQL_FAIL="audit_seals" "$I/backup.sh"
check "psql failing: exits 0 and says none" eval '[ "$code" = 0 ] && has "$out" "audit seal: none"'

if command -v restic > /dev/null 2>&1; then
  echo "== with a repository: the snapshot carries the seal as a tag"
  export RESTIC_REPOSITORY="$T/repo" RESTIC_PASSWORD="test-only" AWS_ACCESS_KEY_ID=x AWS_SECRET_ACCESS_KEY=x
  repo_native="$(command -v cygpath > /dev/null && cygpath -w "$T/repo" || echo "$T/repo")"
  run env STUB_AUDIT_SEAL="$SEAL" "$I/backup.sh"
  check "exits 0" [ "$code" = 0 ]
  tags="$(RESTIC_REPOSITORY="$repo_native" restic --no-cache snapshots --json --tag nightly)"
  check "the snapshot is tagged audit-seal-412-3f9a0c1d2e3b4a59" has "$tags" '"audit-seal-412-3f9a0c1d2e3b4a59"'
  check "  and still nightly (forget keeps working)" has "$tags" '"nightly"'
  run env STUB_AUDIT_SEAL="" "$I/backup.sh"
  tags="$(RESTIC_REPOSITORY="$repo_native" restic --no-cache snapshots --json --tag nightly)"
  check "no seal: a snapshot with no audit-seal tag beside the first" eval '[ "$(printf "%s" "$tags" | grep -o "audit-seal-" | wc -l)" = 1 ]'
else
  echo "SKIP  the restic tag (no restic on PATH)"
fi

echo "audit seal tests: $passed passed, $failed failed"
[ "$failed" = 0 ]
