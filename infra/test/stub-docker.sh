#!/usr/bin/env bash
# What: a stand-in for `docker`, for infra/test/*.test.sh only (copied into a temp bin folder as `docker`).
# It records every call in $STUB_LOG and answers the calls the box scripts make:
#   docker compose ... ps --status running --services   -> $STUB_SERVICES (default "postgres api")
#   docker compose ... exec -T postgres pg_dump ...      -> a few fake dump bytes, or $STUB_DUMP_FILE's
#   docker compose ... exec -T postgres pg_restore ...   -> reads stdin (into $STUB_RESTORE_COPY for a restore, when set;
#                                                           --list stops after $STUB_LIST_HEAD bytes, when set); --list
#                                                           prints one TABLE DATA line
#   docker compose ... exec -T postgres psql ... audit_seals -> $STUB_AUDIT_SEAL (the newest seal, "<n>:<hex>")
#   docker compose ... exec -T api sh -c ...              -> $STUB_FILES_ENABLED (the running API's FILES_ENABLED)
#   docker info -f '{{.DockerRootDir}}'                   -> $STUB_DOCKER_ROOT
#   docker run ... commons-prod-api ...                   -> $STUB_API_IDS (default "<my uid> <my gid>")
#   docker run ... --entrypoint /bin/sh -v h:c ... -c S sh ARGS   -> runs S here with sh, each ARG mapped from its
#                                                                     container path to the mounted host path
#   docker run ... -v h:c ... <restic image> ARGS        -> runs the local `restic` with ARGS mapped the same way
#                                                           (and, on Windows, turned into Windows paths)
# Why: no Docker on the dev machine; the scripts' logic, the shell steps and the real restic semantics still run.
# Not proof of the box: the shell here is GNU (the box's is busybox), and restic is whatever version is installed here.
# What makes it stale: a new docker call in the box scripts (it ends here with exit 99 and the call in the log).
set -euo pipefail
call="docker $*"
echo "$call" >> "${STUB_LOG:-/dev/null}"
winpath() { if command -v cygpath > /dev/null 2>&1; then cygpath -w "$1"; else printf '%s' "$1"; fi; }

if [ "${1:-}" = compose ]; then
  shift
  while [ $# -gt 0 ]; do case "$1" in -f|--project-directory) shift 2 ;; *) break ;; esac; done
  sub="$1"; shift
  case "$sub" in
    ps) for s in ${STUB_SERVICES-postgres api}; do echo "$s"; done ;;
    # restore.sh (infra/test/restore.test.sh, M21): starting services always works here; stopping one fails with
    # STUB_STOP_FAIL set. Whether the API runs is kept in $STUB_LOG.api ("up" or "stopped"; no file: up, as on a box
    # before any restore), for infra/test/restore-resume.test.sh.
    up) if [ -n "${STUB_LOG:-}" ] && [ "${*: -1}" = api ]; then echo up > "$STUB_LOG.api"; fi ;;
    stop)
      [ -z "${STUB_STOP_FAIL:-}" ] || exit 1
      if [ -n "${STUB_LOG:-}" ] && [ "${*: -1}" = api ]; then echo stopped > "$STUB_LOG.api"; fi ;;
    exec)
      [ "$1" = -T ] && shift
      svc="$1"; shift
      case "$svc:$1" in
        # STUB_DUMP_FILE: pg_dump prints that file's bytes (infra/test/dump-crypt.test.sh compares them after a seal).
        postgres:pg_dump) if [ -n "${STUB_DUMP_FILE:-}" ]; then cat -- "$STUB_DUMP_FILE"; else printf 'PGDMP fake dump %s\n' "$RANDOM$RANDOM"; fi ;;
        # A restore (not --list) copies what it was given to STUB_RESTORE_COPY when set. STUB_LIST_HEAD: --list reads only
        # that many bytes and stops, as the real one stops after the table of contents (its feeder then gets SIGPIPE).
        postgres:pg_restore)
          case "$*" in
            *--list*) if [ -n "${STUB_LIST_HEAD:-}" ]; then head -c "$STUB_LIST_HEAD" > /dev/null; else cat > /dev/null; fi
              echo "215; 0 16390 TABLE DATA public users commons" ;;
            *) if [ -n "${STUB_RESTORE_COPY:-}" ] && [ "${*: -1}" != --file=/dev/null ]; then cat > "$STUB_RESTORE_COPY"; else cat > /dev/null; fi ;;
          esac ;;
        postgres:pg_isready) ;;
        postgres:psql)
          # The SQL is the last argument. STUB_PSQL_FAIL (a grep -E pattern) makes matching statements fail;
          # STUB_PSQL_SIGNAL (a pattern) sends restore.sh (this stub's parent) SIGTERM once that statement has run.
          # The databases are lines "<name> <data> <connections>" in $STUB_LOG.dbs, made on first use as "commons
          # original yes" (or empty when STUB_DB_EXISTS is set empty). <data> says whose data a database holds: original
          # (the live data before any restore) or dump (made by CREATE DATABASE, the restored copy); <connections> is yes
          # or no (ALLOW_CONNECTIONS). CREATE, DROP, RENAME and ALLOW_CONNECTIONS change it and fail as Postgres would
          # (a name already taken, a database that isn't there); "SELECT 1 FROM pg_database WHERE datname = 'x'" reads it.
          # Plain bash, no grep or sed per statement: each process costs tens of milliseconds under Git Bash.
          for q in "$@"; do :; done
          echo "psql: $q" >> "${STUB_LOG:-/dev/null}"
          if [ -n "${STUB_PSQL_FAIL:-}" ] && printf '%s' "$q" | grep -Eq -- "$STUB_PSQL_FAIL"; then exit 1; fi
          dbs="${STUB_LOG:-/dev/null}.dbs"
          [ -f "$dbs" ] || { if [ -n "${STUB_DB_EXISTS-1}" ]; then echo "commons original yes" > "$dbs"; else : > "$dbs"; fi; }
          mapfile -t rows < "$dbs"
          known() { local r; for r in ${rows[@]+"${rows[@]}"}; do [ "${r%% *}" != "$1" ] || return 0; done; return 1; }
          # `edit <name> <new line>`: that database's line replaced (an empty new line drops it), the list saved.
          edit() {
            local r out=()
            for r in ${rows[@]+"${rows[@]}"}; do
              if [ "${r%% *}" != "$1" ]; then out+=("$r"); elif [ -n "$2" ]; then out+=("$2"); fi
            done
            if [ "${#out[@]}" -gt 0 ]; then printf '%s\n' "${out[@]}" > "$dbs"; else : > "$dbs"; fi
          }
          # `line <name>`: that database's line, into $found.
          line() { local r; found=""; for r in ${rows[@]+"${rows[@]}"}; do [ "${r%% *}" != "$1" ] || { found="$r"; return; }; done; }
          read -r w1 w2 w3 w4 w5 w6 _ <<< "$q"
          case "$q" in
            "CREATE DATABASE "*) if known "$w3"; then exit 1; fi; echo "$w3 dump yes" >> "$dbs" ;;
            "DROP DATABASE IF EXISTS "*) edit "$w5" "" ;;
            "ALTER DATABASE "*" RENAME TO "*)
              if ! known "$w3" || known "$w6"; then exit 1; fi
              line "$w3"; edit "$w3" "$w6 ${found#* }" ;;
            "ALTER DATABASE "*" WITH ALLOW_CONNECTIONS "*)
              known "$w3" || exit 1
              allow=no; [ "$w6" = true ] && allow=yes
              line "$w3"; edit "$w3" "${found% *} $allow" ;;
            *"FROM pg_database WHERE datname = '"*) n="${q#*datname = \'}"; n="${n%\'*}"; if known "$n"; then echo 1; fi ;;
            *"count(*) FROM users"*) echo "3 2 10" ;;
            # The newest audit seal (backup.sh, docs/AUDIT-CHAIN-SPEC.md section 6): STUB_AUDIT_SEAL, "<n>:<16 hex>".
            *"FROM audit_seals"*) [ -z "${STUB_AUDIT_SEAL:-}" ] || printf '%s\n' "$STUB_AUDIT_SEAL" ;;
          esac
          : "$w1$w2$w4"
          if [ -n "${STUB_PSQL_SIGNAL:-}" ] && printf '%s' "$q" | grep -Eq -- "$STUB_PSQL_SIGNAL"; then kill -TERM "$PPID"; fi ;;
        api:node) exit "${STUB_API_READY:-0}" ;;
        api:sh) printf '%s' "${STUB_FILES_ENABLED-}" ;;
        *) echo "stub docker: unexpected exec $svc $*" >&2; exit 99 ;;
      esac ;;
    *) echo "stub docker: unexpected compose $sub" >&2; exit 99 ;;
  esac
  # STUB_KILL_AFTER (a grep -E pattern on the call as logged, "docker compose ... <arguments>"): once a matching call
  # has done its work, the caller gets SIGKILL, which no trap sees (the OOM killer, a reboot, a lost VM), for
  # infra/test/restore-resume.test.sh. The caller is this stub's parent, so the call must come straight from restore.sh
  # (every call that changes something does), not from inside a $(...).
  if [ -n "${STUB_KILL_AFTER:-}" ] && printf '%s' "$call" | grep -Eq -- "$STUB_KILL_AFTER"; then kill -KILL "$PPID"; fi
  exit 0
fi

if [ "${1:-}" = info ]; then printf '%s\n' "${STUB_DOCKER_ROOT:-/var/lib/docker}"; exit 0; fi

[ "${1:-}" = run ] || { echo "stub docker: unexpected call $*" >&2; exit 99; }
shift
entry="" mounts=()
while [ $# -gt 0 ]; do
  case "$1" in
    --rm) shift ;;
    --entrypoint) entry="$2"; shift 2 ;;
    -e) shift 2 ;; # the variable passes through this process's environment
    -v) mounts+=("$2"); shift 2 ;;
    *) break ;;
  esac
done
image="$1"; shift

if [ "$image" = commons-prod-api ]; then echo "${STUB_API_IDS:-$(id -u) $(id -g)}"; exit 0; fi

# A container path to the host path of the longest mount it lies under; anything else unchanged.
map() {
  local a="$1" best="" len=0 m host rest ctr
  for m in ${mounts[@]+"${mounts[@]}"}; do
    host="${m%%:*}"; rest="${m#*:}"; ctr="${rest%%:*}"
    case "$host" in /*) ;; *) continue ;; esac # a named volume
    if [ "$a" = "$ctr" ] || [ "${a#"$ctr"/}" != "$a" ]; then
      if [ "${#ctr}" -gt "$len" ]; then best="$host${a#"$ctr"}"; len="${#ctr}"; fi
    fi
  done
  if [ -n "$best" ]; then printf '%s' "$best"; else printf '%s' "$a"; fi
}

if [ "$entry" = /bin/sh ]; then
  [ "$1" = -c ] || { echo "stub docker: sh without -c" >&2; exit 99; }
  script="$2"; shift 2
  args=()
  for a in "$@"; do args+=("$(map "$a")"); done
  exec sh -c "$script" "${args[@]}"
fi

case "$image" in restic/restic:*) ;; *) echo "stub docker: unexpected image $image" >&2; exit 99 ;; esac
args=()
for a in "$@"; do
  m="$(map "$a")"
  if [ "$m" != "$a" ]; then args+=("$(winpath "$m")"); else args+=("$a"); fi
done
case "${RESTIC_REPOSITORY:-}" in /*) RESTIC_REPOSITORY="$(winpath "$RESTIC_REPOSITORY")"; export RESTIC_REPOSITORY ;; esac
exec restic --no-cache "${args[@]}"
