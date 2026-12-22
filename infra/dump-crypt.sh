#!/usr/bin/env bash
# shellcheck disable=SC2034 # DC_* results are read by the scripts that source this one
# What: the local dumps' encryption, with `age` (2026-12-22; the owner's design of 2026-12-07, age chosen the same day
# over a home-made openssl format). Sourced by infra/backup.sh (dc_seal) and infra/restore.sh (dc_unlock, dc_verify,
# dc_plain); also a command for a person:
#   infra/dump-crypt.sh seal <dump> <public key file>     writes <dump>.age, reads it back, then removes <dump>
#   infra/dump-crypt.sh check <dump.age> <private key>    every byte decrypted and checked: "ok: ..." or why not
#   infra/dump-crypt.sh decrypt <dump.age> <private key>  the plain dump to stdout (never to a terminal)
#   infra/dump-crypt.sh fingerprint <key>                 the key's public key (age1...), from either half
# Why: a pg_dump holds every message and account, and a dump file is the easiest thing to copy off the box whole (an
# scp or rsync pull, a copy on another computer, a stray backup of the dumps folder). Sealed, such a copy is unreadable
# by itself: the box holds only a PUBLIC key (age1...), which seals a dump but never opens one; the private key, made
# with age-keygen and locked with a passphrase (age -p), lives off the box (docs/DEPLOY.md "Encrypted dumps").
# What it does NOT protect: the live database (pgdata), the pictures and infra/.env (which holds RESTIC_PASSWORD) are
# plain on the same disk, so a stolen disk, a volume snapshot or a broken-into box is read whole, off-box copies
# included. Removing the plain dump deletes the file, not its blocks. Only full-disk or volume encryption covers a stolen
# disk; not done here.
# How: age (age-encryption.org/v1: X25519 recipients, ChaCha20-Poly1305 in 64 KiB chunks, each authenticated, the last
# one marked, so a changed or cut file fails to decrypt) streams both ways in a few MB. Ubuntu 24.04 ships age 1.1.1
# (universe: `sudo apt install age`); infra/test/dump-crypt.test.sh runs against that version.
#   The read-back before the plain dump is removed: each seal is to TWO recipients, the owner's public key and a
#   throwaway key made for that one run (age-keygen into a shell variable). The finished .partial is decrypted with the
#   throwaway key and its SHA-256 compared with the dump's; then the throwaway key is forgotten. It reaches age only
#   through a pipe (`-i -`), never a command line or a file. The second recipient costs one more header line; whoever
#   held the throwaway key could open that one file, and nobody does once the run ends.
#   Opening: the private key is unlocked ONCE per run (age asks its passphrase on the terminal) into a shell variable,
#   and handed to each `age -d` through a pipe: the unlocked key is never written anywhere.
#   What age can't stop: whoever holds the PUBLIC key can make a sealed file of their own (true of any public-key
#   encryption without a signature).
# How to tell it works: infra/test/dump-crypt.test.sh (the real age 1.1.1, every call's arguments logged: the round
# trip, a wrong key, a changed or cut file, age missing or failing, a full disk, a bad read-back, a locked key unlocked
# once, no secret on a command line or on disk; and backup.sh and restore.sh around it with a stub docker).
# What makes it stale: an age whose error words change (wrong key: "no identity matched"); age plugins or SSH keys as
# recipients (only age1... keys are accepted here).

DC_AGE="${AGE_BIN:-age}"
DC_KEYGEN="${AGE_KEYGEN_BIN:-age-keygen}"
DC_MAGIC="age-encryption.org/v1"
dc_err="" # why the last dc_ call failed, in words

dc_sha() { sha256sum | cut -c1-64; }
dc_size() { wc -c < "$1" | tr -d ' '; }
dc_have_age() {
  command -v "$DC_AGE" > /dev/null 2>&1 && command -v "$DC_KEYGEN" > /dev/null 2>&1 \
    || { dc_err="age is not installed (sudo apt install age)"; return 1; }
}

# Is this file a sealed dump? (an age file: its first line is age's own)
dc_is_sealed() { [ "$(head -c "$((${#DC_MAGIC} + 1))" "$1" 2> /dev/null | tr -d '\0')" = "$DC_MAGIC" ]; }

# The public key (age1...) in a recipients file: its first such line. Empty when there is none.
dc_recipient() { grep -m 1 -E '^age1[0-9a-z]{58}$' "$1" 2> /dev/null; }

# `dc_seal <dump> <public key file> <out>`: <out>.partial while it works, read back (see the header), flushed, renamed
# to <out>. 0 when <out> is there and checked; otherwise non-zero, $dc_err says why, and no <out> or <out>.partial is
# left. Never removes <dump> (the caller does, once this returned 0). DC_ID is the owner's public key afterwards.
dc_seal() {
  local plain="$1" pub="$2" out="$3" part="$3.partial" tk tpub plain_sha got err
  dc_err=""; DC_ID=""
  rm -f -- "$part"
  dc_have_age || return 1
  [ -f "$plain" ] || { dc_err="no dump at $plain"; return 1; }
  [ -r "$pub" ] || { dc_err="can't read the public key $pub"; return 1; }
  DC_ID="$(dc_recipient "$pub")"
  [ -n "$DC_ID" ] || { dc_err="$pub is not an age public key (one line, age1..., from age-keygen -y)"; return 1; }
  # The throwaway key: in this shell only. age-keygen prints it with its public key in a comment; -y gives that alone.
  tk="$("$DC_KEYGEN" 2> /dev/null)" && [ -n "$tk" ] || { dc_err="age-keygen failed"; return 1; }
  tpub="$(printf '%s\n' "$tk" | "$DC_KEYGEN" -y 2> /dev/null)" && [[ "$tpub" =~ ^age1[0-9a-z]{58}$ ]] \
    || { dc_err="age-keygen -y failed"; return 1; }
  plain_sha="$(dc_sha < "$plain")" && [ "${#plain_sha}" = 64 ] || { dc_err="can't read $plain"; return 1; }
  if ! err="$("$DC_AGE" -r "$DC_ID" -r "$tpub" -o "$part" -- "$plain" 2>&1)"; then
    rm -f -- "$part"
    case "$err" in
      *"no space"*) dc_err="writing the encrypted copy failed: no space left on the disk ($err)" ;;
      *) dc_err="age failed writing the encrypted copy (${err:-no words from age})" ;;
    esac
    return 1
  fi
  # Read back from the disk, with the throwaway key through a pipe: age checks every chunk, then the hash.
  got="$(set -o pipefail; printf '%s\n' "$tk" | "$DC_AGE" -d -i - -- "$part" 2> /dev/null | dc_sha)"
  tk=""
  [ "$got" = "$plain_sha" ] || { rm -f -- "$part"; dc_err="the encrypted copy doesn't decrypt back to the dump"; return 1; }
  sync -- "$part" 2> /dev/null || sync 2> /dev/null || true
  mv -f -- "$part" "$out" || { rm -f -- "$part"; dc_err="can't rename $part to $out"; return 1; }
  sync -- "$(dirname "$out")" 2> /dev/null || true
}

# `dc_unlock <private key>`: the identity into DC_IDENT (this shell only, never exported or written). A plain identity
# file is read as it is; a passphrase-locked one (an age file, from `age -p`) is opened once by age, which asks the
# passphrase on the terminal. Non-zero with $dc_err otherwise.
dc_unlock() {
  local key="$1"
  DC_IDENT=""
  dc_have_age || return 1
  [ -r "$key" ] || { dc_err="can't read the private key $key"; return 1; }
  if dc_is_sealed "$key" || grep -q "BEGIN AGE ENCRYPTED FILE" "$key" 2> /dev/null; then
    DC_IDENT="$("$DC_AGE" -d -- "$key" | grep -E '^AGE-SECRET-KEY-1')" \
      || { DC_IDENT=""; dc_err="couldn't unlock $key (a wrong passphrase, or no terminal to ask on)"; return 1; }
  else
    DC_IDENT="$(grep -E '^AGE-SECRET-KEY-1' "$key")" || { DC_IDENT=""; dc_err="$key is not an age private key"; return 1; }
  fi
}

# `dc_verify <sealed file>` after dc_unlock: the whole file decrypted and thrown away (nothing written). Non-zero with
# $dc_err: the wrong key, or a file changed or cut since it was sealed.
dc_verify() {
  local err
  dc_is_sealed "$1" || { dc_err="$1 is not a sealed dump (not an age file)"; return 1; }
  err="$( { printf '%s\n' "$DC_IDENT" | "$DC_AGE" -d -i - -- "$1" > /dev/null; } 2>&1)" && return 0
  case "$err" in
    *"no identity matched"*) dc_err="wrong key: $1 was not sealed to this key (or its header was changed)" ;;
    *) dc_err="$1 was changed or cut after it was sealed (age: ${err#age: error: })" ;;
  esac
  return 1
}

# `dc_plain <sealed file>` after dc_unlock: the plain dump to stdout, streamed.
dc_plain() { printf '%s\n' "$DC_IDENT" | "$DC_AGE" -d -i - -- "$1"; }

# ---- The command (only when run, not when sourced) ----
if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  set -uo pipefail
  umask 077
  die() { echo "dump-crypt: $*" >&2; exit 1; }
  cmd="${1:-}"
  case "$cmd" in
    seal)
      [ $# = 3 ] || die "usage: infra/dump-crypt.sh seal <dump> <public key file>"
      dc_is_sealed "$2" && die "$2 is already sealed"
      [ ! -e "$2.age" ] || die "$2.age already exists"
      dc_seal "$2" "$3" "$2.age" || die "$dc_err; $2 is kept as it was"
      rm -f -- "$2" || die "sealed as $2.age, but $2 couldn't be removed"
      echo "sealed: $2.age (read back and checked; key ${DC_ID:0:16}); $2 removed" ;;
    check)
      [ $# = 3 ] || die "usage: infra/dump-crypt.sh check <dump.age> <private key>"
      dc_unlock "$3" || die "$dc_err"
      dc_verify "$2" || die "$dc_err"
      echo "ok: $2 opens with this key and every byte reads back" ;;
    decrypt)
      [ $# = 3 ] || die "usage: infra/dump-crypt.sh decrypt <dump.age> <private key> > <where>"
      [ ! -t 1 ] || die "the plain dump would go to the terminal: pipe it (| pg_restore ...) or redirect it (> file)"
      dc_unlock "$3" || die "$dc_err"
      # Checked whole first, so nothing comes out of a bad file; then decrypted again, out.
      dc_verify "$2" || die "$dc_err; nothing was written"
      dc_plain "$2" || die "decrypting failed part-way: throw the output away" ;;
    fingerprint)
      [ $# = 2 ] || die "usage: infra/dump-crypt.sh fingerprint <public or private key>"
      id="$(dc_recipient "$2")"
      if [ -z "$id" ]; then
        dc_unlock "$2" || die "$dc_err"
        id="$(printf '%s\n' "$DC_IDENT" | "$DC_KEYGEN" -y 2> /dev/null)"
      fi
      [[ "$id" =~ ^age1[0-9a-z]{58}$ ]] || die "$2 is not an age key"
      echo "$id" ;;
    *) die "usage: infra/dump-crypt.sh seal|check|decrypt|fingerprint ... (see the top of this file)" ;;
  esac
fi
