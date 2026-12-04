#!/usr/bin/env bash
# What: makes the box's files folder (UPLOADS-SPEC F1h): /srv/commons/files, owned by the API's user (`node` in the
# api image, since apps/api/Dockerfile's USER node), mode 0750, which docker-compose.prod.yml binds into the api at
# /data/files; and checks gate step 2 (Docker's data root and the files folder on one filesystem, so the API's disk
# check, which reads the files folder's filesystem, also guards Postgres).
#   infra/files-setup.sh --check     read only: says what is right and what isn't; exit 0 only when nothing is left to do
#   infra/files-setup.sh --dry-run   prints every command --yes would run, runs none
#   infra/files-setup.sh --yes       runs them (sudo); run it again and it says "nothing to do"
# Run it AFTER `dc build` (it asks the api image which user it runs as) and BEFORE `dc up -d` with the new compose file
# (the bind mount has create_host_path: false, so a missing folder stops the api from starting instead of Docker making
# a root-owned one).
# Why: the API ran as root until F1h; a folder it can't write would make every upload fail, and one Docker makes by
# itself would be root's. Doing it by hand risks a typo in a path that the backup and the restore must agree on.
# How to tell it works: `--check` prints "files folder ok" and the same-filesystem line; `dc exec api sh -c 'touch
# /data/files/.w && rm /data/files/.w && echo writable'` prints writable. UNVERIFIED: never run on the box (written on
# Windows; only its dry run's logic ran here, in infra/test/files-backup.test.sh).
# What makes it stale: the bind mount's host path, the image's user, a separate disk for the files.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=infra/files-lib.sh
. "$HERE/files-lib.sh"

fail() { echo "files setup FAILED: $*" >&2; exit 1; }
case "${1:-}" in
  --check) mode=check ;;
  --dry-run) mode=dry ;;
  --yes) mode=yes ;;
  *) fail "usage: infra/files-setup.sh --check | --dry-run | --yes" ;;
esac
SUDO="${SUDO-sudo}"

# The API's user, from the built image itself (FILES_UID / FILES_GID override, for a box where that can't run). Not
# `dc run api`: that needs the bind mount, which needs this folder first. The compose project is commons-prod, so the
# built image is commons-prod-api (API_IMAGE overrides).
API_IMAGE="${API_IMAGE:-commons-prod-api}"
if [ -z "${FILES_UID:-}" ] || [ -z "${FILES_GID:-}" ]; then
  ids="$(docker run --rm --entrypoint sh "$API_IMAGE" -c 'echo "$(id -u) $(id -g)"' 2>/dev/null | tail -n 1)" \
    || fail "couldn't ask the api image ($API_IMAGE) for its user: build it first (docker compose -f docker-compose.prod.yml build api)"
  read -r FILES_UID FILES_GID <<< "$ids"
fi
case "$FILES_UID:$FILES_GID" in
  *[!0-9:]*|:*|*:) fail "the api image gave no user id ('$FILES_UID:$FILES_GID')" ;;
esac
[ "$FILES_UID" != 0 ] || fail "the api image still runs as root: build it from this commit (apps/api/Dockerfile has USER node), then run this again"
echo "the API runs as uid $FILES_UID, gid $FILES_GID"

todo=()
need() { todo+=("$*"); }
stat_of() { $SUDO stat -c "$1" "$2" 2>/dev/null || true; }

if [ ! -d "$FILES_SRV" ]; then
  need mkdir -p "$FILES_SRV"
  need chmod 755 "$FILES_SRV"
fi
if [ ! -d "$FILES_LIVE" ]; then
  need mkdir -p "$FILES_LIVE"
  need chown "$FILES_UID:$FILES_GID" "$FILES_LIVE"
  need chmod 750 "$FILES_LIVE"
else
  [ "$(stat_of %u:%g "$FILES_LIVE")" = "$FILES_UID:$FILES_GID" ] || need chown "$FILES_UID:$FILES_GID" "$FILES_LIVE"
  [ "$(stat_of %a "$FILES_LIVE")" = 750 ] || need chmod 750 "$FILES_LIVE"
  # Anything inside not owned by the API's user (a restore made by hand, an earlier root API) is given to it.
  if [ -n "$($SUDO find "$FILES_LIVE" -mindepth 1 \( ! -user "$FILES_UID" -o ! -group "$FILES_GID" \) -print -quit 2>/dev/null)" ]; then
    need chown -R "$FILES_UID:$FILES_GID" "$FILES_LIVE"
  fi
fi

# Gate step 2: one filesystem for Docker's data root and the files folder (the nearest folder that exists).
probe="$FILES_LIVE"
while [ ! -e "$probe" ]; do probe="$(dirname "$probe")"; done
docker_root="$(docker info -f '{{.DockerRootDir}}' 2>/dev/null || true)"
same_fs="unknown (docker info gave no data root)"
if [ -n "$docker_root" ]; then
  a="$(stat_of %d "$probe")"
  b="$(stat_of %d "$docker_root")"
  if [ -n "$a" ] && [ "$a" = "$b" ]; then same_fs="yes"; else same_fs="NO"; fi
  echo "Docker's data root and the files folder:"
  $SUDO df -h "$docker_root" "$probe" || true
fi
echo "same filesystem (gate step 2): $same_fs"

if [ "${#todo[@]}" -eq 0 ]; then
  echo "files folder ok: $FILES_LIVE, owner $FILES_UID:$FILES_GID, mode 750; nothing to do"
  [ "$same_fs" = yes ] || [ "$mode" != check ] || exit 1
  exit 0
fi
case "$mode" in
  check)
    echo "to do (run with --yes):"
    for c in "${todo[@]}"; do echo "  $SUDO $c"; done
    exit 1 ;;
  dry)
    echo "would run:"
    for c in "${todo[@]}"; do echo "  $SUDO $c"; done ;;
  yes)
    for c in "${todo[@]}"; do
      echo "+ $SUDO $c"
      # shellcheck disable=SC2086 # each entry is a command line of plain words (paths without spaces)
      $SUDO $c
    done
    echo "files folder ok: $FILES_LIVE, owner $FILES_UID:$FILES_GID, mode 750" ;;
esac
