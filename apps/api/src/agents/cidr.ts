// What: the "allowed addresses" list on an agent (agents.allowed_cidrs): validate what PATCH /agents/:id sends, and
// answer "may this IP use the key" for A1b's auth hook.
// Why: PHASE2-SPEC A1a lets an owner pin a key to the machines it runs on (Ren: this box), so a leaked key is useless
// elsewhere. An empty list means anywhere.
// How to tell it works: agents/agents.test.ts ("allowedCidrs") covers validation and matching.
// What makes it stale: A1b changes what req.ip holds (TRUST_PROXY), or a list longer than MAX_CIDRS is wanted.
import { BlockList, isIP } from "node:net";
import { HttpError } from "../errors.js";

export const MAX_CIDRS = 20;

/** "10.0.0.0/8", "192.168.1.5" (a /32), "2001:db8::/32", "::1". Returns the cleaned list or throws 400. */
export function normalizeCidrs(list: string[]): string[] {
  if (list.length > MAX_CIDRS) throw new HttpError(400, `At most ${MAX_CIDRS} allowed addresses`);
  const out: string[] = [];
  for (const raw of list) {
    const s = raw.trim().toLowerCase();
    const [addr, bits, extra] = s.split("/");
    const family = isIP(addr ?? "");
    const max = family === 4 ? 32 : 128;
    const ok = family !== 0 && extra === undefined && (bits === undefined || (/^\d{1,3}$/.test(bits) && Number(bits) <= max));
    if (!ok) throw new HttpError(400, `Not an address or CIDR: ${raw.slice(0, 60)}`);
    const v = bits === undefined ? addr! : `${addr}/${Number(bits)}`;
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

/** True when `ip` falls inside any entry (or the list is empty). IPv4-mapped IPv6 ("::ffff:1.2.3.4") reads as IPv4. */
export function ipAllowed(ip: string, cidrs: string[]): boolean {
  if (!cidrs.length) return true;
  const plain = ip.toLowerCase().startsWith("::ffff:") && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip;
  const family = isIP(plain);
  if (!family) return false;
  const list = new BlockList();
  for (const c of cidrs) {
    const [addr, bits] = c.split("/");
    const f = isIP(addr);
    const type = f === 4 ? "ipv4" : "ipv6";
    if (bits === undefined) list.addAddress(addr, type);
    else list.addSubnet(addr, Number(bits), type);
  }
  return list.check(plain, family === 4 ? "ipv4" : "ipv6");
}
