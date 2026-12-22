#!/usr/bin/env bash
# What: infra/restore.sh's control flow (outside review 2026-12-02, M21) against a stub `docker` (stub-docker.sh: every
# psql statement recorded, chosen ones made to fail or to send restore.sh SIGTERM) and a stub `flock` (stub-flock.sh):
#   bash infra/test/restore.test.sh     prints "ok"/"FAIL" per check, then "restore tests: N passed, M failed"
# Checks: the happy path (the lock taken first, commons_restore's sessions ended and the copy closed before its rename,
# /api/v1/ready waited on); a held lock refuses before anything is touched; no `commons` refuses before the API stops;
# a SIGTERM while `commons` is closed and while it is moved aside, a refused statement while it is aside, and an
# unexpected failure (ERR) each end with the old database back under its name, open to connections, and the API started.
# Why: before M21 a dropped SSH session in step 2 left `commons` refusing connections and the API stopped, sessions on
# commons_restore blocked its drop and rename, and a nightly backup could run in the middle of a restore.
# How to tell it works: the last line says 0 failed and it exits 0. Run against restore.sh as it was before M21 it fails
# (no lock, no existence check, no FORCE, nothing put back after a signal).
# What makes it stale: restore.sh's statements or output lines (the checks read them), a new docker call (the stub
# exits 99 and names it). Not proof of the box: no real Postgres, rename or flock runs here.
set -uo pipefail

REPO_INFRA="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/infra" "$T/home" "$T/backups"
cp "$REPO_INFRA/test/stub-docker.sh" "$T/bin/docker"
cp "$REPO_INFRA/test/stub-flock.sh" "$T/bin/flock"
for f in restore.sh files-lib.sh dump-crypt.sh docker-compose.prod.yml; do cp "$REPO_INFRA/$f" "$T/infra/"; done
# A `sync` that does nothing: restore.sh flushes its journal with `sync FILE`, which Git Bash refuses on Windows, and
# the whole-disk fallback takes most of a second per step here. The box runs the real one.
printf '#!/bin/sh\nexit 0\n' > "$T/bin/sync"
chmod +x "$T/bin/docker" "$T/bin/flock" "$T/bin/sync" "$T/infra/"*.sh
export PATH="$T/bin:$PATH" HOME="$T/home" BACKUP_DIR="$T/backups" STUB_LOG="$T/docker.log"
unset STUB_FLOCK_EXIT STUB_PSQL_FAIL STUB_PSQL_SIGNAL STUB_DB_EXISTS STUB_API_READY STUB_STOP_FAIL
DUMP="$T/backups/commons-20261204-031700.dump"
printf 'PGDMP fake dump\n' > "$DUMP"

passed=0 failed=0
ok() { echo "ok    $1"; passed=$((passed + 1)); }
bad() { echo "FAIL  $1"; failed=$((failed + 1)); }
check() { local what="$1"; shift; if "$@"; then ok "$what"; else bad "$what"; fi; }
has() { printf '%s' "$1" | grep -qF -- "$2"; }
logged() { grep -qF -- "$1" "$STUB_LOG"; }
# Line numbers in the stub's log (0 when absent), to check order: first/last holding a fixed string, or matching a regex.
at() { local n; n="$(grep -nF -- "$1" "$STUB_LOG" | head -n 1 | cut -d: -f1)"; echo "${n:-0}"; }
last() { local n; n="$(grep -nF -- "$1" "$STUB_LOG" | tail -n 1 | cut -d: -f1)"; echo "${n:-0}"; }
lastre() { local n; n="$(grep -nE -- "$1" "$STUB_LOG" | tail -n 1 | cut -d: -f1)"; echo "${n:-0}"; }
PUT_BACK='^psql: ALTER DATABASE commons_before_restore_[0-9_]+ RENAME TO commons$'
run() { : > "$STUB_LOG"; rm -f "$STUB_LOG.dbs"; out="$(env "$@" "$T/infra/restore.sh" "$DUMP" --yes 2>&1)"; code=$?; }

echo "== the happy path"
run X=1
check "exits 0 and says restore ok" eval '[ "$code" = 0 ] && has "$out" "restore ok"'
check "takes the lock (flock -w 600 9) before any docker call" eval '[ "$(at "flock -w 600 9")" -gt 0 ] && [ "$(at "flock -w")" -lt "$(at "docker ")" ]'
check "the lock file is in BACKUP_DIR" [ -e "$BACKUP_DIR/.commons-db.lock" ]
check "checks that commons exists before stopping the API" eval '[ "$(at "FROM pg_database")" -gt 0 ] && [ "$(at "FROM pg_database")" -lt "$(at "stop api")" ]'
check "drops an old commons_restore WITH (FORCE)" logged "DROP DATABASE IF EXISTS commons_restore WITH (FORCE)"
check "closes commons_restore and ends its sessions before renaming it" eval \
  '[ "$(at "ALTER DATABASE commons_restore WITH ALLOW_CONNECTIONS false")" -gt 0 ] && [ "$(at "datname = '"'"'commons_restore'"'"'")" -gt 0 ] && [ "$(at "datname = '"'"'commons_restore'"'"'")" -lt "$(at "ALTER DATABASE commons_restore RENAME TO commons")" ]'
check "opens the restored commons to connections" eval '[ "$(last "ALTER DATABASE commons WITH ALLOW_CONNECTIONS true")" -gt "$(at "commons_restore RENAME TO commons")" ]'
check "waits on /api/v1/ready" logged "api/v1/ready"
check "never asks /api/v1/health" bash -c '! grep -qF "api/v1/health" "$1"' _ "$STUB_LOG"

echo "== a backup holds the lock"
run STUB_FLOCK_EXIT=1
check "fails" [ "$code" != 0 ]
check "says a backup is running" has "$out" "a backup is running"
check "touched nothing (no docker call at all)" bash -c '! grep -q "^docker " "$1"' _ "$STUB_LOG"

echo "== no database named commons"
run STUB_DB_EXISTS=
check "fails" [ "$code" != 0 ]
check "says there is no database named commons" has "$out" "there is no database named commons"
check "never stopped the API" bash -c '! grep -qF "stop api" "$1"' _ "$STUB_LOG"
check "never created commons_restore" bash -c '! grep -qF "CREATE DATABASE" "$1"' _ "$STUB_LOG"

echo "== SIGTERM while commons is closed to connections"
run STUB_PSQL_SIGNAL="ALTER DATABASE commons WITH ALLOW_CONNECTIONS false"
check "fails, saying it was interrupted at stage closed" eval '[ "$code" != 0 ] && has "$out" "interrupted during the swap (stage: closed)"'
check "commons is opened again after the signal" eval '[ "$(last "ALTER DATABASE commons WITH ALLOW_CONNECTIONS true")" -gt "$(at "ALTER DATABASE commons WITH ALLOW_CONNECTIONS false")" ]'
check "the API is started again" eval '[ "$(last "up -d api")" -gt "$(at "stop api")" ]'
check "nothing was renamed" bash -c '! grep -qF "RENAME TO" "$1"' _ "$STUB_LOG"

echo "== SIGTERM right after commons was moved aside"
run STUB_PSQL_SIGNAL="ALTER DATABASE commons RENAME TO commons_before_restore_"
# The signal lands before restore.sh's next line, so $stage may still say closed: reopen() reads the databases instead.
check "fails, saying it was interrupted" eval '[ "$code" != 0 ] && has "$out" "interrupted during the swap"'
check "the old database is renamed back to commons, after it was moved aside" eval '[ "$(lastre "$PUT_BACK")" -gt "$(at "RENAME TO commons_before_restore_")" ]'
check "commons_restore never became commons" bash -c '! grep -qF "commons_restore RENAME TO commons" "$1"' _ "$STUB_LOG"
check "commons is opened again and the API started" eval '[ "$(last "ALTER DATABASE commons WITH ALLOW_CONNECTIONS true")" -gt "$(lastre "$PUT_BACK")" ] && [ "$(last "up -d api")" -gt "$(at "stop api")" ]'

echo "== a refused statement while commons is aside (the copy can't be closed)"
run STUB_PSQL_FAIL="ALTER DATABASE commons_restore WITH ALLOW_CONNECTIONS false"
check "fails, saying the old database is put back" eval '[ "$code" != 0 ] && has "$out" "the old database is put back"'
check "the old database is renamed back to commons" eval '[ "$(lastre "$PUT_BACK")" -gt "$(at "RENAME TO commons_before_restore_")" ]'
check "commons_restore never became commons" bash -c '! grep -qF "commons_restore RENAME TO commons" "$1"' _ "$STUB_LOG"
check "the API is started again" eval '[ "$(last "up -d api")" -gt "$(at "stop api")" ]'

echo "== an unexpected failure in step 2 (ERR: stopping the API fails)"
run STUB_STOP_FAIL=1
check "fails, naming the failed line" eval '[ "$code" != 0 ] && has "$out" "a command failed at line"'
check "the API is started again" eval '[ "$(last "up -d api")" -gt "$(at "stop api")" ]'
check "commons was never closed or renamed" bash -c '! grep -qE "ALLOW_CONNECTIONS false|RENAME TO" "$1"' _ "$STUB_LOG"

echo "== --no-api (M19: a rollback across a migration)"
: > "$STUB_LOG"; rm -f "$STUB_LOG.dbs"
out="$("$T/infra/restore.sh" "$DUMP" --yes --no-api 2>&1)"; code=$?
check "exits 0 and says the API is left stopped" eval '[ "$code" = 0 ] && has "$out" "the API is left STOPPED"'
check "the swap happened" logged "ALTER DATABASE commons_restore RENAME TO commons"
check "the API was stopped and never started again" eval '[ "$(at "stop api")" -gt 0 ] && [ "$(last "up -d api")" = 0 ]'
check "nothing waited on the API" bash -c '! grep -qF "api/v1/ready" "$1"' _ "$STUB_LOG"
: > "$STUB_LOG"; rm -f "$STUB_LOG.dbs"
out="$("$T/infra/restore.sh" "$DUMP" --yes --no-apii 2>&1)"; code=$?
check "a misspelt argument after --yes is refused before anything runs" eval '[ "$code" != 0 ] && has "$out" "unknown argument: --no-apii" && ! grep -q "^docker " "$STUB_LOG"'

echo "== --practice (2026-12-22): a throwaway database, the live one never touched"
: > "$STUB_LOG"; rm -f "$STUB_LOG.dbs" "$STUB_LOG.api"
out="$("$T/infra/restore.sh" "$DUMP" --yes --practice 2>&1)"; code=$?
check "exits 0 and says practice restore ok with the counts" eval '[ "$code" = 0 ] && has "$out" "practice restore ok" && has "$out" "3 people, 2 rooms, 10 messages"'
check "takes the lock first" eval '[ "$(at "flock -w")" -gt 0 ] && [ "$(at "flock -w")" -lt "$(at "docker ")" ]'
check "restores into commons_practice only" eval 'logged "CREATE DATABASE commons_practice TEMPLATE template0" && grep -q "pg_restore -U commons -d commons_practice " "$STUB_LOG" && ! grep -qE "pg_restore .*-d commons( |$)" "$STUB_LOG"'
check "counts are read from commons_practice" grep -qE "psql -U commons -d commons_practice .*count\(\*\) FROM users" "$STUB_LOG"
check "the live database is never renamed, closed, dropped or written" bash -c '! grep -qE "RENAME|ALLOW_CONNECTIONS|DROP DATABASE IF EXISTS commons( |$)|-d commons( |$)" "$1"' _ "$STUB_LOG"
check "the API is never stopped or started, postgres never (re)created" bash -c '! grep -qE "compose .* (stop|up|restart) " "$1"' _ "$STUB_LOG"
check "commons_practice is dropped again; commons is as it was" eval 'logged "DROP DATABASE IF EXISTS commons_practice WITH (FORCE)" && [ "$(cat "$STUB_LOG.dbs")" = "commons original yes" ]'
check "no journal is written" [ ! -e "$BACKUP_DIR/.commons-restore.journal" ]
: > "$STUB_LOG"; rm -f "$STUB_LOG.dbs"
out="$(env STUB_PSQL_FAIL="CREATE DATABASE commons_practice" "$T/infra/restore.sh" "$DUMP" --yes --practice 2>&1)"; code=$?
check "a failure says practice restore FAILED and leaves the live database alone" eval '[ "$code" != 0 ] && has "$out" "practice restore FAILED" && [ "$(cat "$STUB_LOG.dbs")" = "commons original yes" ]'
: > "$STUB_LOG"; rm -f "$STUB_LOG.dbs"
printf 'stage=aside\n' > "$BACKUP_DIR/.commons-restore.journal"
out="$("$T/infra/restore.sh" "$DUMP" --yes --practice 2>&1)"; code=$?
rm -f "$BACKUP_DIR/.commons-restore.journal"
check "with a killed restore's journal there, it refuses and changes nothing" eval '[ "$code" != 0 ] && has "$out" "journal" && ! grep -q "CREATE DATABASE\|RENAME" "$STUB_LOG"'
: > "$STUB_LOG"
out="$("$T/infra/restore.sh" "$DUMP" --yes --practice --no-api 2>&1)"; code=$?
check "--practice with --no-api is refused before anything runs" eval '[ "$code" != 0 ] && ! grep -q "^docker " "$STUB_LOG"'

echo "restore tests: $passed passed, $failed failed"
[ "$failed" = 0 ]
