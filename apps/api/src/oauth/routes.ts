// What: MCP OAuth's routes (2026-12-17; the rules are oauth/service.ts's). Registered only when the app is built with
// `mcpOAuth` (server.ts and dev-server.ts: MCP_OAUTH=on); off, none of these exists (the edge's 404) and /mcp answers
// exactly as before.
//   GET  /.well-known/oauth-protected-resource (and .../mcp)  RFC 9728: the resource /mcp, its one authorization server
//   GET  /.well-known/oauth-authorization-server             RFC 8414
//   POST /api/v1/oauth/register   RFC 7591, public clients, REGISTRATIONS_PER_HOUR per address
//   GET  /api/v1/oauth/authorize  checks the client and redirect URI, then sends the browser to the consent page
//   POST /api/v1/oauth/token      authorization_code (PKCE) and refresh_token, form or JSON
//   GET  /api/v1/oauth/consent    people: what the consent page shows (the request checked again)
//   POST /api/v1/oauth/consent    people: approve (with one of their own agents) or deny; answers where to go next
//   GET  /api/v1/agents/:id/oauth, DELETE /api/v1/agents/:id/oauth/:grantId   the owner's list and REVOKE
// Plus (mcpOAuthChallenge, app-wide) a 401 from /mcp carries `WWW-Authenticate: Bearer resource_metadata="..."`, with
// error="invalid_token" when a credential was sent, so a client knows to sign in or refresh.
// The endpoints live under /api/v1/oauth/ rather than /oauth/: the proxy (infra/Caddyfile.prod) and the dev server
// (apps/web/vite.config.ts) already send /api/* to the API, and the metadata says where each one is.
// Register, authorize and token are OAUTH_OPEN_PATHS: the auth hook (accounts/routes.ts) neither reads a cookie nor a
// bearer there (a client's Basic header would otherwise be taken for a bad agent key), and they read no caller.
// How to tell it works: oauth/oauth.test.ts.
// What makes it stale: an endpoint moving (the metadata, OAUTH_ROUTES and core/route-table.test.ts change with it).
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import fp from "fastify-plugin";
import type { OAuthDecisionResult } from "@commons/shared";
import { announceAgentAccess, requireActor, type Ctx } from "../core/common.js";
import { msClock } from "../core/clock.js";
import { LoginLimiter, ipBucket } from "../accounts/rate-limit.js";
import { ownAgent } from "../agents/service.js";
import { siteFor } from "../discovery/routes.js";
import { MCP_PATH } from "../mcp/routes.js";
import type { RouteRow } from "../core/route-table.js";
import {
  AuthorizeError, OAuthError, REGISTRATIONS_PER_HOUR, SCOPE, checkAuthorize, consentView, decide, exchangeCode, listConnections,
  refreshTokens, registerClient, revokeConnection, sweepOAuth, type AuthorizeContext, type OAuthOptions,
} from "./service.js";
import {
  AUTHORIZATION_SERVER_PATH, AUTHORIZE_PATH, CONSENT_PAGE, CONSENT_PATH, PROTECTED_RESOURCE_PATH, REGISTER_PATH, TOKEN_PATH,
} from "./paths.js";

export { OAUTH_OPEN_PATHS } from "./paths.js";

/** The authorize parameters carried to the consent page (anything else in the request is dropped). */
const AUTHORIZE_FIELDS = [
  "response_type", "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "state", "resource", "scope",
] as const;

/** Every route this file adds, for core/route-table.test.ts (they exist only with the flag on). */
export const OAUTH_ROUTES: readonly RouteRow[] = [
  { method: "GET", url: PROTECTED_RESOURCE_PATH, agents: true },
  { method: "GET", url: `${PROTECTED_RESOURCE_PATH}${MCP_PATH}`, agents: true },
  { method: "GET", url: AUTHORIZATION_SERVER_PATH, agents: true },
  { method: "POST", url: REGISTER_PATH, agents: false },
  { method: "GET", url: AUTHORIZE_PATH, agents: false },
  { method: "POST", url: TOKEN_PATH, agents: false },
  { method: "GET", url: CONSENT_PATH, agents: false },
  { method: "POST", url: CONSENT_PATH, agents: false },
  { method: "GET", url: "/api/v1/agents/:id/oauth", agents: false },
  { method: "DELETE", url: "/api/v1/agents/:id/oauth/:grantId", agents: false },
];

export const TOKENS_PER_MINUTE = 120;
/** Round 4: registrations per IPv6 /48 an hour (beside REGISTRATIONS_PER_HOUR per /64). */
export const REGISTRATIONS_PER_48_PER_HOUR = 30;

/** The /48 an IPv6 address is in (from ipBucket's /64), or undefined for IPv4 (and IPv4-mapped). */
export function bucket48(ip: string): string | undefined {
  const b = ipBucket(ip);
  if (!b.endsWith("::/64")) return undefined;
  return `${b.slice(0, -"::/64".length).split(":").slice(0, 3).join(":")}::/48`;
}
/** Cold review 1: every registration together, an hour. 4,800 a day is under CLIENTS_MAX, and the sweep empties a day. */

export const OAUTH_SWEEP_MS = 60 * 60 * 1000;
export const TOO_MANY_REGISTRATIONS = "Too many client registrations from this address; try again later";

export interface McpOAuthOptions extends OAuthOptions {
  /** Registrations per address, IPv6 by its /64 (default REGISTRATIONS_PER_HOUR an hour). */
  registrationLimiter?: LoginLimiter;
  /** Round 4: registrations per IPv6 /48 (default REGISTRATIONS_PER_48_PER_HOUR an hour). */
  registrationLimiter48?: LoginLimiter;
  /** Token requests per address (default TOKENS_PER_MINUTE a minute). */
  tokenLimiter?: LoginLimiter;
  /** How often expired codes, tokens and unused clients are swept (default hourly); 0: no timer (tests). */
  sweepMs?: number;
}

const contextOf = (req: FastifyRequest, publicOrigin?: string): AuthorizeContext => {
  const issuer = siteFor(req, publicOrigin).origin;
  return { issuer, resource: `${issuer}${MCP_PATH}` };
};

const NO_STORE = { "cache-control": "no-store", pragma: "no-cache" };

function sendOAuthError(reply: FastifyReply, e: OAuthError) {
  return reply.code(e.status).headers(NO_STORE).send({ error: e.code, error_description: e.description });
}

/** application/x-www-form-urlencoded, as RFC 6749 sends the token request. A parameter sent twice is refused. */
function parseForm(text: string): Record<string, string> | Error {
  const out: Record<string, string> = {};
  for (const [k, v] of new URLSearchParams(text)) {
    if (k in out) return new OAuthError(400, "invalid_request", `${k} was sent more than once`);
    out[k] = v;
  }
  return out;
}

/** A refused registration's shape for the log: how many return addresses, their hosts, the longest, what it asked for. */
export function registrationShape(req: Pick<FastifyRequest, "body" | "routeOptions">): Record<string, unknown> {
  if (!req.routeOptions.url?.endsWith("/oauth/register")) return {};
  const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
  const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris.filter((u): u is string => typeof u === "string") : [];
  const host = (u: string) => { try { return new URL(u).host.slice(0, 100); } catch { return "(not a URL)"; } };
  const short = (v: unknown) => (v === undefined ? undefined : JSON.stringify(v).slice(0, 120));
  return {
    redirectUris: uris.length, longest: Math.max(0, ...uris.map((u) => u.length)), hosts: [...new Set(uris.map(host))].slice(0, 6),
    grantTypes: short(b.grant_types), responseTypes: short(b.response_types), authMethod: short(b.token_endpoint_auth_method),
  };
}

/** The app-wide half: /mcp's 401 names the protected resource metadata (MCP authorization, RFC 9728 5.1). */
async function challenge(app: FastifyInstance, opts: { publicOrigin?: string }) {
  app.addHook("onSend", async (req, reply, payload) => {
    if (reply.statusCode !== 401 || req.routeOptions.url !== MCP_PATH) return payload;
    const { issuer } = contextOf(req, opts.publicOrigin);
    const sent = req.headers.authorization !== undefined || req.headers["x-api-key"] !== undefined;
    reply.header(
      "www-authenticate",
      `Bearer resource_metadata="${issuer}${PROTECTED_RESOURCE_PATH}"${sent ? ', error="invalid_token"' : ""}`,
    );
    return payload;
  });
}
export const mcpOAuthChallenge = fp(challenge, { name: "commons-mcp-oauth-challenge" });

export async function mcpOAuthPlugin(app: FastifyInstance, opts: { ctx: Ctx; publicOrigin?: string; oauth: McpOAuthOptions }) {
  const { ctx } = opts;
  const db = ctx.db;
  const ms = msClock(ctx.now);
  const registrations = opts.oauth.registrationLimiter ?? new LoginLimiter(REGISTRATIONS_PER_HOUR, 60 * 60 * 1000, ms);
  const registrations48 = opts.oauth.registrationLimiter48 ?? new LoginLimiter(REGISTRATIONS_PER_48_PER_HOUR, 60 * 60 * 1000, ms);
  const tokenCalls = opts.oauth.tokenLimiter ?? new LoginLimiter(TOKENS_PER_MINUTE, 60 * 1000, ms);
  const meta = (req: FastifyRequest) => ({ ip: req.ip });
  const at = (req: FastifyRequest) => contextOf(req, opts.publicOrigin);

  // This plugin's own context only: the token request's form body (8 KB is far more than any real one).
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 8 * 1024 }, (_req, body, done) => {
    const parsed = parseForm(body as string);
    if (parsed instanceof Error) done(parsed, undefined);
    else done(null, parsed);
  });
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof OAuthError) {
      // Why a client was turned away, in our own words, with the shape of a registration and never a code, token or whole
      // URI (2026-12-17: Gemini's 400 left nothing to read but "400").
      req.log.warn({ oauthError: err.code, why: err.description, ...registrationShape(req) }, "OAuth request refused");
      return sendOAuthError(reply, err);
    }
    throw err; // the app's one error handler (core/edge.ts)
  });

  const sweepMs = opts.oauth.sweepMs ?? OAUTH_SWEEP_MS;
  if (sweepMs > 0) {
    let timer: ReturnType<typeof setInterval> | undefined;
    app.addHook("onReady", async () => {
      timer = setInterval(() => {
        sweepOAuth(db, ctx).catch((err) => app.log.error({ err }, "OAuth sweep failed; it runs again later"));
      }, sweepMs);
      timer.unref?.();
    });
    app.addHook("onClose", async () => clearInterval(timer));
  }

  // ---- metadata (anyone, agents too; CORS-open as the Server Card is)
  const cors = { "access-control-allow-origin": "*", "cache-control": "public, max-age=3600" };
  const resourceDoc = (req: FastifyRequest) => {
    const c = at(req);
    return {
      resource: c.resource,
      authorization_servers: [c.issuer],
      bearer_methods_supported: ["header"],
      scopes_supported: [SCOPE],
      resource_name: "The Commons MCP door",
    };
  };
  app.get(PROTECTED_RESOURCE_PATH, { config: { agents: true } }, async (req, reply) => reply.headers(cors).send(resourceDoc(req)));
  app.get(`${PROTECTED_RESOURCE_PATH}${MCP_PATH}`, { config: { agents: true } }, async (req, reply) => reply.headers(cors).send(resourceDoc(req)));
  app.get(AUTHORIZATION_SERVER_PATH, { config: { agents: true } }, async (req, reply) => {
    const { issuer } = at(req);
    return reply.headers(cors).send({
      issuer,
      authorization_endpoint: `${issuer}${AUTHORIZE_PATH}`,
      token_endpoint: `${issuer}${TOKEN_PATH}`,
      registration_endpoint: `${issuer}${REGISTER_PATH}`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: [SCOPE],
      authorization_response_iss_parameter_supported: true,
    });
  });

  // ---- registration
  // RFC 7591 clients send metadata this server doesn't use (logo_uri, scope, contacts...): any field is accepted, and the
  // service reads only what it keeps. Not the app's closed body schema (core/edge.ts), which would refuse them.
  const openBody = { schema: { body: { type: "object", additionalProperties: true } }, bodyLimit: 16 * 1024 };
  app.post(REGISTER_PATH, openBody, async (req, reply) => {
    // Cold review 1: an IPv6 address counts by its /64 (one subscriber holds a whole /64), an IPv4-mapped one as its
    // IPv4 (accounts/rate-limit.ts ipBucket, login's rule). Round 3, item 1: no site-wide cap (a few addresses could use it
    // up and lock every real sign-in out); a full table evicts instead (service.ts registerClient).
    // Round 4: and an IPv6 /48 (what one free tunnel hands out) counts too, beside its /64s.
    let gate = registrations.hit(ipBucket(req.ip));
    const wide = bucket48(req.ip);
    if (gate.allowed && wide) gate = registrations48.hit(wide);
    if (!gate.allowed) {
      return reply.code(429).header("retry-after", String(gate.retryAfterSec)).headers(NO_STORE)
        .send({ error: "too_many_requests", error_description: TOO_MANY_REGISTRATIONS });
    }
    const client = await registerClient(db, ctx, req.body, req.ip, opts.oauth);
    return reply.code(201).headers(NO_STORE).send(client);
  });

  // ---- authorize: no session read here; the consent page is behind the web app's sign-in (RequireAuth)
  app.get<{ Querystring: Record<string, unknown> }>(AUTHORIZE_PATH, async (req, reply) => {
    try {
      const { params } = await checkAuthorize(db, req.query, at(req));
      const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined) as [string, string][]);
      return reply.code(302).header("location", `${CONSENT_PAGE}?${q}`).headers(NO_STORE).send();
    } catch (e) {
      if (!(e instanceof AuthorizeError)) throw e;
      // Round 3, item 4: every refusal is shown on our own page, in words (an unknown client: "...has expired. Remove it
      // in the app and add it again."); a raw JSON 400 in the browser said nothing a person could act on.
      // Coordinator review 1 (RFC 9700 4.11.2): never a 302 from here to a client nobody vetted. The refusal is shown on
      // the consent page; the client hears it only when the person presses BACK TO THE APP there (decide "return").
      const q = new URLSearchParams();
      for (const k of AUTHORIZE_FIELDS) if (typeof req.query[k] === "string") q.set(k, req.query[k] as string);
      return reply.code(302).header("location", `${CONSENT_PAGE}?${q}`).headers(NO_STORE).send();
    }
  });

  // ---- token
  app.post<{ Body: Record<string, unknown> | undefined }>(TOKEN_PATH, openBody, async (req, reply) => {
    const gate = tokenCalls.hit(req.ip);
    if (!gate.allowed) {
      return reply.code(429).header("retry-after", String(gate.retryAfterSec)).headers(NO_STORE)
        .send({ error: "too_many_requests", error_description: "Too many token requests from this address; try again later" });
    }
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    const grantType = body.grant_type;
    const tokens = grantType === "authorization_code"
      ? await exchangeCode(db, ctx, body, at(req), meta(req))
      : grantType === "refresh_token"
        ? await refreshTokens(db, ctx, body, at(req), meta(req))
        : (() => { throw new OAuthError(400, "unsupported_grant_type", "grant_type must be authorization_code or refresh_token"); })();
    return reply.headers(NO_STORE).send(tokens);
  });

  // ---- consent (people; the auth hook's CSRF header rule covers the POST)
  const consentError = (reply: FastifyReply, e: unknown) => {
    if (e instanceof AuthorizeError) return reply.code(400).headers(NO_STORE).send({ error: e.description });
    throw e;
  };
  app.get<{ Querystring: Record<string, unknown> }>(CONSENT_PATH, { onRequest: requireActor }, async (req, reply) => {
    try {
      return reply.headers(NO_STORE).send(await consentView(db, req.actor!, req.query, at(req), ctx));
    } catch (e) {
      return consentError(reply, e);
    }
  });
  app.post<{ Body: Record<string, unknown> }>(
    CONSENT_PATH,
    { onRequest: requireActor, schema: { body: { type: "object", maxProperties: 12 } } },
    async (req, reply) => {
      try {
        const redirect = await decide(db, ctx, req.actor!, req.body ?? {}, at(req), meta(req), opts.oauth);
        return reply.headers(NO_STORE).send({ redirect } satisfies OAuthDecisionResult);
      } catch (e) {
        return consentError(reply, e);
      }
    },
  );

  // ---- the owner's list and REVOKE (ownAgent: someone else's agent is 404)
  app.get<{ Params: { id: string } }>("/api/v1/agents/:id/oauth", { onRequest: requireActor }, async (req) => {
    const agent = await ownAgent(ctx, req.actor!, req.params.id);
    return listConnections(db, ctx, agent.id);
  });
  app.delete<{ Params: { id: string; grantId: string } }>("/api/v1/agents/:id/oauth/:grantId", { onRequest: requireActor }, async (req, reply) => {
    const agent = await ownAgent(ctx, req.actor!, req.params.id);
    await revokeConnection(db, ctx, req.actor!, agent.id, req.params.grantId, meta(req));
    // An open wait_for_messages re-reads its credential now (chat/wait.ts: `key` re-reads; a key user's wait goes on).
    await announceAgentAccess(ctx, agent.id, "key");
    return reply.code(204).send();
  });
}

/** The switch: MCP_OAUTH=on turns it on; unset, empty or "off" leaves it off; anything else stops the start in words. */
export const MCP_OAUTH_ENV = "MCP_OAUTH";
export function mcpOAuthFromEnv(value: string | undefined, dev: boolean): McpOAuthOptions | undefined {
  const v = (value ?? "").trim().toLowerCase();
  if (v === "" || v === "off") return undefined;
  if (v === "on") return { loopbackRedirects: dev }; // http loopback redirect URIs: the dev server only
  throw new Error(`${MCP_OAUTH_ENV} must be "on" or "off", not ${JSON.stringify(value?.slice(0, 20))}`);
}
