#!/usr/bin/env bash
# What: gate step 1 (UPLOADS-SPEC F1h, docs/FILES-GATE.md): a picture's thumb and content, fetched from the outside with
# a signed-in session, each carry exactly one Content-Security-Policy, containing `sandbox`, plus `nosniff`, the image
# type, `Cross-Origin-Resource-Policy: same-origin` and exactly one `Referrer-Policy: no-referrer`. HEAD and GET both.
#   COMMONS_SESSION=<cookie value> infra/files-headers-check.sh https://<domain>/api/v1/files/<id>/thumb https://<domain>/api/v1/files/<id>/content
# Without COMMONS_SESSION it asks for the value (typed hidden; from the browser: the `commons_session` cookie). The value
# is never printed and goes to curl through its standard input, not its command line.
# Why: the header block in Caddyfile.prod once replaced the API's file policy with the site's; this reads what a
# browser on the internet really gets.
# How to tell it works: every line says "ok", the last says "headers ok", exit 0; any "FAIL" line exits 1.
# apps/api/src/files/caddy.test.ts runs it against a real Caddy in front of the real API (with CADDY_BIN set).
# What makes it stale: the file header set (apps/api/src/files/serve.ts FILE_HEADERS), the session cookie's name.
set -euo pipefail

[ $# -gt 0 ] || { echo "usage: COMMONS_SESSION=... infra/files-headers-check.sh <picture url>..." >&2; exit 1; }
session="${COMMONS_SESSION:-}"
if [ -z "$session" ]; then
  read -r -s -p "commons_session cookie value: " session
  echo
fi
[ -n "$session" ] || { echo "no session value" >&2; exit 1; }

bad=0
check() { # $1 what, $2 got, $3 want (an extended regex the whole value must match)
  if printf '%s' "$2" | grep -Eqx -- "$3"; then echo "  ok    $1: $2"; else echo "  FAIL  $1: got '${2:-nothing}', want /$3/"; bad=1; fi
}
for url in "$@"; do
  for method in HEAD GET; do
    echo "$method $url"
    args=(-sS -o /dev/null -D - -K -)
    [ "$method" = HEAD ] && args=(-sS -I -K -)
    # The cookie goes in through curl's config on stdin, so it is never on a command line (ps) or in this output.
    headers="$(printf 'header = "Cookie: commons_session=%s"\n' "$session" | curl "${args[@]}" "$url" | tr -d '\r')"
    status="$(printf '%s\n' "$headers" | head -n 1 | awk '{print $2}')"
    field() { printf '%s\n' "$headers" | grep -i "^$1:" | sed -E "s/^[^:]+:[[:space:]]*//"; }
    count() { printf '%s\n' "$headers" | grep -ic "^$1:" || true; }
    check "status" "$status" "200"
    check "Content-Security-Policy lines" "$(count content-security-policy)" "1"
    check "Content-Security-Policy" "$(field content-security-policy)" ".*(^|; )sandbox(;|$).*"
    check "X-Content-Type-Options" "$(field x-content-type-options)" "nosniff"
    check "Content-Type" "$(field content-type)" "image/(jpeg|png)"
    check "Cross-Origin-Resource-Policy" "$(field cross-origin-resource-policy)" "same-origin"
    check "Referrer-Policy lines" "$(count referrer-policy)" "1"
    check "Referrer-Policy" "$(field referrer-policy)" "no-referrer"
  done
done
if [ "$bad" = 0 ]; then echo "headers ok"; else echo "headers FAILED"; exit 1; fi
