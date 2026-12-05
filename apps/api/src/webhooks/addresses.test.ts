// What: WEBHOOK-SPEC section 8's addresses.test.ts: both edges of every range in 3.2, and the IPv6 forms that must never
// pass (mapped, NAT64, unique local, link-local, multicast, documentation, 6to4, Teredo).
// Why: allowedAddress is the one gate between a user's host name and the box's own network (the metadata address and
// the Docker host are reachable from the live api container).
import { describe, expect, it } from "vitest";
import { allowedAddress } from "./addresses.js";

describe("allowedAddress (WEBHOOK-SPEC 3.2)", () => {
  it("IPv4: both edges of the reserved ranges", () => {
    const refused = [
      "0.0.0.0", "0.255.255.255", "10.0.0.0", "10.255.255.255", "100.64.0.0", "100.127.255.255", "127.0.0.1", "127.255.255.255",
      "169.254.0.0", "169.254.169.254", "169.254.255.255", "172.16.0.0", "172.31.89.10", "172.31.255.255", "192.0.0.0", "192.0.0.170",
      "192.0.0.255", "192.0.2.1", "192.88.99.1", "192.168.0.0", "192.168.1.1", "192.168.255.255", "198.18.0.1", "198.19.255.255",
      "198.51.100.7", "203.0.113.9", "224.0.0.1", "239.255.255.255", "240.0.0.1", "255.255.255.255",
    ];
    const allowed = [
      "1.1.1.1", "8.8.8.8", "11.0.0.0", "9.255.255.255", "100.63.255.255", "100.128.0.0", "126.255.255.255", "128.0.0.0",
      "169.253.255.255", "169.255.0.0", "172.15.255.255", "172.32.0.0", "192.0.1.0", "192.0.3.0", "192.167.255.255", "192.169.0.0",
      "198.17.255.255", "198.20.0.0", "223.255.255.255", "134.209.165.219",
    ];
    for (const ip of refused) expect(allowedAddress(ip), ip).toBe(false);
    for (const ip of allowed) expect(allowedAddress(ip), ip).toBe(true);
  });

  it("IPv6: only global unicast (2000::/3) outside the four reserved ranges; mapped forms never pass", () => {
    const refused = [
      "::", "::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "::ffff:10.0.0.1", "64:ff9b::7f00:1", "fe80::1", "fd00:ec2::254", "fc00::1",
      "ff02::1", "2001:db8::1", "2001::1", "2001:1ff:ffff::1", "2002:7f00:1::1", "3fff::1", "3fff:fff::1", "4000::1", "1fff:ffff::1",
      "fe80::1%eth0",
    ];
    const allowed = ["2606:4700::1111", "2001:200::1", "2001:4860:4860::8888", "2003::1", "3ffe::1", "3fff:1000::1", "2a00:1450::1"];
    for (const ip of refused) expect(allowedAddress(ip), ip).toBe(false);
    for (const ip of allowed) expect(allowedAddress(ip), ip).toBe(true);
  });

  it("anything that isn't an IP address is refused", () => {
    for (const v of ["", "localhost", "hooks.example.com", "1.1.1", "1.1.1.1.1", "[::1]", "2130706433", "0x7f000001"]) {
      expect(allowedAddress(v), v).toBe(false);
    }
  });
});
