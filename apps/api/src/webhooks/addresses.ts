// What: allowedAddress(ip), WEBHOOK-SPEC 3.2: may the server open a connection to this IP address for a webhook? Asked
// for every answer of every resolution, at save (webhooks/rules.ts) and again at every send (webhooks/send.ts).
// Why: the webhook address is the first place the server connects to a host a user names. Without this a name that
// resolves to the cloud's metadata address (169.254.169.254, reachable from the live api container on the droplet), the
// Docker host, Postgres's bridge (172.16.0.0/12), loopback or the tailnet (100.64.0.0/10) would make the server call
// inside its own network on someone's behalf. One refused answer refuses the whole name (rules.ts and send.ts).
// How: three node:net BlockLists. IPv4: refused inside the reserved ranges below, everything else allowed. IPv6: allowed
// only inside 2000::/3 (global unicast), minus four ranges inside it; so ::, ::1, IPv4-mapped (::ffff:0:0/96, never
// unwrapped), NAT64 (64:ff9b::/96), unique local (fc00::/7, AWS's fd00:ec2::254 included), link-local and multicast are
// refused because they are outside 2000::/3. Anything that isn't an IP address (or that carries a zone, fe80::1%eth0)
// is refused.
// How to tell it works: webhooks/addresses.test.ts (both edges of every range).
// What makes it stale: a new reserved range (IANA's special-purpose registries), or the box joining a network the
// server must never call that is public address space (then it needs its own entry here or the egress rule in
// docs/DEPLOY.md step 19).
import { BlockList, isIP } from "node:net";

/** IPv4 ranges the server never calls (WEBHOOK-SPEC 3.2). */
export const REFUSED_V4: readonly (readonly [string, number])[] = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier NAT; Tailscale's addresses
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local: the cloud metadata address 169.254.169.254
  ["172.16.0.0", 12], // private: Docker's bridges, the compose network 172.31.89.0/24 included
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, 255.255.255.255 included
];

/** Inside 2000::/3 (the only IPv6 allowed), still refused. */
export const REFUSED_V6_IN_GLOBAL: readonly (readonly [string, number])[] = [
  ["2001::", 23], // IETF protocol assignments (Teredo 2001::/32 inside it)
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4: embeds an IPv4 address, which may be a private one
  ["3fff::", 20], // documentation (RFC 9637)
];

const refusedV4 = new BlockList();
for (const [net, prefix] of REFUSED_V4) refusedV4.addSubnet(net, prefix, "ipv4");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const refusedV6 = new BlockList();
for (const [net, prefix] of REFUSED_V6_IN_GLOBAL) refusedV6.addSubnet(net, prefix, "ipv6");

/** True when the server may connect to `ip` (an IPv4 or IPv6 address as a resolver answers it). */
export function allowedAddress(ip: string): boolean {
  try {
    const v = isIP(ip);
    if (v === 4) return !refusedV4.check(ip, "ipv4");
    if (v === 6) {
      if (ip.includes("%")) return false; // a zone id: link-local by definition
      // The v6 lists hold only v6 ranges, so a mapped ::ffff:a.b.c.d is judged as v6 (outside 2000::/3: refused).
      return globalV6.check(ip, "ipv6") && !refusedV6.check(ip, "ipv6");
    }
    return false;
  } catch {
    return false; // anything BlockList can't read is refused, never guessed
  }
}
