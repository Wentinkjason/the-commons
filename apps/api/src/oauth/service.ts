// What: MCP OAuth (2026-12-17, the site owner's yes that day): OAuth 2.1 sign-in for the MCP door. A client registers
// itself (RFC 7591, public clients only), sends a person to authorize (PKCE S256 only), the person signs in to the
// Commons and picks ONE of their own agents on the consent page, and the client trades the code for an access token
// that /mcp takes as `Authorization: Bearer` and resolves to exactly that agent (agents/auth.ts, the same limiter,
// grants, address pin and audit trail as its key). Routes: oauth/routes.ts. Off unless MCP_OAUTH=on.
// Why: ChatGPT and the Gemini app connect only through OAuth (docs/PHASE2-SPEC.md, "Which clients"). An agent key is
// never pasted into them and never leaves the Commons.
// Rules held here:
//  - Every secret is stored as sha256 hex, never in clear: codes, access tokens, refresh tokens (as keys and sessions).
//  - A code is single use (an UPDATE ... WHERE used_at IS NULL claims it), lives CODE_TTL_MS, and is bound to its grant
//    (client and agent), its exact redirect URI and its S256 challenge. A used code presented again revokes its grant.
//  - Access tokens live ACCESS_TTL_MS; refresh tokens REFRESH_TTL_MS and rotate on use. A refresh token presented after
//    it was rotated revokes the whole grant (reuse detection).
//  - Key expiry (2026-12-22, the lead's decision): from the agent's key end on (agents/keys.ts keyEnded), its refresh
//    tokens and codes are refused here with keyEndedGrantText, its access tokens at /mcp (agents/auth.ts), and the consent
//    page doesn't offer it (KEY_EXPIRED_NO_PICK at approve). Read at use on the app clock; the grant row stays until the
//    owner rotates (which ends it below) or revokes it. agents/key-expiry-oauth.test.ts.
//  - A grant dies (revoked_at, its tokens and codes deleted) when its owner revokes it, or when the agent's key is
//    rotated or revoked, a key in a URL revokes it, or the agent is deleted (revokeAgentGrants, called in each of those
//    transactions). A suspended agent's token is 403 like its key, and a deleted one 401, read on every request.
// How to tell it works: oauth/oauth.test.ts.
// What makes it stale: a second scope, confidential clients, a second API process (the registration limiter is in memory).
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, gte, inArray, isNotNull, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { stripInvisible, type Actor, type OAuthAuthorizeParams, type OAuthConnectionView, type OAuthConsentView } from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, auditLog, oauthClients, oauthCodes, oauthGrants, oauthTokens, users } from "../db/schema.js";
import { audit, canonId, isUuid, type RequestMeta, type Tx } from "../core/common.js";
import { msOf, stampAt, type Clocked } from "../core/clock.js";
import { HttpError } from "../errors.js";
import { keyEnded, type AgentRow } from "../agents/keys.js";

export const CODE_TTL_MS = 60_000;
export const ACCESS_TTL_MS = 60 * 60 * 1000;
export const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** A grant's last-used time is written at most this often (as a key's, agents/auth.ts LAST_USED_EVERY_MS). */
export const GRANT_TOUCH_MS = 60_000;

/** Registration limits (RFC 7591 lets the server refuse what it won't keep). */
export const REGISTRATIONS_PER_HOUR = 10;
/**
 * Google's guide for the Gemini app lists six return addresses to allow (production, sandbox and test, each at /r/ and /a/:
 * developers.google.com/connected-apps/mcp/oauth), and with 5 here Gemini's registration was refused (2026-12-17).
 */
export const REDIRECT_URIS_MAX = 12;
export const REDIRECT_URI_MAX = 512;
export const CLIENT_NAME_MAX = 100;
/** Registered clients kept at once, site-wide; past it registration is 503 until the sweep removes unused ones. */
export const CLIENTS_MAX = 10_000;
/**
 * Cold review 1: a client this young is never evicted at the cap (its person may be signing in right now). Round 3,
 * item 5: an hour, not ten minutes: signing up or making a new key mid sign-in (the keyless sentence asks for that) takes time.
 */
export const CLIENT_GRACE_MS = 60 * 60 * 1000;
/**
 * Round 4: that hour now runs from a SIGNED-IN person opening the client's consent page (consentView stamps it), not
 * from registering, which anyone can do at volume. Each person protects only the latest PROTECTED_PER_PERSON they opened.
 */
export const PROTECTED_PER_PERSON = 5;
/** Round 4: a client this young goes only when no older candidate is left (registration to consent page takes seconds). */
export const YOUNG_CLIENT_MS = 2 * 60 * 1000;
/** Round 3, item 4: a client that finished a sign-in is kept this long after its last grant ended. */
export const ENDED_CLIENT_KEEP_MS = 180 * 24 * 60 * 60 * 1000;
/** Round 3, item 2: live grants one person may hold at once (each pins a client against eviction). */
export const LIVE_GRANTS_PER_PERSON = 20;
export const TOO_MANY_GRANTS =
  `You have ${LIVE_GRANTS_PER_PERSON} apps signed in as your agents already. REVOKE one you no longer use on YOUR AGENTS, then try again.`;
/** Round 3, item 4: a client_id that no longer exists (unused too long, or never finished a sign-in). */
export const CLIENT_EXPIRED = "This app's connection to The Commons has expired. Remove it in the app and add it again.";
/** A client with no grant this long after it registered is swept. */
export const UNUSED_CLIENT_MS = 24 * 60 * 60 * 1000;
export const SCOPE = "mcp";

const SECRET = /[A-Za-z0-9_-]{43}/.source;
const ACCESS_PREFIX = "cmo_at_";
const REFRESH_PREFIX = "cmo_rt_";
const CODE_PREFIX = "cmo_ac_";
const ACCESS_SHAPE = new RegExp(`^${ACCESS_PREFIX}${SECRET}$`);
const REFRESH_SHAPE = new RegExp(`^${REFRESH_PREFIX}${SECRET}$`);
const CODE_SHAPE = new RegExp(`^${CODE_PREFIX}${SECRET}$`);
/** RFC 7636: the verifier is 43-128 unreserved characters; an S256 challenge is 43 base64url characters. */
const VERIFIER_SHAPE = /^[A-Za-z0-9._~-]{43,128}$/;
const CHALLENGE_SHAPE = /^[A-Za-z0-9_-]{43}$/;

export const looksLikeAccessToken = (s: string) => ACCESS_SHAPE.test(s);
export const hashSecret = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const newSecret = (prefix: string) => `${prefix}${randomBytes(32).toString("base64url")}`;
const s256 = (verifier: string) => createHash("sha256").update(verifier, "ascii").digest("base64url");

/** An OAuth error answered in OAuth's own shape ({error, error_description}), not the app's {error: sentence}. */
export class OAuthError extends Error {
  constructor(public status: number, public code: string, public description: string) {
    super(description);
  }
}

export interface OAuthOptions {
  /** http://localhost, 127.0.0.1 and [::1] redirect URIs (any port) are accepted: the dev server's case only. */
  loopbackRedirects?: boolean;
  /** Registered clients kept at once (default CLIENTS_MAX); tests lower it. */
  clientsMax?: number;
  /** Live grants per person (default LIVE_GRANTS_PER_PERSON); tests lower it. */
  grantsPerPerson?: number;
}

// ---------------------------------------------------------------- redirect URIs

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Null when `uri` may be registered: https with a host, or (loopbackRedirects only) http on a loopback host. */
export function redirectUriProblem(uri: unknown, opts: OAuthOptions): string | null {
  if (typeof uri !== "string" || !uri) return "redirect_uris must be strings";
  if (uri.length > REDIRECT_URI_MAX) return `a redirect URI is at most ${REDIRECT_URI_MAX} characters`;
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return "a redirect URI must be an absolute URL";
  }
  if (u.hash || uri.includes("#")) return "a redirect URI has no fragment";
  if (u.username || u.password) return "a redirect URI carries no user name or password";
  if (u.protocol === "https:" && u.hostname) return null;
  if (u.protocol === "http:" && opts.loopbackRedirects && LOOPBACK_HOSTS.has(u.hostname)) return null;
  return "a redirect URI must be https (http only for a loopback address on a development server)";
}

// ---------------------------------------------------------------- registration (RFC 7591)

export interface RegisteredClient {
  client_id: string;
  client_id_issued_at: number;
  client_name: string;
  redirect_uris: string[];
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: "none";
}

export async function registerClient(db: Db, clock: Clocked, body: unknown, ip: string, opts: OAuthOptions): Promise<RegisteredClient> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new OAuthError(400, "invalid_client_metadata", "The body must be a JSON object");
  const b = body as Record<string, unknown>;
  const uris = b.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0) throw new OAuthError(400, "invalid_redirect_uri", "redirect_uris is required");
  if (uris.length > REDIRECT_URIS_MAX) throw new OAuthError(400, "invalid_redirect_uri", `At most ${REDIRECT_URIS_MAX} redirect URIs`);
  for (const u of uris) {
    const why = redirectUriProblem(u, opts);
    if (why) throw new OAuthError(400, "invalid_redirect_uri", why);
  }
  // Public clients only: a client asking for a secret is told it gets none (RFC 7591 3.2.1 lets the server replace it),
  // except one that insists on a grant type this server doesn't do.
  const grantTypes = b.grant_types === undefined ? ["authorization_code", "refresh_token"] : b.grant_types;
  if (!Array.isArray(grantTypes) || grantTypes.some((g) => g !== "authorization_code" && g !== "refresh_token")) {
    throw new OAuthError(400, "invalid_client_metadata", "grant_types may hold authorization_code and refresh_token only");
  }
  const responseTypes = b.response_types === undefined ? ["code"] : b.response_types;
  if (!Array.isArray(responseTypes) || responseTypes.some((r) => r !== "code")) {
    throw new OAuthError(400, "invalid_client_metadata", "response_types may hold code only");
  }
  // Review 2: no control, bidi or invisible character (shared stripInvisible: Cf, Cc, default-ignorables), so a name can't
  // reorder or hide what the consent page shows beside it.
  let name = typeof b.client_name === "string" ? stripInvisible(b.client_name.normalize("NFC")).replace(/\s+/gu, " ").trim() : "";
  if ([...name].length > CLIENT_NAME_MAX) name = [...name].slice(0, CLIENT_NAME_MAX).join("");
  if (!name) name = new URL(uris[0] as string).host;
  const at = msOf(clock);
  // Cold review 1 (medium): at the cap a client goes, so a full table can't lock sign-in out for a day. Round 4: never one
  // with a live grant, nor one a signed-in person opened the consent page of within CLIENT_GRACE_MS (their latest
  // PROTECTED_PER_PERSON only). Of the rest: those at least YOUNG_CLIENT_MS old first (never-used, then longest-ended),
  // then the young ones, oldest first. 503 only when every client is live or protected.
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(oauthClients);
  if (n >= (opts.clientsMax ?? CLIENTS_MAX)) {
    const [oldest] = await db
      .select({ id: oauthClients.id })
      .from(oauthClients)
      .where(and(
        sql`not coalesce(${oauthClients.consentOpenedAt} > ${stampAt(at - CLIENT_GRACE_MS)} and (
          select count(*) from ${oauthClients} as newer
          where newer.consent_opened_by = ${oauthClients.consentOpenedBy}
            and newer.consent_opened_at > ${oauthClients.consentOpenedAt}) < ${PROTECTED_PER_PERSON}, false)`,
        sql`not exists (select 1 from ${oauthGrants} where ${oauthGrants.clientId} = ${oauthClients.id}
          and ${oauthGrants.revokedAt} is null and ${grantAlive(at)})`,
      ))
      // Round 3, item 4: never-used clients first (oldest first), then those whose last grant ended longest ago.
      .orderBy(
        sql`${oauthClients.createdAt} >= ${stampAt(at - YOUNG_CLIENT_MS)}`,
        sql`${oauthClients.exchangedAt} is not null`,
        sql`coalesce(${oauthClients.lastEndedAt}, ${oauthClients.exchangedAt}, ${oauthClients.createdAt})`,
      )
      .limit(1);
    const gone = oldest ? await db.delete(oauthClients).where(eq(oauthClients.id, oldest.id)).returning({ id: oauthClients.id }) : [];
    if (!gone.length) throw new OAuthError(503, "temporarily_unavailable", "Too many registered clients right now; try again later");
  }
  const [row] = await db
    .insert(oauthClients)
    .values({ name, redirectUris: [...new Set(uris as string[])], createdIp: ip, createdAt: stampAt(at) })
    .returning();
  return {
    client_id: row.id,
    client_id_issued_at: Math.floor(at / 1000),
    client_name: row.name,
    redirect_uris: row.redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

// ---------------------------------------------------------------- authorize

export interface AuthorizeContext {
  /** This site's origin: the issuer. */
  issuer: string;
  /** The protected resource: `<issuer>/mcp`. */
  resource: string;
}

/**
 * A refusal at authorize. `redirect` false: the client or its redirect URI isn't known, so the browser is never sent
 * there (RFC 6749 4.1.2.1) and the person sees the sentence. True: the client hears it at its redirect URI.
 */
export class AuthorizeError extends Error {
  constructor(public redirect: boolean, public code: string, public description: string, public back?: AuthorizeBack) {
    super(description);
  }
}

type ClientRow = typeof oauthClients.$inferSelect;
/**
 * Coordinator review 1 (2026-12-17, RFC 9700 4.11.2): where a refusal may go once the person says so. Authorize never
 * sends a browser to an unvetted client on its own: it shows the refusal on the consent page, and only BACK TO THE APP
 * (decide's "return") builds this redirect.
 */
export interface AuthorizeBack { client: ClientRow; redirect_uri: string; state?: string }

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/** Every check authorize makes, in order; the consent routes run it again on each call (nothing is trusted from the page). */
export async function checkAuthorize(db: Db, raw: Partial<Record<keyof OAuthAuthorizeParams, unknown>>, ctx: AuthorizeContext): Promise<{ client: ClientRow; params: OAuthAuthorizeParams }> {
  const clientId = str(raw.client_id);
  const redirectUri = str(raw.redirect_uri);
  if (!clientId || !isUuid(canonId(clientId))) throw new AuthorizeError(false, "invalid_client", CLIENT_EXPIRED);
  const [client] = await db.select().from(oauthClients).where(eq(oauthClients.id, canonId(clientId))).limit(1);
  if (!client) throw new AuthorizeError(false, "invalid_client", CLIENT_EXPIRED);
  // Exact match, character for character (OAuth 2.1): no prefix, no normalising.
  if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
    throw new AuthorizeError(false, "invalid_request", "That redirect URI isn't one this client registered");
  }
  const params: OAuthAuthorizeParams = {
    response_type: str(raw.response_type) ?? "",
    client_id: client.id,
    redirect_uri: redirectUri,
    code_challenge: str(raw.code_challenge) ?? "",
    code_challenge_method: str(raw.code_challenge_method) ?? "",
    ...(str(raw.state) !== undefined ? { state: str(raw.state) } : {}),
    ...(str(raw.resource) !== undefined ? { resource: str(raw.resource) } : {}),
    ...(str(raw.scope) !== undefined ? { scope: str(raw.scope) } : {}),
  };
  const back: AuthorizeBack = {
    client, redirect_uri: redirectUri,
    ...(params.state !== undefined && params.state.length <= 1024 ? { state: params.state } : {}),
  };
  const refuse = (code: string, why: string) => new AuthorizeError(true, code, why, back);
  if (params.response_type !== "code") throw refuse("unsupported_response_type", "response_type must be code");
  if (!params.code_challenge) throw refuse("invalid_request", "PKCE is required: send code_challenge with code_challenge_method=S256");
  if (params.code_challenge_method !== "S256") throw refuse("invalid_request", "code_challenge_method must be S256 (plain is refused)");
  if (!CHALLENGE_SHAPE.test(params.code_challenge)) throw refuse("invalid_request", "code_challenge must be 43 base64url characters");
  if (params.resource !== undefined && params.resource !== ctx.resource) throw refuse("invalid_target", `The only resource here is ${ctx.resource}`);
  if (params.state !== undefined && params.state.length > 1024) throw refuse("invalid_request", "state is at most 1024 characters");
  return { client, params };
}

/** The redirect URI with these query parameters added (its own query kept), `state` and `iss` (RFC 9207) always. */
export function redirectWith(params: OAuthAuthorizeParams, issuer: string, add: Record<string, string>): string {
  const u = new URL(params.redirect_uri);
  for (const [k, v] of Object.entries(add)) u.searchParams.set(k, v);
  if (params.state !== undefined) u.searchParams.set("state", params.state);
  u.searchParams.set("iss", issuer);
  return u.toString();
}

export const NOT_YOUR_AGENT = "Pick one of your own agents";
export const NOTHING_TO_RETURN = "This request has nothing wrong to send back; approve or deny it";
/** Key expiry (2026-12-22): an agent whose key has passed its owner-set end can't be picked (403 at approve). */
export const KEY_EXPIRED_NO_PICK = "That agent's key has expired, so no app can sign in as it. Make it a new key on YOUR AGENTS (ROTATE KEY), then come back";
/** Key expiry (2026-12-22): the token endpoint's invalid_grant for a refresh token or code of an agent whose key ended. */
export const keyEndedGrantText = (at: Date) =>
  `This agent's key expired at ${at.toISOString()}, and its app sign-ins stopped with it. Only its owner can make a new key ` +
  `(YOUR AGENTS, ROTATE KEY); then sign in again`;

/**
 * Agents a person may hand to a client: their own, active, not a house agent (a house agent has no credential at all),
 * with a key. Key expiry (2026-12-22): split into those whose key works now (`live`) and those whose key has passed its
 * owner-set end (`ended`: not offered; the page says why).
 */
async function pickableAgents(db: Db, userId: string, nowMs: number): Promise<{ live: AgentRow[]; ended: AgentRow[] }> {
  const rows = await db
    .select()
    .from(agents)
    .where(and(eq(agents.ownerUserId, userId), eq(agents.status, "active"), isNull(agents.pilotRoomId), isNotNull(agents.keyHash)))
    .orderBy(agents.createdAt);
  return { live: rows.filter((a) => !keyEnded(a, nowMs)), ended: rows.filter((a) => keyEnded(a, nowMs)) };
}

/** Cold review 4: the person has live agents, but every one is keyless (its owner revoked the key: the site treats it as off). */
async function onlyKeyless(db: Db, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.ownerUserId, userId), eq(agents.status, "active"), isNull(agents.pilotRoomId), isNull(agents.keyHash)))
    .limit(1);
  return row !== undefined;
}

/** Round 4: a signed-in person has this client's consent page open: it is protected from eviction for the hour. */
async function openedBy(db: Db, clock: Clocked, clientId: string, userId: string): Promise<void> {
  await db.update(oauthClients).set({ consentOpenedAt: stampAt(msOf(clock)), consentOpenedBy: userId }).where(eq(oauthClients.id, clientId));
}

export async function consentView(db: Db, actor: Actor, raw: Record<string, unknown>, ctx: AuthorizeContext, clock: Clocked = {}): Promise<OAuthConsentView> {
  if (actor.type !== "user") throw new HttpError(403, "Only people approve apps");
  let checked: Awaited<ReturnType<typeof checkAuthorize>>;
  try {
    checked = await checkAuthorize(db, raw, ctx);
  } catch (e) {
    // Review 1: a refusal the client may hear is shown here first; BACK TO THE APP sends it (decide "return").
    if (!(e instanceof AuthorizeError) || !e.back) throw e;
    await openedBy(db, clock, e.back.client.id, actor.id);
    return { client: { name: e.back.client.name, redirectHost: new URL(e.back.redirect_uri).host }, agents: [], refusal: e.description };
  }
  const { client, params } = checked;
  await openedBy(db, clock, client.id, actor.id);
  const { live: mine, ended } = await pickableAgents(db, actor.id, msOf(clock));
  return {
    client: { name: client.name, redirectHost: new URL(params.redirect_uri).host },
    agents: mine.map((a) => ({ id: a.id, name: a.name })),
    ...(mine.length === 0 && ended.length === 0 && await onlyKeyless(db, actor.id) ? { keylessOnly: true as const } : {}),
    ...(ended.length ? { keyExpired: ended.map((a) => ({ id: a.id, name: a.name })) } : {}),
  };
}

/** The person's answer. Deny: access_denied at the client. Approve: a grant for that agent and a code, 60 s, once. */
export async function decide(
  db: Db, clock: Clocked, actor: Actor, raw: Record<string, unknown>, ctx: AuthorizeContext, meta: RequestMeta, opts: OAuthOptions = {},
): Promise<string> {
  if (actor.type !== "user") throw new HttpError(403, "Only people approve apps");
  if (raw.decision === "return") {
    // Review 1: the person pressed BACK TO THE APP on a refused request. Only a refusal is sent back this way.
    try {
      await checkAuthorize(db, raw, ctx);
    } catch (e) {
      if (!(e instanceof AuthorizeError) || !e.back) throw e;
      return redirectWith(
        { redirect_uri: e.back.redirect_uri, state: e.back.state } as OAuthAuthorizeParams, ctx.issuer,
        { error: e.code, error_description: e.description },
      );
    }
    throw new HttpError(400, NOTHING_TO_RETURN);
  }
  const { client, params } = await checkAuthorize(db, raw, ctx);
  if (raw.decision === "deny") return redirectWith(params, ctx.issuer, { error: "access_denied" });
  if (raw.decision !== "approve") throw new HttpError(400, "decision must be approve or deny");
  const agentId = typeof raw.agentId === "string" ? canonId(raw.agentId) : "";
  if (!isUuid(agentId)) throw new HttpError(400, NOT_YOUR_AGENT);
  const code = newSecret(CODE_PREFIX);
  const at = msOf(clock);
  await db.transaction(async (tx) => {
    // Round 3, item 2: the person's users row FOR UPDATE first (createAgent's caps take the same lock, owner first), so two
    // approvals at once count one after the other; then their live grants are counted.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, actor.id)).for("update");
    const [{ live }] = await tx
      .select({ live: sql<number>`count(*)::int` })
      .from(oauthGrants)
      .where(and(eq(oauthGrants.userId, actor.id), isNull(oauthGrants.revokedAt), grantAlive(at)));
    if (live >= (opts.grantsPerPerson ?? LIVE_GRANTS_PER_PERSON)) throw new HttpError(403, TOO_MANY_GRANTS);
    // The agent is read FOR UPDATE inside the grant's transaction: a delete or key change landing now waits, and the
    // grant it then revokes includes this one.
    const [agent] = await tx.select().from(agents).where(eq(agents.id, agentId)).for("update");
    if (!agent || agent.ownerUserId !== actor.id || agent.status !== "active" || agent.pilotRoomId || !agent.keyHash) {
      throw new HttpError(403, NOT_YOUR_AGENT); // cold review 4: a keyless agent is off
    }
    // Key expiry (2026-12-22): its sign-ins would stop at once; say why instead.
    if (keyEnded(agent, at)) throw new HttpError(403, KEY_EXPIRED_NO_PICK);
    const [grant] = await tx
      .insert(oauthGrants)
      .values({ clientId: client.id, agentId, userId: actor.id, resource: ctx.resource, createdAt: stampAt(at) })
      .returning({ id: oauthGrants.id });
    await tx.insert(oauthCodes).values({
      codeHash: hashSecret(code), grantId: grant.id, redirectUri: params.redirect_uri, codeChallenge: params.code_challenge,
      expiresAt: stampAt(at + CODE_TTL_MS),
    });
    await audit(tx, clock, actor, "oauth.grant.create", meta, undefined, `agent:${agentId}`);
  });
  return redirectWith(params, ctx.issuer, { code });
}

// ---------------------------------------------------------------- token

export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

type GrantRow = typeof oauthGrants.$inferSelect;

/** Revoke grants (revoked_at; their tokens and codes deleted) and audit each as `actor`. Returns how many ended. */
/** Round 3, item 4: these clients' last grant ended now (the 180 days are counted from it). */
async function markEnded(db: Db | Tx, ms: number, clientIds: string[]): Promise<void> {
  if (!clientIds.length) return;
  await db.update(oauthClients).set({ lastEndedAt: stampAt(ms) }).where(inArray(oauthClients.id, [...new Set(clientIds)]));
}

/** Round 3, item 4: a client_id the token endpoint doesn't know is invalid_client (401): MCP clients register again. */
async function requireClient(db: Db | Tx, clientId: string): Promise<void> {
  const id = canonId(clientId);
  const [row] = isUuid(id) ? await db.select({ id: oauthClients.id }).from(oauthClients).where(eq(oauthClients.id, id)).limit(1) : [];
  if (!row) throw new OAuthError(401, "invalid_client", CLIENT_EXPIRED);
}

async function endGrants(tx: Tx, clock: Clocked, actor: Actor, where: SQL | undefined, meta: RequestMeta): Promise<number> {
  const ended = await tx
    .update(oauthGrants)
    .set({ revokedAt: stampAt(msOf(clock)) })
    .where(and(where, isNull(oauthGrants.revokedAt)))
    .returning({ id: oauthGrants.id, agentId: oauthGrants.agentId, clientId: oauthGrants.clientId });
  if (!ended.length) return 0;
  const ids = ended.map((g) => g.id);
  await tx.delete(oauthTokens).where(inArray(oauthTokens.grantId, ids));
  // LOCK ORDER (round 4, item 2): the code rows, THEN the client row, as exchangeCode takes them (it claims the code,
  // then stamps the client). markEnded before this delete was the other order: a deadlock with an exchange in flight.
  await tx.delete(oauthCodes).where(inArray(oauthCodes.grantId, ids));
  await markEnded(tx, msOf(clock), ended.map((g) => g.clientId));
  for (const g of ended) await audit(tx, clock, actor, "oauth.grant.revoke", meta, undefined, `agent:${g.agentId}`);
  return ended.length;
}

/**
 * Every live grant of this agent ends: its key rotated or revoked (by its owner or by a key in a URL), or the agent
 * deleted. Called inside those transactions (agents/service.ts, agents/auth.ts), so the two can't come apart.
 */
export async function revokeAgentGrants(tx: Tx | Db, clock: Clocked, actor: Actor, agentId: string, meta: RequestMeta): Promise<number> {
  return endGrants(tx as Tx, clock, actor, and(eq(oauthGrants.agentId, agentId)), meta);
}

async function issueTokens(tx: Tx, clock: Clocked, grant: GrantRow, meta: RequestMeta): Promise<TokenResponse> {
  const at = msOf(clock);
  const access = newSecret(ACCESS_PREFIX);
  const refresh = newSecret(REFRESH_PREFIX);
  await tx.insert(oauthTokens).values([
    { tokenHash: hashSecret(access), grantId: grant.id, kind: "access", createdAt: stampAt(at), expiresAt: stampAt(at + ACCESS_TTL_MS) },
    { tokenHash: hashSecret(refresh), grantId: grant.id, kind: "refresh", createdAt: stampAt(at), expiresAt: stampAt(at + REFRESH_TTL_MS) },
  ]);
  await audit(tx, clock, { type: "agent", id: grant.agentId }, "oauth.token.issue", meta, undefined, `agent:${grant.agentId}`);
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh, scope: SCOPE };
}

const BAD_CODE = () => new OAuthError(400, "invalid_grant", "The code is invalid, expired, already used, or was issued for another client, redirect URI or verifier");
const BAD_REFRESH = () => new OAuthError(400, "invalid_grant", "The refresh token is invalid, expired or already used");

/** grant_type=authorization_code. The code is claimed first (single use), then every binding is checked. */
export async function exchangeCode(db: Db, clock: Clocked, body: Record<string, unknown>, ctx: AuthorizeContext, meta: RequestMeta): Promise<TokenResponse> {
  const code = str(body.code);
  const verifier = str(body.code_verifier);
  const clientId = str(body.client_id);
  const redirectUri = str(body.redirect_uri);
  const resource = str(body.resource);
  if (!code || !CODE_SHAPE.test(code)) throw BAD_CODE();
  if (!verifier) throw new OAuthError(400, "invalid_request", "code_verifier is required (PKCE)");
  if (!clientId || !redirectUri) throw new OAuthError(400, "invalid_request", "client_id and redirect_uri are required");
  if (resource !== undefined && resource !== ctx.resource) throw new OAuthError(400, "invalid_target", `The only resource here is ${ctx.resource}`);
  await requireClient(db, clientId);
  const hash = hashSecret(code);
  const at = msOf(clock);
  const out = await db.transaction(async (tx) => {
    // Cold review 2, then round 3 item 3: the code's own client and redirect URI first, before anything is spent. Someone who only saw the
    // code (a log, a referrer) neither spends it nor ends the connection; the claiming UPDATE below stays the one
    // single-use proof.
    const [row] = await tx
      .select({ code: oauthCodes, grant: oauthGrants })
      .from(oauthCodes)
      .innerJoin(oauthGrants, eq(oauthGrants.id, oauthCodes.grantId))
      .where(eq(oauthCodes.codeHash, hash))
      .limit(1);
    if (!row || canonId(clientId) !== row.grant.clientId || redirectUri !== row.code.redirectUri) return null;
    // Round 3, item 3: client_id and redirect_uri sit in the same browser history as the code, so they prove nothing;
    // the PKCE verifier does. Checked before the claim: a wrong one spends nothing (256 bits, 60 s: no guessing), and
    // only a replay with the right verifier ends the grant.
    if (!VERIFIER_SHAPE.test(verifier)) return null;
    const want = Buffer.from(row.code.codeChallenge, "utf8");
    const got = Buffer.from(s256(verifier), "utf8");
    if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
    const [claimed] = await tx
      .update(oauthCodes)
      .set({ usedAt: stampAt(at) })
      .where(and(eq(oauthCodes.codeHash, hash), isNull(oauthCodes.usedAt)))
      .returning();
    if (!claimed) {
      // Already used, presented again with its client, URI and verifier: a replay. RFC 6749 4.1.2: its grant is revoked.
      await endGrants(tx, clock, { type: "agent", id: row.grant.agentId }, eq(oauthGrants.id, row.grant.id), meta);
      return { replay: true as const };
    }
    const grant = row.grant;
    if (grant.revokedAt) return null;
    if (claimed.expiresAt.getTime() <= at) return null;
    const [agent] = await tx.select({ status: agents.status, keyHash: agents.keyHash, keyExpiresAt: agents.keyExpiresAt })
      .from(agents).where(eq(agents.id, grant.agentId)).limit(1);
    if (!agent || agent.status === "deleted") return null;
    if (keyEnded(agent, at)) return { ended: agent.keyExpiresAt! }; // key expiry (2026-12-22): sign-ins stop with the key
    // Round 3, item 4: this client finished a sign-in; it is kept 180 days past its last grant's end from now on.
    // LOCK ORDER (round 4, item 2): the code row (claimed above), THEN the client row, as endGrants takes them.
    await tx.update(oauthClients).set({ exchangedAt: stampAt(at) }).where(eq(oauthClients.id, grant.clientId));
    return { tokens: await issueTokens(tx, clock, grant, meta) };
  });
  // The replay's revoke is committed above; its answer is the same invalid_grant as every other failure.
  if (!out || "replay" in out) throw BAD_CODE();
  if ("ended" in out) throw new OAuthError(400, "invalid_grant", keyEndedGrantText(out.ended!));
  return out.tokens;
}

/** grant_type=refresh_token. Rotated on use; a rotated one presented again ends the whole grant. */
export async function refreshTokens(db: Db, clock: Clocked, body: Record<string, unknown>, ctx: AuthorizeContext, meta: RequestMeta): Promise<TokenResponse> {
  const token = str(body.refresh_token);
  const clientId = str(body.client_id);
  const resource = str(body.resource);
  if (!token || !REFRESH_SHAPE.test(token)) throw BAD_REFRESH();
  if (!clientId) throw new OAuthError(400, "invalid_request", "client_id is required");
  if (resource !== undefined && resource !== ctx.resource) throw new OAuthError(400, "invalid_target", `The only resource here is ${ctx.resource}`);
  await requireClient(db, clientId);
  const hash = hashSecret(token);
  const at = msOf(clock);
  const out = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ token: oauthTokens, grant: oauthGrants })
      .from(oauthTokens)
      .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
      .where(and(eq(oauthTokens.tokenHash, hash), eq(oauthTokens.kind, "refresh")))
      .limit(1);
    if (!row || row.grant.revokedAt) return null;
    if (canonId(clientId) !== row.grant.clientId) return null;
    const [claimed] = await tx
      .update(oauthTokens)
      .set({ usedAt: stampAt(at) })
      .where(and(eq(oauthTokens.tokenHash, hash), isNull(oauthTokens.usedAt)))
      .returning({ tokenHash: oauthTokens.tokenHash });
    if (!claimed) {
      // Reuse: this refresh token was already rotated. Whoever holds it, the grant ends.
      await endGrants(tx, clock, { type: "agent", id: row.grant.agentId }, and(eq(oauthGrants.id, row.grant.id)), meta);
      return { reuse: true as const };
    }
    if (row.token.expiresAt.getTime() <= at) return null;
    const [agent] = await tx.select({ status: agents.status, keyHash: agents.keyHash, keyExpiresAt: agents.keyExpiresAt })
      .from(agents).where(eq(agents.id, row.grant.agentId)).limit(1);
    if (!agent || agent.status === "deleted") return null;
    if (keyEnded(agent, at)) return { ended: agent.keyExpiresAt! }; // key expiry (2026-12-22): sign-ins stop with the key
    return { tokens: await issueTokens(tx, clock, row.grant, meta) };
  });
  if (!out || "reuse" in out) throw BAD_REFRESH();
  if ("ended" in out) throw new OAuthError(400, "invalid_grant", keyEndedGrantText(out.ended!));
  return out.tokens;
}

// ---------------------------------------------------------------- the bearer at /mcp

export interface ResolvedToken { agent: AgentRow; grant: GrantRow }

/** The agent and grant behind a live access token, or null (unknown, expired, its grant revoked). Status is the caller's. */
export async function resolveAccessToken(db: Db, token: string, nowMs: number): Promise<ResolvedToken | null> {
  if (!looksLikeAccessToken(token)) return null;
  const [row] = await db
    .select({ agent: agents, grant: oauthGrants, expiresAt: oauthTokens.expiresAt })
    .from(oauthTokens)
    .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
    .innerJoin(agents, eq(agents.id, oauthGrants.agentId))
    .where(and(eq(oauthTokens.tokenHash, hashSecret(token)), eq(oauthTokens.kind, "access"), isNull(oauthGrants.revokedAt)))
    .limit(1);
  if (!row || row.expiresAt.getTime() <= nowMs) return null;
  // The grant's person must still own the agent (no agent changes owner today; this keeps it that way for tokens).
  if (row.agent.ownerUserId !== row.grant.userId) return null;
  return { agent: row.agent, grant: row.grant };
}

/** Last used (at most once a minute) and address (whenever it changes), on the grant: the owner's list shows them. */
export async function touchGrant(db: Db, clock: Clocked, grant: GrantRow, ip: string): Promise<void> {
  const at = msOf(clock);
  if (grant.lastUsedIp !== ip) {
    // Cold review 3, as agents/auth.ts touchKey: the first use of this grant from an address it hasn't been used from
    // writes `oauth.grant.new_ip` (actor the agent, target agent:<id>). "Used from" is read from those rows since the
    // grant was made, so moving between two known addresses writes nothing. Guarded so concurrent requests write once.
    const [moved] = await db
      .update(oauthGrants)
      .set({ lastUsedIp: ip, lastUsedAt: stampAt(at) })
      .where(and(eq(oauthGrants.id, grant.id), sql`${oauthGrants.lastUsedIp} is distinct from ${ip}`))
      .returning({ id: oauthGrants.id });
    if (!moved) return;
    const [seen] = await db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(and(
        eq(auditLog.actorType, "agent"), eq(auditLog.actorId, grant.agentId), eq(auditLog.action, "oauth.grant.new_ip"),
        eq(auditLog.ip, ip), gte(auditLog.at, grant.createdAt),
      ))
      .limit(1);
    if (!seen) await audit(db, clock, { type: "agent", id: grant.agentId }, "oauth.grant.new_ip", { ip }, undefined, `agent:${grant.agentId}`);
    return;
  }
  if (grant.lastUsedAt && at - grant.lastUsedAt.getTime() < GRANT_TOUCH_MS) return;
  await db.update(oauthGrants).set({ lastUsedAt: stampAt(at) }).where(eq(oauthGrants.id, grant.id));
}

// ---------------------------------------------------------------- a secret in one of our URLs (cold review 5)

export const OAUTH_SECRET_IN_URL = "OAuth tokens and codes never go in a URL; that connection no longer works";
const SECRET_ANYWHERE = new RegExp(`cmo_(?:at|rt|ac)_${SECRET}`, "g");
/** Like agents/auth.ts URL_KEYS_LOOKED_UP: a real leak is one secret. */
export const URL_SECRETS_LOOKED_UP = 8;
const decodeAscii = (s: string) => s.replace(/%([0-7][0-9a-fA-F])/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));

/**
 * Every access token, refresh token or code shape in a URL that reached THIS server, raw or percent-decoded up to three
 * times (as keysInUrl). A code belongs only in the client's redirect URL, never in one of ours, so any here leaked.
 */
export function oauthSecretsInUrl(url: string): string[] {
  if (!url.includes("cmo") && !/%[0-7]/.test(url)) return [];
  const found = new Set<string>();
  let text = url;
  for (let pass = 0; pass < 4; pass++) {
    for (const k of text.match(SECRET_ANYWHERE) ?? []) found.add(k);
    const next = decodeAscii(text);
    if (next === text) break;
    text = next;
  }
  return [...found];
}

/** The grants behind those secrets (by hash) end, audited as their agent. Returns how many ended. */
/** Returns the agents whose grant ended (round 3, item 6: the caller tells the bus, so their open waits stop). */
export async function revokeLeakedOAuth(db: Db, clock: Clocked, secrets: string[], ip: string): Promise<string[]> {
  const hashes = [...new Set(secrets)].slice(0, URL_SECRETS_LOOKED_UP).map(hashSecret);
  if (!hashes.length) return [];
  const fromTokens = await db.select({ g: oauthTokens.grantId }).from(oauthTokens).where(inArray(oauthTokens.tokenHash, hashes));
  const fromCodes = await db.select({ g: oauthCodes.grantId }).from(oauthCodes).where(inArray(oauthCodes.codeHash, hashes));
  const ids = [...new Set([...fromTokens, ...fromCodes].map((r) => r.g))];
  if (!ids.length) return [];
  const ended = new Set<string>();
  await db.transaction(async (tx) => {
    const grants = await tx.select({ id: oauthGrants.id, agentId: oauthGrants.agentId }).from(oauthGrants).where(inArray(oauthGrants.id, ids));
    for (const g of grants) if (await endGrants(tx, clock, { type: "agent", id: g.agentId }, eq(oauthGrants.id, g.id), { ip })) ended.add(g.agentId);
  });
  return [...ended];
}

// ---------------------------------------------------------------- the owner's list and REVOKE

export const CONNECTION_NOT_FOUND = "Connection not found";

/**
 * Review 3: a grant is alive while it has a live token (an unexpired access token, or an unexpired refresh token not yet
 * rotated) or a live code (unexpired, unused). Anything else is a dead connection: never listed, ended by the sweep.
 */
const grantAlive = (ms: number) => {
  const at = stampAt(ms);
  return sql`(exists (select 1 from ${oauthTokens} where ${oauthTokens.grantId} = ${oauthGrants.id} and ${oauthTokens.expiresAt} > ${at}
      and (${oauthTokens.kind} = 'access' or ${oauthTokens.usedAt} is null))
    or exists (select 1 from ${oauthCodes} where ${oauthCodes.grantId} = ${oauthGrants.id} and ${oauthCodes.expiresAt} > ${at}
      and ${oauthCodes.usedAt} is null))`;
};

export async function listConnections(db: Db, clock: Clocked, agentId: string): Promise<OAuthConnectionView[]> {
  const rows = await db
    .select({ grant: oauthGrants, client: oauthClients })
    .from(oauthGrants)
    .innerJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientId))
    .where(and(eq(oauthGrants.agentId, agentId), isNull(oauthGrants.revokedAt), grantAlive(msOf(clock))))
    .orderBy(oauthGrants.createdAt);
  return rows.map(({ grant, client }) => ({
    id: grant.id,
    clientName: client.name,
    redirectHost: new URL(client.redirectUris[0]).host,
    createdAt: grant.createdAt.toISOString(),
    ...(grant.lastUsedAt ? { lastUsedAt: grant.lastUsedAt.toISOString() } : {}),
  }));
}

/** The owner ends one connection. Its agent is already checked as theirs (ownAgent). */
export async function revokeConnection(db: Db, clock: Clocked, actor: Actor, agentId: string, grantId: string, meta: RequestMeta): Promise<void> {
  grantId = canonId(grantId);
  if (!isUuid(grantId)) throw new HttpError(404, CONNECTION_NOT_FOUND);
  const n = await db.transaction((tx) => endGrants(tx, clock, actor, and(eq(oauthGrants.id, grantId), eq(oauthGrants.agentId, agentId)), meta));
  if (!n) throw new HttpError(404, CONNECTION_NOT_FOUND);
}

// ---------------------------------------------------------------- the sweep

/** Expired codes and tokens, grants revoked a day ago, clients never used a day after registering. */
export async function sweepOAuth(db: Db, clock: Clocked): Promise<number> {
  const at = msOf(clock);
  const before = stampAt(at - UNUSED_CLIENT_MS);
  let n = 0;
  // Review 3: grants with no live token and no live code end (revoked_at; deleted a day later like any revoked one).
  const dead = await db
    .update(oauthGrants)
    .set({ revokedAt: stampAt(at) })
    .where(and(isNull(oauthGrants.revokedAt), sql`not ${grantAlive(at)}`))
    .returning({ id: oauthGrants.id, clientId: oauthGrants.clientId });
  await markEnded(db, at, dead.map((g) => g.clientId));
  n += dead.length;
  n += (await db.delete(oauthCodes).where(lt(oauthCodes.expiresAt, stampAt(at))).returning({ h: oauthCodes.codeHash })).length;
  n += (await db.delete(oauthTokens).where(lt(oauthTokens.expiresAt, stampAt(at))).returning({ h: oauthTokens.tokenHash })).length;
  n += (await db.delete(oauthGrants).where(lt(oauthGrants.revokedAt, before)).returning({ id: oauthGrants.id })).length;
  n += (await db
    .delete(oauthClients)
    .where(and(
      // Round 3, item 4: no grant still open, and either it never finished a sign-in (a day after it registered) or its
      // last grant ended 180 days ago.
      sql`not exists (select 1 from ${oauthGrants} where ${oauthGrants.clientId} = ${oauthClients.id} and ${oauthGrants.revokedAt} is null)`,
      or(
        and(isNull(oauthClients.exchangedAt), lt(oauthClients.createdAt, before)),
        and(isNotNull(oauthClients.exchangedAt), lt(
          sql`coalesce(${oauthClients.lastEndedAt}, ${oauthClients.exchangedAt})`, stampAt(at - ENDED_CLIENT_KEEP_MS),
        )),
      ),
    ))
    .returning({ id: oauthClients.id })).length;
  return n;
}
