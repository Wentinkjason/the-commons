#!/usr/bin/env bash
# What: the nightly database backup for the box (docs/DEPLOY.md "Nightly backup"): pg_dump of the commons database from
# the compose stack's postgres container to $BACKUP_DIR/commons-YYYYMMDD-HHMMSS.dump (custom format, compressed), checked
# (not empty, and `pg_restore --list` can read it), then only the newest $KEEP (14) dumps are kept.
# Why: one box, one disk: a bad update, a mistaken delete or a dead volume must be one restore away (infra/restore.sh).
# How to tell it works: run it by hand once (`infra/backup.sh`): it prints "backup ok: <file> (<size>)" and exits 0; any
# failure prints "backup FAILED: <why>" and exits non-zero, leaving no half-written file behind. Cron mails or logs
# that line. UNVERIFIED: written on a machine with no Docker or Postgres; never run.
# What makes it stale: the compose file's name or service name changing, the database or user name changing, or a
# second database (files, MinIO) that needs backing up too. Copy dumps OFF the box as well (DEPLOY.md says how).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE=(docker compose -f "$HERE/docker-compose.prod.yml" --project-directory "$HERE")
BACKUP_DIR="${BACKUP_DIR:-/var/backups/commons}"
KEEP="${KEEP:-14}"
DB=commons
DB_USER=commons

fail() { echo "backup FAILED: $*" >&2; exit 1; }

mkdir -p "$BACKUP_DIR" || fail "can't create $BACKUP_DIR"
[ -w "$BACKUP_DIR" ] || fail "can't write to $BACKUP_DIR"
"${COMPOSE[@]}" ps --status running --services 2>/dev/null | grep -qx postgres || fail "the postgres service isn't running (cd $HERE && docker compose -f docker-compose.prod.yml up -d postgres)"

stamp="$(date -u +%Y%m%d-%H%M%S)"
final="$BACKUP_DIR/commons-$stamp.dump"
partial="$final.partial"
trap 'rm -f "$partial"' EXIT

# -Fc: custom format, compressed, restorable table by table with pg_restore. -T: no TTY, so the bytes come through clean.
if ! "${COMPOSE[@]}" exec -T postgres pg_dump -U "$DB_USER" -d "$DB" -Fc --no-owner > "$partial"; then
  fail "pg_dump exited non-zero"
fi
[ -s "$partial" ] || fail "the dump is empty"
# pg_restore --list reads the whole table of contents: a truncated or garbled file fails here, not on the day it's needed.
if ! "${COMPOSE[@]}" exec -T postgres pg_restore --list < "$partial" > /dev/null; then
  fail "pg_restore --list can't read the dump"
fi
tables="$("${COMPOSE[@]}" exec -T postgres pg_restore --list < "$partial" | grep -c ' TABLE DATA ' || true)"
[ "${tables:-0}" -gt 0 ] || fail "the dump has no table data in it"
mv "$partial" "$final"
trap - EXIT

# Keep the newest $KEEP dumps (names sort by time).
mapfile -t old < <(ls -1 "$BACKUP_DIR"/commons-*.dump 2>/dev/null | sort | head -n -"$KEEP")
for f in "${old[@]}"; do rm -f -- "$f"; done

echo "backup ok: $final ($(du -h "$final" | cut -f1), $tables tables with data; $(ls -1 "$BACKUP_DIR"/commons-*.dump | wc -l) kept)"
