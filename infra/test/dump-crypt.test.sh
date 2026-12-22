#!/usr/bin/env bash
# shellcheck disable=SC2016 # single-quoted conditions are expanded later (eval, bash -c) on purpose
# What: the encrypted local dumps (infra/dump-crypt.sh on `age`, and backup.sh and restore.sh around it) with the real
# age and age-keygen (version 1.1.1, the one Ubuntu 24.04 ships; found on PATH, or AGE_REAL/AGE_KEYGEN_REAL), real keys
# made here, a stub `docker` (pg_dump gives a fixed file, pg_restore keeps what it was fed), a stub `flock`, a `sync`
# that does nothing, and restic when there is one (its part is skipped, and said so, when there isn't).
# Every age call goes through a wrapper (AGE_BIN) that logs its arguments; it can also make age fail on demand, and it
# stands in for a person typing a key's passphrase (age reads that only from a terminal).
#   bash infra/test/dump-crypt.test.sh     prints "ok"/"FAIL" per check, then "dump crypt tests: N passed, M failed"
# Checks: the round trip byte for byte (binary, NULs included); a wrong key, a changed body, a changed header and a cut
# file refused with nothing decrypted; not a key refused; age missing, age failing, a full disk and a read-back that
# doesn't match each leave the plain dump, no .age and no .partial; the run's throwaway key never on a command line or
# on disk. backup.sh: no key (plain, "NOT encrypted", exit 0); a key (sealed, the plain one gone, the sealed one opens
# with the owner's key to exactly what pg_dump gave); restic still takes the PLAIN dump; a broken key, age missing or
# failing, too little room: plain kept, BACKUP-FAILED says NOT encrypted; a restic failure still seals; retention keeps
# 14 nights of plain and sealed dumps together. restore.sh: a plain dump and a sealed one each reach pg_restore byte for
# byte; a passphrase-locked key unlocked ONCE per run and never written to disk; no plain copy of the dump left; no key,
# a wrong key or a changed file refused before the lock or any docker call; --practice with a sealed dump.
# Why: these scripts run at 03:17 with nobody watching, and the bad day's restore must work the first time.
# How to tell it works: the last line says 0 failed. Written before the age version of the scripts (2026-12-22): run
# against the home-made format it fails (no .dump.age, no age calls).
# What makes it stale: the scripts' output lines (the checks read them); a new age with other error words.
# Not proof of the box: Git Bash on Windows with age's Windows build; the box runs Ubuntu's age 1.1.1 package.
set -uo pipefail

REPO_INFRA="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
AGE_REAL="${AGE_REAL:-$(command -v age || true)}"
AGE_KEYGEN_REAL="${AGE_KEYGEN_REAL:-$(command -v age-keygen || true)}"
if [ -z "$AGE_REAL" ] || [ -z "$AGE_KEYGEN_REAL" ]; then echo "dump crypt tests: skipped (no age and age-keygen on PATH)"; exit 0; fi
"$AGE_REAL" --version | grep -q '^v1\.1\.1$' || echo "NOTE  age is $("$AGE_REAL" --version), not 1.1.1 (Ubuntu 24.04's)"

T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/infra" "$T/home" "$T/keys" "$T/work"
cp "$REPO_INFRA/test/stub-docker.sh" "$T/bin/docker"
cp "$REPO_INFRA/test/stub-flock.sh" "$T/bin/flock"
printf '#!/bin/sh\nexit 0\n' > "$T/bin/sync" # restore.test.sh's reason: `sync FILE` is refused under Git Bash
for f in backup.sh restore.sh files-lib.sh dump-crypt.sh docker-compose.prod.yml; do cp "$REPO_INFRA/$f" "$T/infra/"; done
REAL_OPENSSL="$(command -v openssl)"
K="$T/keys"
W="$T/work"

# The wrapper. AGEW_MODE: fail-encrypt (writes a little to -o, then fails), full-disk (the same, as ENOSPC words),
# bad-readback (a decrypt with -i - gives one byte more than the truth). `age -d <AGEW_LOCKED>` alone is the passphrase
# unlock a person would do at the terminal: it prints AGEW_LOCKED_IDENT and logs UNLOCK.
cat > "$T/bin/agew" <<EOF
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "$T/age.calls"
if [ -n "\${AGEW_LOCKED:-}" ] && { [ "\$*" = "-d \$AGEW_LOCKED" ] || [ "\$*" = "-d -- \$AGEW_LOCKED" ]; }; then
  echo UNLOCK >> "$T/age.calls"; cat "\$AGEW_LOCKED_IDENT"; exit 0
fi
dec=0; out=""; prev=""
for a in "\$@"; do [ "\$a" = -d ] && dec=1; [ "\$prev" = -o ] && out="\$a"; prev="\$a"; done
case "\${AGEW_MODE:-}:\$dec" in
  fail-encrypt:0) [ -z "\$out" ] || printf 'age-encryption.org/v1\npartial' > "\$out"; echo "age: error: failed to write" >&2; exit 1 ;;
  full-disk:0) [ -z "\$out" ] || printf 'age-encryption.org/v1\npartial' > "\$out"; echo "age: error: write \$out: no space left on device" >&2; exit 1 ;;
  bad-readback:1) "$AGE_REAL" "\$@" && printf X; exit ;;
esac
exec "$AGE_REAL" "\$@"
EOF
chmod +x "$T/bin/"* "$T/infra/"*.sh
export PATH="$T/bin:$PATH" HOME="$T/home" STUB_LOG="$T/docker.log" FILES_SRV="$T/srv"
export AGE_BIN="$T/bin/agew" AGE_KEYGEN_BIN="$AGE_KEYGEN_REAL"
unset RESTIC_REPOSITORY RESTIC_PASSWORD AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY DUMP_PUBLIC_KEY AGEW_MODE AGEW_LOCKED
unset STUB_FLOCK_EXIT STUB_PSQL_FAIL STUB_PSQL_SIGNAL STUB_DB_EXISTS STUB_API_READY STUB_STOP_FAIL STUB_LIST_HEAD
I="$T/infra"
DC="$I/dump-crypt.sh"

passed=0 failed=0
ok() { echo "ok    $1"; passed=$((passed + 1)); }
bad() { echo "FAIL  $1"; failed=$((failed + 1)); }
skip() { echo "SKIP  $1"; }
check() { local what="$1"; shift; if "$@"; then ok "$what"; else bad "$what"; fi; }
has() { printf '%s' "$1" | grep -qF -- "$2"; }
sha() { "$REAL_OPENSSL" dgst -sha256 -r < "$1" | cut -c1-64; }
same() { cmp -s "$1" "$2"; }
none() { ! ls "$@" > /dev/null 2>&1; } # none of these paths exist (globs allowed)
# No secret key on any age command line, and none on disk outside the test's own key files.
# A whole key (AGE-SECRET-KEY-1 and its 58 characters), not the scripts' own mention of the prefix.
SECRET_RE='AGE-SECRET-KEY-1[0-9A-Z]{58}'
no_secret_args() { ! grep -Eq "$SECRET_RE" "$T/age.calls" 2> /dev/null; }
no_secret_files() { ! grep -rElq --exclude-dir=keys "$SECRET_RE" "$T" 2> /dev/null; }

# Keys: the owner's (an identity file and its recipients file, as DEPLOY.md makes them), another one, junk, and a
# passphrase-locked one (a stand-in file the wrapper "unlocks": age takes a passphrase only from a terminal).
"$AGE_KEYGEN_REAL" -o "$K/owner.key" 2> /dev/null
"$AGE_KEYGEN_REAL" -y "$K/owner.key" > "$K/owner.pub"
"$AGE_KEYGEN_REAL" -o "$K/other.key" 2> /dev/null
printf 'not a key\n' > "$K/junk.pub"
printf 'age-encryption.org/v1\n-> scrypt stand-in for a passphrase-locked identity\n' > "$K/locked.key.age"

# A "dump": 1.2 MB of binary, NULs and newlines included, with a PGDMP start like the real thing.
DUMP_BYTES="$T/dump.bytes"
{ printf 'PGDMP'; head -c 1200000 /dev/urandom; printf '\0\0\n\0end'; } > "$DUMP_BYTES"
fresh() { rm -rf "$W"; mkdir -p "$W"; cp "$DUMP_BYTES" "$W/commons-20261222-031700.dump"; P="$W/commons-20261222-031700.dump"; E="$P.age"; : > "$T/age.calls"; }
run() { out="$("$@" 2>&1)"; code=$?; }
# A byte of a file changed in place, at offset $2 (from the start; negative: from the end).
flip() {
  local f="$1" at="$2" size b
  size="$(wc -c < "$f" | tr -d ' ')"
  [ "$at" -ge 0 ] || at=$((size + at))
  b="$(dd if="$f" bs=1 skip="$at" count=1 2> /dev/null | od -An -tu1 | tr -d ' ')"
  printf "$(printf '\\%03o' $(((b + 1) % 256)))" | dd of="$f" bs=1 seek="$at" count=1 conv=notrunc 2> /dev/null
}

echo "== dump-crypt.sh: the round trip"
fresh
run "$DC" seal "$P" "$K/owner.pub"
check "seal exits 0 and says sealed" eval '[ "$code" = 0 ] && has "$out" "sealed: $E"'
check "the plain dump is gone, no .partial left" eval '[ ! -e "$P" ] && none "$E.partial"'
check "it is an age file" eval '[ "$(head -n 1 "$E")" = "age-encryption.org/v1" ]'
check "the owner's key opens it with the plain age command, byte for byte" eval '"$AGE_REAL" -d -i "$K/owner.key" "$E" | cmp -s - "$DUMP_BYTES"'
check "the run's throwaway key was on no command line" no_secret_args
check "  and is in no file" no_secret_files
check "the read-back decrypted the finished file (an age -d -i - call)" grep -q -- "-d -i - .*\.age\.partial" "$T/age.calls"
run "$DC" check "$E" "$K/owner.key"
check "check says ok" eval '[ "$code" = 0 ] && has "$out" "ok: "'
"$DC" decrypt "$E" "$K/owner.key" > "$W/back" 2> /dev/null; code=$?
check "decrypt gives back the dump byte for byte" eval '[ "$code" = 0 ] && same "$W/back" "$DUMP_BYTES"'
check "the fingerprint of the key is its public key, the same from either half" eval '[ "$("$DC" fingerprint "$K/owner.key")" = "$(cat "$K/owner.pub")" ] && [ "$("$DC" fingerprint "$K/owner.pub")" = "$(cat "$K/owner.pub")" ]'
run "$DC" seal "$E" "$K/owner.pub"
check "sealing a sealed file is refused" eval '[ "$code" != 0 ] && has "$out" "already sealed"'

echo "== dump-crypt.sh: refused"
cp "$E" "$W/good.age"
run "$DC" check "$E" "$K/other.key"
check "a wrong key: refused, says so" eval '[ "$code" != 0 ] && has "$out" "wrong key"'
"$DC" decrypt "$E" "$K/other.key" > "$W/back" 2> /dev/null; code=$?
check "  and decrypt writes nothing" eval '[ "$code" != 0 ] && [ ! -s "$W/back" ]'
cp "$W/good.age" "$E"; flip "$E" 300000
run "$DC" check "$E" "$K/owner.key"
check "a changed byte in the body: refused" eval '[ "$code" != 0 ] && has "$out" "changed or cut"'
"$DC" decrypt "$E" "$K/owner.key" > "$W/back" 2> /dev/null; code=$?
check "  and decrypt writes nothing" eval '[ "$code" != 0 ] && [ ! -s "$W/back" ]'
cp "$W/good.age" "$E"; flip "$E" 60
run "$DC" check "$E" "$K/owner.key"
check "a changed byte in the header: refused" eval '[ "$code" != 0 ]'
head -c "$(($(wc -c < "$W/good.age") - 100))" "$W/good.age" > "$E"
run "$DC" check "$E" "$K/owner.key"
check "a file cut short: refused" eval '[ "$code" != 0 ] && has "$out" "changed or cut"'
fresh
run "$DC" seal "$P" "$K/junk.pub"
check "not a public key: refused; the dump kept, nothing left" eval '[ "$code" != 0 ] && has "$out" "not an age public key" && same "$P" "$DUMP_BYTES" && none "$E" "$E.partial"'

echo "== dump-crypt.sh: age missing, failing, a full disk, a bad read-back"
for mode in missing fail-encrypt full-disk bad-readback; do
  fresh
  if [ "$mode" = missing ]; then run env AGE_BIN="$T/no-such/age" "$DC" seal "$P" "$K/owner.pub"
  else run env AGEW_MODE="$mode" "$DC" seal "$P" "$K/owner.pub"; fi
  check "$mode: refused; the dump kept whole, no .age, no .partial" eval '[ "$code" != 0 ] && same "$P" "$DUMP_BYTES" && none "$E" "$E.partial"'
  case "$mode" in
    missing) check "  says age is not installed" has "$out" "age is not installed" ;;
    full-disk) check "  says so (no space)" has "$out" "no space left" ;;
    bad-readback) check "  says the sealed copy doesn't read back" has "$out" "doesn't decrypt back" ;;
  esac
done

# ---- backup.sh ----
B="$T/backups"
export BACKUP_DIR="$B" STUB_DUMP_FILE="$DUMP_BYTES"
newb() { rm -rf "$B"; mkdir -p "$B"; : > "$STUB_LOG"; : > "$T/age.calls"; }
night() { ls -1 "$B" | grep -E '^commons-[0-9]{8}-[0-9]{6}\.dump(\.age)?$' | sort | tail -n 1; }

echo "== backup.sh: no key"
newb
run "$I/backup.sh"
check "exits 0" [ "$code" = 0 ]
check "the line says the local dump is NOT encrypted, and a WARNING says it louder" eval 'has "$out" "local: NOT encrypted" && has "$out" "WARNING: the local dumps are NOT encrypted"'
check "the plain dump is there, no .age; no age call at all" eval '[ "$(ls "$B"/commons-*.dump | wc -l)" = 1 ] && none "$B"/*.age && [ ! -s "$T/age.calls" ]'

echo "== backup.sh: a key"
newb
run env DUMP_PUBLIC_KEY="$K/owner.pub" "$I/backup.sh"
n="$(night)"
check "exits 0 with backup ok" eval '[ "$code" = 0 ] && has "$out" "backup ok: $B/$n"'
check "the night is a .dump.age; no plain dump, no .partial" eval '[ "${n%.age}" != "$n" ] && none "$B"/commons-*.dump "$B"/*.partial'
check "the line says encrypted, naming the key" eval 'has "$out" "local: encrypted (key $(cut -c1-16 "$K/owner.pub"))"'
check "the owner's key opens it to exactly what pg_dump gave" eval '"$AGE_REAL" -d -i "$K/owner.key" "$B/$n" | cmp -s - "$DUMP_BYTES"'
check "no secret key on a command line or on disk" eval 'no_secret_args && no_secret_files'

echo "== backup.sh: restic takes the plain dump"
if command -v restic > /dev/null 2>&1; then
  newb
  RREPO="$T/repo"; rm -rf "$RREPO"
  run env DUMP_PUBLIC_KEY="$K/owner.pub" RESTIC_REPOSITORY="$RREPO" RESTIC_PASSWORD=test-only AWS_ACCESS_KEY_ID=x AWS_SECRET_ACCESS_KEY=x "$I/backup.sh"
  n="$(night)"
  check "exits 0, off-box snapshot made, local sealed" eval '[ "$code" = 0 ] && has "$out" "off-box: snapshot" && has "$out" "local: encrypted" && [ "${n%.age}" != "$n" ]'
  RR="$(cygpath -w "$RREPO" 2> /dev/null || echo "$RREPO")"
  listing="$(RESTIC_PASSWORD=test-only restic --no-cache -r "$RR" ls latest 2> /dev/null)"
  plain_name="${n%.age}"
  inrepo="$(printf '%s\n' "$listing" | grep -E "^/.*/${plain_name//./\\.}\$" | head -n 1)" # a path, not the header line
  check "the restic snapshot holds the PLAIN dump, not the .age" eval '[ -n "$inrepo" ] && ! has "$listing" "$n"'
  # MSYS_NO_PATHCONV: Git Bash would turn the snapshot's path (/C/Users/...) into a Windows one; harmless elsewhere.
  RESTIC_PASSWORD=test-only MSYS_NO_PATHCONV=1 restic --no-cache -r "$RR" dump latest "$inrepo" > "$W/fromrestic" 2> /dev/null
  check "  byte for byte what pg_dump gave" same "$W/fromrestic" "$DUMP_BYTES"
else
  skip "restic is not on this machine: the order (restic takes the plain dump) is not run here"
fi

echo "== backup.sh: a broken key, age missing or failing, too little room"
newb
run env DUMP_PUBLIC_KEY="$K/missing.pub" "$I/backup.sh"
check "a key that isn't there: fails, plain kept whole, no .age, BACKUP-FAILED says NOT encrypted, no LAST-OK" eval \
  '[ "$code" != 0 ] && same "$B/$(night)" "$DUMP_BYTES" && none "$B"/*.age "$B"/*.partial && grep -q "NOT encrypted" "$B/BACKUP-FAILED" && grep -q "can'"'"'t read the public key" "$B/BACKUP-FAILED" && [ ! -e "$B/LAST-OK" ]'
newb
run env DUMP_PUBLIC_KEY="$K/owner.pub" AGE_BIN="$T/no-such/age" "$I/backup.sh"
check "age not installed: the same, and it says to install age" eval '[ "$code" != 0 ] && same "$B/$(night)" "$DUMP_BYTES" && none "$B"/*.age "$B"/*.partial && grep -q "NOT encrypted" "$B/BACKUP-FAILED" && grep -q "age is not installed" "$B/BACKUP-FAILED"'
for mode in fail-encrypt full-disk bad-readback; do
  newb
  run env DUMP_PUBLIC_KEY="$K/owner.pub" AGEW_MODE="$mode" "$I/backup.sh"
  check "$mode while sealing: the same" eval '[ "$code" != 0 ] && same "$B/$(night)" "$DUMP_BYTES" && none "$B"/*.age "$B"/*.partial && grep -q "NOT encrypted" "$B/BACKUP-FAILED"'
done
# df that says plenty the first time (before pg_dump) and 3 GB after (before sealing: the room check wants the dump's
# size plus MIN_FREE_KB, here 4 GB).
cat > "$T/bin/df" <<EOF
#!/usr/bin/env bash
n=\$(cat "$T/df.count" 2> /dev/null || echo 0); echo \$((n + 1)) > "$T/df.count"
kb=99999999; [ "\$n" -ge 1 ] && kb=3000000
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\nstub 99999999 0 %s 1%% /\n' "\$kb"
EOF
chmod +x "$T/bin/df"
newb; rm -f "$T/df.count"
run env DUMP_PUBLIC_KEY="$K/owner.pub" MIN_FREE_KB=4000000 "$I/backup.sh"
rm -f "$T/bin/df"
check "too little room to seal: fails before writing, plain kept, says so" eval '[ "$code" != 0 ] && same "$B/$(night)" "$DUMP_BYTES" && none "$B"/*.age "$B"/*.partial && grep -q "not enough room" "$B/BACKUP-FAILED"'

echo "== backup.sh: an off-box failure still seals the local dump"
newb
run env DUMP_PUBLIC_KEY="$K/owner.pub" RESTIC_REPOSITORY="$T/repo-x" "$I/backup.sh"
n="$(night)"
check "fails on the missing restic setting, and says the local dump was encrypted" eval '[ "$code" != 0 ] && grep -q "RESTIC_PASSWORD is missing" "$B/BACKUP-FAILED" && grep -q "the local dump was encrypted" "$B/BACKUP-FAILED"'
check "  the night is sealed, no plain dump left" eval '[ "${n%.age}" != "$n" ] && none "$B"/commons-*.dump "$B"/*.partial'

echo "== backup.sh: retention counts plain and sealed nights together"
newb
for d in 01 02 03 04 05 06 07 08 09 10; do printf 'old plain' > "$B/commons-202612${d}-031700.dump"; done
for d in 11 12 13 14 15 16 17 18 19; do printf 'old sealed' > "$B/commons-202612${d}-031700.dump.age"; done
printf 'both' > "$B/commons-20261220-031700.dump"; printf 'both' > "$B/commons-20261220-031700.dump.age"
printf 'killed' > "$B/commons-20261221-031700.dump.age.partial"
run env DUMP_PUBLIC_KEY="$K/owner.pub" "$I/backup.sh"
stamps="$(ls -1 "$B" | sed -nE 's/^commons-([0-9]{8}-[0-9]{6})\.dump(\.age)?$/\1/p' | sort -u)"
check "exits 0, says 14 kept, 14 nights left" eval '[ "$code" = 0 ] && has "$out" "; 14 kept;" && [ "$(printf "%s\n" "$stamps" | wc -l)" = 14 ]'
check "the oldest seven plain ones went (12-01 to 12-07); 12-08 plain and 12-19 sealed stay" eval 'none "$B"/commons-2026120[1-7]-031700.dump && [ -e "$B/commons-20261208-031700.dump" ] && [ -e "$B/commons-20261219-031700.dump.age" ]'
check "a night with both files counts once and keeps both; a killed run's .partial is gone" eval '[ -e "$B/commons-20261220-031700.dump" ] && [ -e "$B/commons-20261220-031700.dump.age" ] && none "$B"/*.partial'

# ---- restore.sh ----
echo "== restore.sh: a plain dump and a sealed one"
export STUB_RESTORE_COPY="$T/fed"
rrun() { : > "$STUB_LOG"; : > "$T/age.calls"; rm -f "$STUB_LOG.dbs" "$STUB_RESTORE_COPY"; out="$("$@" 2>&1)"; code=$?; }
newb
cp "$DUMP_BYTES" "$B/commons-20261222-031700.dump"
rrun "$I/restore.sh" "$B/commons-20261222-031700.dump" --yes
check "a plain dump: restore ok, pg_restore got it byte for byte" eval '[ "$code" = 0 ] && has "$out" "restore ok" && same "$STUB_RESTORE_COPY" "$DUMP_BYTES"'
"$DC" seal "$B/commons-20261222-031700.dump" "$K/owner.pub" > /dev/null
SE="$B/commons-20261222-031700.dump.age"
rrun "$I/restore.sh" "$SE" --yes --key "$K/owner.key"
check "a sealed dump with its key: restore ok, pg_restore got the plain dump byte for byte" eval '[ "$code" = 0 ] && has "$out" "restore ok" && same "$STUB_RESTORE_COPY" "$DUMP_BYTES"'
check "  it says to remove the key from the box" has "$out" "remove it from this box now"
check "  no secret key on an age command line" no_secret_args
want="$(sha "$DUMP_BYTES")"
leaks="$(find "$T" -type f ! -path "$STUB_RESTORE_COPY" ! -path "$DUMP_BYTES" ! -path "$W/*" -size +1000k -print0 | xargs -0 -r -n 1 "$REAL_OPENSSL" dgst -sha256 -r | grep -c "^$want" || true)"
check "  no plain copy of the dump was written anywhere" [ "$leaks" = 0 ]
rrun env STUB_LIST_HEAD=100 "$I/restore.sh" "$SE" --yes --key "$K/owner.key"
check "pg_restore --list reading only the start is fine" eval '[ "$code" = 0 ] && has "$out" "restore ok"'

echo "== restore.sh: a passphrase-locked key"
rrun env AGEW_LOCKED="$K/locked.key.age" AGEW_LOCKED_IDENT="$K/owner.key" "$I/restore.sh" "$SE" --yes --key "$K/locked.key.age"
check "restore ok with the locked key" eval '[ "$code" = 0 ] && has "$out" "restore ok" && same "$STUB_RESTORE_COPY" "$DUMP_BYTES"'
check "  the passphrase was asked for once in the whole run" [ "$(grep -c '^UNLOCK$' "$T/age.calls")" = 1 ]
check "  the unlocked key was on no command line" no_secret_args
check "  and was never written to disk (only the test's own key files hold one)" no_secret_files

echo "== restore.sh: --practice with a sealed dump"
rrun "$I/restore.sh" "$SE" --yes --practice --key "$K/owner.key"
check "practice restore ok; pg_restore fed into commons_practice; commons untouched" eval '[ "$code" = 0 ] && has "$out" "practice restore ok" && same "$STUB_RESTORE_COPY" "$DUMP_BYTES" && [ "$(cat "$STUB_LOG.dbs")" = "commons original yes" ] && ! grep -qE "RENAME|stop api" "$STUB_LOG"'

echo "== restore.sh: refused before anything is touched"
rrun "$I/restore.sh" "$SE" --yes
check "no --key: refused, says so; no lock, no docker call" eval '[ "$code" != 0 ] && has "$out" "encrypted: give the private key with --key" && ! grep -q "^docker \|^flock " "$STUB_LOG"'
rrun "$I/restore.sh" "$SE" --yes --key "$K/other.key"
check "a wrong key: refused, says wrong key; no lock, no docker call" eval '[ "$code" != 0 ] && has "$out" "wrong key" && has "$out" "nothing was changed" && ! grep -q "^docker \|^flock " "$STUB_LOG"'
cp "$SE" "$W/se.bak"; flip "$SE" 400000
rrun "$I/restore.sh" "$SE" --yes --key "$K/owner.key"
check "a changed file: refused; no lock, no docker call, pg_restore fed nothing" eval '[ "$code" != 0 ] && has "$out" "changed or cut" && ! grep -q "^docker \|^flock " "$STUB_LOG" && [ ! -e "$STUB_RESTORE_COPY" ]'
cp "$W/se.bak" "$SE"
rrun "$I/restore.sh" "$SE" --yes --key
check "--key with no path: refused" eval '[ "$code" != 0 ] && has "$out" "--key needs"'

echo "dump crypt tests: $passed passed, $failed failed"
[ "$failed" = 0 ]
