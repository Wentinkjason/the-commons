#!/usr/bin/env bash
# What: a stand-in for `docker`, for infra/test/files-backup.test.sh only (copied into a temp bin folder as `docker`).
# It records every call in $STUB_LOG and answers the calls the box scripts make:
#   docker compose ... ps --status running --services   -> $STUB_SERVICES (default "postgres api")
#   docker compose ... exec -T postgres pg_dump ...      -> a few fake dump bytes
#   docker compose ... exec -T postgres pg_restore ...   -> reads stdin; --list prints one TABLE DATA line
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
echo "docker $*" >> "${STUB_LOG:-/dev/null}"
winpath() { if command -v cygpath > /dev/null 2>&1; then cygpath -w "$1"; else printf '%s' "$1"; fi; }

if [ "${1:-}" = compose ]; then
  shift
  while [ $# -gt 0 ]; do case "$1" in -f|--project-directory) shift 2 ;; *) break ;; esac; done
  sub="$1"; shift
  case "$sub" in
    ps) for s in ${STUB_SERVICES-postgres api}; do echo "$s"; done ;;
    # restore.sh (infra/test/restore.test.sh, M21): starting services always works here; stopping one fails with
    # STUB_STOP_FAIL set.
    up) ;;
    stop) [ -z "${STUB_STOP_FAIL:-}" ] || exit 1 ;;
    exec)
      [ "$1" = -T ] && shift
      svc="$1"; shift
      case "$svc:$1" in
        postgres:pg_dump) printf 'PGDMP fake dump %s\n' "$RANDOM$RANDOM" ;;
        postgres:pg_restore) cat > /dev/null; case "$*" in *--list*) echo "215; 0 16390 TABLE DATA public users commons" ;; esac ;;
        postgres:pg_isready) ;;
        postgres:psql)
          # The SQL is the last argument. STUB_PSQL_FAIL (a grep -E pattern) makes matching statements fail;
          # STUB_PSQL_SIGNAL (a pattern) sends restore.sh (this stub's parent) SIGTERM once that statement has run.
          # The databases are a list in $STUB_LOG.dbs (made on first use: "commons", or nothing when STUB_DB_EXISTS is
          # set empty); CREATE, DROP and RENAME change it, and "SELECT 1 FROM pg_database WHERE datname = 'x'" reads it.
          for q in "$@"; do :; done
          echo "psql: $q" >> "${STUB_LOG:-/dev/null}"
          if [ -n "${STUB_PSQL_FAIL:-}" ] && printf '%s' "$q" | grep -Eq -- "$STUB_PSQL_FAIL"; then exit 1; fi
          dbs="${STUB_LOG:-/dev/null}.dbs"
          [ -f "$dbs" ] || { if [ -n "${STUB_DB_EXISTS-1}" ]; then echo commons > "$dbs"; else : > "$dbs"; fi; }
          read -r w1 w2 w3 w4 w5 w6 _ <<< "$q"
          case "$q" in
            "CREATE DATABASE "*) echo "$w3" >> "$dbs" ;;
            "DROP DATABASE IF EXISTS "*) grep -vx -- "$w5" "$dbs" > "$dbs.n" || true; mv "$dbs.n" "$dbs" ;;
            "ALTER DATABASE "*" RENAME TO "*) { grep -vx -- "$w3" "$dbs" || true; echo "$w6"; } > "$dbs.n"; mv "$dbs.n" "$dbs" ;;
            *"FROM pg_database WHERE datname = '"*) n="${q#*datname = \'}"; n="${n%\'*}"; if grep -qx -- "$n" "$dbs"; then echo 1; fi ;;
            *"count(*) FROM users"*) echo "3 2 10" ;;
          esac
          : "$w1$w2$w4"
          if [ -n "${STUB_PSQL_SIGNAL:-}" ] && printf '%s' "$q" | grep -Eq -- "$STUB_PSQL_SIGNAL"; then kill -TERM "$PPID"; fi ;;
        api:node) exit "${STUB_API_READY:-0}" ;;
        api:sh) printf '%s' "${STUB_FILES_ENABLED-}" ;;
        *) echo "stub docker: unexpected exec $svc $*" >&2; exit 99 ;;
      esac ;;
    *) echo "stub docker: unexpected compose $sub" >&2; exit 99 ;;
  esac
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
