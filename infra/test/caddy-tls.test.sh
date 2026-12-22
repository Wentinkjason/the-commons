#!/usr/bin/env bash
# What: infra/Caddyfile.prod's TLS 1.3-only setting in a real Caddy (CADDY_BIN names one; skipped, and said so, without
# it). The file runs as it is apart from four swaps, each checked to happen once: the global block (no admin API, local
# certificates instead of Let's Encrypt, free ports for 80 and 443), the API upstream, the web root, and the domain
# (localhost). The site's own `tls` block is not touched. openssl s_client then asks for each protocol:
#   CADDY_BIN=/path/to/caddy bash infra/test/caddy-tls.test.sh    "ok"/"FAIL" per check, then "caddy tls tests: N passed, M failed"
# Checks: TLS 1.2 refused for the site's name; TLS 1.2 refused with no name and with another name too (Caddy's
# catch-all policy has no certificate to offer); TLS 1.3 answered, with the site's page; the port 80 side still answers
# with a 308 to https (the redirect Let's Encrypt's HTTP challenge sits beside).
# Why: the owner asked for 1.3 only (2026-12-07) and the live site answered 1.2; only a real Caddy shows a handshake.
# How to tell it works: the last line says 0 failed. Run against the file before this change (CADDYFILE=<that copy>) it
# fails "TLS 1.2 is refused" (2026-12-22, Caddy v2.11.9 on Windows, Git Bash's OpenSSL 3.5).
# What makes it stale: the Caddyfile's shape (a swap then finds nothing and says so); a Caddy whose local CA or
# http_port/https_port options change. Not proof of the box: no Let's Encrypt, no real port 80 or 443.
set -uo pipefail

REPO_INFRA="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CADDYFILE="${CADDYFILE:-$REPO_INFRA/Caddyfile.prod}"
if [ -z "${CADDY_BIN:-}" ]; then echo "caddy tls tests: skipped (no CADDY_BIN)"; exit 0; fi
command -v openssl > /dev/null || { echo "caddy tls tests: no openssl here"; exit 1; }
T="$(mktemp -d)"
caddy_pid=""
cleanup() { [ -z "$caddy_pid" ] || kill "$caddy_pid" 2> /dev/null; wait 2> /dev/null; rm -rf "$T"; }
trap cleanup EXIT
# Windows paths for a Windows caddy.exe (Git Bash); unchanged elsewhere.
native() { if command -v cygpath > /dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }

passed=0 failed=0
ok() { echo "ok    $1"; passed=$((passed + 1)); }
bad() { echo "FAIL  $1"; failed=$((failed + 1)); }
check() { local what="$1"; shift; if "$@"; then ok "$what"; else bad "$what"; fi; }
has() { printf '%s' "$1" | grep -qF -- "$2"; }

# Two free ports from 47000 up (never a protected one; BUILDER-RULES.md).
free() { ! (exec 3<> "/dev/tcp/127.0.0.1/$1") 2> /dev/null; }
pick() { local p; while :; do p=$((47000 + RANDOM % 2000)); free "$p" && [ "$p" != "${1:-}" ] && { echo "$p"; return; }; done; }
HTTP_PORT="$(pick)"
HTTPS_PORT="$(pick "$HTTP_PORT")"

mkdir -p "$T/www" "$T/data"
printf '<!doctype html><title>The Commons</title><div id=root></div>' > "$T/www/index.html"
text="$(cat "$CADDYFILE")"
# `swap <what> <from> <to>`: a fixed string replaced, exactly once.
swap() {
  local n
  n="$(printf '%s' "$text" | grep -cF -- "$2")"
  [ "$n" = 1 ] || { echo "Caddyfile changed shape: $1 found $n times (expected 1)"; exit 1; }
  text="${text/"$2"/"$3"}"
}
swap "the global block's email line" "	email {\$ACME_EMAIL}" "	admin off
	local_certs
	skip_install_trust
	http_port $HTTP_PORT
	https_port $HTTPS_PORT
	storage file_system $(native "$T/data")"
swap "the API upstream" "reverse_proxy api:3000" "reverse_proxy 127.0.0.1:9"
swap "the web root" "root * /usr/share/caddy" "root * $(native "$T/www")"
swap "the site address" "{\$COMMONS_DOMAIN} {" "localhost {"
printf '%s\n' "$text" > "$T/Caddyfile.run"

"$CADDY_BIN" run --config "$(native "$T/Caddyfile.run")" --adapter caddyfile > "$T/caddy.log" 2>&1 &
caddy_pid=$!
up=0
for _ in $(seq 1 75); do
  if ! free "$HTTPS_PORT" && ! free "$HTTP_PORT"; then up=1; break; fi
  kill -0 "$caddy_pid" 2> /dev/null || break
  sleep 0.2
done
if [ "$up" != 1 ]; then echo "caddy didn't start:"; cat "$T/caddy.log"; exit 1; fi
# The local certificate is issued just after the listeners open: wait for a 1.3 handshake to work.
hello() { openssl s_client -connect "127.0.0.1:$HTTPS_PORT" "$@" < /dev/null 2>&1; }
# A handshake that worked names its cipher ("New, TLSv1.3, Cipher is TLS_AES_..."); a refused one says "Cipher is
# (NONE)". s_client prints "Protocol: TLSv1.2" either way, so that line proves nothing.
shook() { printf '%s' "$1" | grep -q "^New, $2, Cipher is [A-Z]"; }
for _ in $(seq 1 50); do shook "$(hello -tls1_3 -servername localhost)" TLSv1.3 && break; sleep 0.2; done

echo "== the HTTPS side"
out="$(hello -tls1_2 -servername localhost)"
check "TLS 1.2 is refused for the site's name" eval '! shook "$out" TLSv1.2'
check "  with a protocol_version alert (not some other failure)" has "$out" "alert protocol version"
out="$(hello -tls1_2 -noservername)"
check "TLS 1.2 is refused with no name" eval '! shook "$out" TLSv1.2'
out="$(hello -tls1_2 -servername other.example)"
check "TLS 1.2 is refused for another name" eval '! shook "$out" TLSv1.2'
out="$(hello -tls1_3 -servername localhost)"
check "TLS 1.3 is answered" shook "$out" TLSv1.3
page="$(printf 'GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n' | openssl s_client -connect "127.0.0.1:$HTTPS_PORT" -tls1_3 -servername localhost -quiet 2> /dev/null)"
check "over 1.3 the site serves its page" bash -c 'printf "%s" "$1" | grep -q "<div id=root>"' _ "$page"

echo "== the port 80 side"
head80="$(printf 'GET /some/page HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n' | (exec 3<> "/dev/tcp/127.0.0.1/$HTTP_PORT" && cat >&3 && cat <&3))"
check "plain HTTP is a 308" bash -c 'printf "%s" "$1" | head -n 1 | grep -q " 308 "' _ "$head80"
check "to https, the same path" bash -c 'printf "%s" "$1" | grep -qi "^Location: https://localhost/some/page"' _ "$head80"

echo "caddy tls tests: $passed passed, $failed failed"
[ "$failed" = 0 ]
