#!/usr/bin/env bash
# shellcheck disable=SC2016 # single-quoted scripts and conditions are expanded later (in_box_sh, eval, bash -c) on purpose
# What: the box's files scripts (UPLOADS-SPEC F1h) run end to end against a temp folder: infra/backup.sh (free-space
# check, dump, local snapshot, retention, restic), infra/files-restore-check.sh (the practice restore, byte for byte),
# infra/restore-files.sh (same box from restic and from a local snapshot, a new box, the refusals) and
# infra/files-setup.sh (check, dry run, make, again). `docker` is infra/test/stub-docker.sh; restic is the real one on
# this machine (the restic parts are skipped, and said so, when there is none).
#   bash infra/test/files-backup.test.sh        prints "ok"/"FAIL" per check, then "files backup tests: N passed, M failed"
# Why: the scripts are the gate's restore path; their logic, their paths and restic's include/exclude patterns can be
# shown here, so the box run checks only what can't be (Docker, busybox, the real repository).
# How to tell it works: the last line says 0 failed and it exits 0. Broken by hand (2026-12-04): backup.sh's snapshot
# copying h/ too -> "the snapshot holds no h/" fails; restore-files.sh overwriting -> "B is not overwritten" fails.
# What makes it stale: the scripts' output lines (the checks read them), the store layout, a new docker call (the stub
# exits 99 and names it).
# Never reads infra/.env: the scripts are copied into the temp folder, whose infra/ has no .env.
set -uo pipefail

REPO_INFRA="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/infra" "$T/home"
cp "$REPO_INFRA/test/stub-docker.sh" "$T/bin/docker"
cp "$REPO_INFRA/test/stub-flock.sh" "$T/bin/flock" # M21: backup.sh takes the db lock (infra/files-lib.sh take_db_lock)
for f in backup.sh files-lib.sh dump-crypt.sh restore-files.sh files-restore-check.sh files-setup.sh docker-compose.prod.yml; do cp "$REPO_INFRA/$f" "$T/infra/"; done
chmod +x "$T/bin/docker" "$T/bin/flock" "$T/infra/"*.sh
export PATH="$T/bin:$PATH" HOME="$T/home" STUB_LOG="$T/docker.log"
export BACKUP_DIR="$T/backups" FILES_SRV="$T/srv" STUB_FILES_ENABLED=0 STUB_DOCKER_ROOT="$T/dockerroot"
unset RESTIC_REPOSITORY RESTIC_PASSWORD AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY
mkdir -p "$STUB_DOCKER_ROOT"
I="$T/infra"
L="$FILES_SRV/files"

passed=0 failed=0
ok() { echo "ok    $1"; passed=$((passed + 1)); }
bad() { echo "FAIL  $1"; failed=$((failed + 1)); }
check() { local what="$1"; shift; if "$@"; then ok "$what"; else bad "$what"; fi; }
has() { printf '%s' "$1" | grep -qF -- "$2"; }
run() { out="$("$@" 2>&1)"; code=$?; }

hex() { od -An -N16 -tx1 /dev/urandom | tr -d ' \n'; }
A="aa$(hex | cut -c3-32)"; B="bb$(hex | cut -c3-32)"; C="cc$(hex | cut -c3-32)"; D="$(hex)"; E="dd$(hex | cut -c3-32)"
put() { mkdir -p "$(dirname "$1")"; printf '%s' "$2" > "$1"; }
put "$L/f/aa/$A/o" "original A bytes"
put "$L/f/aa/$A/t" "thumb A bytes"
put "$L/f/bb/$B/o" "original B bytes"
put "$L/g/cc/$C" ""
put "$L/.commons-files" "sentinel-4f2a"
put "$L/tmp/$D" "an upload in flight"
put "$L/h/dd/$E/o" "held E bytes"

echo "== backup.sh: free space first"
run env MIN_FREE_KB=999999999999 "$I/backup.sh"
check "fails when the disk is short" [ "$code" != 0 ]
check "says nothing was dumped" has "$out" "nothing was dumped"
check "writes BACKUP-FAILED" [ -f "$BACKUP_DIR/BACKUP-FAILED" ]
check "never ran pg_dump" bash -c '! grep -q pg_dump "$1"' _ "$STUB_LOG"

echo "== backup.sh: a restore holds the db lock (M21)"
: > "$STUB_LOG"
run env STUB_FLOCK_EXIT=1 "$I/backup.sh"
check "fails" [ "$code" != 0 ]
check "says nothing was dumped" has "$out" "nothing was dumped"
check "asked flock for the lock" grep -qF "flock -w 1800 9" "$STUB_LOG"
check "never ran pg_dump" bash -c '! grep -q pg_dump "$1"' _ "$STUB_LOG"

echo "== backup.sh: no repository"
run "$I/backup.sh"
check "exits 0" [ "$code" = 0 ]
check "says files are NOT backed up off this box" has "$out" "files are NOT backed up off this box"
check "clears BACKUP-FAILED" [ ! -e "$BACKUP_DIR/BACKUP-FAILED" ]
stamp1="$(ls -1 "$FILES_SRV/snapshots" | sort | tail -n 1)"
S="$FILES_SRV/snapshots/$stamp1/files"
check "the dump has the snapshot's stamp" [ -s "$BACKUP_DIR/commons-$stamp1.dump" ]
check "the snapshot holds f/ (3 objects)" [ "$(find "$S/f" -type f | wc -l)" = 3 ]
check "the snapshot holds g/ and the sentinel" eval '[ -f "$S/g/cc/$C" ] && [ -f "$S/.commons-files" ]'
check "the snapshot holds no tmp/" [ ! -e "$S/tmp" ]
check "the snapshot holds no h/" [ ! -e "$S/h" ]
check "the snapshot is hard links (same inode)" [ "$(stat -c %i "$S/f/aa/$A/o")" = "$(stat -c %i "$L/f/aa/$A/o")" ]
check "the ok line counts the snapshot" has "$out" "files: snapshot $stamp1 (3 objects, 1 markers, sentinel yes"

if command -v restic > /dev/null 2>&1; then
  echo "== backup.sh: with a repository (restic $(restic version | cut -d' ' -f2))"
  export RESTIC_REPOSITORY="$T/repo" RESTIC_PASSWORD="test-only" AWS_ACCESS_KEY_ID=x AWS_SECRET_ACCESS_KEY=x
  sleep 1
  run env KEEP=2 "$I/backup.sh"
  check "exits 0" [ "$code" = 0 ]
  check "says off-box: snapshot ... (dump and files)" bash -c 'printf "%s" "$1" | grep -Eq "off-box: snapshot [0-9a-f]{8} \(dump and files\)"' _ "$out"
  stamp2="$(ls -1 "$FILES_SRV/snapshots" | sort | tail -n 1)"
  listing="$(RESTIC_REPOSITORY="$(command -v cygpath > /dev/null && cygpath -w "$T/repo" || echo "$T/repo")" restic --no-cache ls latest)"
  check "restic holds the night's dump" has "$listing" "commons-$stamp2.dump"
  check "restic holds f/ objects" has "$listing" "files/f/aa/$A/o"
  check "restic holds g/ markers" has "$listing" "files/g/cc/$C"
  check "restic holds the sentinel" has "$listing" "files/.commons-files"
  check "restic holds no tmp/" bash -c '! printf "%s" "$1" | grep -q "files/tmp"' _ "$listing"
  check "restic holds no h/" bash -c '! printf "%s" "$1" | grep -q "files/h"' _ "$listing"
  sleep 1
  run env KEEP=2 "$I/backup.sh"
  check "a third run keeps 2 dumps" [ "$(ls -1 "$BACKUP_DIR"/commons-*.dump | wc -l)" = 2 ]
  check "and 2 snapshots" [ "$(ls -1 "$FILES_SRV/snapshots" | wc -l)" = 2 ]
  check "the oldest snapshot went" [ ! -e "$FILES_SRV/snapshots/$stamp1" ]
  stamp3="$(ls -1 "$FILES_SRV/snapshots" | sort | tail -n 1)"

  echo "== files-restore-check.sh"
  run "$I/files-restore-check.sh"
  check "passes on a good backup" [ "$code" = 0 ]
  check "3 objects equal, sentinel equal, dump equal" bash -c 'printf "%s" "$1" | grep -q "3 objects byte-for-byte equal, 0 different" && printf "%s" "$1" | grep -q "sentinel equal" && printf "%s" "$1" | grep -q "byte-for-byte the one in"' _ "$out"
  run "$I/files-restore-check.sh" --from-local latest
  check "the local snapshot passes too" [ "$code" = 0 ]
  cp "$L/f/aa/$A/o" "$T/A.o.keep"
  put "$T/tampered" "original A bytez" && mv "$T/tampered" "$L/f/aa/$A/o"
  run "$I/files-restore-check.sh"
  check "one changed byte fails it" [ "$code" = 1 ]
  check "and names the file by id" has "$out" "DIFFERS $A o"
  check "and never prints a path" bash -c '! printf "%s" "$1" | grep -q "f/aa/"' _ "$out"
  mv "$T/A.o.keep" "$L/f/aa/$A/o"

  echo "== restore-files.sh: same box, from restic"
  rm -rf "$L/f/aa"                                   # the gate's "delete f/" (never g/), for picture A
  put "$T/liveB" "LIVE B bytes" && mv "$T/liveB" "$L/f/bb/$B/o"   # B differs from the backup
  put "$L/g/aa/$A" ""                                 # A was removed after the backup: its marker
  STUB_FILES_ENABLED=1 run "$I/restore-files.sh" --from-restic latest --yes
  check "refuses while the API has files on" eval '[ "$code" != 0 ] && has "$out" "FILES_ENABLED=0"'
  check "and changed nothing" [ ! -e "$L/f/aa" ]
  STUB_FILES_ENABLED=1 run "$I/restore-files.sh" --from-restic latest --dry-run
  check "a dry run is allowed with files on and counts 2" eval '[ "$code" = 0 ] && has "$out" "would put back 2 objects (1 already there)"'
  check "and changed nothing" [ ! -e "$L/f/aa" ]
  run "$I/restore-files.sh" --from-restic latest --yes
  check "puts A back" eval '[ "$code" = 0 ] && has "$out" "2 objects put back, 1 already there"'
  check "A's bytes are the original's" eval '[ "$(cat "$L/f/aa/$A/o")" = "original A bytes" ] && [ "$(cat "$L/f/aa/$A/t")" = "thumb A bytes" ]'
  check "B is not overwritten" [ "$(cat "$L/f/bb/$B/o")" = "LIVE B bytes" ]
  check "A's new marker is kept" [ -f "$L/g/aa/$A" ]
  check "the old marker, tmp/, h/ and the sentinel are untouched" eval '[ -f "$L/g/cc/$C" ] && [ -f "$L/tmp/$D" ] && [ -f "$L/h/dd/$E/o" ] && [ "$(cat "$L/.commons-files")" = "sentinel-4f2a" ]'
  check "names the dump of the same snapshot" has "$out" "commons-$stamp3.dump"
  check "leaves no staging folder" bash -c '! ls -d "$1"/restore-* 2> /dev/null' _ "$FILES_SRV"
  run "$I/restore-files.sh" --from-restic latest --yes
  check "again: nothing new" has "$out" "0 objects put back, 3 already there"

  echo "== restore-files.sh: a new box"
  mkdir -p "$T/srv2/files"
  FILES_SRV="$T/srv2" BACKUP_DIR="$T/backups2" run "$I/restore-files.sh" --new-box --from-restic latest --dry-run
  check "a dry run counts and changes nothing" eval '[ "$code" = 0 ] && has "$out" "would put back 3 objects and 1 markers" && [ -z "$(ls -A "$T/srv2/files")" ]'
  FILES_SRV="$T/srv2" BACKUP_DIR="$T/backups2" run "$I/restore-files.sh" --new-box --from-restic latest --yes
  N="$T/srv2/files"
  check "f/, g/ and the sentinel come back" eval '[ "$code" = 0 ] && [ "$(cat "$N/f/aa/$A/o")" = "original A bytes" ] && [ -f "$N/g/cc/$C" ] && [ "$(cat "$N/.commons-files")" = "sentinel-4f2a" ]'
  check "B comes back as backed up" [ "$(cat "$N/f/bb/$B/o")" = "original B bytes" ]
  check "no tmp/, no h/" eval '[ ! -e "$N/tmp" ] && [ ! -e "$N/h" ]'
  check "the snapshot's dump lands in BACKUP_DIR, byte for byte" cmp -s "$T/backups2/commons-$stamp3.dump" "$BACKUP_DIR/commons-$stamp3.dump"
  FILES_SRV="$T/srv2" BACKUP_DIR="$T/backups2" run "$I/restore-files.sh" --new-box --from-restic latest --yes
  check "refuses a folder that isn't empty" eval '[ "$code" != 0 ] && has "$out" "not empty"'
  unset RESTIC_REPOSITORY RESTIC_PASSWORD AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY
else
  echo "SKIP  every restic check: no restic on this machine"
fi

echo "== restore-files.sh: same box, from the local snapshot"
rm -rf "$L/f/aa"
run "$I/restore-files.sh" --from-local latest --yes
check "puts A back" eval '[ "$code" = 0 ] && [ "$(cat "$L/f/aa/$A/o")" = "original A bytes" ]'
check "names the dump with the same stamp" has "$out" "commons-$(ls -1 "$FILES_SRV/snapshots" | sort | tail -n 1).dump"
run "$I/restore-files.sh" --from-local "../etc" --yes
check "refuses a snapshot name that isn't a stamp" [ "$code" != 0 ]
run "$I/restore-files.sh" --from-local latest
check "refuses without --dry-run or --yes" [ "$code" != 0 ]

echo "== backup.sh: a box with no files folder"
FILES_SRV="$T/none" run "$I/backup.sh"
check "still backs up the database" eval '[ "$code" = 0 ] && has "$out" "files: none (no $T/none/files on this box)"'

echo "== files-setup.sh"
export FILES_SRV="$T/srv3" SUDO=""
run "$I/files-setup.sh" --check
check "--check on a new box lists what to do and exits 1" eval '[ "$code" = 1 ] && has "$out" "mkdir -p $T/srv3/files"'
run "$I/files-setup.sh" --dry-run
check "--dry-run makes nothing" eval '[ "$code" = 0 ] && has "$out" "would run" && [ ! -e "$T/srv3" ]'
check "and says the filesystems are one" has "$out" "same filesystem (gate step 2): yes"
run "$I/files-setup.sh" --yes
check "--yes makes the folder" eval '[ "$code" = 0 ] && [ -d "$T/srv3/files" ]'
mkdir -p "$T/modeprobe" && chmod 750 "$T/modeprobe"
if [ "$(stat -c %a "$T/modeprobe")" = 750 ]; then
  run "$I/files-setup.sh" --yes
  check "again: nothing to do" has "$out" "nothing to do"
  run "$I/files-setup.sh" --check
  check "--check then exits 0" [ "$code" = 0 ]
else
  echo "SKIP  the second run's 'nothing to do': this filesystem ignores chmod (the mode can't read 750)"
fi
STUB_API_IDS="0 0" run "$I/files-setup.sh" --check
check "refuses an image that still runs as root" eval '[ "$code" != 0 ] && has "$out" "still runs as root"'

echo "== the compose file agrees with the scripts"
compose="$REPO_INFRA/docker-compose.prod.yml"
caddy_block="$(awk '/^  caddy:/{on=1} on&&/^  [a-z]+:$/&&!/^  caddy:/{on=0} on' "$compose")"
check "the api binds /srv/commons/files (files-lib.sh's default) at /data/files" eval 'grep -q "source: /srv/commons/files" "$compose" && grep -q "target: /data/files" "$compose" && grep -q "FILES_DIR: /data/files" "$compose"'
check "files-lib.sh's default root is /srv/commons" grep -q 'FILES_SRV="${FILES_SRV:-/srv/commons}"' "$REPO_INFRA/files-lib.sh"
check "the caddy service mounts nothing of the files" bash -c '! printf "%s" "$1" | grep -qE "srv/commons|/data/files"' _ "$caddy_block"
check "the Caddyfile serves nothing from the files folder" bash -c '! grep -qE "srv/commons|/data/files" "$1"' _ "$REPO_INFRA/Caddyfile.prod"
check "files are off by default" grep -q 'FILES_ENABLED: ${FILES_ENABLED:-0}' "$compose"

if command -v shellcheck > /dev/null 2>&1; then
  echo "== shellcheck"
  run shellcheck -S warning -x -P "$REPO_INFRA" "$REPO_INFRA"/backup.sh "$REPO_INFRA"/restore-files.sh "$REPO_INFRA"/files-restore-check.sh "$REPO_INFRA"/files-setup.sh "$REPO_INFRA"/files-headers-check.sh "$REPO_INFRA"/files-lib.sh "$REPO_INFRA"/test/stub-docker.sh
  check "shellcheck finds nothing" [ "$code" = 0 ]
  [ "$code" = 0 ] || printf '%s\n' "$out"
else
  echo "SKIP  shellcheck: not on PATH"
fi

echo "files backup tests: $passed passed, $failed failed"
[ "$failed" = 0 ]
