#!/usr/bin/env bash
# shellcheck disable=SC2016 # single-quoted scripts and conditions are expanded later (in_box_sh, eval, bash -c) on purpose
# What: the practice restore for the files folder (UPLOADS-SPEC F1h, docs/DEPLOY.md "Restore the files", the gate in
# docs/FILES-GATE.md): restore a backup's pictures into a scratch folder (NEVER the live one) and compare them with the
# live folder byte for byte.
#   infra/files-restore-check.sh                          the newest off-box snapshot (or, with no repository, the newest
#                                                         local one)
#   infra/files-restore-check.sh --from-restic <id|latest>
#   infra/files-restore-check.sh --from-local <stamp|latest>
# It prints how many objects are equal, different (must be 0), only in the backup (removed and purged since: expected)
# and only live (added since: expected), whether the sentinel is equal, and for a restic snapshot whether its dump is
# byte-for-byte the dump of the same name in $BACKUP_DIR. Exit 0 only when nothing differs and at least one object was
# compared; 2 when there was nothing to compare (upload a picture first); 1 on any difference or failure.
# Why: "a backup nobody can restore is not a backup"; backup.sh's own lines only say restic took the bytes. This
# brings them back and reads every one. It changes nothing in the live folder, so it can run with files on.
# How to tell it works: "restore check ok: ..." and exit 0; infra/test/files-backup.test.sh flips one byte in the live
# folder and sees "DIFFERS" and exit 1. UNVERIFIED: never run against real Docker, the real repository or busybox.
# What makes it stale: what infra/files-lib.sh's note says.
set -euo pipefail
umask 077

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=infra/files-lib.sh
. "$HERE/files-lib.sh"
load_restic_env

fail() { echo "restore check FAILED: $*" >&2; exit 1; }

source="" what=""
case "${1:-}" in
  "") if [ -n "$RESTIC_REPOSITORY" ]; then source=restic; else source=local; fi; what=latest ;;
  --from-restic|--from-local) source="${1#--from-}"; what="${2:-}"; [ -n "$what" ] || fail "$1 needs a name or latest" ;;
  *) fail "usage: infra/files-restore-check.sh [--from-restic <id|latest> | --from-local <stamp|latest>]" ;;
esac
[ "$source" = local ] || [ -n "$RESTIC_REPOSITORY" ] || fail "no RESTIC_REPOSITORY in infra/.env"
[ -d "$FILES_LIVE" ] || fail "there is no $FILES_LIVE to compare with"

staging=""
cleanup() { if [ -n "$staging" ]; then in_box_sh 'rm -rf -- "$1"' "$staging" || true; fi; }
trap cleanup EXIT

dump_line=""
if [ "$source" = restic ]; then
  staging="/srv/restore-check-$(date -u +%Y%m%d-%H%M%S)"
  RESTIC_MOUNTS=(-v "$FILES_SRV":/srv)
  restic_run restore "$what" --target "$staging" --include files/f --include files/.commons-files --include backups > /dev/null \
    || fail "restic restore of $what into $FILES_SRV/${staging#/srv/} failed"
  RESTIC_MOUNTS=()
  root="$(in_box_sh "$FIND_FILES_SH" "$staging")"
  dump="$(in_box_sh 'find "$1" -name "commons-*.dump" -type f | head -n 1' "$staging")"
  if [ -z "$dump" ]; then
    dump_line="; the snapshot holds no dump"
  elif in_box_sh '[ -f "$1" ]' "/backups/${dump##*/}"; then
    if in_box_sh 'cmp -s "$1" "$2"' "$dump" "/backups/${dump##*/}"; then
      dump_line="; its dump ${dump##*/} is byte-for-byte the one in $BACKUP_DIR"
    else
      fail "the snapshot's dump ${dump##*/} differs from $BACKUP_DIR/${dump##*/}"
    fi
  elif in_box_sh '[ -f "$1" ]' "/backups/${dump##*/}.age"; then
    # 2026-12-22: the local copy is sealed (infra/dump-crypt.sh); this box can't open it, so it isn't compared here.
    dump_line="; its dump ${dump##*/} is in $BACKUP_DIR only encrypted (${dump##*/}.age), not compared (off the box: infra/dump-crypt.sh check)"
  else
    dump_line="; its dump ${dump##*/} is no longer in $BACKUP_DIR (older than the newest 14), not compared"
  fi
  label="off-box snapshot $what"
else
  if [ "$what" = latest ]; then what="$(in_box_sh '[ -d "$1" ] && ls -1 "$1" | grep -v "\.partial$" | sort | tail -n 1 || true' /srv/snapshots)"; fi
  [ -n "$what" ] || fail "there are no local snapshots in $FILES_SNAPS"
  case "$what" in *[!0-9-]*) fail "a local snapshot is named like 20261205-031700" ;; esac
  in_box_sh '[ -d "$1" ]' "/srv/snapshots/$what" || fail "no local snapshot $what"
  root="/srv/snapshots/$what/files"
  label="local snapshot $what"
fi
[ -n "$root" ] || fail "the $label holds no files folder"

out="$(in_box_sh "$COMPARE_SH" "$root/f" /srv/files/f)" || fail "the comparison didn't run"
read -r same differ only_b only_l <<< "$(printf '%s\n' "$out" | head -n 1)"
sentinel="$(in_box_sh 'if [ ! -f "$1" ] && [ ! -f "$2" ]; then echo "absent in both"; elif cmp -s "$1" "$2"; then echo equal; else echo DIFFERENT; fi' "$root/.commons-files" /srv/files/.commons-files)"

summary="$label: $same objects byte-for-byte equal, $differ different, $only_b only in the backup (removed since: expected), $only_l only live (added since: expected); sentinel $sentinel$dump_line"
if [ "$differ" != 0 ] || [ "$sentinel" = DIFFERENT ]; then
  printf '%s\n' "$out" | tail -n +2 >&2
  fail "$summary"
fi
if [ "$same" = 0 ]; then
  echo "restore check: nothing to compare ($summary). Upload a picture, run infra/backup.sh, then run this again." >&2
  exit 2
fi
echo "restore check ok: $summary"
