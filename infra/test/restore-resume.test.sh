#!/usr/bin/env bash
# shellcheck disable=SC2016 # conditions in single quotes are expanded later by eval, on purpose
# What: infra/restore.sh killed where no trap runs (SIGKILL: the OOM killer, a reboot, a lost VM) at each stage that
# matters, then run again, against the stubs infra/test/restore.test.sh uses (stub-docker.sh's STUB_KILL_AFTER kills
# restore.sh right after a chosen call has run; its database list says whose data each database holds and whether it
# takes connections, its API file whether the API runs):
#   bash infra/test/restore-resume.test.sh   prints "ok"/"FAIL" per check, then "restore resume tests: N passed, M failed"
# Checks: killed while restoring into commons_restore, right after commons was renamed aside, right after
# commons_restore became commons, before the API start, right after it, and after a --no-api swap. The next run rolls
# back (the aside copy renamed back, the half-made copy dropped) and then restores, or finishes a complete swap without
# restoring twice; every time the site ends with a commons database open to connections and the API running (left
# stopped only after a --no-api swap), the original data is never dropped, and the journal is gone. A kill during the
# roll back itself is picked up by a third run. Databases the journal can't explain (both gone; both there before the
# swap; an unreadable journal) stop the run with what was found, changing nothing. A caught signal (TERM) still undoes
# the swap and leaves no journal, and never starts the API on a --no-api swap.
# Why: before the journal, a kill right after the aside rename left no commons and the API stopped, and the next run
# refused with a by-hand instruction; the original data was safe under the aside name but nothing put it back.
# How to tell it works: the last line says 0 failed and it exits 0. Against restore.sh as it was before the journal it
# fails (the rerun refuses: "there is no database named commons").
# What makes it stale: restore.sh's statements, stages or output lines (the checks read them); a new docker call (the
# stub exits 99 and names it). Not proof of the box: no real Postgres, rename, fsync or reboot runs here.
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
unset STUB_FLOCK_EXIT STUB_PSQL_FAIL STUB_PSQL_SIGNAL STUB_DB_EXISTS STUB_API_READY STUB_STOP_FAIL STUB_KILL_AFTER
DUMP="$T/backups/commons-20261204-031700.dump"
DUMP2="$T/backups/commons-20261205-031700.dump"
printf 'PGDMP fake dump\n' > "$DUMP"
printf 'PGDMP another fake dump\n' > "$DUMP2"
J="$T/backups/.commons-restore.journal"
ALL="$T/all-runs.log" # every run's docker log, for "the aside copy is never dropped"
: > "$ALL"

passed=0 failed=0
ok() { echo "ok    $1"; passed=$((passed + 1)); }
bad() { echo "FAIL  $1"; failed=$((failed + 1)); }
check() { local what="$1"; shift; if "$@"; then ok "$what"; else bad "$what"; fi; }
has() { printf '%s' "$1" | grep -qF -- "$2"; }
# The stub's state: the database list ("<name> <data> <connections>"), one database's line, the API, the journal.
dbs() { cat "$STUB_LOG.dbs" 2>/dev/null; }
db() { dbs | grep -- "^$1 "; }
api() { cat "$STUB_LOG.api" 2>/dev/null || echo up; }
jget() { sed -n "s/^$1=//p" "$J" 2>/dev/null; }
# Line number of the first docker-log line holding a fixed string (0 when none).
at() { local n; n="$(grep -nF -- "$1" "$STUB_LOG" | head -n 1 | cut -d: -f1)"; echo "${n:-0}"; }
inlog() { grep -qE -- "$1" "$STUB_LOG"; }
# A box before any restore: commons holds the original data and takes connections, the API runs, no journal.
fresh() { rm -f "$STUB_LOG" "$STUB_LOG.dbs" "$STUB_LOG.api" "$J" "$J.tmp"; : > "$STUB_LOG"; }
# `killed <pattern> <restore.sh arguments>`: a run killed right after the docker call matching <pattern>.
# Sets out1, code1, and what its journal says (stage1, aside1, api1).
killed() {
  local pat="$1"; shift
  : > "$STUB_LOG"
  out1="$(STUB_KILL_AFTER="$pat" "$T/infra/restore.sh" "$@" 2>&1)"; code1=$?
  cat "$STUB_LOG" >> "$ALL"
  stage1="$(jget stage)"; aside1="$(jget aside)"; api1="$(jget api)"
}
# `again <restore.sh arguments>`: the next run, nothing killed. Sets out2, code2; $STUB_LOG is this run's calls only.
again() {
  : > "$STUB_LOG"
  out2="$("$T/infra/restore.sh" "$@" 2>&1)"; code2=$?
  cat "$STUB_LOG" >> "$ALL"
}
# Where every recovered run must end: commons holds <data> and takes connections, the API is <up|stopped>, the original
# data is still there exactly once, no commons_restore is left, and no journal.
ends_well() {
  check "  commons holds the $1 data and takes connections" eval '[ "$(db commons)" = "commons '"$1"' yes" ]'
  check "  the API is $2" eval '[ "$(api)" = "'"$2"'" ]'
  check "  the original data is still there, once" eval '[ "$(dbs | grep -c " original ")" = 1 ]'
  check "  no commons_restore is left" eval '! db commons_restore > /dev/null'
  check "  the journal is gone" eval '[ ! -e "$J" ]'
}
first_died() { # the killed run died and left the journal at stage $1
  check "the first run died (killed) and its journal says $1" eval '[ "$code1" != 0 ] && [ "$stage1" = "'"$1"'" ]'
}

echo "== killed while restoring into commons_restore (stage staging)"
fresh
killed "pg_restore -U" "$DUMP" --yes
first_died staging
check "the live database was never touched: commons holds the original data, open; the API runs" \
  eval '[ "$(db commons)" = "commons original yes" ] && [ "$(api)" = up ]'
again "$DUMP" --yes
check "the rerun exits 0 and says restore ok" eval '[ "$code2" = 0 ] && has "$out2" "restore ok"'
check "it says it rolled back what was left (commons had never moved, the copy dropped)" has "$out2" "rolled back: commons had never been moved"
check "the original data is now the aside copy" eval 'dbs | grep -qE "^commons_before_restore_[0-9_]+ original "'
ends_well dump up

echo "== killed right after commons was renamed aside (stage aside)"
fresh
killed "RENAME TO commons_before_restore_" "$DUMP" --yes
first_died aside
check "it left what a kill leaves: no commons, the original data aside under the journal's name, the API stopped" \
  eval '! db commons > /dev/null && db "$aside1" | grep -q " original " && [ "$(api)" = stopped ]'
again "$DUMP" --yes
check "the rerun exits 0 and says restore ok" eval '[ "$code2" = 0 ] && has "$out2" "restore ok"'
check "it renamed the aside copy back to commons before restoring again" \
  eval '[ "$(at "ALTER DATABASE $aside1 RENAME TO commons")" -gt 0 ] && [ "$(at "ALTER DATABASE $aside1 RENAME TO commons")" -lt "$(at "CREATE DATABASE")" ]'
check "it says so plainly" eval 'has "$out2" "renamed $aside1 (the database as it was before that restore) back to commons" && has "$out2" "rolled back: commons holds the data as it was"'
check "the API was started on the rolled-back commons before the new restore stopped it" \
  eval '[ "$(at "up -d api")" -gt 0 ] && [ "$(at "up -d api")" -lt "$(at "stop api")" ]'
ends_well dump up

echo "== killed right after commons_restore became commons (stage swap)"
fresh
killed "commons_restore RENAME TO commons" "$DUMP" --yes
first_died swap
check "it left commons holding the dump, closed; the original aside; the API stopped" \
  eval '[ "$(db commons)" = "commons dump no" ] && db "$aside1" | grep -q " original " && [ "$(api)" = stopped ]'
again "$DUMP" --yes
check "the rerun exits 0 and says restore ok" eval '[ "$code2" = 0 ] && has "$out2" "restore ok"'
check "it finished that restore instead of restoring twice (no CREATE DATABASE, no pg_restore, no rename)" \
  eval 'has "$out2" "finishing it" && ! inlog "CREATE DATABASE|pg_restore -U|RENAME TO"'
check "the aside copy kept its name, and restore ok names it" eval 'db "$aside1" | grep -q " original " && has "$out2" "kept as $aside1"'
check "it opened commons and started the API, and waited on /api/v1/ready" \
  eval 'inlog "ALTER DATABASE commons WITH ALLOW_CONNECTIONS true" && inlog "up -d api" && inlog "api/v1/ready"'
ends_well dump up

echo "== killed before the API start (the restored commons just opened; stage opening)"
fresh
killed "ALTER DATABASE commons WITH ALLOW_CONNECTIONS true" "$DUMP" --yes
first_died opening
check "it left commons holding the dump, open, and the API stopped" eval '[ "$(db commons)" = "commons dump yes" ] && [ "$(api)" = stopped ]'
again "$DUMP" --yes
check "the rerun finishes it: exits 0, restore ok, the API started, nothing restored twice" \
  eval '[ "$code2" = 0 ] && has "$out2" "restore ok" && inlog "up -d api" && ! inlog "CREATE DATABASE|pg_restore -U"'
ends_well dump up

echo "== killed right after the API start (stage starting)"
fresh
killed "up -d api" "$DUMP" --yes
first_died starting
again "$DUMP" --yes
check "the rerun finishes it: exits 0, restore ok, nothing restored twice" \
  eval '[ "$code2" = 0 ] && has "$out2" "restore ok" && ! inlog "CREATE DATABASE|pg_restore -U"'
ends_well dump up

echo "== a --no-api run killed after its swap, then run again without --no-api"
fresh
killed "commons_restore RENAME TO commons" "$DUMP" --yes --no-api
first_died swap
check "its journal says --no-api (api=0)" [ "$api1" = 0 ]
again "$DUMP" --yes
check "the rerun exits 0 and says the API is left stopped, and why" \
  eval '[ "$code2" = 0 ] && has "$out2" "the API is left STOPPED" && has "$out2" "that run had --no-api"'
check "it never started the API on that restored copy" bash -c '! grep -qF "up -d api" "$1"' _ "$STUB_LOG"
ends_well dump stopped

echo "== a kill during the roll back itself (the second run killed right after renaming the aside copy back)"
fresh
killed "RENAME TO commons_before_restore_" "$DUMP" --yes
first_died aside
first_aside="$aside1"
killed "ALTER DATABASE $first_aside RENAME TO commons\$" "$DUMP" --yes
check "the second run died with the journal at rolling-back, the same aside name" \
  eval '[ "$code1" != 0 ] && [ "$stage1" = rolling-back ] && [ "$aside1" = "$first_aside" ]'
check "commons holds the original data again" eval 'db commons | grep -q "^commons original "'
again "$DUMP" --yes
check "the third run exits 0 and says restore ok" eval '[ "$code2" = 0 ] && has "$out2" "restore ok"'
check "it renamed nothing back a second time" bash -c '! grep -qE "^psql: ALTER DATABASE commons_before_restore_[0-9_]+ RENAME TO commons$" "$1"' _ "$STUB_LOG"
ends_well dump up

echo "== a different dump after a complete swap: that restore is finished, then the new one runs"
fresh
killed "commons_restore RENAME TO commons" "$DUMP" --yes
first_died swap
again "$DUMP2" --yes
check "the rerun exits 0; restore ok names the new dump" eval '[ "$code2" = 0 ] && has "$out2" "restore ok: $DUMP2"'
check "it says it finished the earlier restore and keeps its aside copy" \
  eval 'has "$out2" "finished it: commons is the restored copy of $DUMP" && db "$aside1" | grep -q " original "'
check "the first dump's copy went aside under a new name (never dropped)" \
  eval '[ "$(dbs | grep -cE "^commons_before_restore_[0-9_]+ dump ")" = 1 ] && ! db "$aside1" | grep -q " dump "'
ends_well dump up

echo "== the databases don't match the journal: commons and the aside copy both gone"
fresh
killed "RENAME TO commons_before_restore_" "$DUMP" --yes
first_died aside
grep -v -- "^$aside1 " "$STUB_LOG.dbs" > "$STUB_LOG.dbs.n"; mv "$STUB_LOG.dbs.n" "$STUB_LOG.dbs" # gone by hand
again "$DUMP" --yes
check "the rerun stops (non-zero) and says the databases are not in a state it can have left" \
  eval '[ "$code2" != 0 ] && has "$out2" "not in a state it can have left"'
check "it says exactly what it found and what the journal says" \
  eval 'has "$out2" "found: commons missing; $aside1 missing; commons_restore there" && has "$out2" "last step aside"'
check "it says what a person should do" eval 'has "$out2" "What to do:" && has "$out2" "remove the journal"'
check "it changed nothing: no rename, no drop, no create, the API neither stopped nor started" \
  bash -c '! grep -qE "RENAME TO|DROP DATABASE|CREATE DATABASE|stop api|up -d api|ALLOW_CONNECTIONS" "$1"' _ "$STUB_LOG"
check "the journal is kept, and so is commons_restore" eval '[ "$(jget stage)" = aside ] && db commons_restore > /dev/null'

echo "== the databases don't match the journal: commons and an aside copy both there before the swap"
fresh
killed "ALTER DATABASE commons WITH ALLOW_CONNECTIONS false" "$DUMP" --yes
first_died closing
echo "$aside1 original yes" >> "$STUB_LOG.dbs" # made by hand; the journal says commons was never moved
again "$DUMP" --yes
check "the rerun stops and says what it found" \
  eval '[ "$code2" != 0 ] && has "$out2" "found: commons there; $aside1 there; commons_restore there"'
check "it changed nothing" bash -c '! grep -qE "RENAME TO|DROP DATABASE|CREATE DATABASE|stop api|up -d api|ALLOW_CONNECTIONS" "$1"' _ "$STUB_LOG"
check "the journal is kept" eval '[ "$(jget stage)" = closing ]'

echo "== an unreadable journal"
fresh
printf 'stage=sideways\naside=commons; DROP DATABASE commons\n' > "$J"
again "$DUMP" --yes
check "the run stops, says the journal can't be read and shows it" \
  eval '[ "$code2" != 0 ] && has "$out2" "can'"'"'t be read" && has "$out2" "stage=sideways"'
check "it changed nothing" bash -c '! grep -qE "RENAME TO|DROP DATABASE|CREATE DATABASE|stop api|up -d api|ALLOW_CONNECTIONS" "$1"' _ "$STUB_LOG"
check "the journal is kept" [ -e "$J" ]

echo "== a run nothing kills leaves no journal"
fresh
again "$DUMP" --yes
check "exits 0, restore ok, no journal" eval '[ "$code2" = 0 ] && has "$out2" "restore ok" && [ ! -e "$J" ] && [ ! -e "$J.tmp" ]'
ends_well dump up

echo "== a caught signal (TERM) right after the aside rename still undoes the swap, and leaves no journal"
fresh
: > "$STUB_LOG"
out1="$(STUB_PSQL_SIGNAL="ALTER DATABASE commons RENAME TO commons_before_restore_" "$T/infra/restore.sh" "$DUMP" --yes 2>&1)"; code1=$?
cat "$STUB_LOG" >> "$ALL"
check "fails, saying it was interrupted" eval '[ "$code1" != 0 ] && has "$out1" "interrupted during the swap"'
check "commons holds the original data, open; the API runs; no journal" \
  eval '[ "$(db commons)" = "commons original yes" ] && [ "$(api)" = up ] && [ ! -e "$J" ]'

echo "== a caught signal (TERM) after a complete --no-api swap: the restore stands, the API stays stopped"
fresh
: > "$STUB_LOG"
out1="$(STUB_PSQL_SIGNAL="commons_restore RENAME TO commons" "$T/infra/restore.sh" "$DUMP" --yes --no-api 2>&1)"; code1=$?
cat "$STUB_LOG" >> "$ALL"
check "fails, saying the swap itself was complete" eval '[ "$code1" != 0 ] && has "$out1" "the swap itself was complete"'
check "commons holds the dump, open; the API was not started" \
  eval '[ "$(db commons)" = "commons dump yes" ] && [ "$(api)" = stopped ] && ! grep -qF "up -d api" "$STUB_LOG"'
check "no journal (the restore stands)" [ ! -e "$J" ]

echo "== over every run above"
check "no aside copy was ever dropped" bash -c '! grep -qE "DROP DATABASE.*commons_before_restore_" "$1"' _ "$ALL"

echo "restore resume tests: $passed passed, $failed failed"
[ "$failed" = 0 ]
