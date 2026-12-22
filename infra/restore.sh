#!/usr/bin/env bash
# What: put a backup made by infra/backup.sh back into the compose stack's database (docs/DEPLOY.md "Restore"):
#   infra/restore.sh /var/backups/commons/commons-20261205-031700.dump --yes
# It checks the file (pg_restore --list), restores it into a NEW, empty database (commons_restore) while the live one and
# the API keep running, and only when that worked stops the API (Caddy stays up and answers 502 meanwhile), swaps the
# two databases by renaming them (commons -> commons_before_restore_<time>, commons_restore -> commons), starts the API
# again and waits for /api/v1/ready. The database as it was is kept under its new name until you drop it.
# Why: a backup nobody can restore is not a backup; this is the one command for the bad day, rollback across a migration
# included. Repair (2026-12-02, review finding): it used to restore with pg_restore --clean into the live database, and
# --clean drops only what the dump holds: when an update since the dump had added tables with foreign keys to dumped
# ones (0007's reports and site_invite_uses point at users), dropping users' key failed ("other objects depend on it"),
# the single transaction rolled back, and DEPLOY.md step 14's rollback could not work. An empty database has nothing in
# the way, and anything the update added simply stays behind in the old copy.
# Outside review 2026-12-02, M21 (2026-12-04):
#   - a dropped SSH session, Ctrl+C or an unexpected error during the swap no longer leaves `commons` refusing
#     connections with the API stopped: INT, TERM, HUP and ERR run reopen(), which undoes the swap as far as it got
#     (the old database renamed back if it was already moved aside), lets connections in and starts the API again;
#   - sessions on commons_restore (a psql left open on it, a half-run's leftovers) are ended before it is dropped or
#     renamed (DROP ... WITH (FORCE); the copy is closed to new connections and its sessions ended before the rename);
#   - backup.sh and restore.sh never run at once: both take one lock file with flock (infra/files-lib.sh take_db_lock);
#   - `commons` must exist before anything is stopped (a half-run that renamed it away is said, not made worse).
# M19 (2026-12-04): `--no-api` as the third argument leaves the API stopped after a good swap (DEPLOY.md step 14's
# rollback across a migration: the old code is built before anything serves the restored database).
# The journal (2026-12-04): a kill no trap sees (kill -9, the OOM killer, a reboot, a lost VM) right after `commons` was
# renamed aside left no `commons`, the API stopped, and a rerun that refused ("rename ... back by hand"); the data was
# safe under the aside name, but nothing put it back. Now every step that changes something is first written to a
# journal file ($JOURNAL: the stage about to run, the aside name, the staged name, the dump, --no-api or not, the times),
# which is removed only when the restore has finished or been undone. The next run, once it holds the lock, reads it
# before anything else (resume_from_journal): a swap that was complete is finished (opened, the API started unless
# either run said --no-api), anything short of that is rolled back (the aside copy renamed back, commons_restore
# dropped, commons opened, the API started) and then the restore asked for runs; databases the journal can't explain
# stop the run with what was found and what to do, and nothing is changed.
# How to tell it works: restore last night's dump onto the box after a test change (DEPLOY.md "Practise a restore"),
# and once with a dump that predates a migration; it prints "restore ok" and the app shows the data as of the dump.
# infra/test/restore.test.sh runs its control flow against a stub `docker` and a stub `flock` (the lock, the trap at
# each stage of the swap, the existence check); infra/test/restore-resume.test.sh kills it with SIGKILL at each stage
# of the swap and runs it again (rolled back or finished, the original data never dropped, the journal gone).
# UNVERIFIED: written on a machine with no Docker or Postgres; only its control flow has been run, against a stub
# `docker` that records the commands (no real pg_restore, no real rename, no real flock, no real reboot: the journal's
# fsync and a real power cut have not been tried).
# What makes it stale: what backup.sh's stale note says; a second database or role the app needs; extensions or
# database-level settings (ALTER DATABASE ... SET) that pg_dump without --create doesn't carry; a migration the dump
# predates when the code is NOT rolled back (restore, then run the migrations again:
# `docker compose run --rm api npm run db:migrate -w apps/api`, DEPLOY.md says when); a new step in the swap without
# its journal line before it, or a new stage resume_from_journal's table doesn't know.
# Sealed dumps (2026-12-22, infra/dump-crypt.sh, age): a commons-<stamp>.dump.age restores the same way with
# `--key <private key>` after --yes:
#   infra/restore.sh /var/backups/commons/commons-20261223-031700.dump.age --yes --key /dev/shm/commons-dump-key.age
# Before the lock and before anything is touched it unlocks the key ONCE (age asks its passphrase on the terminal) into
# memory, and decrypts the whole dump once and throws it away (age checks every chunk). A wrong key, a changed or cut
# file stops it there. The key file is not read again after that, so it says to remove it from the box at once. Every
# read of the dump after that is decrypted on the fly into pg_restore's stdin, the unlocked key through a pipe: neither
# the plain dump nor the unlocked key is ever written anywhere. A plain .dump (from before the key, or a restic copy)
# restores exactly as before, with or without --key.
# --practice (2026-12-22): restore into a throwaway database (commons_practice), print its people, rooms and messages,
# drop it. The live database and the API are never stopped, renamed, closed or written, postgres is not (re)created
# (it must already be running), and no journal is written; with a killed restore's journal there it refuses (a real
# run must finish that first). It takes the lock like a restore. It needs room for a second copy of the database for a
# moment. infra/test/restore.test.sh proves from the stub's log that nothing touches `commons`.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=infra/files-lib.sh
. "$HERE/files-lib.sh" # COMPOSE, BACKUP_DIR, DB_LOCK, take_db_lock (M21)
# shellcheck source=infra/dump-crypt.sh
. "$HERE/dump-crypt.sh" # dc_is_sealed, dc_open, dc_verify, dc_plain
DB=commons
DB_USER=commons
NEW=commons_restore
OLD="commons_before_restore_$(date +%Y%m%d_%H%M%S)"
STARTED="$(date '+%Y-%m-%dT%H:%M:%S%z')"
# Where the journal lives: beside the lock, in the dumps folder (/var/backups/commons on the box). It has to outlive a
# reboot, which rules out /tmp (emptied at boot) and /run (memory); the lock is held by whoever reads or writes it, so
# two runs never touch it at once; the commons user already writes there (backup.sh); and it is the folder a person
# looks in on the bad day. It never leaves the box: backup.sh hands restic only the dump it made.
JOURNAL_DIR="$(dirname "$DB_LOCK")"
JOURNAL="$JOURNAL_DIR/.commons-restore.journal"

# The failure line goes to the stderr the script started with (fd 3): a trap can run inside a redirected call (sql's
# > /dev/null 2>&1) when the signal lands during it, and its words must not vanish with that call's output (M21).
exec 3>&2
fail() { echo "restore FAILED: $*" >&3 2>/dev/null || true; exit 1; }
# psql on the maintenance database "postgres": a database can't be renamed or dropped from a session inside it.
sql() { "${COMPOSE[@]}" exec -T postgres psql -U "$DB_USER" -d postgres -v ON_ERROR_STOP=1 -qAt -c "$1"; }
db_here() { [ "$(sql "SELECT 1 FROM pg_database WHERE datname = '$1'" 2>/dev/null)" = 1 ]; } # M21
# `present <name>` prints 1 or 0; unlike db_here it fails when psql can't answer, so "can't tell" is never read as
# "missing" (the journal's recovery decides from these answers).
present() { local r; r="$(sql "SELECT 1 FROM pg_database WHERE datname = '$1'")" || return 1; if [ "$r" = 1 ]; then echo 1; else echo 0; fi; }

# ---- The journal (see the header) ----
# `journal <stage> <aside name> <dump> <api 1|0> <started>` announces the step about to run. It is written whole to a
# side file, flushed to disk, renamed over the journal (a rename is atomic: a kill mid-write leaves the journal before
# it), and the folder is flushed too, so the line is on disk before the step runs, power cut included. Non-zero when it
# couldn't be written; the step must not run then. (`sync FILE` is coreutils 8.24+; older, the whole-disk sync.)
journal() {
  local tmp="$JOURNAL.tmp"
  {
    echo "# infra/restore.sh's journal: a restore is running, or one was killed part-way. The next infra/restore.sh run"
    echo "# reads it first and finishes or rolls back that restore (docs/DEPLOY.md step 15). Don't edit it."
    printf 'stage=%s\naside=%s\nstaged=%s\ndump=%s\napi=%s\nstarted=%s\n' "$1" "$2" "$NEW" "$3" "$4" "$5"
    printf 'time=%(%Y-%m-%dT%H:%M:%S%z)T\n' -1
  } > "$tmp" 2>/dev/null || return 1
  sync -- "$tmp" 2>/dev/null || sync || return 1
  mv -f -- "$tmp" "$JOURNAL" 2>/dev/null || return 1
  sync -- "$JOURNAL_DIR" 2>/dev/null || sync || return 1
}
# This run's own journal line, before its step: `step <stage>`.
step() { journal "$1" "$OLD" "$file_abs" "$start_api" "$STARTED"; }
# The restore has finished or been undone: nothing is left for a next run to do.
journal_clear() {
  rm -f -- "$JOURNAL" "$JOURNAL.tmp" 2>/dev/null || true
  sync -- "$JOURNAL_DIR" 2>/dev/null || sync 2>/dev/null || true
}
# The stages, in the order a run writes them, in words for the messages.
stage_words() {
  case "$1" in
    staging) echo "restoring the dump into $NEW (the live database untouched)" ;;
    closing) echo "stopping the API and closing $DB to connections" ;;
    aside) echo "renaming $DB aside" ;;
    swap) echo "renaming $NEW to $DB" ;;
    opening) echo "opening the restored $DB to connections" ;;
    starting) echo "starting the API" ;;
    rolling-back) echo "renaming the aside copy back to $DB" ;;
    *) echo "unknown" ;;
  esac
}

# The end of a restore whose swap is complete ($DB is the restored copy and open to connections; $OLD is the database
# as it was): start the API unless --no-api, forget the journal, wait for /api/v1/ready and say what came back. A run
# that was never killed ends here, and so does a rerun that finishes a killed run's swap of the same dump.
report_restored() {
  if [ "$start_api" = 0 ]; then
    journal_clear
    echo "restore ok: $file is in the database; the API is left STOPPED (--no-api): check out and build the code that matches it, then dc up -d"
    echo "the database as it was before is kept as $OLD; once the app looks right, drop it:"
    echo "  docker compose -f docker-compose.prod.yml exec postgres dropdb -U $DB_USER $OLD"
    exit 0
  fi
  # Not fatal when it can't be written: the journal then still says opening (or swap), which a next run finishes the
  # same way.
  step starting || true
  echo "starting the API"
  "${COMPOSE[@]}" up -d api > /dev/null
  journal_clear
  for _ in $(seq 1 30); do
    if "${COMPOSE[@]}" exec -T api node -e "fetch('http://127.0.0.1:3000/api/v1/ready').then((r)=>process.exit(r.ok?0:1),()=>process.exit(1))" > /dev/null 2>&1; then
      # Outside review 2026-12-02, M18: the wait asks /api/v1/ready (the database answers, every migration the code
      # knows is applied, the name gate open), not /health. A dump older than the code's newest migration therefore never
      # turns ready: run db:migrate (DEPLOY.md step 15) or roll the code back first (step 14).
      # Repair (2026-12-02, runbook review): the counts below are still read, so "restore ok" names what came back
      # (the restored commons database answers and holds the tables, counts as of the dump).
      counts="$("${COMPOSE[@]}" exec -T postgres psql -U "$DB_USER" -d "$DB" -v ON_ERROR_STOP=1 -qAt -F ' ' \
        -c "SELECT (SELECT count(*) FROM users), (SELECT count(*) FROM rooms), (SELECT count(*) FROM messages)")" \
        || fail "the API answers but a query on the restored $DB failed: dc exec postgres psql -U $DB_USER $DB (the database as it was is kept as $OLD)"
      read -r n_users n_rooms n_messages <<< "$counts"
      echo "restore ok: $file is in the database ($n_users people, $n_rooms rooms, $n_messages messages) and the API answers"
      echo "the database as it was before is kept as $OLD; once the app looks right, drop it:"
      echo "  docker compose -f docker-compose.prod.yml exec postgres dropdb -U $DB_USER $OLD"
      exit 0
    fi
    sleep 2
  done
  fail "the data is restored but the API didn't answer /api/v1/ready within a minute (a dump older than the code's newest migration needs: docker compose -f docker-compose.prod.yml run --rm api npm run db:migrate -w apps/api); see docker compose -f docker-compose.prod.yml logs api (the database as it was is kept as $OLD)"
}

# ---- A restore that was killed part-way ----
# When the journal is there, an earlier run died where no trap ran. What it left is read from the databases and must
# be a state its last journal line can leave; then that restore is rolled back (the safe default) or, when its swap was
# complete, finished. Anything else stops this run with what was found and what to do, changing nothing, journal kept.
#   journal stage            what is found                    what this run does
#   staging, closing, aside  commons, no aside copy           roll back: drop commons_restore, open commons, start API
#   aside, swap              no commons, the aside copy       roll back: rename the aside copy back to commons, then
#                                                               the same
#   rolling-back             either of those two              the same (a roll back that was itself killed)
#   swap, opening, starting  commons and the aside copy,      finish: commons is the restored copy; open it, start the
#                              no commons_restore               API unless either run said --no-api
# Afterwards a rolled-back run goes on with the restore asked for now. A finished one ends there when it was the same
# dump (as if it had never been killed); with another dump, that restore then runs too.
resume_from_journal() {
  rm -f -- "$JOURNAL.tmp" 2>/dev/null || true # a journal write that never finished: the journal before it stands
  [ -f "$JOURNAL" ] || return 0
  local j_stage="" j_aside="" j_staged="" j_dump="" j_api="" j_started="" j_time="" k v c o n what="" api_now
  while IFS='=' read -r k v; do
    case "$k" in
      stage) j_stage="$v" ;; aside) j_aside="$v" ;; staged) j_staged="$v" ;; dump) j_dump="$v" ;;
      api) j_api="$v" ;; started) j_started="$v" ;; time) j_time="$v" ;;
    esac
  done < "$JOURNAL"
  local by_hand="  1. list the databases: docker compose -f docker-compose.prod.yml exec postgres psql -U $DB_USER -d postgres -l
  2. drop nothing named commons_before_restore_*: the one from that restore holds the data as it was before it
  3. make the right one $DB by hand, open it, start the API:
       docker compose -f docker-compose.prod.yml exec postgres psql -U $DB_USER -d postgres -c 'ALTER DATABASE <name> RENAME TO $DB'
       docker compose -f docker-compose.prod.yml exec postgres psql -U $DB_USER -d postgres -c 'ALTER DATABASE $DB WITH ALLOW_CONNECTIONS true'
       docker compose -f docker-compose.prod.yml up -d api
  4. then remove the journal (rm $JOURNAL); restore.sh runs normally again"
  case "$j_stage" in staging | closing | aside | swap | opening | starting | rolling-back) ;; *) j_stage="" ;; esac
  if [ -z "$j_stage" ] || ! [[ "$j_aside" =~ ^commons_before_restore_[0-9]{8}_[0-9]{6}$ ]] || [ "$j_staged" != "$NEW" ] \
    || { [ "$j_api" != 1 ] && [ "$j_api" != 0 ]; }; then
    fail "an earlier restore was killed part-way, and its journal $JOURNAL can't be read. Nothing was changed. It says:
$(sed 's/^/    /' "$JOURNAL")
What to do:
$by_hand"
  fi
  c="$(present "$DB")" && o="$(present "$j_aside")" && n="$(present "$NEW")" \
    || fail "an earlier restore was killed part-way (journal $JOURNAL), and the list of databases can't be read: nothing was changed. Is postgres up? (docker compose -f docker-compose.prod.yml ps)"
  case "$j_stage:$c$o" in
    staging:10 | closing:10 | aside:10 | rolling-back:10) what=nothing-moved ;;
    aside:01 | swap:01 | rolling-back:01) what=put-back ;;
    swap:11 | opening:11 | starting:11) if [ "$n" = 0 ]; then what=finish; fi ;;
  esac
  if [ -z "$what" ]; then
    local is=(missing there)
    fail "an earlier restore was killed part-way, and the databases are not in a state it can have left. Nothing was changed (no rename, no drop, the API as it is).
  its journal ($JOURNAL): last step $j_stage ($(stage_words "$j_stage")), its aside name $j_aside, the dump $j_dump, started $j_started, last written $j_time
  found: $DB ${is[$c]}; $j_aside ${is[$o]}; $NEW ${is[$n]}
What to do:
$by_hand"
  fi

  echo "an earlier restore was killed part-way (its journal $JOURNAL: the dump $j_dump, started $j_started, last step: $(stage_words "$j_stage"))"
  if [ "$what" = finish ]; then
    # Its swap was complete: commons already holds that dump, the database as it was is kept as $j_aside. Each step here
    # repeats safely, and the journal's stage already says "finish", so no new journal line is needed.
    sql "ALTER DATABASE $DB WITH ALLOW_CONNECTIONS true" > /dev/null \
      || fail "couldn't open $DB (the restored copy) to connections; nothing else was changed and the journal is kept: run this again"
    api_now=0
    if [ "$j_api" = 1 ] && [ "$start_api" = 1 ]; then api_now=1; fi
    [ "$j_api" = 1 ] || echo "that run had --no-api: the API is left stopped (the code that matches that dump may not be built yet)"
    if [ "$j_dump" = "$file_abs" ]; then
      echo "it had already swapped the databases: finishing it ($DB is the restored copy of this same dump; nothing is restored twice)"
      OLD="$j_aside"; STARTED="$j_started"; start_api="$api_now"
      report_restored # exits
    fi
    if [ "$api_now" = 1 ]; then "${COMPOSE[@]}" up -d api > /dev/null || fail "couldn't start the API; the journal is kept: run this again"; fi
    journal_clear
    echo "finished it: $DB is the restored copy of $j_dump, open to connections; the database as it was before that restore is kept as $j_aside (drop it once the app looks right)"
    echo "now the restore asked for this time: $file"
    return 0
  fi

  # Roll back. The journal says rolling-back before the rename, so a kill during it is picked up the same way.
  if [ "$what" = put-back ]; then
    journal rolling-back "$j_aside" "$j_dump" "$j_api" "$j_started" \
      || fail "couldn't write the journal $JOURNAL (disk full?); nothing was changed: $DB is missing and the data as it was is in $j_aside. Make room and run this again, or by hand:
$by_hand"
    # Nothing may be connected to the aside copy while it is renamed (a psql left open on it): closed, sessions ended,
    # the rename retried while an ended session goes.
    sql "ALTER DATABASE $j_aside WITH ALLOW_CONNECTIONS false" > /dev/null || true
    local renamed=0
    for _ in $(seq 1 10); do
      sql "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE datname = '$j_aside' AND pid <> pg_backend_pid()" > /dev/null 2>&1 || true
      if sql "ALTER DATABASE $j_aside RENAME TO $DB" > /dev/null 2>&1; then renamed=1; break; fi
      sleep 1
    done
    [ "$renamed" = 1 ] || fail "couldn't rename $j_aside back to $DB; nothing else was changed and the journal is kept: run this again, or by hand:
$by_hand"
    echo "renamed $j_aside (the database as it was before that restore) back to $DB"
  fi
  sql "DROP DATABASE IF EXISTS $NEW WITH (FORCE)" > /dev/null \
    || echo "couldn't drop $NEW (that restore's copy); this run drops it again before it restores"
  sql "ALTER DATABASE $DB WITH ALLOW_CONNECTIONS true" > /dev/null \
    || fail "couldn't open $DB to connections; the journal is kept: run this again"
  "${COMPOSE[@]}" up -d api > /dev/null || fail "couldn't start the API; the journal is kept: run this again"
  journal_clear
  if [ "$what" = put-back ]; then
    echo "rolled back: $DB holds the data as it was before that restore, open to connections; $NEW dropped; the API started"
  else
    echo "rolled back: $DB had never been moved; $NEW (that restore's copy) dropped, $DB open to connections, the API started"
  fi
  echo "now the restore asked for this time: $file"
}

file="${1:-}"
[ -n "$file" ] || fail "usage: infra/restore.sh <dump file> --yes [--no-api | --practice] [--key <private key>]"
[ -f "$file" ] || fail "no such file: $file"
[ -s "$file" ] || fail "$file is empty"
[ "${2:-}" = "--yes" ] || fail "this replaces everything in the database with $file; run it again with --yes as the second argument"
# Outside review 2026-12-02, M19: a rollback across a migration (DEPLOY.md step 14) restores with --no-api: the API stays
# stopped after the swap, so the old code is checked out and built before anything serves the restored database (the
# new code would boot against an older schema). A failed swap still brings the API back (reopen): nothing changed then.
start_api=1
key=""
practice=0
shift 2
while [ $# -gt 0 ]; do
  case "$1" in
    --no-api) start_api=0; shift ;;
    --practice) practice=1; shift ;;
    --key) [ -n "${2:-}" ] || fail "--key needs the private key's path"; key="$2"; shift 2 ;;
    *) fail "unknown argument: $1 (after --yes only --no-api: leave the API stopped after the swap, for a rollback; --practice: into a throwaway database, the live one untouched; and --key <private key>, for a .dump.age)" ;;
  esac
done
[ "$practice" = 0 ] || [ "$start_api" = 1 ] || fail "--practice never touches the API; --no-api is for a real restore"
# The dump as the journal names it: a rerun of the same restore is told apart from a different one by this path.
file_abs="$(cd "$(dirname "$file")" && pwd -P)/$(basename "$file")"

# A sealed dump: opened and checked whole before anything is touched (see the header). `feed <command...>` gives the
# command the dump's bytes on stdin and returns the command's status: a plain dump by redirection, as always; a sealed
# one decrypted on the fly. The decrypting side's own status and words are not used: pg_restore --list stops reading
# after the table of contents, and the decrypt then ends on a closed pipe (a SIGPIPE, or an "error writing output" on a
# system where age ignores SIGPIPE). Every byte was already checked above, and a stream cut short by a real read
# error makes pg_restore fail on its own ("unexpected end of file").
sealed=0
if dc_is_sealed "$file"; then
  sealed=1
  [ -n "$key" ] || fail "$file is encrypted: give the private key with --key <path> after --yes (docs/DEPLOY.md \"Encrypted dumps\")"
  echo "opening $file with $key and reading it through (nothing is written)"
  dc_unlock "$key" || fail "$dc_err; nothing was changed"
  dc_verify "$file" || fail "$dc_err; nothing was changed"
  echo "checked: it opens with this key and every byte reads back; the key is no longer needed: remove it from this box now (rm -f $key)"
fi
feed() {
  local s
  [ "$sealed" = 1 ] || { "$@" < "$file"; return; }
  dc_plain "$file" 2> /dev/null | "$@"
  s=("${PIPESTATUS[@]}")
  return "${s[1]}"
}

# M21: one at a time with backup.sh (a dump taken while the databases are renamed, or a restore of a half-written dump).
take_db_lock 600 || fail "a backup is running (the lock $DB_LOCK is held); try again when it has finished"

# --practice (see the header): commons_practice only, then dropped. Nothing after this block runs for a practice.
if [ "$practice" = 1 ]; then
  P=commons_practice
  pfail() { sql "DROP DATABASE IF EXISTS $P WITH (FORCE)" > /dev/null 2>&1 || true; fail "practice restore FAILED: $1 (the live database and the API were not touched)"; }
  [ ! -e "$JOURNAL" ] || fail "practice restore FAILED: an earlier restore was killed part-way (its journal $JOURNAL is there); run a real restore.sh first, which finishes or rolls it back. Nothing was changed"
  "${COMPOSE[@]}" exec -T postgres pg_isready -U "$DB_USER" -d postgres > /dev/null 2>&1 \
    || fail "practice restore FAILED: postgres isn't running (start it yourself: a practice never starts or recreates it)"
  feed "${COMPOSE[@]}" exec -T postgres pg_restore --list > /dev/null || fail "practice restore FAILED: pg_restore --list can't read $file"
  trap 'sql "DROP DATABASE IF EXISTS $P WITH (FORCE)" > /dev/null 2>&1 || true' EXIT
  echo "practice: restoring $file into a throwaway database ($P); the live database and the site are not touched"
  sql "DROP DATABASE IF EXISTS $P WITH (FORCE)" > /dev/null || pfail "couldn't drop an old $P"
  sql "CREATE DATABASE $P TEMPLATE template0" > /dev/null || pfail "couldn't create $P"
  feed "${COMPOSE[@]}" exec -T postgres pg_restore -U "$DB_USER" -d "$P" --no-owner --single-transaction --exit-on-error \
    || pfail "pg_restore failed"
  counts="$("${COMPOSE[@]}" exec -T postgres psql -U "$DB_USER" -d "$P" -v ON_ERROR_STOP=1 -qAt -F ' ' \
    -c "SELECT (SELECT count(*) FROM users), (SELECT count(*) FROM rooms), (SELECT count(*) FROM messages)")" \
    || pfail "the counts query on $P failed"
  read -r n_users n_rooms n_messages <<< "$counts"
  sql "DROP DATABASE IF EXISTS $P WITH (FORCE)" > /dev/null \
    || fail "practice restore: it restored, but $P couldn't be dropped: docker compose -f docker-compose.prod.yml exec postgres dropdb -U $DB_USER $P"
  trap - EXIT
  echo "practice restore ok: $file restores ($n_users people, $n_rooms rooms, $n_messages messages); $P dropped again; the live database and the API were never touched"
  exit 0
fi

"${COMPOSE[@]}" up -d postgres > /dev/null
for _ in $(seq 1 30); do
  "${COMPOSE[@]}" exec -T postgres pg_isready -U "$DB_USER" -d "$DB" > /dev/null 2>&1 && break
  sleep 2
done
"${COMPOSE[@]}" exec -T postgres pg_isready -U "$DB_USER" -d "$DB" > /dev/null 2>&1 || fail "postgres isn't ready"
# A run that was killed part-way is finished or rolled back before anything else (the journal, see the header).
resume_from_journal
# M21: the live database must be there to swap. With the journal, only a restore.sh from before it (or a hand) can have
# left it missing.
db_here "$DB" \
  || fail "there is no database named $DB, and no restore journal says why (dc exec postgres psql -U $DB_USER -d postgres -l lists them; rename the newest commons_before_restore_* back to $DB by hand)"
# The aside name must be new: a finished earlier restore can have left one from this same second.
while db_here "$OLD"; do
  sleep 1
  OLD="commons_before_restore_$(date +%Y%m%d_%H%M%S)"
done
feed "${COMPOSE[@]}" exec -T postgres pg_restore --list > /dev/null || fail "pg_restore --list can't read $file"

# 1. Into an empty side database. A commons_restore left by an earlier run that stopped half way is only ever this
# script's own copy: dropped and made again (FORCE ends any session still on it, M21). template0: nothing local from
# template1 in the way of the dump's objects. A failure here never touched the live database, so it forgets the journal.
abandon() { journal_clear; fail "$1"; }
step staging || fail "couldn't write the restore journal $JOURNAL (a full disk? the folder not this user's?): nothing was changed"
echo "restoring into a new database ($NEW); the site stays up meanwhile"
sql "DROP DATABASE IF EXISTS $NEW WITH (FORCE)" > /dev/null || abandon "couldn't drop an old $NEW"
sql "CREATE DATABASE $NEW TEMPLATE template0" > /dev/null || abandon "couldn't create $NEW"
if ! feed "${COMPOSE[@]}" exec -T postgres pg_restore -U "$DB_USER" -d "$NEW" --no-owner --single-transaction --exit-on-error; then
  sql "DROP DATABASE IF EXISTS $NEW WITH (FORCE)" > /dev/null || true
  abandon "pg_restore failed; the live database was never touched and the site is still up"
fi

# 2. Swap, with the API stopped. Nothing may be connected to commons while it is renamed (a psql prompt, a backup):
# refuse new connections, end the open ones, then rename (retried: an ended session takes a moment to go).
# M21: from here to the end of the swap, any way out (a signal, an unexpected error) goes through reopen(), which puts
# the old database back under its name if it was moved aside and nothing took its place, opens commons to connections
# and starts the API. $stage only names the step for the message: closed (commons refuses connections), aside (commons
# is $OLD, nothing is commons yet), swapped (the restored copy is commons). Each step that changes something has its
# journal line first (`step ...`), for the kills no trap sees.
stage=none
reopen() { # undo step 2 as far as it got and bring the API back, then fail with $1
  # The database and the API first, the words last, every output to /dev/null: after a dropped SSH session (HUP) the
  # terminal is gone and a write to it may fail, which must not stop the undo half way.
  # What is undone is read from the databases, not from $stage alone: a signal lands after a statement finishes, so the
  # rename to $OLD can have happened while $stage still says closed. No $DB but an $OLD: put $OLD back first (its
  # journal line first, so a kill during the undo is picked up by the next run; not fatal: the undo matters more).
  # $DB and $OLD both there: the swap was complete and the restore stands; the API then starts only without --no-api
  # (M19: the code that matches the restored copy may not be built yet).
  trap - INT TERM HUP ERR
  local undone=1 swapped=0
  if ! db_here "$DB" && db_here "$OLD"; then
    step rolling-back > /dev/null 2>&1 || true
    sql "ALTER DATABASE $OLD RENAME TO $DB" > /dev/null 2>&1 || undone=0
  elif db_here "$OLD"; then
    swapped=1
  fi
  sql "ALTER DATABASE $DB WITH ALLOW_CONNECTIONS true" > /dev/null 2>&1 || true
  if [ "$swapped" = 0 ] || [ "$start_api" = 1 ]; then "${COMPOSE[@]}" up -d api > /dev/null 2>&1 || true; fi
  # The journal goes once $DB is there again (undone, or the restore standing); otherwise the next run needs it.
  if [ "$undone" = 1 ] && db_here "$DB"; then journal_clear > /dev/null 2>&1; fi
  [ "$undone" = 1 ] || fail "$1; and $OLD couldn't be renamed back to $DB: do it by hand (psql -d postgres), then: docker compose -f docker-compose.prod.yml up -d api"
  [ "$swapped" = 0 ] || fail "$1; the swap itself was complete: $DB is the restored copy, the database as it was is kept as $OLD"
  fail "$1"
}
trap 'reopen "interrupted during the swap (stage: $stage); undone as far as it got"' INT TERM HUP
trap 'reopen "a command failed at line $LINENO during the swap (stage: $stage); undone as far as it got"' ERR

step closing || reopen "couldn't write the restore journal $JOURNAL; nothing changed"
echo "stopping the API (Caddy answers 502 until it is back)"
"${COMPOSE[@]}" stop api > /dev/null
stage=closed
sql "ALTER DATABASE $DB WITH ALLOW_CONNECTIONS false" > /dev/null || reopen "couldn't close $DB to new connections; nothing changed"
sql "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE datname = '$DB' AND pid <> pg_backend_pid()" > /dev/null || true
step aside || reopen "couldn't write the restore journal $JOURNAL; nothing changed (the restored copy is in $NEW)"
renamed=0
for _ in $(seq 1 10); do
  if sql "ALTER DATABASE $DB RENAME TO $OLD" > /dev/null 2>&1; then renamed=1; break; fi
  sleep 1
done
[ "$renamed" = 1 ] || reopen "something stayed connected to $DB, so it couldn't be renamed; nothing changed (the restored copy is in $NEW)"
stage=aside
sql "ALTER DATABASE $OLD WITH ALLOW_CONNECTIONS true" > /dev/null || true
step swap || reopen "couldn't write the restore journal $JOURNAL; the old database is put back"
# M21: nothing may be connected to the restored copy either while it is renamed.
sql "ALTER DATABASE $NEW WITH ALLOW_CONNECTIONS false" > /dev/null || reopen "couldn't close $NEW to new connections; the old database is put back"
sql "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE datname = '$NEW' AND pid <> pg_backend_pid()" > /dev/null || true
if ! sql "ALTER DATABASE $NEW RENAME TO $DB" > /dev/null; then
  reopen "couldn't rename $NEW to $DB; the old database is put back"
fi
stage=swapped
# Not fatal when it can't be written: the journal then still says swap, which a next run finishes the same way.
step opening || true
sql "ALTER DATABASE $DB WITH ALLOW_CONNECTIONS true" > /dev/null || reopen "couldn't open the restored $DB to connections"
trap - INT TERM HUP ERR

report_restored
