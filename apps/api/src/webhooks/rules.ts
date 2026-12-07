// What: checkWebhookUrl, the address rules at save (WEBHOOK-SPEC 3.1), in the spec's order, each refusal a 400 with its
// sentence (WEBHOOK_SENTENCES). Answers the URL as the WHATWG parser normalised it and its lower-cased host.
// Ports (2026-12-05, WEBHOOK-SPEC question 4): 443, 8443 or 10000 (WEBHOOK_PORTS), the three a Tailscale Funnel serves,
// for the first real receiver (W3), whose host's 443 is taken by a private service. Every address check is unchanged.
// Why: an address is where the server will connect for as long as it is set. Only https on those ports to a host NAME that
// resolves wholly to public addresses is kept, so the box's own network (localhost, postgres, caddy, the metadata
// address, the Docker host, the tailnet) can never be named, and a key pasted into an address is caught before it is
// stored. The same address checks run again at every send (send.ts), since a name can change what it resolves to.
// How: the WHATWG URL parser first (it rewrites https://2130706433/ to 127.0.0.1, so every check reads the normalised
// host); a host that is an IP address in any form is refused before any lookup; then the lookup (3 s), every answer
// checked by allowedAddress. A query string is allowed (receivers often carry their own token there).
// How to tell it works: webhooks/rules.test.ts (every 400 in order), webhooks/ssrf.test.ts (through the route).
// What makes it stale: a new rule in 3.1 (keep the order: the cheap, certain refusals before the lookup).
import { cleanPastedAddress, containsAgentKey, unreadableAddress, WEBHOOK_LIMITS, WEBHOOK_PORTS, WEBHOOK_SENTENCES as S } from "@commons/shared";
import { isIP } from "node:net";
import { HttpError } from "../errors.js";
import { allowedAddress } from "./addresses.js";
import { resolveWithin, type Resolver, type SetTimer } from "./send.js";

export interface CheckedUrl { url: string; host: string }

const refuse = (sentence: string): never => {
  throw new HttpError(400, sentence);
};

/** Key-shaped text anywhere: as typed, as parsed, and percent-decoded (a key's characters need no escaping, but may get it). */
function holdsKey(raw: string, href: string): boolean {
  let decoded = href;
  try {
    decoded = decodeURIComponent(href);
  } catch {
    /* a malformed escape: the raw forms are still checked */
  }
  return containsAgentKey(raw) || containsAgentKey(href) || containsAgentKey(decoded);
}

/**
 * The rules of 3.1, in order. `publicOrigin` is this site's address (PUBLIC_ORIGIN; dev has none). Throws HttpError 400
 * with the rule's sentence; answers the normalised URL and its host.
 */
export async function checkWebhookUrl(
  given: unknown, opts: { publicOrigin?: string; resolve: Resolver; setTimer: SetTimer },
): Promise<CheckedUrl> {
  if (typeof given !== "string") return refuse(S.notAnAddress);
  // Grok walk fix 2 (2026-12-06): a paste's quote marks and whitespace at either end are dropped first, and an address
  // the parser can't read says what is wrong where it can (a space inside, no https://).
  const raw: string = cleanPastedAddress(given);
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return refuse(unreadableAddress(raw)); // 1
  }
  if (raw.trim().length > WEBHOOK_LIMITS.urlMaxChars || u.href.length > WEBHOOK_LIMITS.urlMaxChars) refuse(S.tooLong); // 2
  if (u.protocol !== "https:") refuse(S.notHttps); // 3
  if (u.username || u.password) refuse(S.credentials); // 4
  if (u.hash || raw.includes("#")) refuse(S.fragment); // 5 (an empty "#" leaves u.hash empty, so the text is read too)
  // 6: 443, 8443 or 10000 (WEBHOOK_PORTS; question 4, widened 2026-12-05 for a Tailscale Funnel receiver). The parser
  // drops :443 itself (the default port) and normalises the number (":08443" reads "8443").
  if (u.port !== "" && !(WEBHOOK_PORTS as readonly number[]).includes(Number(u.port))) refuse(S.port);
  const host = u.hostname.toLowerCase();
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (isIP(bare) || host.startsWith("[")) refuse(S.ipLiteral); // 7
  const name = host.endsWith(".") ? host.slice(0, -1) : host;
  if (!name.includes(".")) refuse(S.noDot); // 8 (localhost, postgres, caddy, api)
  if (opts.publicOrigin) {
    let site = "";
    try {
      site = new URL(opts.publicOrigin).hostname.toLowerCase();
    } catch {
      /* no usable origin: the rule has nothing to compare */
    }
    if (site && (name === site || name === site.replace(/\.$/, ""))) refuse(S.thisSite); // 9
  }
  if (holdsKey(raw, u.href)) refuse(S.agentKey); // 10 (nothing is revoked: the key went only to us, over HTTPS)
  const r = await resolveWithin(opts.resolve, host, opts.setTimer); // 11
  if ("failed" in r) refuse(r.failed === "timeout" ? S.dnsTimeout : S.noResolve);
  const { answers } = r as { answers: { address: string }[] };
  if (!answers.every((a) => allowedAddress(a.address))) refuse(S.privateNetwork); // 12: one bad answer refuses the name
  return { url: u.href, host };
}
