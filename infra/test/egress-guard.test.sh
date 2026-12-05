#!/usr/bin/env bash
# What: infra/egress-guard.sh (WEBHOOK-SPEC W1's egress rule) against a stub `iptables` that keeps its chains in a file:
# the subnet read from the compose file, --check before and after, --dry-run changes nothing, --apply adds exactly the
# two rules at the top of DOCKER-USER and INPUT and is idempotent, --remove takes both away (twice is harmless), a
# missing DOCKER-USER chain stops --apply with what to do, EGRESS_SUBNET overrides, a bad subnet is refused.
#   bash infra/test/egress-guard.test.sh     prints "ok"/"FAIL" per check, then "egress guard tests: N passed, M failed"
# Why: the script runs as root on the live box with nobody watching; its logic is shown here, so the box run checks
# only what can't be (the real iptables, Docker's chains, the container's view: DEPLOY.md step 19).
# What makes it stale: the rules' shape (the stub matches the exact argument lists), the compose file's subnet line.
set -uo pipefail

REPO_INFRA="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/infra"
cp "$REPO_INFRA/egress-guard.sh" "$REPO_INFRA/docker-compose.prod.yml" "$T/infra/"
export STUB_RULES="$T/rules"
printf 'chain FORWARD\nchain INPUT\nchain DOCKER-USER\n' > "$STUB_RULES"
# The stub: -C (0 when the exact rule is there), -I chain 1 (prepend), -D (delete one), -S chain (list; 1 when no chain).
cat > "$T/bin/iptables" <<'STUB'
#!/usr/bin/env bash
op="$1"; chain="$2"; shift 2
case "$op" in
  -C) grep -qxF -- "rule $chain $*" "$STUB_RULES" ;;
  -I) grep -qx "chain $chain" "$STUB_RULES" || exit 1; [ "$1" = 1 ] && shift; { echo "rule $chain $*"; cat "$STUB_RULES"; } > "$STUB_RULES.new" && mv "$STUB_RULES.new" "$STUB_RULES" ;;
  -D) line="rule $chain $*"; awk -v l="$line" 'done || $0 != l { print; next } { done = 1 }' "$STUB_RULES" > "$STUB_RULES.new" && mv "$STUB_RULES.new" "$STUB_RULES" ;;
  -S) grep -qx "chain $chain" "$STUB_RULES" || exit 1; grep "^rule $chain " "$STUB_RULES" || true ;;
  *) echo "stub iptables: unexpected $op" >&2; exit 99 ;;
esac
STUB
chmod +x "$T/bin/iptables" "$T/infra/egress-guard.sh"
export PATH="$T/bin:$PATH"
G="$T/infra/egress-guard.sh"

passed=0 failed=0
ok() { echo "ok    $1"; passed=$((passed + 1)); }
bad() { echo "FAIL  $1"; failed=$((failed + 1)); }
check() { local what="$1"; shift; if "$@"; then ok "$what"; else bad "$what"; fi; }
has() { printf '%s' "$1" | grep -qF -- "$2"; }
run() { out="$("$@" 2>&1)"; code=$?; }
count() { grep -c "$1" "$STUB_RULES" || true; }
said() { [ "$code" = "$1" ] && has "$out" "$2"; } # the exit code AND the words, as one check

META="rule DOCKER-USER -s 172.31.89.0/24 -d 169.254.0.0/16 -m comment --comment commons-egress metadata -j REJECT"
HOST="rule INPUT -s 172.31.89.0/24 -m conntrack --ctstate NEW -m comment --comment commons-egress host -j REJECT"

run "$G" --check
check "--check before: exit 1" [ "$code" = 1 ]
check "--check before: both missing, the compose file's subnet" has "$out" "egress guard NOT in place (subnet 172.31.89.0/24)"
run "$G" --dry-run
check "--dry-run: exit 0" [ "$code" = 0 ]
check "--dry-run: prints the DOCKER-USER insert" has "$out" "iptables -I DOCKER-USER 1 -s 172.31.89.0/24 -d 169.254.0.0/16"
check "--dry-run: prints the INPUT insert" has "$out" "iptables -I INPUT 1 -s 172.31.89.0/24 -m conntrack --ctstate NEW"
check "--dry-run: changes nothing" [ "$(count '^rule ')" = 0 ]
run "$G" --apply
check "--apply: exit 0" [ "$code" = 0 ]
check "--apply: the metadata rule, exactly" grep -qxF -- "$META" "$STUB_RULES"
check "--apply: the host rule, exactly" grep -qxF -- "$HOST" "$STUB_RULES"
check "--apply: at the top of each chain" [ "$(grep -m1 '^rule INPUT ' "$STUB_RULES")" = "$HOST" ]
run "$G" --apply
check "--apply again: adds nothing" [ "$(count '^rule ')" = 2 ]
check "--apply again: says so" has "$out" "already there: DOCKER-USER"
run "$G" --check
check "--check after: exit 0, ok" said 0 "egress guard ok"
run "$G" --remove
check "--remove: both gone" [ "$(count '^rule ')" = 0 ]
check "--remove: says how many" has "$out" "removed 1: INPUT"
run "$G" --remove
check "--remove again: harmless" said 0 "removed 0: DOCKER-USER"
# Docker not started: no DOCKER-USER chain.
printf 'chain FORWARD\nchain INPUT\n' > "$STUB_RULES"
run "$G" --apply
check "--apply with no DOCKER-USER: refused, says start Docker" said 1 "start Docker first"
printf 'chain FORWARD\nchain INPUT\nchain DOCKER-USER\n' > "$STUB_RULES"
EGRESS_SUBNET=10.231.89.0/24 run "$G" --apply
check "EGRESS_SUBNET overrides the file" grep -qF -- "rule DOCKER-USER -s 10.231.89.0/24 " "$STUB_RULES"
EGRESS_SUBNET="0.0.0.0/0; reboot" run "$G" --apply
check "a subnet that isn't one is refused" said 1 "no usable subnet"
run "$G" --nonsense
check "an unknown option prints the usage" said 1 "usage:"

echo "egress guard tests: $passed passed, $failed failed"
[ "$failed" = 0 ]
