#!/usr/bin/env bash
# shellcheck disable=SC2016 # single-quoted scripts and conditions are expanded later (in_box_sh, eval, bash -c) on purpose
# What: put the files folder's pictures back from a backup (UPLOADS-SPEC F1h, docs/DEPLOY.md "Restore the files"):
#   infra/restore-files.sh --list
#   infra/restore-files.sh --from-local  <stamp | latest> (--dry-run | --yes)      same box, from backup.sh's snapshot
#   infra/restore-files.sh --from-restic <id | latest>    (--dry-run | --yes)      same box, from the off-box repository
#   infra/restore-files.sh --new-box --from-restic <id | latest> (--dry-run | --yes)   a new box: the folder was lost
# Same box (a rollback): only f/ (the originals and thumbnails) comes back, hard-linked into the live folder beside
# what is there; nothing in the live folder is ever overwritten or deleted, and g/ (the "gone" markers), h/ (held),
# tmp/ and the sentinel are never touched, so a picture removed or held after that backup still answers 404 although a
# restored database says `ready` (files:check then names it). New box: f/, g/ and the sentinel all come from the
# snapshot, into an empty folder made by infra/files-setup.sh, and the snapshot's own dump is put in $BACKUP_DIR for
# infra/restore.sh. Both refuse while the running API has files on (its sweeper must not run against a half-restored
# pair). --dry-run changes nothing in the live folder (a restic dry run still restores into a staging folder, to count).
# Why: the spec's restore order (set FILES_ENABLED=0 and restart; restore.sh <dump> --yes; this; files:check; --fix;
# FILES_ENABLED=1), with the one rule a hand-typed `restic restore` could break: never overwrite or delete a marker.
# How to tell it works: it prints "files restore ok: <n> objects put back, <m> already there" and the next steps;
# infra/test/files-backup.test.sh runs every mode against a temp folder (a stub docker, a real local restic).
# UNVERIFIED: never run against real Docker, the real repository or busybox (the test's shell is GNU).
# What makes it stale: what infra/files-lib.sh's note says; the store's layout (apps/api/src/files/local-store.ts).
set -euo pipefail
umask 077

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=infra/files-lib.sh
. "$HERE/files-lib.sh"
load_restic_env

fail() { echo "files restore FAILED: $*" >&2; exit 1; }
usage="usage: infra/restore-files.sh --list | [--new-box] (--from-local <stamp|latest> | --from-restic <id|latest>) (--dry-run | --yes)"

mode="" source="" what="" go="" newbox=0
while [ $# -gt 0 ]; do
  case "$1" in
    --list) mode=list ;;
    --new-box) newbox=1 ;;
    --from-local|--from-restic) source="${1#--from-}"; what="${2:-}"; [ -n "$what" ] || fail "$1 needs a name or latest"; shift ;;
    --dry-run) go=dry ;;
    --yes) go=yes ;;
    *) fail "unknown argument: $1 ($usage)" ;;
  esac
  shift
done

if [ "$mode" = list ]; then
  echo "local snapshots (made by backup.sh; the dump with the same stamp is its pair):"
  in_box_sh '[ -d "$1" ] && ls -1 "$1" | sort || true' /srv/snapshots
  if [ -n "$RESTIC_REPOSITORY" ]; then
    echo "off-box snapshots:"
    restic_run snapshots --tag nightly
  else
    echo "off-box: no RESTIC_REPOSITORY in infra/.env"
  fi
  exit 0
fi
[ -n "$source" ] || fail "$usage"
[ -n "$go" ] || fail "say --dry-run to see what would happen, or --yes to do it"
[ "$newbox" = 0 ] || [ "$source" = restic ] || fail "--new-box restores from the off-box repository: --from-restic <id|latest>"
[ "$source" = local ] || [ -n "$RESTIC_REPOSITORY" ] || fail "no RESTIC_REPOSITORY in infra/.env"
[ -d "$FILES_LIVE" ] || fail "there is no $FILES_LIVE: run infra/files-setup.sh --yes first (it makes the folder with the API's owner)"
if [ "$go" = yes ]; then
  api_files_off || fail "the running API has files on: set FILES_ENABLED=0 in infra/.env and run \`docker compose -f docker-compose.prod.yml up -d api\` first (the sweeper must not run against a half-restored pair)"
fi

dry=0
[ "$go" = dry ] && dry=1
staging=""
cleanup() { if [ -n "$staging" ]; then in_box_sh 'rm -rf -- "$1"' "$staging" || true; fi; }
trap cleanup EXIT

# Where the objects come from: a local snapshot's files/, or a restic restore into a staging folder under the files
# root (the same mount as the live folder, so linking in costs no bytes).
restic_to_staging() { # $1 id, then --include patterns
  local id="$1"
  shift
  staging="/srv/restore-$(date -u +%Y%m%d-%H%M%S)"
  local inc=()
  for p in "$@"; do inc+=(--include "$p"); done
  RESTIC_MOUNTS=(-v "$FILES_SRV":/srv)
  restic_run restore "$id" --target "$staging" "${inc[@]}" > /dev/null || fail "restic restore of $id failed (nothing in the live folder changed)"
  RESTIC_MOUNTS=()
}

if [ "$newbox" = 1 ]; then
  leftover="$(in_box_sh 'ls -A "$1" | grep -vx "lost+found" || true' /srv/files)"
  [ -z "$leftover" ] || fail "$FILES_LIVE is not empty: --new-box only fills an empty folder (for the same box, leave out --new-box)"
  restic_to_staging "$what" files/f files/g files/.commons-files backups
  root="$(in_box_sh "$FIND_FILES_SH" "$staging")"
  [ -n "$root" ] || fail "snapshot $what holds no files folder"
  f_counts="$(in_box_sh "$LINK_IN_SH" "$root/f" /srv/files/f "$dry" /srv/files)"
  g_counts="$(in_box_sh "$LINK_IN_SH" "$root/g" /srv/files/g "$dry" /srv/files)"
  sentinel="$(in_box_sh '[ -f "$1/.commons-files" ] && echo yes || echo no' "$root")"
  dump="$(in_box_sh 'find "$1" -name "commons-*.dump" -type f | head -n 1' "$staging")"
  if [ "$dry" = 1 ]; then
    echo "dry run: would put back ${f_counts%% *} objects and ${g_counts%% *} markers, sentinel: $sentinel; the dump: ${dump##*/}"
    exit 0
  fi
  if [ "$sentinel" = yes ]; then
    in_box_sh 'cp -p "$1/.commons-files" "$2/.commons-files" && chown "$(stat -c %u:%g "$2")" "$2/.commons-files"' "$root" /srv/files
  fi
  if [ -n "$dump" ]; then
    mkdir -p "$BACKUP_DIR"
    if [ -e "$BACKUP_DIR/${dump##*/}" ]; then
      echo "the snapshot's dump is already in $BACKUP_DIR: ${dump##*/}"
    else
      in_box_sh 'cat "$1"' "$dump" > "$BACKUP_DIR/${dump##*/}.partial" && mv "$BACKUP_DIR/${dump##*/}.partial" "$BACKUP_DIR/${dump##*/}"
    fi
  fi
  echo "files restore ok (new box): ${f_counts%% *} objects and ${g_counts%% *} markers put back, sentinel: $sentinel"
  echo "next, the database from the same night:  infra/restore.sh $BACKUP_DIR/${dump##*/} --yes"
  # 2026-12-22: restic keeps dumps plain (restic itself is encrypted), so this copy on the box is NOT encrypted.
  [ -z "$dump" ] || echo "that dump is NOT encrypted on this box: once the restore is done, seal it (infra/dump-crypt.sh seal $BACKUP_DIR/${dump##*/} <public key>) or remove it"
  echo "then:  docker compose -f docker-compose.prod.yml run --rm api npm run files:check -w apps/api"
  exit 0
fi

if [ "$source" = local ]; then
  if [ "$what" = latest ]; then what="$(in_box_sh '[ -d "$1" ] && ls -1 "$1" | grep -v "\.partial$" | sort | tail -n 1 || true' /srv/snapshots)"; fi
  [ -n "$what" ] || fail "there are no local snapshots in $FILES_SNAPS"
  case "$what" in *[!0-9-]*) fail "a local snapshot is named like 20261205-031700 (see --list)" ;; esac
  src="/srv/snapshots/$what/files/f"
  in_box_sh '[ -d "$1" ]' "/srv/snapshots/$what" || fail "no local snapshot $what (see --list)"
  pair="the dump with the same stamp: $BACKUP_DIR/commons-$what.dump"
  # 2026-12-22: sealed by backup.sh when DUMP_PUBLIC_KEY is set (infra/restore.sh takes it with --key).
  [ -e "$BACKUP_DIR/commons-$what.dump" ] || [ ! -e "$BACKUP_DIR/commons-$what.dump.age" ] || pair="the dump with the same stamp: $BACKUP_DIR/commons-$what.dump.age (restore.sh ... --yes --key <private key>)"
else
  restic_to_staging "$what" files/f
  root="$(in_box_sh "$FIND_FILES_SH" "$staging")"
  src="${root:+$root/f}"
  pair="$(restic_run ls "$what" 2>/dev/null | grep -o 'commons-[0-9-]*\.dump' | head -n 1 || true)"
  pair="the dump in the same snapshot: ${pair:-(none found)} (in $BACKUP_DIR, or restore it from the snapshot)"
fi

if [ -z "$src" ] || ! in_box_sh '[ -d "$1" ]' "$src"; then
  echo "that backup holds no pictures (no f/ folder): nothing to put back"
  exit 0
fi
counts="$(in_box_sh "$LINK_IN_SH" "$src" /srv/files/f "$dry" /srv/files)"
added="${counts%% *}"
present="${counts##* }"
if [ "$dry" = 1 ]; then
  echo "dry run: would put back $added objects ($present already there); nothing changed. $pair"
  exit 0
fi
echo "files restore ok: $added objects put back, $present already there (g/, h/, tmp/ and the sentinel untouched). $pair"
echo "next:  docker compose -f docker-compose.prod.yml run --rm api npm run files:check -w apps/api"
echo "then, if it lists marked ready files or missing bytes: the same with -- --fix (it says what it will do first)"
echo "then FILES_ENABLED=1 in infra/.env and: docker compose -f docker-compose.prod.yml up -d api"
