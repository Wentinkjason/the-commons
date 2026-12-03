#!/usr/bin/env bash
# What: put a backup made by infra/backup.sh back into the compose stack's database (docs/DEPLOY.md "Restore"):
#   infra/restore.sh /var/backups/commons/commons-20261205-031700.dump --yes
# It checks the file (pg_restore --list), restores it into a NEW, empty database (commons_restore) while the live one and
# the API keep running, and only when that worked stops the API (Caddy stays up and answers 502 meanwhile), swaps the
# two databases by renaming them (commons -> commons_before_restore_<time>, commons_restore -> commons), starts the API
# again and waits for its health check. The database as it was is kept under its new name until you drop it.
# Why: a backup nobody can restore is not a backup; this is the one command for the bad day, rollback across a migration
# included. Repair (2026-12-02, review finding): it used to restore with pg_restore --clean into the live database, and
# --clean drops only what the dump holds: when an update since the dump had added tables with foreign keys to dumped
# ones (0007's reports and site_invite_uses point at users), dropping users' key failed ("other objects depend on it"),
# the single transaction rolled back, and DEPLOY.md step 14's rollback could not work. An empty database has nothing in
# the way, and anything the update added simply stays behind in the old copy.
# How to tell it works: restore last night's dump onto the box after a test change (DEPLOY.md "Practise a restore"),
# and once with a dump that predates a migration; it prints "restore ok" and the app shows the data as of the dump.
# UNVERIFIED: written on a machine with no Docker or Postgres; only its control flow has been run, against a stub
# `docker` that records the commands (no real pg_restore, no real rename).
# What makes it stale: what backup.sh's stale note says; a second database or role the app needs; extensions or
# database-level settings (ALTER DATABASE ... SET) that pg_dump without --create doesn't carry; a migration the dump
# predates when the code is NOT rolled back (restore, then run the migrations again:
# `docker compose run --rm api npm run db:migrate -w apps/api`, DEPLOY.md says when).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE=(docker compose -f "$HERE/docker-compose.prod.yml" --project-directory "$HERE")
DB=commons
DB_USER=commons
NEW=commons_restore
OLD="commons_before_restore_$(date +%Y%m%d_%H%M%S)"

fail() { echo "restore FAILED: $*" >&2; exit 1; }
# psql on the maintenance database "postgres": a database can't be renamed or dropped from a session inside it.
sql() { "${COMPOSE[@]}" exec -T postgres psql -U "$DB_USER" -d postgres -v ON_ERROR_STOP=1 -qAt -c "$1"; }

file="${1:-}"
[ -n "$file" ] || fail "usage: infra/restore.sh <dump file> --yes"
[ -f "$file" ] || fail "no such file: $file"
[ -s "$file" ] || fail "$file is empty"
[ "${2:-}" = "--yes" ] || fail "this replaces everything in the database with $file; run it again with --yes as the second argument"

"${COMPOSE[@]}" up -d postgres > /dev/null
for _ in $(seq 1 30); do
  "${COMPOSE[@]}" exec -T postgres pg_isready -U "$DB_USER" -d "$DB" > /dev/null 2>&1 && break
  sleep 2
done
"${COMPOSE[@]}" exec -T postgres pg_isready -U "$DB_USER" -d "$DB" > /dev/null 2>&1 || fail "postgres isn't ready"
"${COMPOSE[@]}" exec -T postgres pg_restore --list < "$file" > /dev/null || fail "pg_restore --list can't read $file"

# 1. Into an empty side database. A commons_restore left by an earlier run that stopped half way is only ever this
# script's own copy: dropped and made again. template0: nothing local from template1 in the way of the dump's objects.
echo "restoring into a new database ($NEW); the site stays up meanwhile"
sql "DROP DATABASE IF EXISTS $NEW" > /dev/null || fail "couldn't drop an old $NEW"
sql "CREATE DATABASE $NEW TEMPLATE template0" > /dev/null || fail "couldn't create $NEW"
if ! "${COMPOSE[@]}" exec -T postgres pg_restore -U "$DB_USER" -d "$NEW" --no-owner --single-transaction --exit-on-error < "$file"; then
  sql "DROP DATABASE IF EXISTS $NEW" > /dev/null || true
  fail "pg_restore failed; the live database was never touched and the site is still up"
fi

# 2. Swap, with the API stopped. Nothing may be connected to commons while it is renamed (a psql prompt, a backup):
# refuse new connections, end the open ones, then rename (retried: an ended session takes a moment to go).
echo "stopping the API (Caddy answers 502 until it is back)"
"${COMPOSE[@]}" stop api > /dev/null

reopen() { # undo step 2 as far as it got and bring the API back, then fail with $1
  sql "ALTER DATABASE $DB WITH ALLOW_CONNECTIONS true" > /dev/null 2>&1 || true
  "${COMPOSE[@]}" up -d api > /dev/null || true
  fail "$1"
}
sql "ALTER DATABASE $DB WITH ALLOW_CONNECTIONS false" > /dev/null || reopen "couldn't close $DB to new connections; nothing changed"
sql "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE datname = '$DB' AND pid <> pg_backend_pid()" > /dev/null || true
renamed=0
for _ in $(seq 1 10); do
  if sql "ALTER DATABASE $DB RENAME TO $OLD" > /dev/null 2>&1; then renamed=1; break; fi
  sleep 1
done
[ "$renamed" = 1 ] || reopen "something stayed connected to $DB, so it couldn't be renamed; nothing changed (the restored copy is in $NEW)"
sql "ALTER DATABASE $OLD WITH ALLOW_CONNECTIONS true" > /dev/null || true
if ! sql "ALTER DATABASE $NEW RENAME TO $DB" > /dev/null; then
  sql "ALTER DATABASE $OLD RENAME TO $DB" > /dev/null || fail "couldn't put $NEW in place, NOR $OLD back: rename $OLD to $DB by hand (psql -d postgres), then: docker compose -f docker-compose.prod.yml up -d api"
  "${COMPOSE[@]}" up -d api > /dev/null || true
  fail "couldn't rename $NEW to $DB; the old database is back in place and the API restarted"
fi

echo "starting the API"
"${COMPOSE[@]}" up -d api > /dev/null
for _ in $(seq 1 30); do
  if "${COMPOSE[@]}" exec -T api node -e "fetch('http://127.0.0.1:3000/api/v1/health').then((r)=>process.exit(r.ok?0:1),()=>process.exit(1))" > /dev/null 2>&1; then
    # Repair (2026-12-02, runbook review): the health check doesn't read the database, so "restore ok" also needs one
    # query that does: the restored commons database answers and holds the tables (counts as of the dump).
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
fail "the data is restored but the API didn't answer its health check within a minute: docker compose -f docker-compose.prod.yml logs api (the database as it was is kept as $OLD)"
