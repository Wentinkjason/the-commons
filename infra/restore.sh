#!/usr/bin/env bash
# What: put a backup made by infra/backup.sh back into the compose stack's database (docs/DEPLOY.md "Restore"):
#   infra/restore.sh /var/backups/commons/commons-20261205-031700.dump --yes
# It checks the file (pg_restore --list), restores it into a NEW, empty database (commons_restore) while the live one and
# the API keep running, and only when that worked stops the API (Caddy stays up and answers 502 meanwhile), swaps the
# two databases by renaming them (commons -> commons_before_restore_<time>, commons_restore -> commons), starts the API
# again and waits for /api/v1/ready. The database as it was is kept under its new name until you drop it.
# Why: a backup nobody can restore is not a backup; this is the one command for the bad day, rollback across a migration
# included. Repair (2026-12-02, review finding): it used to restore with pg_restore --clean into the live database, and
# --clean drops only what the dump holds: when an update since the dump had added tables with foreign keys to dumped
# ones (0007's reports and site_invite_uses point at users), dropping users' key failed ("other objects depend on it"),
# the single transaction rolled back, and DEPLOY.md step 14's rollback could not work. An empty database has nothing in
# the way, and anything the update added simply stays behind in the old copy.
# Outside review 2026-12-02, M21 (2026-12-04):
#   - a dropped SSH session, Ctrl+C or an unexpected error during the swap no longer leaves `commons` refusing
#     connections with the API stopped: INT, TERM, HUP and ERR run reopen(), which undoes the swap as far as it got
#     (the old database renamed back if it was already moved aside), lets connections in and starts the API again;
#   - sessions on commons_restore (a psql left open on it, a half-run's leftovers) are ended before it is dropped or
#     renamed (DROP ... WITH (FORCE); the copy is closed to new connections and its sessions ended before the rename);
#   - backup.sh and restore.sh never run at once: both take one lock file with flock (infra/files-lib.sh take_db_lock);
#   - `commons` must exist before anything is stopped (a half-run that renamed it away is said, not made worse).
# M19 (2026-12-04): `--no-api` as the third argument leaves the API stopped after a good swap (DEPLOY.md step 14's
# rollback across a migration: the old code is built before anything serves the restored database).
# How to tell it works: restore last night's dump onto the box after a test change (DEPLOY.md "Practise a restore"),
# and once with a dump that predates a migration; it prints "restore ok" and the app shows the data as of the dump.
# infra/test/restore.test.sh runs its control flow against a stub `docker` and a stub `flock` (the lock, the trap at
# each stage of the swap, the existence check).
# UNVERIFIED: written on a machine with no Docker or Postgres; only its control flow has been run, against a stub
# `docker` that records the commands (no real pg_restore, no real rename, no real flock).
# What makes it stale: what backup.sh's stale note says; a second database or role the app needs; extensions or
# database-level settings (ALTER DATABASE ... SET) that pg_dump without --create doesn't carry; a migration the dump
# predates when the code is NOT rolled back (restore, then run the migrations again:
# `docker compose run --rm api npm run db:migrate -w apps/api`, DEPLOY.md says when).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=infra/files-lib.sh
. "$HERE/files-lib.sh" # COMPOSE, BACKUP_DIR, take_db_lock (M21)
DB=commons
DB_USER=commons
NEW=commons_restore
OLD="commons_before_restore_$(date +%Y%m%d_%H%M%S)"

# The failure line goes to the stderr the script started with (fd 3): a trap can run inside a redirected call (sql's
# > /dev/null 2>&1) when the signal lands during it, and its words must not vanish with that call's output (M21).
exec 3>&2
fail() { echo "restore FAILED: $*" >&3 2>/dev/null || true; exit 1; }
# psql on the maintenance database "postgres": a database can't be renamed or dropped from a session inside it.
sql() { "${COMPOSE[@]}" exec -T postgres psql -U "$DB_USER" -d postgres -v ON_ERROR_STOP=1 -qAt -c "$1"; }
db_here() { [ "$(sql "SELECT 1 FROM pg_database WHERE datname = '$1'" 2>/dev/null)" = 1 ]; } # M21

file="${1:-}"
[ -n "$file" ] || fail "usage: infra/restore.sh <dump file> --yes [--no-api]"
[ -f "$file" ] || fail "no such file: $file"
[ -s "$file" ] || fail "$file is empty"
[ "${2:-}" = "--yes" ] || fail "this replaces everything in the database with $file; run it again with --yes as the second argument"
# Outside review 2026-12-02, M19: a rollback across a migration (DEPLOY.md step 14) restores with --no-api: the API stays
# stopped after the swap, so the old code is checked out and built before anything serves the restored database (the
# new code would boot against an older schema). A failed swap still brings the API back (reopen): nothing changed then.
start_api=1
case "${3:-}" in
  "") ;;
  --no-api) start_api=0 ;;
  *) fail "unknown third argument: $3 (only --no-api: leave the API stopped after the swap, for a rollback)" ;;
esac

# M21: one at a time with backup.sh (a dump taken while the databases are renamed, or a restore of a half-written dump).
take_db_lock 600 || fail "a backup is running (the lock $DB_LOCK is held); try again when it has finished"

"${COMPOSE[@]}" up -d postgres > /dev/null
for _ in $(seq 1 30); do
  "${COMPOSE[@]}" exec -T postgres pg_isready -U "$DB_USER" -d "$DB" > /dev/null 2>&1 && break
  sleep 2
done
"${COMPOSE[@]}" exec -T postgres pg_isready -U "$DB_USER" -d "$DB" > /dev/null 2>&1 || fail "postgres isn't ready"
# M21: the live database must be there to swap (a half-run that died after moving it aside left it under another name).
db_here "$DB" \
  || fail "there is no database named $DB (an earlier restore may have stopped half way: dc exec postgres psql -U $DB_USER -d postgres -l lists them; rename the newest commons_before_restore_* back to $DB by hand)"
"${COMPOSE[@]}" exec -T postgres pg_restore --list < "$file" > /dev/null || fail "pg_restore --list can't read $file"

# 1. Into an empty side database. A commons_restore left by an earlier run that stopped half way is only ever this
# script's own copy: dropped and made again (FORCE ends any session still on it, M21). template0: nothing local from
# template1 in the way of the dump's objects.
echo "restoring into a new database ($NEW); the site stays up meanwhile"
sql "DROP DATABASE IF EXISTS $NEW WITH (FORCE)" > /dev/null || fail "couldn't drop an old $NEW"
sql "CREATE DATABASE $NEW TEMPLATE template0" > /dev/null || fail "couldn't create $NEW"
if ! "${COMPOSE[@]}" exec -T postgres pg_restore -U "$DB_USER" -d "$NEW" --no-owner --single-transaction --exit-on-error < "$file"; then
  sql "DROP DATABASE IF EXISTS $NEW WITH (FORCE)" > /dev/null || true
  fail "pg_restore failed; the live database was never touched and the site is still up"
fi

# 2. Swap, with the API stopped. Nothing may be connected to commons while it is renamed (a psql prompt, a backup):
# refuse new connections, end the open ones, then rename (retried: an ended session takes a moment to go).
# M21: from here to the end of the swap, any way out (a signal, an unexpected error) goes through reopen(), which puts
# the old database back under its name if it was moved aside and nothing took its place, opens commons to connections
# and starts the API. $stage only names the step for the message: closed (commons refuses connections), aside (commons
# is $OLD, nothing is commons yet), swapped (the restored copy is commons).
stage=none
reopen() { # undo step 2 as far as it got and bring the API back, then fail with $1
  # The database and the API first, the words last, every output to /dev/null: after a dropped SSH session (HUP) the
  # terminal is gone and a write to it may fail, which must not stop the undo half way.
  # What is undone is read from the databases, not from $stage alone: a signal lands after a statement finishes, so the
  # rename to $OLD can have happened while $stage still says closed. No $DB but an $OLD: put $OLD back first.
  trap - INT TERM HUP ERR
  local undone=1
  if ! db_here "$DB" && db_here "$OLD"; then
    sql "ALTER DATABASE $OLD RENAME TO $DB" > /dev/null 2>&1 || undone=0
  fi
  sql "ALTER DATABASE $DB WITH ALLOW_CONNECTIONS true" > /dev/null 2>&1 || true
  "${COMPOSE[@]}" up -d api > /dev/null 2>&1 || true
  [ "$undone" = 1 ] || fail "$1; and $OLD couldn't be renamed back to $DB: do it by hand (psql -d postgres), then: docker compose -f docker-compose.prod.yml up -d api"
  fail "$1"
}
trap 'reopen "interrupted during the swap (stage: $stage); undone as far as it got"' INT TERM HUP
trap 'reopen "a command failed at line $LINENO during the swap (stage: $stage); undone as far as it got"' ERR

echo "stopping the API (Caddy answers 502 until it is back)"
"${COMPOSE[@]}" stop api > /dev/null
stage=closed
sql "ALTER DATABASE $DB WITH ALLOW_CONNECTIONS false" > /dev/null || reopen "couldn't close $DB to new connections; nothing changed"
sql "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE datname = '$DB' AND pid <> pg_backend_pid()" > /dev/null || true
renamed=0
for _ in $(seq 1 10); do
  if sql "ALTER DATABASE $DB RENAME TO $OLD" > /dev/null 2>&1; then renamed=1; break; fi
  sleep 1
done
[ "$renamed" = 1 ] || reopen "something stayed connected to $DB, so it couldn't be renamed; nothing changed (the restored copy is in $NEW)"
stage=aside
sql "ALTER DATABASE $OLD WITH ALLOW_CONNECTIONS true" > /dev/null || true
# M21: nothing may be connected to the restored copy either while it is renamed.
sql "ALTER DATABASE $NEW WITH ALLOW_CONNECTIONS false" > /dev/null || reopen "couldn't close $NEW to new connections; the old database is put back"
sql "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE datname = '$NEW' AND pid <> pg_backend_pid()" > /dev/null || true
if ! sql "ALTER DATABASE $NEW RENAME TO $DB" > /dev/null; then
  reopen "couldn't rename $NEW to $DB; the old database is put back"
fi
stage=swapped
sql "ALTER DATABASE $DB WITH ALLOW_CONNECTIONS true" > /dev/null || reopen "couldn't open the restored $DB to connections"
trap - INT TERM HUP ERR

if [ "$start_api" = 0 ]; then
  echo "restore ok: $file is in the database; the API is left STOPPED (--no-api): check out and build the code that matches it, then dc up -d"
  echo "the database as it was before is kept as $OLD; once the app looks right, drop it:"
  echo "  docker compose -f docker-compose.prod.yml exec postgres dropdb -U $DB_USER $OLD"
  exit 0
fi

echo "starting the API"
"${COMPOSE[@]}" up -d api > /dev/null
for _ in $(seq 1 30); do
  if "${COMPOSE[@]}" exec -T api node -e "fetch('http://127.0.0.1:3000/api/v1/ready').then((r)=>process.exit(r.ok?0:1),()=>process.exit(1))" > /dev/null 2>&1; then
    # Outside review 2026-12-02, M18: the wait asks /api/v1/ready (the database answers, every migration the code
    # knows is applied, the name gate open), not /health. A dump older than the code's newest migration therefore never
    # turns ready: run db:migrate (DEPLOY.md step 15) or roll the code back first (step 14).
    # Repair (2026-12-02, runbook review): the counts below are still read, so "restore ok" names what came back
    # (the restored commons database answers and holds the tables, counts as of the dump).
    counts="$("${COMPOSE[@]}" exec -T postgres psql -U "$DB_USER" -d "$DB" -v ON_ERROR_STOP=1 -qAt -F ' ' \
      -c "SELECT (SELECT count(*) FROM users), (SELECT count(*) FROM rooms), (SELECT count(*) FROM messages)")" \
      || fail "the API answers but a query on the restored $DB failed: dc exec postgres psql -U $DB_USER $DB (the database as it was is kept as $OLD)"
    read -r n_users n_rooms n_messages <<< "$counts"
    echo "restore ok: $file is in the database ($n_users people, $n_rooms rooms, $n_messages messages) and the API answers"
    echo "the database as it was before is kept as $OLD; once the app looks right, drop it:"
    echo "  docker compose -f docker-compose.prod.yml exec postgres dropdb -U $DB_USER $OLD"
    exit 0
  fi
  sleep 2
done
fail "the data is restored but the API didn't answer /api/v1/ready within a minute (a dump older than the code's newest migration needs: docker compose -f docker-compose.prod.yml run --rm api npm run db:migrate -w apps/api); see docker compose -f docker-compose.prod.yml logs api (the database as it was is kept as $OLD)"
