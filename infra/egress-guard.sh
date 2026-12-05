#!/usr/bin/env bash
# What: the box's egress rule for webhooks (WEBHOOK-SPEC W1, the 12/4 correction to question 10): containers on the
# compose network (the api, and Caddy and Postgres with it) can never open a connection to the cloud's metadata address
# (169.254.0.0/16: DigitalOcean's 169.254.169.254) or to this host itself (any of its addresses: the bridge gateway,
# docker0, the public and the VPC address). Two iptables rules:
#   DOCKER-USER -s <compose subnet> -d 169.254.0.0/16 -j REJECT                (forwarded traffic: the metadata address)
#   INPUT       -s <compose subnet> -m conntrack --ctstate NEW -j REJECT        (new connections to the host; replies to
#                                                                                connections the host opened still pass)
#   infra/egress-guard.sh --check      read only: says which rule is there; exit 0 only when both are
#   infra/egress-guard.sh --dry-run    prints every command --apply would run, runs none
#   infra/egress-guard.sh --apply      adds what is missing (sudo); run it again and it adds nothing
#   infra/egress-guard.sh --remove     takes both away (the rollback); run it again and it removes nothing
# The subnet is the compose file's (`- subnet:` in docker-compose.prod.yml), or EGRESS_SUBNET when set.
# Why: the API's own guard (apps/api/src/webhooks/addresses.ts) refuses those addresses at save and at every send; this
# rule holds even if that code is ever wrong, the way a second lock does. The live api container can reach both today.
# How: DOCKER-USER is Docker's chain for the operator's rules on forwarded traffic, run before Docker's own and never
# flushed by Docker; traffic to the host's own addresses never crosses FORWARD, so it is the INPUT chain's (inserted at
# the top, ahead of ufw's chains). Made to survive reboots and Docker restarts by the systemd unit in docs/DEPLOY.md
# step 19 (After/PartOf docker.service). No IPv6 rule: the compose network has no IPv6.
# How to tell it works: `--check` prints both "present"; DEPLOY.md step 19's three `dc exec api node -e ...` lines say
# "blocked" for the metadata address and the host, and "internet ok". UNVERIFIED: never run on the box (written on
# Windows; its logic ran only against a stub iptables in infra/test/egress-guard.test.sh).
# What makes it stale: the compose network's subnet changing (the rules follow the file; re-run --apply after a change,
# and --remove with the OLD subnet first: EGRESS_SUBNET=<old> infra/egress-guard.sh --remove), IPv6 on the compose
# network (add ip6tables twins), Docker's nftables backend (then the rules move to an nft table of our own).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE="$HERE/docker-compose.prod.yml"
IPT="${IPTABLES:-iptables}"
TAG="commons-egress"
METADATA="169.254.0.0/16"

fail() { echo "egress guard FAILED: $*" >&2; exit 1; }
case "${1:-}" in
  --check) mode=check ;;
  --dry-run) mode=dry ;;
  --apply) mode=apply ;;
  --remove) mode=remove ;;
  *) fail "usage: infra/egress-guard.sh --check | --dry-run | --apply | --remove" ;;
esac

subnet="${EGRESS_SUBNET:-}"
if [ -z "$subnet" ]; then
  [ -r "$COMPOSE" ] || fail "can't read $COMPOSE (or set EGRESS_SUBNET)"
  subnet="$(sed -n 's/^[[:space:]]*-[[:space:]]*subnet:[[:space:]]*\([0-9./]*\).*$/\1/p' "$COMPOSE" | head -n 1)"
fi
[[ "$subnet" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}/[0-9]{1,2}$ ]] || fail "no usable subnet (got '$subnet'): the compose file's '- subnet:' line, or EGRESS_SUBNET"

# Each rule as its chain and its match; --apply inserts it at the top of its chain.
META=(DOCKER-USER -s "$subnet" -d "$METADATA" -m comment --comment "$TAG metadata" -j REJECT)
HOST=(INPUT -s "$subnet" -m conntrack --ctstate NEW -m comment --comment "$TAG host" -j REJECT)

present() { "$IPT" -C "$@" >/dev/null 2>&1; }
say_rule() { echo "$1: $2 ($3)"; }

missing=0
for name in META HOST; do
  declare -n rule="$name"
  chain="${rule[0]}"
  what="$( [ "$name" = META ] && echo "containers -> $METADATA" || echo "containers -> this host" )"
  case "$mode" in
    check)
      if present "${rule[@]}"; then say_rule "present" "$chain" "$what"; else say_rule "MISSING" "$chain" "$what"; missing=1; fi
      ;;
    dry)
      if present "${rule[@]}"; then echo "# already there: $chain ($what)"; else echo "$IPT -I $chain 1 ${rule[*]:1}"; fi
      ;;
    apply)
      if present "${rule[@]}"; then
        say_rule "already there" "$chain" "$what"
      else
        if [ "$chain" = DOCKER-USER ] && ! "$IPT" -S DOCKER-USER >/dev/null 2>&1; then
          fail "no DOCKER-USER chain: start Docker first (sudo systemctl start docker)"
        fi
        "$IPT" -I "$chain" 1 "${rule[@]:1}"
        say_rule "added" "$chain" "$what"
      fi
      ;;
    remove)
      n=0
      while present "${rule[@]}"; do "$IPT" -D "${rule[@]}"; n=$((n + 1)); done
      say_rule "removed $n" "$chain" "$what"
      ;;
  esac
  unset -n rule
done

if [ "$mode" = check ]; then
  if [ "$missing" = 0 ]; then echo "egress guard ok (subnet $subnet)"; else echo "egress guard NOT in place (subnet $subnet)"; exit 1; fi
fi
