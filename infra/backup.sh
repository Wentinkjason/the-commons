#!/usr/bin/env bash
# What: the nightly database backup for the box (docs/DEPLOY.md "Nightly backup"): pg_dump of the commons database from
# the compose stack's postgres container to $BACKUP_DIR/commons-YYYYMMDD-HHMMSS.dump (custom format, compressed), checked
# (not empty, its table of contents readable, every byte of its data readable), then only the newest $KEEP (14) dumps
# are kept.
# Why: one box, one disk: a bad update, a mistaken delete or a dead volume must be one restore away (infra/restore.sh).
# How to tell it works: run it by hand once (`infra/backup.sh`): it prints "backup ok: <file> (<size>)", exits 0 and
# writes $BACKUP_DIR/LAST-OK; any failure prints "backup FAILED: <why>", exits non-zero, leaves no half-written file
# behind and writes $BACKUP_DIR/BACKUP-FAILED saying when and why (removed by the next good run). Cron logs that line;
# DEPLOY.md step 12 has the one-line check that reads the two markers. UNVERIFIED: written on a machine with no Docker
# or Postgres; never run (only `bash -n`).
# What makes it stale: the compose file's name or service name changing, the database or user name changing, or a
# second database (files) that needs backing up too. Off the box: restic, see the block below (2026-12-03).
# Repair (2026-12-02, runbook review): umask 077 (dumps were world-readable under the default 022: every message and
# account is in them); a failure now leaves a marker file someone can see, not only a line in a log nobody reads; and
# the comment no longer calls `pg_restore --list` a proof of a good dump (it reads the table of contents only). The
# proof is a practice restore (DEPLOY.md step 15).
set -euo pipefail
umask 077 # dumps, markers and the log are the owner's alone

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE=(docker compose -f "$HERE/docker-compose.prod.yml" --project-directory "$HERE")
BACKUP_DIR="${BACKUP_DIR:-/var/backups/commons}"
KEEP="${KEEP:-14}"
DB=commons
DB_USER=commons
FAILED_MARK="$BACKUP_DIR/BACKUP-FAILED"
OK_MARK="$BACKUP_DIR/LAST-OK"

# Every failure, named or not (set -e), ends here: the marker (in $BACKUP_DIR, or the home folder when that is the
# problem), the line, a non-zero exit.
fail() {
  local why="$*"
  local line
  line="$(date -u +%Y-%m-%dT%H:%M:%SZ) backup FAILED: $why"
  { echo "$line" > "$FAILED_MARK"; } 2>/dev/null || { echo "$line" > "$HOME/commons-BACKUP-FAILED"; } 2>/dev/null || true
  echo "backup FAILED: $why" >&2
  exit 1
}
trap 'fail "a command failed at line $LINENO (exit $?)"' ERR

# ---- Off the box (added 2026-12-03, Jason's pick: DigitalOcean Spaces, bucket koinon-backup in SFO3, the droplet is NYC3).
# What: after the local dump is checked, the same dump goes into an encrypted restic repository off this box, then the
# repository keeps 14 daily snapshots. Why: one box, one disk; a dead droplet or a lost volume must not take every
# backup with it. How to tell it works: the "backup ok" line ends "off-box: snapshot <id>"; `infra/backup.sh --offbox-check`
# lists the snapshots. What makes it stale: the bucket, region or key changing (infra/.env), or restic's image tag.
# The four settings live in infra/.env (never committed): RESTIC_REPOSITORY, RESTIC_PASSWORD, AWS_ACCESS_KEY_ID,
# AWS_SECRET_ACCESS_KEY. They are read by name, never by sourcing the file, and never printed.
# restic runs from its own pinned image, so nothing is installed on the box.
ENV_FILE="$HERE/.env"
RESTIC_IMAGE="${RESTIC_IMAGE:-restic/restic:0.20.0}"
envval() { [ -f "$ENV_FILE" ] && grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- || true; }
export RESTIC_REPOSITORY="${RESTIC_REPOSITORY:-$(envval RESTIC_REPOSITORY)}"
export RESTIC_PASSWORD="${RESTIC_PASSWORD:-$(envval RESTIC_PASSWORD)}"
export AWS_ACCESS_KEY_ID="${AWS_ACCESS_KEY_ID:-$(envval AWS_ACCESS_KEY_ID)}"
export AWS_SECRET_ACCESS_KEY="${AWS_SECRET_ACCESS_KEY:-$(envval AWS_SECRET_ACCESS_KEY)}"
restic_run() {
  docker run --rm -e RESTIC_REPOSITORY -e RESTIC_PASSWORD -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY \
    -v "$BACKUP_DIR":/backups:ro -v commons-restic-cache:/root/.cache/restic "$RESTIC_IMAGE" "$@"
}
if [ "${1:-}" = "--offbox-check" ]; then
  [ -n "$RESTIC_REPOSITORY" ] || { echo "no RESTIC_REPOSITORY in infra/.env"; exit 1; }
  restic_run snapshots --tag nightly
  exit $?
fi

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
# Cheap checks, NOT proof. `pg_restore --list` reads only the archive's header and table of contents: it catches an
# empty, garbled or wrong-format file, not a data section cut short or corrupted after the table of contents. Turning
# the whole archive back into SQL and throwing it away (--file=/dev/null) reads and decompresses every byte of data,
# which catches a truncated file. Neither shows that the dump goes back into a database: only a restore does, so
# DEPLOY.md step 15's practice restore is the proof, before the beta and after any change to this script.
if ! "${COMPOSE[@]}" exec -T postgres pg_restore --list < "$partial" > /dev/null; then
  fail "pg_restore --list can't read the dump's table of contents"
fi
tables="$("${COMPOSE[@]}" exec -T postgres pg_restore --list < "$partial" | grep -c ' TABLE DATA ' || true)"
[ "${tables:-0}" -gt 0 ] || fail "the dump has no table data in it"
if ! "${COMPOSE[@]}" exec -T postgres pg_restore --file=/dev/null < "$partial"; then
  fail "pg_restore can't read the whole dump (truncated or corrupt data)"
fi
mv "$partial" "$final"
trap - EXIT

# Keep the newest $KEEP dumps (names sort by time).
mapfile -t old < <(ls -1 "$BACKUP_DIR"/commons-*.dump 2>/dev/null | sort | head -n -"$KEEP")
for f in "${old[@]}"; do rm -f -- "$f"; done

offbox_line="off-box: NOT backed up off this box (no RESTIC_REPOSITORY in infra/.env)"
if [ -n "$RESTIC_REPOSITORY" ]; then
  for k in RESTIC_PASSWORD AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY; do
    [ -n "${!k}" ] || fail "off-box: $k is missing from infra/.env (the local dump $final is kept)"
  done
  # First night only: make the repository. `cat config` succeeds once it exists.
  if ! restic_run cat config > /dev/null 2>&1; then
    restic_run init > /dev/null || fail "off-box: restic init failed (the local dump $final is kept)"
  fi
  snap="$(restic_run backup --json --tag nightly "/backups/$(basename "$final")" | grep -o '"snapshot_id":"[0-9a-f]*"' | tail -n 1 | cut -d'"' -f4)" \
    || fail "off-box: restic backup failed (the local dump $final is kept)"
  [ -n "$snap" ] || fail "off-box: restic gave no snapshot id (the local dump $final is kept)"
  restic_run forget --tag nightly --keep-daily 14 --prune > /dev/null || fail "off-box: restic forget/prune failed (snapshot ${snap:0:8} was made)"
  offbox_line="off-box: snapshot ${snap:0:8}"
fi

line="backup ok: $final ($(du -h "$final" | cut -f1), $tables tables with data; $(ls -1 "$BACKUP_DIR"/commons-*.dump | wc -l) kept; $offbox_line)"
rm -f "$FAILED_MARK" "$HOME/commons-BACKUP-FAILED"
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $line" > "$OK_MARK"
echo "$line"
