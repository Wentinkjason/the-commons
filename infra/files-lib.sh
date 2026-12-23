# shellcheck shell=bash
# shellcheck disable=SC2016,SC2034 # the box scripts are single-quoted on purpose (they run in the container, with $1..);
# the paths and scripts defined here are used by the files that source this one
# What: the shared pieces of the box's files scripts (UPLOADS-SPEC F1h), sourced, never run: infra/backup.sh,
# infra/restore-files.sh, infra/files-restore-check.sh and infra/files-setup.sh. Paths, the infra/.env reader, restic in
# its pinned image, and `in_box_sh`, a shell run as root in that same image with the files root mounted (the files are
# owned by the API's user, `node` in the image, which need not be the host's `commons`).
# Why: one place for the paths and the two docker lines, so the backup, the restore and the practice restore can't
# disagree about where the folder is or which image runs.
# How to tell it works: infra/test/files-backup.test.sh (a stub `docker` runs the same lines against a temp folder and a
# real local restic).
# What makes it stale: the bind mount's host path in docker-compose.prod.yml (/srv/commons/files), restic's image tag,
# the store's layout (f/, g/, h/, tmp/, .commons-files: apps/api/src/files/local-store.ts), the S3 store (F5).
#
# The files root, FILES_SRV (default /srv/commons), holds:
#   files/        the API's folder (docker-compose.prod.yml binds it at /data/files): f/ originals and thumbnails,
#                 g/ "gone" markers, h/ held bytes, tmp/ uploads in flight, .commons-files the sentinel
#   snapshots/    backup.sh's local copies: snapshots/<stamp>/files/{f,g,.commons-files}, hard links (no new bytes:
#                 an object never changes under its key, a put renames a new file over it), the newest $KEEP kept
#   restore-*/    a restore's or a practice restore's staging folder, removed when it ends
# Hard links only work inside one filesystem and one mount, which is why every root-side step mounts FILES_SRV whole.

: "${HERE:?files-lib.sh needs HERE (the infra folder)}"
COMPOSE=(docker compose -f "$HERE/docker-compose.prod.yml" --project-directory "$HERE")
BACKUP_DIR="${BACKUP_DIR:-/var/backups/commons}"
FILES_SRV="${FILES_SRV:-/srv/commons}"
FILES_LIVE="$FILES_SRV/files"
FILES_SNAPS="$FILES_SRV/snapshots"
ENV_FILE="$HERE/.env"
RESTIC_IMAGE="${RESTIC_IMAGE:-restic/restic:0.20.0@sha256:93999df80d4ac6cb148e82d2ef1fe6a81996f17ff535e772723538211b31555a}"

# A value from infra/.env by name (never by sourcing the file, never printed).
envval() { [ -f "$ENV_FILE" ] && grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- || true; }

# The four restic settings: the environment first, then infra/.env.
load_restic_env() {
  export RESTIC_REPOSITORY="${RESTIC_REPOSITORY:-$(envval RESTIC_REPOSITORY)}"
  export RESTIC_PASSWORD="${RESTIC_PASSWORD:-$(envval RESTIC_PASSWORD)}"
  export AWS_ACCESS_KEY_ID="${AWS_ACCESS_KEY_ID:-$(envval AWS_ACCESS_KEY_ID)}"
  export AWS_SECRET_ACCESS_KEY="${AWS_SECRET_ACCESS_KEY:-$(envval AWS_SECRET_ACCESS_KEY)}"
}

# restic in its image. The dumps are always mounted read-only at /backups; RESTIC_MOUNTS adds more (-v pairs).
RESTIC_MOUNTS=()
restic_run() {
  docker run --rm -e RESTIC_REPOSITORY -e RESTIC_PASSWORD -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY \
    -v "$BACKUP_DIR":/backups:ro ${RESTIC_MOUNTS[@]+"${RESTIC_MOUNTS[@]}"} -v commons-restic-cache:/root/.cache/restic \
    "$RESTIC_IMAGE" "$@"
}

# `in_box_sh '<script>' arg...`: the script runs as root under /bin/sh in restic's image (Alpine, busybox), with
# FILES_SRV at /srv and the dumps read-only at /backups. Paths go in as arguments, never pasted into the script.
in_box_sh() {
  local script="$1"
  shift
  docker run --rm --entrypoint /bin/sh -v "$FILES_SRV":/srv -v "$BACKUP_DIR":/backups:ro "$RESTIC_IMAGE" -c "$script" sh "$@"
}

# Outside review 2026-12-02, M21: backup.sh and restore.sh never run at once (a nightly dump taken while restore.sh has
# the databases renamed, or a restore racing a half-written dump). Both take this one lock with flock on fd 9, held
# until the script exits (the kernel lets go of it even after a kill -9). `take_db_lock <seconds to wait>`; non-zero
# when another holder kept it that long. flock is util-linux (on every Ubuntu box); infra/test stubs it.
DB_LOCK="${DB_LOCK:-$BACKUP_DIR/.commons-db.lock}"
take_db_lock() {
  mkdir -p "$(dirname "$DB_LOCK")" 2>/dev/null || true
  exec 9>>"$DB_LOCK" || return 1
  flock -w "$1" 9
}

# Is the running API's FILES_ENABLED off? (unset, 0 or false; also true when the api container isn't running.)
api_files_off() {
  local v
  if ! "${COMPOSE[@]}" ps --status running --services 2>/dev/null | grep -x api > /dev/null; then return 0; fi
  v="$("${COMPOSE[@]}" exec -T api sh -c 'printf %s "${FILES_ENABLED:-}"' 2>/dev/null)" || return 1
  v="$(printf %s "$v" | tr '[:upper:]' '[:lower:]')"
  [ -z "$v" ] || [ "$v" = 0 ] || [ "$v" = false ]
}

# ---- Scripts run by in_box_sh (busybox sh). Each prints one line of counts on success. ----

# A local snapshot: $1 the live folder, $2 the new snapshot folder (must not exist). Links f/, g/ and the sentinel,
# never tmp/ or h/. A file deleted by the sweeper while cp walks makes cp fail: tried three times, then a failure.
SNAPSHOT_SH='set -eu
live="$1"; dest="$2"
[ ! -e "$dest" ] || { echo "snapshot $dest already exists" >&2; exit 1; }
mkdir -p "$(dirname "$dest")"; chmod 700 "$(dirname "$dest")"
try=1
while :; do
  rm -rf "$dest.partial"; mkdir -p "$dest.partial/files"
  ok=1
  for part in f g .commons-files; do
    if [ -e "$live/$part" ]; then cp -a -l "$live/$part" "$dest.partial/files/" || ok=0; fi
  done
  [ "$ok" = 1 ] && break
  [ "$try" -ge 3 ] && { rm -rf "$dest.partial"; echo "cp failed three times" >&2; exit 1; }
  try=$((try + 1)); sleep 2
done
mv "$dest.partial" "$dest"
objects=0; markers=0
[ -d "$dest/files/f" ] && objects=$(find "$dest/files/f" -type f | wc -l)
[ -d "$dest/files/g" ] && markers=$(find "$dest/files/g" -type f | wc -l)
sentinel=no; [ -f "$dest/files/.commons-files" ] && sentinel=yes
echo "$objects objects, $markers markers, sentinel $sentinel"'

# Keep the newest $2 snapshots in $1 (names sort by time); a .partial left by a crash goes too.
PRUNE_SH='set -eu
dir="$1"; keep="$2"
[ -d "$dir" ] || exit 0
cd "$dir"
for p in *.partial; do [ -e "$p" ] && rm -rf -- "$p"; done
n=$(ls -1 | wc -l)
if [ "$n" -gt "$keep" ]; then
  ls -1 | sort | head -n $((n - keep)) | while IFS= read -r d; do rm -rf -- "./$d"; done
fi
echo "$(ls -1 | wc -l) kept"'

# Put the objects of $1 (a restored or snapshot f/) into $2 (the live f/), hard-linked, never overwriting and never
# deleting anything; $3 = 1 counts only. New folders get the live folder $4's owner (the API's user), so the API can add
# files beside them. Prints "<added> <already there>".
LINK_IN_SH='set -eu
src="$1"; dst="$2"; dry="$3"; live="$4"
[ -d "$src" ] || { echo "0 0"; exit 0; }
list=$(mktemp)
(cd "$src" && find . -type f) > "$list"
added=0; present=0
while IFS= read -r p; do
  if [ -e "$dst/$p" ]; then present=$((present + 1)); continue; fi
  added=$((added + 1))
  [ "$dry" = 1 ] && continue
  mkdir -p "$dst/$(dirname "$p")"
  ln "$src/$p" "$dst/$p" 2>/dev/null || cp -p "$src/$p" "$dst/$p"
done < "$list"
rm -f "$list"
if [ "$dry" != 1 ] && [ -d "$dst" ]; then chown -R "$(stat -c %u:%g "$live")" "$dst"; fi
echo "$added $present"'

# The first folder named "files" under $1: restic lays a restore out under the full path it backed up (/files on the
# box; the test's own temp path in infra/test).
FIND_FILES_SH='set -eu
find "$1" -type d -name files -prune -print | head -n 1'

# Compare the objects of $1 (a restored f/) with $2 (the live f/), byte for byte. Prints
# "<same> <differ> <only in backup> <only live>", then one "DIFFERS <32 hex> <o|t>" line per difference (file ids, never
# paths: a key names its file).
COMPARE_SH='set -eu
src="$1"; live="$2"
same=0; differ=0; only_b=0; only_l=0
list=$(mktemp); bad=$(mktemp)
[ -d "$src" ] && (cd "$src" && find . -type f) > "$list"
while IFS= read -r p; do
  if [ ! -e "$live/$p" ]; then only_b=$((only_b + 1)); continue; fi
  if cmp -s "$src/$p" "$live/$p"; then same=$((same + 1)); else
    differ=$((differ + 1)); echo "DIFFERS $(basename "$(dirname "$p")") $(basename "$p")" >> "$bad"
  fi
done < "$list"
if [ -d "$live" ]; then
  (cd "$live" && find . -type f) > "$list"
  while IFS= read -r p; do [ -e "$src/$p" ] || only_l=$((only_l + 1)); done < "$list"
fi
echo "$same $differ $only_b $only_l"
cat "$bad"
rm -f "$list" "$bad"'
