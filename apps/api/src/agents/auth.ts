// What: the agent half of the one auth hook (PHASE2-SPEC A1b). accounts/routes.ts owns the hook and calls these:
// `keysInUrl` + `revokeLeakedKeys` (a key anywhere in a URL, path or query, is 400 and, if live, revoked; app.ts's
// frameworkErrors runs the same pair for a URL Fastify can't route), `authenticateAgent` (any
// Authorization header: bearer key -> req.actor = {type: "agent"}), and `trustProxyFromEnv` (TRUST_PROXY is the
// proxy's address or CIDR, never "1").
// Why: a key is an agent's whole identity outside the browser. The checks run in the order the spec gives, so a
// malformed key costs no database read, a key never rides plain HTTP off this box, and every failure looks the same
// (401 `Invalid agent key`) so a caller can't tell an unknown key from a revoked one or a wrong address.
// How to tell it works: agents/auth.test.ts.
// A4a (2026-12-02): /ws is flagged, so an upgrade takes this same bearer path (bad-key limiter, HTTPS rule, allowed
// addresses: one code path, live/agents-live.test.ts); a leaked key's revoke tells the bus (agent.access "key").
// A5a (2026-12-02): every authenticated agent request counts one call (core/limits.ts; 429 past 300 a minute).
// A5b (2026-12-02): a wrong secret on a real prefix and a suspended key's 403 are marked in `authRefusals` for the
// ten-minute summary rows (audit/summaries.ts); a suspended agent is 403 here on every route (admin/suspend.test.ts).
// Repair (2026-12-02): a right key from outside allowed_cidrs is marked too (`wrong_address`); a suspended key's tries
// count as calls (429 past the limit); the bad-key 429 body carries retryAfter.
// A4a meets A5 (2026-12-02): the /ws upgrade counts one call here like any request; each frame an agent socket sends
// counts one more in live/hub.ts, through the same AgentLimits (live/agents-limits.test.ts).
// Outside review 2026-12-02, H7: the key-in-URL lookup is bounded (URL_KEYS_LOOKED_UP tokens, and the bad-key limiter
// counts and then skips probes that match no live key; agents/url-key-probes.test.ts). The 400 itself is unchanged.
// Key expiry (2026-12-22, an outside security review): a key past its owner-set end is refused here, after the hash and
// the address pin matched (so only the key's holder, from an allowed address, learns anything) and before suspension: 401
// with keyExpiredText (what happened, when, and that only the owner can make a new key) and `keyExpiredAt`, counted as a
// bad key like any dead one. req.reauth checks the end again, and req.agentKeyExpiresAt carries it to the doors that
// stay open (live/hub.ts closes a socket at it; chat/wait.ts ends a wait at it). agents/key-expiry.test.ts.
// Since the same day (the lead's decision) an OAuth access token is refused too once its agent's key has ended
// (oauthKeyEndedText, 401, counted as a bad bearer), here and in its req.reauth, and carries the key's end to an open wait;
// the token endpoint refuses its refresh tokens and codes (oauth/service.ts). An agent with no end or no key is untouched.
// agents/key-expiry-oauth.test.ts.
// What makes it stale: a second API process (the bad-key limiter and the call counter are in memory per process).
import { and, eq, gte, sql } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import { AGENT_KEY_ANYWHERE, SESSION_COOKIE, type Actor } from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, auditLog } from "../db/schema.js";
import { audit } from "../core/common.js";
import { HttpError } from "../errors.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { findAgentByKey, findAgentsByKeys, keyEnded, keyExpired, looksLikeKey, lookupKey, NO_KEY_COLUMNS, type AgentRow } from "./keys.js";
import type { EventBus } from "../live/bus.js";
import { ipAllowed, normalizeCidrs } from "./cidr.js";
import type { AgentLimits } from "../core/limits.js";
import { msOf, stamp, type Clock, type Clocked } from "../core/clock.js";
import { looksLikeAccessToken, resolveAccessToken, revokeAgentGrants, touchGrant } from "../oauth/service.js";

declare module "fastify" {
  interface FastifyContextConfig {
    /** Default deny: an agent reaches a route only when it says `config: {agents: true}` (PHASE2-SPEC A1b). */
    agents?: boolean;
  }
  interface FastifyRequest {
    /**
     * Key expiry (2026-12-22): when the key this agent request was authenticated with stops working, or null (no end, a
     * person). An OAuth access token carries its agent's key end too (its sign-ins end with the key). Set by
     * authenticateAgent; the socket and the wait use it to stop at that moment.
     */
    agentKeyExpiresAt: Date | null;
  }
}

/**
 * Key expiry (2026-12-22): the refusal for a key past its owner-set end. Told only to a caller holding the whole key
 * from an allowed address (a stranger's guess is still INVALID_KEY), so it may say what happened and who can fix it.
 */
export const keyExpiredText = (at: Date) =>
  `This agent key expired at ${at.toISOString()}, the end its owner chose when making it. Only the agent's owner can make ` +
  `a new key (YOUR AGENTS, ROTATE KEY); retrying this one won't work`;
/** The 401 body for an expired key: the sentence, and the end as data. */
export const keyExpiredBody = (at: Date) => ({ error: keyExpiredText(at), keyExpiredAt: at.toISOString() });
/**
 * Key expiry meets MCP OAuth (2026-12-22, the lead's decision): an app signed in as an agent stops when the agent's key
 * reaches its end. Told only to the holder of a live access token for that agent.
 */
export const oauthKeyEndedText = (at: Date) =>
  `This agent's key expired at ${at.toISOString()}, the end its owner chose, and apps signed in as the agent (OAuth) stopped ` +
  `with it. Only the agent's owner can make a new key (YOUR AGENTS, ROTATE KEY) and then connect this app again`;
const oauthKeyEndedBody = (at: Date) => ({ error: oauthKeyEndedText(at), keyExpiredAt: at.toISOString() });

export const INVALID_KEY = "Invalid agent key";
export const USE_HTTPS = "Use HTTPS";
export const AGENT_SUSPENDED = "Agent suspended";
export const BOTH_CREDENTIALS = "Send an agent key or a session cookie, not both";
/** /mcp only (2026-12-02): Authorization: Bearer and x-api-key both present with different keys. */
export const TWO_KEYS = "Send one agent key: Authorization and x-api-key hold different keys";
export const NOT_FOR_AGENTS = "Agents can't use this route";
export const KEY_IN_URL = "Agent keys never go in a URL; that key no longer works";
/** Test crew run 3 (UX 28): says the count is per address and this key was not checked (healthy agents read it as a bad key). */
export const TOO_MANY_BAD_KEYS =
  "Too many bad agent keys from this address, try again later: this request's key was not checked. Never retry a refused key in a loop";

/** 20 bad bearers per IP in 15 minutes; the 21st request with any bearer from that IP is 429. */
export const BAD_KEY_MAX = 20;
export const BAD_KEY_WINDOW_MS = 15 * 60 * 1000;
export const newBadKeyLimiter = (now?: () => number) => new LoginLimiter(BAD_KEY_MAX, BAD_KEY_WINDOW_MS, now);
/**
 * Outside review 2026-12-02, M4: key lookups under way at once from one address (LoginLimiter.reserve). A parallel
 * burst of bad keys used to reach the database once per request before the first failure counted; now at most this
 * many, then 429 retry in 1 s until they settle (and once they fail, BAD_KEY_MAX closes the window). Above the bad-key
 * limit so several good agents behind one address are rarely held up.
 */
export const KEY_LOOKUPS_AT_ONCE = 32;

/** A key's last-used time is written at most once a minute (the address whenever it changes). */
export const LAST_USED_EVERY_MS = 60_000;

const KEY_ANYWHERE = new RegExp(AGENT_KEY_ANYWHERE.source, "g"); // shared with the message-body rule
const LOOPBACK = ["127.0.0.0/8", "::1"];

// ---------------------------------------------------------------- a key in a URL

/** Decode only ASCII escapes (%00-%7F), one escape at a time, so a malformed or multi-byte escape elsewhere can't stop it. */
const decodeAsciiEscapes = (s: string) => s.replace(/%([0-7][0-9a-fA-F])/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));

/**
 * Every key-shaped token anywhere in the URL, path and query alike: raw, and percent-decoded up to three times (a key
 * is ASCII, so ASCII escapes are all that matter, and a double-encoded "%255F" is caught). Empty for almost every
 * request. Repair (review finding): this scanned only the query, so a key in a path segment was logged and stayed live.
 */
export function keysInUrl(url: string): string[] {
  if (!url.includes("cmn") && !/%[0-7]/.test(url)) return [];
  const found = new Set<string>();
  let text = url;
  for (let pass = 0; pass < 4; pass++) {
    for (const k of text.match(KEY_ANYWHERE) ?? []) found.add(k);
    const next = decodeAsciiEscapes(text);
    if (next === text) break;
    text = next;
  }
  return [...found];
}

/**
 * Outside review 2026-12-02, H7: the most distinct key-shaped tokens one URL gets looked up. A URL can hold a couple of
 * hundred of them, and before this every one went into the lookup's IN (...) list, on any route, unauthenticated.
 * A real leak is one key, so eight is plenty; a live key placed behind eight others is refused (the 400 is the same)
 * but not revoked by that request.
 */
export const URL_KEYS_LOOKED_UP = 8;

/**
 * A key that travelled in a URL sits in proxy and browser logs now, so it is dead: each live one is revoked (key
 * columns nulled, only if it is still that agent's current key) and audited `agent.key.revoke` as the agent, target
 * `agent:<id>`. Neither the key nor the URL is written anywhere. One lookup query however many tokens the URL holds.
 * H7 (outside review 2026-12-02): only the first URL_KEYS_LOOKED_UP distinct tokens are looked up, and with `badKeys`
 * (the bearer path's limiter; both callers pass the app's one) a URL whose tokens matched no live key counts as one bad
 * key for `ip`, and once that IP is over the limit nothing is looked up at all. The caller refuses the request either
 * way; this only decides whether the database is asked.
 */
export async function revokeLeakedKeys(
  db: Db, keys: string[], ip: string, bus?: EventBus, badKeys?: LoginLimiter, clock: Clocked = {},
): Promise<number> {
  // Outside review 2026-12-02, M4: reserved before the lookup, counted when it matched nothing (as the bearer path).
  if (badKeys && !badKeys.reserve(ip, KEY_LOOKUPS_AT_ONCE).allowed) return 0;
  let found: Awaited<ReturnType<typeof findAgentsByKeys>> = [];
  try {
    found = await findAgentsByKeys(db, [...new Set(keys)].slice(0, URL_KEYS_LOOKED_UP));
    badKeys?.settle(ip, !found.length);
  } catch (e) {
    badKeys?.settle(ip, false);
    throw e;
  }
  let revoked = 0;
  for (const { row } of found) {
    if (!row.keyHash) continue;
    const done = await db.transaction(async (tx) => {
      const [hit] = await tx
        .update(agents)
        .set({ ...NO_KEY_COLUMNS })
        .where(and(eq(agents.id, row.id), eq(agents.keyHash, row.keyHash!)))
        .returning({ id: agents.id });
      if (!hit) return false; // rotated or revoked meanwhile: the leaked key was already dead
      await audit(tx, clock, { type: "agent", id: row.id }, "agent.key.revoke", { ip }, undefined, `agent:${row.id}`);
      // MCP OAuth (2026-12-17): a key that died takes the agent's OAuth grants with it, as a rotate or revoke does.
      await revokeAgentGrants(tx, clock, { type: "agent", id: row.id }, row.id, { ip });
      return true;
    });
    if (!done) continue;
    revoked++;
    // A4a: sockets opened with the leaked key close (4401), after commit, best-effort like every live event.
    try {
      await bus?.publishAgentAccess({ agentId: row.id, reason: "key" });
    } catch { /* the key is dead in the database either way: the next upgrade is 401 */ }
  }
  return revoked;
}

// ---------------------------------------------------------------- the bearer path

/**
 * A5b: requests the bearer path refused before an actor existed, for the ten-minute summary rows (audit/summaries.ts
 * reads it in onResponse): a wrong secret on a key prefix that belongs to a live agent, or a suspended agent's key.
 * Keyed by the request object, so it is gone with the request.
 */
export const authRefusals = new WeakMap<FastifyRequest, { agentId: string; why: "wrong_secret" | "wrong_address" | "suspended" }>();

/** Over TLS (directly, or per a trusted proxy's X-Forwarded-Proto), or loopback with no proxy in between. */
export function isSecureRequest(req: FastifyRequest): boolean {
  if (req.protocol === "https") return true;
  const peer = req.raw.socket?.remoteAddress ?? "";
  return req.headers["x-forwarded-for"] === undefined && ipAllowed(peer, LOOPBACK);
}

/** The paths where x-api-key is a credential: /mcp only (mcp/routes.ts MCP_PATH; mcp.test.ts pins the two together). */
export const API_KEY_HEADER_PATHS: ReadonlySet<string> = new Set(["/mcp"]);

/**
 * x-api-key (2026-12-02): Claude's apps offer a "Request headers" box for a remote MCP server, and their page names
 * x-api-key, so on /mcp the key may come there instead of in Authorization: Bearer. The same checks, limits, audit and
 * never-logged rule (app.ts LOG_REDACT) as the bearer: authenticateAgent takes it. Anywhere else the header is nothing
 * (ignored, not a credential). A header sent twice arrives joined by ", " and is no key shape: the one 401.
 */
export function mcpApiKey(req: FastifyRequest): string | undefined {
  if (!API_KEY_HEADER_PATHS.has(req.routeOptions.url ?? "")) return undefined;
  const v = req.headers["x-api-key"];
  if (v === undefined) return undefined;
  return (Array.isArray(v) ? v.join(", ") : v).trim();
}

export interface AgentAuthDeps {
  db: Db;
  badKeys: LoginLimiter;
  /** PHASE3-SPEC C0a: the app clock (key last-used times, the new-address audit row); absent = the real time. */
  now?: Clock;
  /** A5a: every authenticated agent request is one call (callsPerAgentPerMin); absent = not counted (tests only). */
  limits?: AgentLimits;
  /** MCP OAuth (2026-12-17): on /mcp only, a bearer shaped as an OAuth access token is looked up as one (oauth/service.ts). */
  oauth?: boolean;
}

/**
 * Any request carrying an Authorization header comes here, never to the cookie. In order (PHASE2-SPEC A1b):
 * session cookie too -> 400; too many bad keys from this IP -> 429; not "Bearer <key shape>" -> 401, no lookup;
 * plain HTTP -> 400 (loopback with no X-Forwarded-For excepted); unknown, wrong, revoked, deleted or outside
 * allowed_cidrs -> the same 401; suspended -> 403. Then the actor is the agent (X-Commons is waived only now: a
 * cross-site page can't set Authorization without a preflight we never grant), the key's use is recorded, and a route
 * not flagged `agents: true` is 403. Returns the reply when it answered, undefined to let the request through.
 * `apiKey` (mcpApiKey, /mcp only): the key from x-api-key, taken exactly like a bearer's; with an Authorization header
 * too, the two must hold the same key (else 400 TWO_KEYS, before any lookup).
 */
export async function authenticateAgent(deps: AgentAuthDeps, req: FastifyRequest, reply: FastifyReply, apiKey?: string) {
  if (req.cookies[SESSION_COOKIE] !== undefined) return reply.code(400).send({ error: BOTH_CREDENTIALS });
  const ip = req.ip;
  // Outside review 2026-12-02, M4: the try is reserved before the lookup and counted when it turns out bad (settle), so
  // a parallel burst gets at most KEY_LOOKUPS_AT_ONCE lookups under way at once from one address, not one each.
  const gate = deps.badKeys.reserve(ip, KEY_LOOKUPS_AT_ONCE);
  if (!gate.allowed) {
    // Repair (2026-12-02): retryAfter in the body too, A5a's one 429 shape.
    return reply.code(429).header("retry-after", String(gate.retryAfterSec)).send({ error: TOO_MANY_BAD_KEYS, retryAfter: gate.retryAfterSec });
  }
  let failed = false;
  try {
    // Key expiry (2026-12-22): an expired key is a dead key too (counted), with its own words.
    return await checkAgentKey(deps, req, reply, ip, (body: object = { error: INVALID_KEY }) => {
      failed = true;
      return reply.code(401).send(body);
    }, apiKey);
  } finally {
    deps.badKeys.settle(ip, failed);
  }
}

/**
 * authenticateAgent's checks after the bad-key gate; `bad` answers 401 (the one INVALID_KEY unless given another body)
 * and marks the try as a bad key.
 */
type Bad = (body?: object) => FastifyReply;
async function checkAgentKey(
  deps: AgentAuthDeps, req: FastifyRequest, reply: FastifyReply, ip: string, bad: Bad, apiKey?: string,
) {
  const header = req.headers.authorization;

  // The key: the bearer's, or (on /mcp only, mcpApiKey) x-api-key's. Both with different keys is 400, before any lookup.
  let key: string;
  if (header !== undefined) {
    const m = /^bearer +(\S+) *$/i.exec(header);
    if (apiKey !== undefined && apiKey !== m?.[1]) return reply.code(400).send({ error: TWO_KEYS });
    // MCP OAuth (2026-12-17): with the flag on, an access token on /mcp (the one resource it is issued for) takes its own
    // lookup; every check after it is the key's. Anywhere else it is no key shape: the one 401.
    if (m && apiKey === undefined && deps.oauth && API_KEY_HEADER_PATHS.has(req.routeOptions.url ?? "") && looksLikeAccessToken(m[1])) {
      return checkAccessToken(deps, req, reply, ip, bad, m[1]);
    }
    if (!m || !looksLikeKey(m[1])) return bad();
    key = m[1];
  } else {
    if (apiKey === undefined || !looksLikeKey(apiKey)) return bad();
    key = apiKey;
  }
  if (!isSecureRequest(req)) return reply.code(400).send({ error: USE_HTTPS });
  const { row, prefixOf } = await lookupKey(deps.db, key);
  // A5b: a wrong secret on a real (live) prefix is marked for the ten-minute agent.auth.failed row (audit/summaries.ts);
  // the answer stays the one 401 every failure gets.
  if (!row && prefixOf) authRefusals.set(req, { agentId: prefixOf, why: "wrong_secret" });
  if (!row || row.status === "deleted") return bad();
  if (!ipAllowed(ip, row.allowedCidrs)) {
    // Repair (2026-12-02): the right key from an address the owner didn't pin is the case the pin exists for, so it is
    // counted (agent.auth.failed, with the address) like a wrong secret; the answer is the same 401.
    authRefusals.set(req, { agentId: row.id, why: "wrong_address" });
    return bad();
  }
  // Key expiry (2026-12-22): after the hash and the pin (only the key's holder, from an allowed address, hears it), before
  // suspension (a dead key says nothing of its agent's standing). On the app clock.
  if (keyExpired(row, msOf({ now: deps.now }))) return bad(keyExpiredBody(row.keyExpiresAt!));
  if (row.status !== "active") {
    authRefusals.set(req, { agentId: row.id, why: "suspended" }); // A5b: counted as agent.denied 403
    // Repair (2026-12-02): a suspended key's tries spend its calls too (300 a minute, then 429), so it can't send
    // unlimited lookups and summary keys.
    deps.limits?.call(row.id);
    return reply.code(403).send({ error: AGENT_SUSPENDED });
  }

  req.actor = { type: "agent", id: row.id };
  req.user = null;
  req.sessionId = null;
  req.sessionExpiresAt = null;
  req.agentKeyExpiresAt = row.keyExpiresAt ?? null; // key expiry: the socket and the wait stop at it
  // Test crew run 2, bug 2: core/edge.ts runs this once a write's body is in. A key rotated, revoked or deleted, an
  // address dropped from allowed_cidrs, or a suspension while the body was on its way answers what this hook would
  // answer now. Not counted as a bad bearer: the key was good when the request began.
  req.reauth = async () => {
    const again = await findAgentByKey(deps.db, key);
    if (!again || again.id !== row.id || again.status === "deleted" || !ipAllowed(ip, again.allowedCidrs)) {
      throw new HttpError(401, INVALID_KEY);
    }
    // Key expiry (2026-12-22): a key that reached its end while the body, the socket or the wait was open.
    if (keyExpired(again, msOf({ now: deps.now }))) {
      const { error, ...rest } = keyExpiredBody(again.keyExpiresAt!);
      throw new HttpError(401, error, undefined, rest);
    }
    if (again.status !== "active") throw new HttpError(403, AGENT_SUSPENDED);
  };
  await touchKey(deps.db, row, ip, deps);
  // A5a: one call, counted before the route check so probing people's routes costs calls too. Over the limit this
  // throws RateLimitError, which the one error handler (core/edge.ts) answers 429 { error, retryAfter } + Retry-After.
  deps.limits?.call(row.id);
  if (req.routeOptions.config?.agents !== true) {
    // Test crew run 3 (UX 24): a request that matched no route is either a wrong verb on a real path (405 + Allow, the
    // methods an agent may use there) or an address that doesn't exist (still 403, worded for both cases). A real route
    // for people only keeps its sentence.
    if (req.routeOptions.url === undefined) {
      const allow = req.server.routeTable?.methodsFor((req.url ?? "").split("?")[0], true) ?? [];
      if (allow.length) return reply.code(405).header("allow", allow.join(", ")).send({ error: wrongMethod(req.method, allow) });
      return reply.code(403).send({ error: NO_AGENT_ROUTE });
    }
    return reply.code(403).send({ error: NOT_FOR_AGENTS });
  }
}

/**
 * MCP OAuth (2026-12-17): the bearer path for an OAuth access token, in the key's order and with the key's answers: plain
 * HTTP 400, unknown, expired, revoked, deleted or outside allowed_cidrs the one 401 (counted by the bad-key limiter),
 * suspended 403; then the actor is exactly the grant's agent, req.reauth re-reads the token, one call is counted.
 * Last use goes on the grant (the owner's list shows it), not on the key's columns.
 */
async function checkAccessToken(
  deps: AgentAuthDeps, req: FastifyRequest, reply: FastifyReply, ip: string, bad: Bad, token: string,
) {
  if (!isSecureRequest(req)) return reply.code(400).send({ error: USE_HTTPS });
  const clock = { now: deps.now };
  const hit = await resolveAccessToken(deps.db, token, msOf(clock));
  if (!hit || hit.agent.status === "deleted") return bad();
  const row = hit.agent;
  if (!ipAllowed(ip, row.allowedCidrs)) {
    authRefusals.set(req, { agentId: row.id, why: "wrong_address" });
    return bad();
  }
  // Key expiry meets OAuth (2026-12-22, the lead's decision): from the agent's key end on, its sign-ins stop too. Read at
  // use on the app clock. An agent with no end, or no key, is untouched here.
  if (keyEnded(row, msOf(clock))) return bad(oauthKeyEndedBody(row.keyExpiresAt!));
  if (row.status !== "active") {
    authRefusals.set(req, { agentId: row.id, why: "suspended" });
    deps.limits?.call(row.id);
    return reply.code(403).send({ error: AGENT_SUSPENDED });
  }
  req.actor = { type: "agent", id: row.id };
  req.user = null;
  req.sessionId = null;
  req.sessionExpiresAt = null;
  // The key's end, so a wait still open on this token ends at it (chat/wait.ts); the token's own hour is its own.
  req.agentKeyExpiresAt = row.keyHash ? row.keyExpiresAt ?? null : null;
  req.reauth = async () => {
    const again = await resolveAccessToken(deps.db, token, msOf(clock));
    if (!again || again.agent.id !== row.id || again.agent.status === "deleted" || !ipAllowed(ip, again.agent.allowedCidrs)) {
      throw new HttpError(401, INVALID_KEY);
    }
    if (keyEnded(again.agent, msOf(clock))) {
      const { error, ...rest } = oauthKeyEndedBody(again.agent.keyExpiresAt!);
      throw new HttpError(401, error, undefined, rest);
    }
    if (again.agent.status !== "active") throw new HttpError(403, AGENT_SUSPENDED);
  };
  await touchGrant(deps.db, clock, hit.grant, ip);
  deps.limits?.call(row.id);
  if (req.routeOptions.config?.agents !== true) return reply.code(403).send({ error: NOT_FOR_AGENTS });
}

/** Run 3 (UX 24): a wrong verb on a path an agent may use with another. */
export const wrongMethod = (method: string, allow: string[]) =>
  `This path takes ${allow.join(", ")} from an agent, not ${method}`;
/** Run 3 (UX 24): no route answers this method and path for an agent (it was NOT_FOR_AGENTS, which read as forbidden). */
export const NO_AGENT_ROUTE = "Agents can't use this route, or it doesn't exist: check the method and the path";

/**
 * Last used time (at most once a minute) and address (whenever it changes). The first use of this key from an
 * address it hasn't been used from writes `agent.key.new_ip` (actor the agent). "Used from" is read from those audit
 * rows since the key was made, so a rotated key starts fresh and an agent moving between two known machines writes
 * nothing. Guarded on the key hash, so a rotate landing meanwhile isn't stamped with the old key's use.
 */
async function touchKey(db: Db, row: AgentRow, ip: string, clock: Clocked): Promise<void> {
  const actor: Actor = { type: "agent", id: row.id };
  const sameKey = and(eq(agents.id, row.id), eq(agents.keyHash, row.keyHash!));
  if (row.keyLastUsedIp !== ip) {
    const [moved] = await db
      .update(agents)
      .set({ keyLastUsedIp: ip, keyLastUsedAt: stamp(clock) })
      .where(and(sameKey, sql`${agents.keyLastUsedIp} is distinct from ${ip}`))
      .returning({ id: agents.id });
    if (!moved) return; // a concurrent request from this address already recorded it
    const since = row.keyCreatedAt ?? row.createdAt;
    const [seen] = await db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(and(
        eq(auditLog.actorType, "agent"), eq(auditLog.actorId, row.id), eq(auditLog.action, "agent.key.new_ip"),
        eq(auditLog.ip, ip), gte(auditLog.at, since),
      ))
      .limit(1);
    if (!seen) await audit(db, clock, actor, "agent.key.new_ip", { ip }, undefined, `agent:${row.id}`);
    return;
  }
  if (!row.keyLastUsedAt || msOf(clock) - row.keyLastUsedAt.getTime() >= LAST_USED_EVERY_MS) {
    await db.update(agents).set({ keyLastUsedAt: stamp(clock) }).where(sameKey);
  }
}

// ---------------------------------------------------------------- TRUST_PROXY

/**
 * TRUST_PROXY = the reverse proxy's address or CIDR, comma-separated ("172.31.88.10", "10.0.0.0/8,::1"). Unset or
 * empty = trust no proxy. "1"/"true" are refused: Fastify's `trustProxy: true` believes any X-Forwarded-For, so any
 * client could pick its own req.ip and step around allowed_cidrs and every per-IP limit.
 */
export function trustProxyFromEnv(value: string | undefined): string[] | false {
  const v = (value ?? "").trim();
  if (!v) return false;
  try {
    return normalizeCidrs(v.split(",").map((s) => s.trim()).filter(Boolean));
  } catch {
    throw new Error(`TRUST_PROXY must be the proxy's address or CIDR (comma-separated), not ${JSON.stringify(v.slice(0, 40))}`);
  }
}
