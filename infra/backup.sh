#!/usr/bin/env bash
# What: the nightly backup for the box (docs/DEPLOY.md "Nightly backup"): a free-space check, then pg_dump of the commons
# database from the compose stack's postgres container to $BACKUP_DIR/commons-YYYYMMDD-HHMMSS.dump (custom format,
# compressed), checked (not empty, its table of contents readable, every byte of its data readable); then, when the
# files folder exists, a local snapshot of it with the same stamp (UPLOADS-SPEC F1h); then only the newest $KEEP (14)
# dumps and snapshots are kept; then both go off the box with restic.
# Why: one box, one disk: a bad update, a mistaken delete or a dead volume must be one restore away (infra/restore.sh,
# infra/restore-files.sh).
# How to tell it works: run it by hand once (`infra/backup.sh`): it prints "backup ok: <file> (<size>) ... files: ...
# off-box: ...", exits 0 and writes $BACKUP_DIR/LAST-OK; any failure prints "backup FAILED: <why>", exits non-zero,
# leaves no half-written file behind and writes $BACKUP_DIR/BACKUP-FAILED saying when and why (removed by the next good
# run). Cron logs that line; DEPLOY.md step 12 has the one-line check that reads the two markers. The files half's logic
# runs in infra/test/files-backup.test.sh (a stub docker, a temp folder, a real local restic). UNVERIFIED: never run
# against real Docker or Postgres; the busybox side of the files steps never ran (the test's shell is GNU).
# 2026-12-05 (closed-beta checklist d-20261203-052254 item 4): the database half and the off-box copy HAVE run, on the
# box (koinon.place, real Docker and Postgres): commit ebf1465, 2026-12-03, "snapshot in 14 s, a practice restore
# byte-identical with 37 tables". The files half (F1h, 2026-12-04) and its busybox side are still as the line above says.
# What makes it stale: the compose file's name or service name changing, the database or user name changing, the files
# folder moving (infra/files-lib.sh), the store moving to S3 (F5).
# Repair (2026-12-02, runbook review): umask 077 (dumps were world-readable under the default 022: every message and
# account is in them); a failure now leaves a marker file someone can see, not only a line in a log nobody reads; and
# the comment no longer calls `pg_restore --list` a proof of a good dump (it reads the table of contents only). The
# proof is a practice restore (DEPLOY.md step 15).
# F1h (2026-12-04): the free-space check (under 2 GB free on the dumps' or the files' disk fails before pg_dump: a dump
# that fills the disk takes Postgres down with it); the files folder, database first and files second, so every row in
# the dump has its bytes in the snapshot made just after it:
#   local: $FILES_SRV/snapshots/<stamp>/files holds hard links to f/, g/ and the sentinel (never tmp/, never h/: held
#     material is never copied by this script). Hard links cost no new bytes (an object never changes under its key),
#     so 14 of them cost about one folder; a purged picture leaves the last of them after 14 nights.
#   off the box: restic backs up that snapshot and the dump in ONE snapshot (tag nightly), then forget --keep-daily 14
#     --prune as before. With no repository it says "files are NOT backed up off this box", every night.
# Encrypted local dumps (2026-12-22, the owner's design of 2026-12-07; infra/dump-crypt.sh): with DUMP_PUBLIC_KEY set
# (infra/.env or the environment: the path of an age public key, age1..., whose private half lives OFF the box), the order is
#   1. the dump and its checks, as above;   2. the files snapshot;   3. restic takes the PLAIN dump, as before (restic
#   encrypts it itself, the off-box copy restores and dedupes as it always did);   4. the local dump is sealed into
#   commons-<stamp>.dump.age (written as .age.partial, read back whole and checked, then renamed);   5. only then is the
#   plain dump removed;   6. the newest $KEEP NIGHTS are kept, plain dumps and sealed ones counted together by their
#   stamp, so the plain ones from before the key age out.
# A failure at 2 or 3 still seals the local dump before it reports (fail()); a failure at 4 removes the .partial, keeps
# the plain dump and says it is NOT encrypted; neither is ever "backup ok". Before sealing, the dump's own size plus
# MIN_FREE_KB must be free (the sealed copy sits beside the plain one for a moment). With no DUMP_PUBLIC_KEY the night
# runs as before and the line says "local: NOT encrypted" (stderr says it louder): an unencrypted backup beats none.
set -euo pipefail
umask 077 # dumps, markers and the log are the owner's alone

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=infra/files-lib.sh
. "$HERE/files-lib.sh" # COMPOSE, BACKUP_DIR, FILES_SRV, FILES_LIVE, FILES_SNAPS, restic_run, in_box_sh, the box scripts
# shellcheck source=infra/dump-crypt.sh
. "$HERE/dump-crypt.sh" # dc_seal
DUMP_PUBLIC_KEY="${DUMP_PUBLIC_KEY:-$(envval DUMP_PUBLIC_KEY)}"
KEEP="${KEEP:-14}"
MIN_FREE_KB="${MIN_FREE_KB:-2097152}" # 2 GiB
DB=commons
DB_USER=commons
FAILED_MARK="$BACKUP_DIR/BACKUP-FAILED"
OK_MARK="$BACKUP_DIR/LAST-OK"

# Every failure, named or not (set -e), ends here: the marker (in $BACKUP_DIR, or the home folder when that is the
# problem), the line, a non-zero exit. Once tonight's dump is checked and still waits to be sealed ($seal_pending), it
# is sealed here first when a key is set, so a failed files snapshot or restic copy doesn't leave it plain; the words
# say which happened.
seal_pending=0
fail() {
  trap - ERR
  set +e
  local why="$*"
  local line
  if [ "$seal_pending" = 1 ]; then
    seal_pending=0
    if [ -z "$DUMP_PUBLIC_KEY" ]; then
      why="$why; the local dump $final is NOT encrypted (no DUMP_PUBLIC_KEY)"
    elif seal_local; then
      why="$why; the local dump was encrypted ($final)"
    else
      why="$why; the local dump $final is kept NOT encrypted ($seal_why)"
    fi
  fi
  line="$(date -u +%Y-%m-%dT%H:%M:%SZ) backup FAILED: $why"
  { echo "$line" > "$FAILED_MARK"; } 2>/dev/null || { echo "$line" > "$HOME/commons-BACKUP-FAILED"; } 2>/dev/null || true
  echo "backup FAILED: $why" >&2
  exit 1
}
trap 'fail "a command failed at line $LINENO (exit $?)"' ERR

# Seal tonight's dump (steps 4 and 5 in the header): room first, then dc_seal (infra/dump-crypt.sh: .age.partial, read
# back and checked, renamed), then the plain dump removed. 0 with $final now naming the sealed file; otherwise $seal_why,
# the plain dump kept and no .partial left (dc_seal removes its own).
seal_why=""
seal_local() {
  local plain="$final" kb need
  seal_why=""
  kb="$(free_kb "$BACKUP_DIR")"
  need=$(($(dc_size "$plain") / 1024 + MIN_FREE_KB))
  if [ -z "$kb" ] || [ "$kb" -lt "$need" ]; then
    seal_why="not enough room to write the encrypted copy beside it: ${kb:-?} KB free, needs $need KB"
    return 1
  fi
  dc_seal "$plain" "$DUMP_PUBLIC_KEY" "$plain.age" || { seal_why="$dc_err"; return 1; }
  if ! rm -f -- "$plain"; then
    seal_why="it was sealed as $plain.age, but the plain dump couldn't be removed and is still there"
    return 1
  fi
  final="$plain.age"
}

# ---- Off the box (added 2026-12-03, Jason's pick: DigitalOcean Spaces, bucket koinon-backup in SFO3, the droplet is NYC3).
# What: after the local dump (and the files snapshot) are made, both go into an encrypted restic repository off this
# box, then the repository keeps 14 daily snapshots. Why: one box, one disk; a dead droplet or a lost volume must not
# take every backup with it. How to tell it works: the "backup ok" line ends "off-box: snapshot <id>";
# `infra/backup.sh --offbox-check` lists the snapshots. What makes it stale: the bucket, region or key changing
# (infra/.env), or restic's image tag (infra/files-lib.sh).
# The four settings live in infra/.env (never committed): RESTIC_REPOSITORY, RESTIC_PASSWORD, AWS_ACCESS_KEY_ID,
# AWS_SECRET_ACCESS_KEY. They are read by name, never by sourcing the file, and never printed.
# restic runs from its own pinned image, so nothing is installed on the box.
load_restic_env
if [ "${1:-}" = "--offbox-check" ]; then
  [ -n "$RESTIC_REPOSITORY" ] || { echo "no RESTIC_REPOSITORY in infra/.env"; exit 1; }
  restic_run snapshots --tag nightly
  exit $?
fi
[ $# -eq 0 ] || fail "unknown argument: $1 (infra/backup.sh takes none, or --offbox-check)"

mkdir -p "$BACKUP_DIR" || fail "can't create $BACKUP_DIR"
[ -w "$BACKUP_DIR" ] || fail "can't write to $BACKUP_DIR"
# Outside review 2026-12-02, M21: never beside a restore (infra/files-lib.sh take_db_lock). Waits up to 30 minutes.
take_db_lock 1800 || fail "couldn't take the lock $DB_LOCK in 30 minutes (a restore running, or the file not this user's): nothing was dumped"

files_here=0
[ -d "$FILES_LIVE" ] && files_here=1

# Free space first (F1h): under MIN_FREE_KB on the dumps' disk, or on the files' disk when it has a folder, nothing is
# dumped. df -P: one line per filesystem, the 4th field is the space available to us, in KiB.
free_kb() { df -Pk "$1" 2>/dev/null | awk 'NR == 2 { print $4 }'; }
check_free() {
  local kb
  kb="$(free_kb "$1")"
  [ -n "$kb" ] || fail "can't read the free space on $1 (df)"
  [ "$kb" -ge "$MIN_FREE_KB" ] || fail "only $((kb / 1024)) MB free on $1's disk (needs $((MIN_FREE_KB / 1024)) MB): nothing was dumped. Make room first (df -h /; docker system df; old dumps in $BACKUP_DIR)"
}
check_free "$BACKUP_DIR"
[ "$files_here" = 0 ] || check_free "$FILES_SRV"

# grep without -q on purpose (2026-12-22): -q leaves at the first match, the still-writing docker dies on the closed pipe,
# and pipefail reads that as "not running": now and then a good night would have been refused (dump-crypt.test.sh on Linux: red in 5 of 16 runs before, 0 of 20 after).
"${COMPOSE[@]}" ps --status running --services 2>/dev/null | grep -x postgres > /dev/null || fail "the postgres service isn't running (cd $HERE && docker compose -f docker-compose.prod.yml up -d postgres)"

stamp="$(date -u +%Y%m%d-%H%M%S)"
final="$BACKUP_DIR/commons-$stamp.dump"
partial="$final.partial"
trap 'rm -f "$partial"' EXIT

# Audit chain (2026-12-22, docs/AUDIT-CHAIN-SPEC.md section 6): the newest audit seal's number and first 16 hex, read
# before the dump (so the dump holds it), go off the box as a tag on tonight's restic snapshot and into the ok line.
# Never fatal: a database before migration 0057, with nothing sealed yet, or any other answer says "audit seal: none".
audit_seal="$("${COMPOSE[@]}" exec -T postgres psql -U "$DB_USER" -d "$DB" -tAq -c "SELECT seq || ':' || left(hash, 16) FROM audit_seals ORDER BY seq DESC LIMIT 1" 2>/dev/null || true)"
seal_tag=()
seal_line="audit seal: none"
if [[ "$audit_seal" =~ ^([0-9]+):([0-9a-f]{16})$ ]]; then
  seal_tag=(--tag "audit-seal-${BASH_REMATCH[1]}-${BASH_REMATCH[2]}")
  seal_line="audit seal #${BASH_REMATCH[1]} ${BASH_REMATCH[2]}"
fi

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
seal_pending=1 # from here a failure seals the dump before it reports (fail)

# Files, second (F1h): the local snapshot right after the dump, then the newest $KEEP of them kept.
files_line="files: none (no $FILES_LIVE on this box)"
if [ "$files_here" = 1 ]; then
  got="$(in_box_sh "$SNAPSHOT_SH" /srv/files "/srv/snapshots/$stamp")" || fail "files: the local snapshot failed (the dump $final is kept)"
  kept="$(in_box_sh "$PRUNE_SH" /srv/snapshots "$KEEP")" || fail "files: removing old snapshots failed (snapshot $stamp was made)"
  files_line="files: snapshot $stamp ($got; $kept)"
fi

# Keep the newest $KEEP nights (stamps sort by time). A night is commons-<stamp>.dump, commons-<stamp>.dump.age or both
# (for a moment tonight, or after a failed seal), so plain and sealed dumps count together and the plain ones from
# before the key age out like any other. Still before restic: a run of failed off-box nights never fills the disk.
# A .age.partial left by a killed run goes too (tonight's own is never here: dc_seal removes it or renames it).
night_stamps() { ls -1 "$BACKUP_DIR" 2>/dev/null | sed -nE 's/^commons-([0-9]{8}-[0-9]{6})\.dump(\.age)?$/\1/p' | sort -u; }
mapfile -t old < <(night_stamps | head -n -"$KEEP")
for s in "${old[@]}"; do rm -f -- "$BACKUP_DIR/commons-$s.dump" "$BACKUP_DIR/commons-$s.dump.age"; done
rm -f -- "$BACKUP_DIR"/commons-*.dump.age.partial

offbox_line="off-box: NOT backed up off this box (no RESTIC_REPOSITORY in infra/.env); files are NOT backed up off this box"
if [ -n "$RESTIC_REPOSITORY" ]; then
  for k in RESTIC_PASSWORD AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY; do
    [ -n "${!k}" ] || fail "off-box: $k is missing from infra/.env (the local dump $final is kept)"
  done
  # First night only: make the repository. `cat config` succeeds once it exists.
  if ! restic_run cat config > /dev/null 2>&1; then
    restic_run init > /dev/null || fail "off-box: restic init failed (the local dump $final is kept)"
  fi
  # One restic snapshot holds the night's dump and its files snapshot (mounted at /files). The excludes repeat what the
  # local snapshot already leaves out (it never holds tmp/ or h/), in case a later change ever points this at the live
  # folder. Patterns without a leading slash match at any depth (checked with restic 0.19.1, 2026-12-04).
  paths=("/backups/$(basename "$final")")
  RESTIC_MOUNTS=()
  if [ "$files_here" = 1 ]; then
    RESTIC_MOUNTS=(-v "$FILES_SNAPS/$stamp/files":/files:ro)
    paths+=(/files)
  fi
  snap="$(restic_run backup --json --tag nightly ${seal_tag[@]+"${seal_tag[@]}"} --exclude files/tmp --exclude files/h "${paths[@]}" | grep -o '"snapshot_id":"[0-9a-f]*"' | tail -n 1 | cut -d'"' -f4)" \
    || fail "off-box: restic backup failed (the local dump $final is kept)"
  RESTIC_MOUNTS=()
  [ -n "$snap" ] || fail "off-box: restic gave no snapshot id (the local dump $final is kept)"
  restic_run forget --tag nightly --keep-daily 14 --prune > /dev/null || fail "off-box: restic forget/prune failed (snapshot ${snap:0:8} was made)"
  offbox_line="off-box: snapshot ${snap:0:8}"
  if [ "$files_here" = 1 ]; then offbox_line="$offbox_line (dump and files)"; fi
else
  echo "WARNING: files are NOT backed up off this box (no RESTIC_REPOSITORY in infra/.env)" >&2
fi

# Last, the local dump sealed (restic has taken the plain one above). No key: said loudly, and the night still counts.
seal_pending=0
if [ -n "$DUMP_PUBLIC_KEY" ]; then
  seal_local || fail "local: encrypting the dump failed: $seal_why; the plain dump $final is kept, NOT encrypted"
  local_line="local: encrypted (key ${DC_ID:0:16})"
else
  local_line="local: NOT encrypted (no DUMP_PUBLIC_KEY in infra/.env)"
  echo "WARNING: the local dumps are NOT encrypted (no DUMP_PUBLIC_KEY in infra/.env; docs/DEPLOY.md \"Encrypted dumps\")" >&2
fi

line="backup ok: $final ($(du -h "$final" | cut -f1), $tables tables with data; $(night_stamps | wc -l) kept; $local_line; $files_line; $offbox_line; $seal_line)"
rm -f "$FAILED_MARK" "$HOME/commons-BACKUP-FAILED"
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $line" > "$OK_MARK"
echo "$line"
