// What: MCP OAuth (2026-12-17; oauth/service.ts, oauth/routes.ts, the bearer path in agents/auth.ts). One test per
// security property the owner's brief names: PKCE required and checked, code reuse refused (and its grant revoked), a
// wrong redirect URI refused, refresh rotation and reuse detection, a token resolves to exactly one agent, revoking the
// agent (owner REVOKE, key rotate, key revoke, key in a URL, delete) kills its tokens, a person can't grant an agent
// they don't own, flag off means every new route is what an unknown path is and the key path is unchanged, and keys in
// URLs are still revoked. Plus registration's limits, the metadata, /mcp's WWW-Authenticate, hashing and the audit rows.
// How to tell it works: `npm test -w apps/api -- oauth` (PGlite, app.inject, no port).
// What makes it stale: an endpoint moving (oauth/paths.ts), the token lifetimes, a second scope.
import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { SESSION_COOKIE, type CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { agents, auditLog, oauthClients, oauthCodes, oauthGrants, oauthTokens } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { KEY_IN_URL } from "../agents/auth.js";
import { findAgentByKey } from "../agents/keys.js";
import { MCP_PATH } from "../mcp/routes.js";
import {
  ACCESS_TTL_MS, CLIENT_EXPIRED, CODE_TTL_MS, LIVE_GRANTS_PER_PERSON, OAUTH_SECRET_IN_URL, REFRESH_TTL_MS, TOO_MANY_GRANTS, hashSecret,
  listConnections, sweepOAuth,
} from "./service.js";
import { InProcessBus, type AgentAccessEvent } from "../live/bus.js";
import { OAUTH_ROUTES, REGISTRATIONS_PER_48_PER_HOUR, mcpOAuthFromEnv } from "./routes.js";
import { readFileSync } from "node:fs";
import { AUTHORIZE_PATH, CONSENT_PATH, REGISTER_PATH, TOKEN_PATH } from "./paths.js";

const ORIGIN = "https://commons.test";
const RESOURCE = `${ORIGIN}/mcp`;
const CB = "https://client.example/callback";

let db: Db;
let close: () => Promise<void>;
let offset = 0;
const clock = () => new Date(Date.now() + offset);
type App = ReturnType<typeof buildApp>;
let app: App;
let off: App;

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock, publicOrigin: ORIGIN, badKeyLimiter: new LoginLimiter(100_000), mcpOAuth: { sweepMs: 0, registrationLimiter: new LoginLimiter(100_000) } });
  off = buildApp({ db, clock, publicOrigin: ORIGIN, badKeyLimiter: new LoginLimiter(100_000) });
  await app.ready();
  await off.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await off?.close();
  await close?.();
});

// ---------------------------------------------------------------- helpers

let n = 0;
async function agentOf(p: Person, _a?: App): Promise<{ id: string; key: string }> {
  const res = await p.req("POST", "agents", { name: `OAuth Bot ${++n}` });
  expect(res.statusCode, res.body).toBe(201);
  const made = res.json() as CreatedAgentKey;
  return { id: made.agent.id, key: made.key };
}

async function register(redirect_uris: unknown = [CB], a: App = app, ip = "127.0.0.1") {
  return a.inject({ method: "POST", url: REGISTER_PATH, remoteAddress: ip, payload: { client_name: "Test Client", redirect_uris } });
}
async function clientId(redirect = CB): Promise<string> {
  const res = await register([redirect]);
  expect(res.statusCode, res.body).toBe(201);
  return res.json().client_id as string;
}

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

const authParams = (client_id: string, challenge: string, extra: Record<string, string> = {}) => ({
  response_type: "code", client_id, redirect_uri: CB, code_challenge: challenge, code_challenge_method: "S256", state: "st-123",
  resource: RESOURCE, ...extra,
});
const qs = (o: Record<string, string>) => new URLSearchParams(o).toString();

async function approve(p: Person, params: Record<string, string>, agentId: string) {
  return p.req("POST", CONSENT_PATH, { ...params, decision: "approve", agentId });
}
const codeOf = (redirect: string) => new URL(redirect).searchParams.get("code")!;

async function token(form: Record<string, string>, a: App = app) {
  return a.inject({
    method: "POST", url: TOKEN_PATH, headers: { "content-type": "application/x-www-form-urlencoded" }, payload: qs(form),
  });
}

/** A person, their agent, a client, and a code approved for that agent; `tokens` trades it. */
async function flow(p?: Person) {
  const owner = p ?? await person(app);
  const agent = await agentOf(owner);
  const cid = await clientId();
  const { verifier, challenge } = pkce();
  const params = authParams(cid, challenge);
  const res = await approve(owner, params, agent.id);
  expect(res.statusCode, res.body).toBe(200);
  const code = codeOf(res.json().redirect);
  const exchange = (over: Record<string, string> = {}) =>
    token({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: cid, redirect_uri: CB, resource: RESOURCE, ...over });
  return { owner, agent, cid, verifier, challenge, params, code, exchange };
}
async function tokens() {
  const f = await flow();
  const res = await f.exchange();
  expect(res.statusCode, res.body).toBe(200);
  const t = res.json() as { access_token: string; refresh_token: string; expires_in: number; token_type: string };
  return { ...f, ...t };
}

async function whoami(bearer: string, a: App = app) {
  return mcpCall(a, bearer, "whoami");
}

// ---------------------------------------------------------------- flag off

describe("MCP OAuth off (the default)", () => {
  it("every new route answers exactly what a path that never existed answers; the env switch is on/off only", async () => {
    const owner = await person(off);
    for (const r of OAUTH_ROUTES) {
      const url = r.url.replace(":id", "00000000-0000-4000-8000-000000000001").replace(":grantId", "00000000-0000-4000-8000-000000000002");
      const headers = { "x-commons": "1", "content-type": "application/json" };
      const got = await off.inject({ method: r.method, url, headers, payload: r.method === "GET" || r.method === "DELETE" ? undefined : "{}", cookies: { [SESSION_COOKIE]: owner.sid } });
      const none = await off.inject({ method: r.method, url: "/api/v1/never-was-a-route", headers, payload: r.method === "GET" || r.method === "DELETE" ? undefined : "{}", cookies: { [SESSION_COOKIE]: owner.sid } });
      expect(got.statusCode, `${r.method} ${r.url}`).toBe(404);
      expect(got.body).toBe(none.body);
    }
    // My agents asks for an agent's connections only when GET /me says the door is on.
    const meOf = async (a: App, sid: string) => (await a.inject({ method: "GET", url: "/api/v1/me", cookies: { [SESSION_COOKIE]: sid } })).json();
    expect(await meOf(off, owner.sid)).not.toHaveProperty("mcpOAuth");
    expect((await meOf(app, (await person(app)).sid)).mcpOAuth).toBe(true);
    expect(mcpOAuthFromEnv(undefined, false)).toBeUndefined();
    expect(mcpOAuthFromEnv("off", false)).toBeUndefined();
    expect(mcpOAuthFromEnv("on", false)).toEqual({ loopbackRedirects: false });
    expect(mcpOAuthFromEnv("on", true)).toEqual({ loopbackRedirects: true });
    expect(() => mcpOAuthFromEnv("1", false)).toThrow(/MCP_OAUTH/);
  });

  it("/mcp is unchanged: no credential is the people path's 403 (401 with X-Commons), no WWW-Authenticate, a key works, an OAuth-shaped bearer is the one 401", async () => {
    const bare = await off.inject({ method: "POST", url: MCP_PATH, headers: { "content-type": "application/json" }, payload: "{}" });
    expect(bare.statusCode).toBe(403);
    expect(bare.json()).toEqual({ error: "Missing X-Commons header" });
    const res = await off.inject({ method: "POST", url: MCP_PATH, headers: { "content-type": "application/json", "x-commons": "1" }, payload: "{}" });
    expect(res.statusCode).toBe(401);
    for (const r of [bare, res]) expect(r.headers["www-authenticate"]).toBeUndefined();
    const owner = await person(off);
    const agent = await agentOf(owner, off);
    const ok = await whoami(agent.key, off);
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.text).id).toBe(agent.id);
    // A real access token from the app that has the flag on is nothing to the one that doesn't.
    const t = await tokens();
    const no = await whoami(t.access_token, off);
    expect(no.status).toBe(401);
    expect(JSON.parse(no.text)).toEqual({ error: "Invalid agent key" });
  });

  it("a key in a URL is still 400 and revoked, flag off and flag on (and the agent's OAuth grants die with it)", async () => {
    for (const a of [off, app]) {
      const owner = await person(a);
      const agent = await agentOf(owner, a);
      const res = await a.inject({ method: "GET", url: `/api/v1/health?k=${agent.key}` });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: KEY_IN_URL });
      expect(await findAgentByKey(db, agent.key)).toBeNull();
    }
    const t = await tokens();
    expect((await whoami(t.access_token)).status).toBe(200);
    const leak = await app.inject({ method: "GET", url: `${MCP_PATH}?key=${t.agent.key}` });
    expect(leak.statusCode).toBe(400);
    expect((await whoami(t.access_token)).status).toBe(401);
  });
});

// ---------------------------------------------------------------- metadata and the 401

describe("metadata and /mcp's challenge", () => {
  it("protected resource (RFC 9728) and authorization server (RFC 8414) metadata", async () => {
    for (const url of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
      const pr = await app.inject({ method: "GET", url });
      expect(pr.statusCode).toBe(200);
      expect(pr.json()).toMatchObject({ resource: RESOURCE, authorization_servers: [ORIGIN], bearer_methods_supported: ["header"] });
    }
    const as = await app.inject({ method: "GET", url: "/.well-known/oauth-authorization-server" });
    expect(as.json()).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}${AUTHORIZE_PATH}`,
      token_endpoint: `${ORIGIN}${TOKEN_PATH}`,
      registration_endpoint: `${ORIGIN}${REGISTER_PATH}`,
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      grant_types_supported: ["authorization_code", "refresh_token"],
    });
  });

  it("/mcp with no credential is 401 naming the metadata; a bad bearer adds error=invalid_token", async () => {
    const none = await app.inject({ method: "POST", url: MCP_PATH, headers: { "content-type": "application/json" }, payload: "{}" });
    expect(none.statusCode).toBe(401);
    expect(none.headers["www-authenticate"]).toBe(`Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource"`);
    const bad = await whoami(`cmo_at_${"A".repeat(43)}`);
    expect(bad.status).toBe(401);
    const raw = await app.inject({ method: "POST", url: MCP_PATH, headers: { authorization: `Bearer cmo_at_${"A".repeat(43)}`, "content-type": "application/json" }, payload: "{}" });
    expect(raw.headers["www-authenticate"]).toBe(`Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource", error="invalid_token"`);
    // Elsewhere nothing changes: a REST 401 carries no challenge.
    const rest = await app.inject({ method: "GET", url: "/api/v1/rooms" });
    expect(rest.headers["www-authenticate"]).toBeUndefined();
  });
});

// ---------------------------------------------------------------- registration

describe("dynamic client registration (RFC 7591)", () => {
  it("takes the six return addresses in the Gemini app guide (2026-12-17: five was the most, and Gemini was refused)", async () => {
    const six = ["", "-sandbox", "-test"].flatMap((h) => ["r", "a"].map((k) => `https://oauth-redirect${h}.googleusercontent.com/${k}/user_bound_custom-mcp-123456789012345678901-koinon_place`));
    const ok = await register(six, app, "203.0.113.77");
    expect(ok.statusCode).toBe(201);
    expect(ok.json().redirect_uris).toEqual(six);
  });

  it("public clients with https redirect URIs; http, fragments, junk and too many are refused", async () => {
    const ok = await register(["https://a.example/cb", "https://a.example/cb2"]);
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({ token_endpoint_auth_method: "none", redirect_uris: ["https://a.example/cb", "https://a.example/cb2"] });
    expect(ok.json().client_secret).toBeUndefined();
    for (const bad of [["http://a.example/cb"], ["https://a.example/cb#frag"], ["javascript:alert(1)"], ["app://cb"], [], "x", [1],
      Array.from({ length: 13 }, (_, i) => `https://a.example/${i}`)]) {
      const res = await register(bad);
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
      expect(res.json().error).toMatch(/^invalid_/);
    }
  });

  it("http loopback redirect URIs only on a server that allows them (the dev server)", async () => {
    expect((await register(["http://127.0.0.1:33418/cb"])).statusCode).toBe(400);
    const dev = buildApp({ db, clock, publicOrigin: ORIGIN, mcpOAuth: { sweepMs: 0, loopbackRedirects: true } });
    try {
      expect((await register(["http://127.0.0.1:33418/cb", "http://localhost/cb", "http://[::1]:9/cb"], dev)).statusCode).toBe(201);
      expect((await register(["http://192.168.1.5/cb"], dev)).statusCode).toBe(400);
    } finally {
      await dev.close();
    }
  });

  it("registration is rate limited per address", async () => {
    const limited = buildApp({ db, clock, publicOrigin: ORIGIN, mcpOAuth: { sweepMs: 0, registrationLimiter: new LoginLimiter(2) } });
    try {
      expect((await register([CB], limited, "198.51.100.9")).statusCode).toBe(201);
      expect((await register([CB], limited, "198.51.100.9")).statusCode).toBe(201);
      const third = await register([CB], limited, "198.51.100.9");
      expect(third.statusCode).toBe(429);
      expect((await register([CB], limited, "198.51.100.10")).statusCode).toBe(201);
    } finally {
      await limited.close();
    }
  });
});

// ---------------------------------------------------------------- authorize and consent

describe("authorize and the consent page", () => {
  it("an unknown client or a redirect URI not registered exactly is refused on OUR page (never the client's), in words", async () => {
    const cid = await clientId();
    const { challenge } = pkce();
    const owner = await person(app);
    const onOurPage = async (params: Record<string, string>) => {
      const res = await app.inject({ method: "GET", url: `${AUTHORIZE_PATH}?${qs(params)}` });
      expect(res.statusCode).toBe(302);
      const to = new URL(res.headers.location as string, ORIGIN);
      expect(to.origin).toBe(ORIGIN);
      expect(to.pathname).toBe("/oauth/consent");
      const view = await owner.req("GET", `${CONSENT_PATH}${to.search}`);
      expect(view.statusCode).toBe(400);
      return view.json().error as string;
    };
    // Round 3, item 4: a client_id that is gone says what to do next.
    expect(await onOurPage(authParams("00000000-0000-4000-8000-00000000000f", challenge))).toBe(CLIENT_EXPIRED);
    for (const redirect_uri of [`${CB}/`, `${CB}?x=1`, "https://client.example/CALLBACK", "https://evil.example/callback"]) {
      expect(await onOurPage(authParams(cid, challenge, { redirect_uri }))).toMatch(/redirect URI/);
    }
  });

  it("PKCE is required and S256 only: missing or plain is refused on OUR page; the client hears invalid_request (with its state) only after the person presses BACK", async () => {
    const cid = await clientId();
    const { challenge } = pkce();
    const owner = await person(app);
    const cases = [
      { code_challenge: "" },
      { code_challenge_method: "plain" },
      { code_challenge_method: "" },
      { code_challenge: "short" },
    ];
    for (const c of cases) {
      const res = await app.inject({ method: "GET", url: `${AUTHORIZE_PATH}?${qs(authParams(cid, challenge, c))}` });
      expect(res.statusCode, JSON.stringify(c)).toBe(302);
      const to = new URL(res.headers.location as string, ORIGIN);
      expect(to.origin).toBe(ORIGIN); // never straight to the client
      expect(to.pathname).toBe("/oauth/consent");
      const view = await owner.req("GET", `${CONSENT_PATH}${to.search}`);
      expect(view.statusCode).toBe(200);
      expect(view.json().refusal).toMatch(/PKCE|S256|code_challenge/);
      expect(view.json().agents).toEqual([]);
      const back = await owner.req("POST", CONSENT_PATH, { ...Object.fromEntries(to.searchParams), decision: "return" });
      expect(back.statusCode).toBe(200);
      const u = new URL(back.json().redirect);
      expect(`${u.origin}${u.pathname}`).toBe(CB);
      expect(u.searchParams.get("error")).toBe("invalid_request");
      expect(u.searchParams.get("state")).toBe("st-123");
    }
    // The consent routes refuse plain too (nothing from the page is trusted).
    const agent = await agentOf(owner);
    const res = await approve(owner, authParams(cid, challenge, { code_challenge_method: "plain" }), agent.id);
    expect(res.statusCode).toBe(400);
  });

  it("review 1, open redirect: any refusal after the client checks out lands on our page, never 302s to the client", async () => {
    const cid = await clientId();
    const { challenge } = pkce();
    for (const bad of [{ response_type: "x" }, { response_type: "token" }, { resource: "https://elsewhere.example/mcp" }]) {
      const res = await app.inject({ method: "GET", url: `${AUTHORIZE_PATH}?${qs(authParams(cid, challenge, bad))}` });
      expect(res.statusCode).toBe(302);
      const to = new URL(res.headers.location as string, ORIGIN);
      expect(to.origin, JSON.stringify(bad)).toBe(ORIGIN);
      expect(to.pathname).toBe("/oauth/consent");
    }
    // "return" on a request with nothing wrong is no way to make a redirect either.
    const owner = await person(app);
    const ok = await owner.req("POST", CONSENT_PATH, { ...authParams(cid, challenge), decision: "return" });
    expect(ok.statusCode).toBe(400);
    // And signed out, nothing reaches the client: the consent routes need a person.
    const anon = await app.inject({ method: "POST", url: CONSENT_PATH, headers: { "x-commons": "1" }, payload: { ...authParams(cid, challenge, { response_type: "x" }), decision: "return" } });
    expect(anon.statusCode).toBe(401);
  });

  it("review 2, a client name can't carry bidi or invisible characters", async () => {
    const res = await app.inject({
      method: "POST", url: REGISTER_PATH,
      payload: { client_name: "Good‮moc.live‬ App​‏⁦⁩﻿‎⁠", redirect_uris: [CB] },
    });
    expect(res.statusCode).toBe(201);
    const name = res.json().client_name as string;
    expect(name).toBe("Goodmoc.live App");
    expect(/[​-‏‪-‮⁠-⁩﻿]/u.test(name)).toBe(false);
    const blank = await app.inject({ method: "POST", url: REGISTER_PATH, payload: { client_name: "​‮", redirect_uris: [CB] } });
    expect(blank.json().client_name).toBe("client.example");
  });

  it("a good request goes to the consent page with every parameter; the page needs a signed-in person", async () => {
    const cid = await clientId();
    const { challenge } = pkce();
    const params = authParams(cid, challenge);
    const res = await app.inject({ method: "GET", url: `${AUTHORIZE_PATH}?${qs(params)}` });
    expect(res.statusCode).toBe(302);
    const to = new URL(res.headers.location as string, ORIGIN);
    expect(to.pathname).toBe("/oauth/consent");
    expect(Object.fromEntries(to.searchParams)).toEqual(params);
    const signedOut = await app.inject({ method: "GET", url: `${CONSENT_PATH}?${qs(params)}` });
    expect(signedOut.statusCode).toBe(401);
    const post = await app.inject({ method: "POST", url: CONSENT_PATH, headers: { "x-commons": "1" }, payload: { ...params, decision: "approve" } });
    expect(post.statusCode).toBe(401);
  });

  it("the consent view shows the client's name and redirect host and ONLY the person's own agents", async () => {
    const alice = await person(app);
    const bob = await person(app);
    const a1 = await agentOf(alice);
    const b1 = await agentOf(bob);
    const cid = await clientId();
    const { challenge } = pkce();
    const view = await alice.req("GET", `${CONSENT_PATH}?${qs(authParams(cid, challenge))}`);
    expect(view.statusCode).toBe(200);
    expect(view.json().client).toEqual({ name: "Test Client", redirectHost: "client.example" });
    const ids = (view.json().agents as { id: string }[]).map((a) => a.id);
    expect(ids).toContain(a1.id);
    expect(ids).not.toContain(b1.id);
  });

  it("a person can't grant an agent they don't own (or a missing one); deny goes back as access_denied", async () => {
    const alice = await person(app);
    const bob = await person(app);
    const bobs = await agentOf(bob);
    const cid = await clientId();
    const { challenge } = pkce();
    const params = authParams(cid, challenge);
    const res = await approve(alice, params, bobs.id);
    expect(res.statusCode).toBe(403);
    expect((await approve(alice, params, "00000000-0000-4000-8000-0000000000aa")).statusCode).toBe(403);
    expect(await db.select().from(oauthGrants).where(eq(oauthGrants.agentId, bobs.id))).toEqual([]);
    const denied = await alice.req("POST", CONSENT_PATH, { ...params, decision: "deny" });
    expect(denied.statusCode).toBe(200);
    const back = new URL(denied.json().redirect);
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.get("state")).toBe("st-123");
    expect(back.searchParams.get("code")).toBeNull();
    // An agent can't approve anything (people only).
    const mine = await agentOf(alice);
    const asAgent = await app.inject({ method: "GET", url: `${CONSENT_PATH}?${qs(params)}`, headers: { authorization: `Bearer ${mine.key}` } });
    expect(asAgent.statusCode).toBe(403);
  });

  it("approve: the redirect carries the code, the state and iss; the code is stored hashed", async () => {
    const f = await flow();
    const back = new URL((await approve(f.owner, f.params, f.agent.id)).json().redirect);
    expect(back.searchParams.get("state")).toBe("st-123");
    expect(back.searchParams.get("iss")).toBe(ORIGIN);
    const [row] = await db.select().from(oauthCodes).where(eq(oauthCodes.codeHash, hashSecret(f.code)));
    expect(row).toBeTruthy();
    const dump = JSON.stringify(await db.select().from(oauthCodes));
    expect(dump).not.toContain(f.code);
  });
});

// ---------------------------------------------------------------- token

describe("the token endpoint", () => {
  it("PKCE is checked: a wrong or missing verifier is invalid_grant and (round 3, item 3) doesn't spend the code", async () => {
    const f = await flow();
    const missing = await f.exchange({ code_verifier: "" });
    expect(missing.statusCode).toBe(400);
    const wrong = await f.exchange({ code_verifier: pkce().verifier });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error).toBe("invalid_grant");
    expect(wrong.headers["cache-control"]).toBe("no-store");
    const right = await f.exchange(); // the wrong try spent nothing
    expect(right.statusCode).toBe(200);
  });

  it("a code is single use: a second exchange is refused and revokes what the first issued", async () => {
    const f = await flow();
    const first = await f.exchange();
    expect(first.statusCode).toBe(200);
    const access = first.json().access_token as string;
    expect((await whoami(access)).status).toBe(200);
    const again = await f.exchange();
    expect(again.statusCode).toBe(400);
    expect(again.json().error).toBe("invalid_grant");
    expect((await whoami(access)).status).toBe(401);
  });

  it("the code is bound to its client and redirect URI, and lives 60 seconds", async () => {
    const other = await clientId();
    const a = await flow();
    expect((await a.exchange({ client_id: other })).statusCode).toBe(400);
    const b = await flow();
    expect((await b.exchange({ redirect_uri: `${CB}/` })).statusCode).toBe(400);
    const c = await flow();
    expect((await c.exchange({ resource: "https://elsewhere.example/mcp" })).json().error).toBe("invalid_target");
    const d = await flow();
    offset += CODE_TTL_MS + 1000;
    try {
      expect((await d.exchange()).statusCode).toBe(400);
    } finally {
      offset -= CODE_TTL_MS + 1000;
    }
  });

  it("tokens are opaque, stored only as hashes; access lives an hour", async () => {
    const t = await tokens();
    expect(t.token_type).toBe("Bearer");
    expect(t.expires_in).toBe(ACCESS_TTL_MS / 1000);
    const rows = await db.select().from(oauthTokens);
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain(t.access_token);
    expect(dump).not.toContain(t.refresh_token);
    expect(rows.some((r) => r.tokenHash === hashSecret(t.access_token) && r.kind === "access")).toBe(true);
    offset += ACCESS_TTL_MS + 1000;
    try {
      expect((await whoami(t.access_token)).status).toBe(401);
    } finally {
      offset -= ACCESS_TTL_MS + 1000;
    }
  });

  it("refresh rotates; a rotated refresh token used again revokes the whole grant", async () => {
    const t = await tokens();
    const r1 = await token({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: t.cid });
    expect(r1.statusCode, r1.body).toBe(200);
    const next = r1.json() as { access_token: string; refresh_token: string };
    expect(next.refresh_token).not.toBe(t.refresh_token);
    expect((await whoami(next.access_token)).status).toBe(200);
    // Wrong client: refused, and nothing ends.
    const other = await clientId();
    expect((await token({ grant_type: "refresh_token", refresh_token: next.refresh_token, client_id: other })).statusCode).toBe(400);
    // The old refresh token again: reuse. Every token of the grant dies, the new ones too.
    const reuse = await token({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: t.cid });
    expect(reuse.statusCode).toBe(400);
    expect(reuse.json().error).toBe("invalid_grant");
    expect((await whoami(next.access_token)).status).toBe(401);
    expect((await token({ grant_type: "refresh_token", refresh_token: next.refresh_token, client_id: t.cid })).statusCode).toBe(400);
  });

  it("an unknown grant type is unsupported_grant_type; a JSON body is read too", async () => {
    const res = await token({ grant_type: "password", username: "x", password: "y" });
    expect(res.json().error).toBe("unsupported_grant_type");
    const f = await flow();
    const json = await app.inject({
      method: "POST", url: TOKEN_PATH, payload: { grant_type: "authorization_code", code: f.code, code_verifier: f.verifier, client_id: f.cid, redirect_uri: CB },
    });
    expect(json.statusCode).toBe(200);
  });

  it("a client's own Authorization header at the token endpoint is not taken for a bad agent key", async () => {
    const f = await flow();
    const res = await app.inject({
      method: "POST", url: TOKEN_PATH,
      headers: { "content-type": "application/x-www-form-urlencoded", authorization: "Basic Y2xpZW50Og==" },
      payload: qs({ grant_type: "authorization_code", code: f.code, code_verifier: f.verifier, client_id: f.cid, redirect_uri: CB }),
    });
    expect(res.statusCode).toBe(200);
  });
});

// ---------------------------------------------------------------- the bearer at /mcp

describe("an access token at /mcp", () => {
  it("resolves to exactly the agent approved, not the owner's other agent; only /mcp takes it", async () => {
    const owner = await person(app);
    const other = await agentOf(owner);
    const t = await tokens();
    const me = await whoami(t.access_token);
    expect(me.status).toBe(200);
    expect(JSON.parse(me.text).id).toBe(t.agent.id);
    expect(JSON.parse(me.text).id).not.toBe(other.id);
    // A REST route an agent key reaches: the token is no key there.
    const rest = await app.inject({ method: "GET", url: "/api/v1/agents/me", headers: { authorization: `Bearer ${t.access_token}` } });
    expect(rest.statusCode).toBe(401);
    // The audit trail: grant created by the person, token issued as the agent, both on agent:<id>.
    const rows = await db.select().from(auditLog).where(eq(auditLog.target, `agent:${t.agent.id}`));
    expect(rows.find((r) => r.action === "oauth.grant.create")?.actorId).toBe(t.owner.id);
    expect(rows.find((r) => r.action === "oauth.token.issue")?.actorId).toBe(t.agent.id);
  });

  it("a suspended agent's token is 403 as its key is; allowed_cidrs holds for it", async () => {
    const t = await tokens();
    await db.update(agents).set({ status: "suspended" }).where(eq(agents.id, t.agent.id));
    expect((await whoami(t.access_token)).status).toBe(403);
    await db.update(agents).set({ status: "active", allowedCidrs: ["203.0.113.0/24"] }).where(eq(agents.id, t.agent.id));
    expect((await whoami(t.access_token)).status).toBe(401);
  });

  it("the owner sees the connection and REVOKE kills its tokens; someone else sees 404", async () => {
    const t = await tokens();
    const list = await t.owner.req("GET", `agents/${t.agent.id}/oauth`);
    expect(list.statusCode).toBe(200);
    expect(list.json()).toHaveLength(1);
    expect(list.json()[0]).toMatchObject({ clientName: "Test Client", redirectHost: "client.example" });
    const stranger = await person(app);
    expect((await stranger.req("GET", `agents/${t.agent.id}/oauth`)).statusCode).toBe(404);
    expect((await stranger.req("DELETE", `agents/${t.agent.id}/oauth/${list.json()[0].id}`)).statusCode).toBe(404);
    expect((await whoami(t.access_token)).status).toBe(200);
    const del = await t.owner.req("DELETE", `agents/${t.agent.id}/oauth/${list.json()[0].id}`);
    expect(del.statusCode).toBe(204);
    expect((await whoami(t.access_token)).status).toBe(401);
    expect((await token({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: t.cid })).statusCode).toBe(400);
    expect((await t.owner.req("GET", `agents/${t.agent.id}/oauth`)).json()).toEqual([]);
    const [revoked] = await db.select().from(auditLog).where(and(eq(auditLog.target, `agent:${t.agent.id}`), eq(auditLog.action, "oauth.grant.revoke")));
    expect(revoked.actorId).toBe(t.owner.id);
  });

  it("review 3, dead connections: a code never traded, or a refresh token run out, leaves no connection listed, and the sweep ends the grant", async () => {
    const f = await flow(); // approved, never exchanged
    expect((await f.owner.req("GET", `agents/${f.agent.id}/oauth`)).json()).toHaveLength(1); // the code is live 60 s
    offset += CODE_TTL_MS + 1000;
    try {
      expect((await f.owner.req("GET", `agents/${f.agent.id}/oauth`)).json()).toEqual([]);
      await sweepOAuth(db, { now: clock });
      expect(await db.select().from(oauthGrants).where(and(eq(oauthGrants.agentId, f.agent.id), isNull(oauthGrants.revokedAt)))).toEqual([]);
    } finally {
      offset -= CODE_TTL_MS + 1000;
    }
    const t = await tokens();
    expect((await t.owner.req("GET", `agents/${t.agent.id}/oauth`)).json()).toHaveLength(1);
    offset += REFRESH_TTL_MS + 1000;
    try {
      expect(await listConnections(db, { now: clock }, t.agent.id)).toEqual([]); // the session is past its 30 days by now
      await sweepOAuth(db, { now: clock });
      expect(await db.select().from(oauthGrants).where(and(eq(oauthGrants.agentId, t.agent.id), isNull(oauthGrants.revokedAt)))).toEqual([]);
    } finally {
      offset -= REFRESH_TTL_MS + 1000;
    }
    // A live one is left alone by the sweep.
    const live = await tokens();
    await sweepOAuth(db, { now: clock });
    expect((await whoami(live.access_token)).status).toBe(200);
    expect((await live.owner.req("GET", `agents/${live.agent.id}/oauth`)).json()).toHaveLength(1);
  });

  it("rotating the key, revoking the key, or deleting the agent kills its OAuth tokens; the new key still works", async () => {
    const a = await tokens();
    const rotated = await a.owner.req("POST", `agents/${a.agent.id}/key`);
    expect(rotated.statusCode).toBe(200);
    expect((await whoami(a.access_token)).status).toBe(401);
    expect((await whoami(rotated.json().key)).status).toBe(200);

    const b = await tokens();
    expect((await b.owner.req("DELETE", `agents/${b.agent.id}/key`)).statusCode).toBe(200);
    expect((await whoami(b.access_token)).status).toBe(401);
    expect((await token({ grant_type: "refresh_token", refresh_token: b.refresh_token, client_id: b.cid })).statusCode).toBe(400);

    const c = await tokens();
    expect((await c.owner.req("DELETE", `agents/${c.agent.id}`)).statusCode).toBe(204);
    expect((await whoami(c.access_token)).status).toBe(401);
  });

  it("the token counts against the same bad-credential limiter as keys", async () => {
    const limited = buildApp({ db, clock, publicOrigin: ORIGIN, badKeyLimiter: new LoginLimiter(2), mcpOAuth: { sweepMs: 0 } });
    try {
      const ip = "127.0.0.1"; // loopback: no HTTPS needed (a fresh limiter, so the address is this test's alone)
      const bad = `cmo_at_${"B".repeat(43)}`;
      const call = () => limited.inject({ method: "POST", url: MCP_PATH, remoteAddress: ip, headers: { authorization: `Bearer ${bad}`, "content-type": "application/json" }, payload: "{}" });
      expect((await call()).statusCode).toBe(401);
      expect((await call()).statusCode).toBe(401);
      expect((await call()).statusCode).toBe(429);
    } finally {
      await limited.close();
    }
  });
});

// ---------------------------------------------------------------- the cold security review (2026-12-17)

describe("cold review 1 (medium): the client table can't be filled", () => {
  it("registrations count an IPv6 address by its /64, and an IPv4-mapped address as its IPv4", async () => {
    const limited = buildApp({ db, clock, publicOrigin: ORIGIN, mcpOAuth: { sweepMs: 0, registrationLimiter: new LoginLimiter(2) } });
    try {
      expect((await register([CB], limited, "2001:db8:1:2::1")).statusCode).toBe(201);
      expect((await register([CB], limited, "2001:db8:1:2::ffff:9")).statusCode).toBe(201);
      expect((await register([CB], limited, "2001:db8:1:2:aaaa::3")).statusCode).toBe(429); // same /64
      expect((await register([CB], limited, "2001:db8:1:3::1")).statusCode).toBe(201); // the next /64
      expect((await register([CB], limited, "198.51.100.44")).statusCode).toBe(201);
      expect((await register([CB], limited, "::ffff:198.51.100.44")).statusCode).toBe(201);
      expect((await register([CB], limited, "198.51.100.44")).statusCode).toBe(429);
    } finally {
      await limited.close();
    }
  });

  it("round 3, item 1: no site-wide cap (it let 20 addresses lock everyone out): 210 addresses all register", async () => {
    const own = await testDb();
    const open = buildApp({ db: own.db, clock, publicOrigin: ORIGIN, mcpOAuth: { sweepMs: 0 } });
    try {
      for (let i = 0; i < 210; i++) {
        const res = await register([CB], open, `10.${Math.floor(i / 250)}.${i % 250}.7`);
        expect(res.statusCode, String(i)).toBe(201);
      }
    } finally {
      await open.close();
      await own.close();
    }
  }, 120_000);

  it("round 4: at the cap a client with no grant goes at once, unless a signed-in person opened its consent page within the hour; never one with a live grant", async () => {
    const own = await testDb();
    let off2 = 0;
    const clk = () => new Date(Date.now() + off2);
    const small = buildApp({ db: own.db, clock: clk, publicOrigin: ORIGIN, mcpOAuth: { sweepMs: 0, clientsMax: 2, registrationLimiter: new LoginLimiter(100_000) } });
    try {
      const reg = () => register([CB], small);
      const ids = async () => (await own.db.select().from(oauthClients)).map((r) => r.id).sort();
      const a = (await reg()).json().client_id as string;
      // A signs a person in all the way: a live grant (tokens).
      const owner = await person(small);
      const made = (await owner.req("POST", "agents", { name: `Cap Bot ${++n}` })).json() as CreatedAgentKey;
      const { verifier, challenge } = pkce();
      const code = codeOf((await approve(owner, authParams(a, challenge), made.agent.id)).json().redirect);
      expect((await token({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: a, redirect_uri: CB }, small)).statusCode).toBe(200);
      off2 += 1000;
      const b = (await reg()).json().client_id as string;
      // Full. B is a second old, nobody opened its page, and it is the only candidate: it goes rather than a 503.
      const c = await reg();
      expect(c.statusCode).toBe(201);
      expect(await ids()).toEqual([a, c.json().client_id].sort());
      expect(await ids()).not.toContain(b);
      // A signed-in person opens C's consent page: C is protected for an hour. A is live. Nothing can go.
      expect((await owner.req("GET", `${CONSENT_PATH}?${qs(authParams(c.json().client_id, pkce().challenge))}`)).statusCode).toBe(200);
      expect((await reg()).statusCode).toBe(503);
      off2 += 30 * 60 * 1000;
      expect((await reg()).statusCode).toBe(503);
      off2 += 31 * 60 * 1000; // the hour is over
      const d = await reg();
      expect(d.statusCode).toBe(201);
      expect(await ids()).toEqual([a, d.json().client_id].sort()); // C went, A (live) stayed
    } finally {
      await small.close();
      await own.close();
    }
  }, 60_000);

  it("round 4: unprotected clients go oldest first, ones under 2 minutes only when nothing else can; a person protects only their latest 5", async () => {
    const own = await testDb();
    let o = 0;
    const clk = () => new Date(Date.now() + o);
    const small = buildApp({ db: own.db, clock: clk, publicOrigin: ORIGIN, mcpOAuth: { sweepMs: 0, clientsMax: 6, registrationLimiter: new LoginLimiter(100_000) } });
    try {
      const reg = async () => (await register([CB], small)).json().client_id as string;
      const ids = async () => (await own.db.select().from(oauthClients)).map((r) => r.id);
      const k: string[] = [];
      for (let i = 0; i < 6; i++) {
        k.push(await reg());
        o += 1000;
      }
      o += 3 * 60 * 1000;
      // One person opens all six consent pages, in order: only the latest five are protected.
      const who = await person(small);
      for (const id of k) {
        expect((await who.req("GET", `${CONSENT_PATH}?${qs(authParams(id, pkce().challenge))}`)).statusCode).toBe(200);
        o += 1000;
      }
      const x = await reg();
      expect(await ids()).not.toContain(k[0]); // the one they opened first is no longer protected
      for (const id of k.slice(1)) expect(await ids()).toContain(id);
      // X is new and unprotected; every other client is protected: X goes rather than a 503 (the under-2-minutes tier).
      const y = await reg();
      expect(await ids()).not.toContain(x);
      expect(await ids()).toContain(y);
    } finally {
      await small.close();
      await own.close();
    }
  }, 60_000);

  it("round 4: registrations also count per IPv6 /48 (30 an hour), beside the /64", async () => {
    expect(REGISTRATIONS_PER_48_PER_HOUR).toBe(30);
    const limited = buildApp({
      db, clock, publicOrigin: ORIGIN,
      mcpOAuth: { sweepMs: 0, registrationLimiter: new LoginLimiter(100_000), registrationLimiter48: new LoginLimiter(2) },
    });
    try {
      expect((await register([CB], limited, "2001:db8:5:1::1")).statusCode).toBe(201);
      expect((await register([CB], limited, "2001:db8:5:2::1")).statusCode).toBe(201);
      expect((await register([CB], limited, "2001:db8:5:ffff::1")).statusCode).toBe(429); // same /48, another /64
      expect((await register([CB], limited, "2001:db8:6:1::1")).statusCode).toBe(201);
      expect((await register([CB], limited, "198.51.100.61")).statusCode).toBe(201); // IPv4 isn't cut to a /48
    } finally {
      await limited.close();
    }
  });
});

describe("cold review 2: a code seen by someone else can't be spent or end the connection", () => {
  it("a wrong client, redirect URI or verifier leaves the code unspent; a replay ends the grant only with all three right", async () => {
    const other = await clientId();
    const f = await flow();
    expect((await f.exchange({ client_id: other })).statusCode).toBe(400);
    expect((await f.exchange({ redirect_uri: `${CB}/` })).statusCode).toBe(400);
    const ok = await f.exchange();
    expect(ok.statusCode).toBe(200);
    const access = ok.json().access_token as string;
    // Replayed by someone else: refused, and the connection lives.
    expect((await f.exchange({ client_id: other })).statusCode).toBe(400);
    expect((await f.exchange({ redirect_uri: `${CB}/` })).statusCode).toBe(400);
    expect((await whoami(access)).status).toBe(200);
    // Round 3, item 3: client_id and redirect_uri sit in the same history as the code; the verifier is the proof.
    expect((await f.exchange({ code_verifier: pkce().verifier })).statusCode).toBe(400);
    expect((await whoami(access)).status).toBe(200);
    // Replayed by the client itself, verifier and all: the grant ends (RFC 6749 4.1.2).
    expect((await f.exchange()).statusCode).toBe(400);
    expect((await whoami(access)).status).toBe(401);
    // A wrong verifier from the right client no longer spends it.
    const g = await flow();
    expect((await g.exchange({ code_verifier: pkce().verifier })).statusCode).toBe(400);
    expect((await g.exchange()).statusCode).toBe(200);
  });
});

describe("cold review 3: a token used from a new address leaves a lasting record", () => {
  it("oauth.grant.new_ip once per new address, as a key's agent.key.new_ip", async () => {
    const t = await tokens();
    const rows = async () => (await db.select().from(auditLog)
      .where(and(eq(auditLog.target, `agent:${t.agent.id}`), eq(auditLog.action, "oauth.grant.new_ip")))).map((r) => r.ip).sort();
    const from = (ip: string) => app.inject({
      method: "POST", url: MCP_PATH, remoteAddress: ip,
      headers: { authorization: `Bearer ${t.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "whoami", arguments: {} } }),
    });
    expect((await from("127.0.0.1")).statusCode).toBe(200);
    expect((await from("127.0.0.1")).statusCode).toBe(200);
    expect(await rows()).toEqual(["127.0.0.1"]);
    expect((await from("::1")).statusCode).toBe(200);
    expect((await from("127.0.0.1")).statusCode).toBe(200); // seen before: no new row
    expect(await rows()).toEqual(["127.0.0.1", "::1"]);
  });
});

describe("cold review 4: an agent with no key can't be approved", () => {
  it("a keyless agent isn't offered, can't be approved, and the page says why", async () => {
    const owner = await person(app);
    const agent = await agentOf(owner);
    expect((await owner.req("DELETE", `agents/${agent.id}/key`)).statusCode).toBe(200);
    const cid = await clientId();
    const { challenge } = pkce();
    const params = authParams(cid, challenge);
    const view = await owner.req("GET", `${CONSENT_PATH}?${qs(params)}`);
    expect(view.json().agents).toEqual([]);
    expect(view.json().keylessOnly).toBe(true);
    expect((await approve(owner, params, agent.id)).statusCode).toBe(403);
  });
});

describe("cold review 5: an OAuth secret in one of our URLs is refused and its connection ends", () => {
  it("access token, refresh token or code in our URL: 400 and the grant ends; flag off, nothing is looked at", async () => {
    const t = await tokens();
    const res = await app.inject({ method: "GET", url: `/api/v1/health?t=${t.access_token}` });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: OAUTH_SECRET_IN_URL });
    expect((await whoami(t.access_token)).status).toBe(401);

    const r = await tokens();
    expect((await app.inject({ method: "GET", url: `/api/v1/rooms/${r.refresh_token}` })).statusCode).toBe(400);
    expect((await token({ grant_type: "refresh_token", refresh_token: r.refresh_token, client_id: r.cid })).statusCode).toBe(400);
    expect((await whoami(r.access_token)).status).toBe(401);

    const f = await flow();
    expect((await app.inject({ method: "GET", url: `/api/v1/me?c=${encodeURIComponent(f.code)}` })).statusCode).toBe(400);
    expect((await f.exchange()).statusCode).toBe(400);

    const o = await tokens();
    const offRes = await off.inject({ method: "GET", url: `/api/v1/health?t=${o.access_token}` });
    expect(offRes.statusCode).toBe(200);
    expect((await whoami(o.access_token)).status).toBe(200);
  });
});

// ---------------------------------------------------------------- round 3 (2026-12-17)

const DAY = 24 * 60 * 60 * 1000;
const big = () => new LoginLimiter(100_000);

describe("round 3, item 2: live grants per person are capped at approval", () => {
  it("the cap refuses in words pointing to REVOKE; REVOKE frees a place; two approvals at once count properly", async () => {
    expect(LIVE_GRANTS_PER_PERSON).toBe(20);
    expect(TOO_MANY_GRANTS).toMatch(/REVOKE/);
    const capped = buildApp({ db, clock, publicOrigin: ORIGIN, mcpOAuth: { sweepMs: 0, grantsPerPerson: 2, registrationLimiter: big() } });
    try {
      const owner = await person(capped);
      const agent = (await owner.req("POST", "agents", { name: `Grant Cap ${++n}` })).json() as CreatedAgentKey;
      const cid = (await register([CB], capped)).json().client_id as string;
      const go = (p: Person) => approve(p, authParams(cid, pkce().challenge), p === owner ? agent.agent.id : "");
      expect((await go(owner)).statusCode).toBe(200);
      expect((await go(owner)).statusCode).toBe(200);
      const third = await go(owner);
      expect(third.statusCode).toBe(403);
      expect(third.json()).toEqual({ error: TOO_MANY_GRANTS });
      const list = (await owner.req("GET", `agents/${agent.agent.id}/oauth`)).json() as { id: string }[];
      expect(list).toHaveLength(2);
      expect((await owner.req("DELETE", `agents/${agent.agent.id}/oauth/${list[0].id}`)).statusCode).toBe(204);
      expect((await go(owner)).statusCode).toBe(200);

      const two = await person(capped);
      const twoAgent = (await two.req("POST", "agents", { name: `Grant Cap ${++n}` })).json() as CreatedAgentKey;
      const statuses = (await Promise.all([0, 1, 2].map(() =>
        approve(two, authParams(cid, pkce().challenge), twoAgent.agent.id)))).map((r) => r.statusCode).sort();
      expect(statuses).toEqual([200, 200, 403]);
    } finally {
      await capped.close();
    }
  });
});

describe("round 3, item 4: a client that comes back after its grant ended", () => {
  it("a client that finished a sign-in stays 180 days after its last grant ended; one that never did goes after a day; gone is invalid_client", async () => {
    const own = await testDb();
    let o = 0;
    const clk = () => new Date(Date.now() + o);
    const a2 = buildApp({ db: own.db, clock: clk, publicOrigin: ORIGIN, mcpOAuth: { sweepMs: 0, registrationLimiter: big() } });
    try {
      const used = (await register([CB], a2)).json().client_id as string;
      const never = (await register([CB], a2)).json().client_id as string;
      const owner = await person(a2);
      const agent = (await owner.req("POST", "agents", { name: `Back Bot ${++n}` })).json() as CreatedAgentKey;
      const { verifier, challenge } = pkce();
      const code = codeOf((await approve(owner, authParams(used, challenge), agent.agent.id)).json().redirect);
      const t = await token({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: used, redirect_uri: CB }, a2);
      expect(t.statusCode).toBe(200);
      const [conn] = (await owner.req("GET", `agents/${agent.agent.id}/oauth`)).json() as { id: string }[];
      expect((await owner.req("DELETE", `agents/${agent.agent.id}/oauth/${conn.id}`)).statusCode).toBe(204);
      const ids = async () => (await own.db.select().from(oauthClients)).map((r) => r.id).sort();

      o += 2 * DAY;
      await sweepOAuth(own.db, { now: clk });
      expect(await ids()).toEqual([used]); // the never-used one went after a day; the used one stays
      o += 177 * DAY; // 179 days after its grant ended
      await sweepOAuth(own.db, { now: clk });
      expect(await ids()).toEqual([used]);
      o += 2 * DAY; // 181
      await sweepOAuth(own.db, { now: clk });
      expect(await ids()).toEqual([]);

      // Gone: the token endpoint says invalid_client (401), which tells an MCP client to register again.
      for (const body of [
        { grant_type: "refresh_token", refresh_token: t.json().refresh_token as string, client_id: used },
        { grant_type: "authorization_code", code, code_verifier: verifier, client_id: never, redirect_uri: CB },
      ]) {
        const res = await token(body, a2);
        expect(res.statusCode).toBe(401);
        expect(res.json().error).toBe("invalid_client");
      }
    } finally {
      await a2.close();
      await own.close();
    }
  }, 60_000);

  it("eviction takes never-used clients first, then the longest-ended", async () => {
    const own = await testDb();
    let o = 0;
    const clk = () => new Date(Date.now() + o);
    const a2 = buildApp({ db: own.db, clock: clk, publicOrigin: ORIGIN, mcpOAuth: { sweepMs: 0, clientsMax: 2, registrationLimiter: big() } });
    try {
      const x = (await register([CB], a2)).json().client_id as string; // oldest, signs in, then its grant ends
      const owner = await person(a2);
      const agent = (await owner.req("POST", "agents", { name: `Evict Bot ${++n}` })).json() as CreatedAgentKey;
      const { verifier, challenge } = pkce();
      const code = codeOf((await approve(owner, authParams(x, challenge), agent.agent.id)).json().redirect);
      expect((await token({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: x, redirect_uri: CB }, a2)).statusCode).toBe(200);
      const [conn] = (await owner.req("GET", `agents/${agent.agent.id}/oauth`)).json() as { id: string }[];
      expect((await owner.req("DELETE", `agents/${agent.agent.id}/oauth/${conn.id}`)).statusCode).toBe(204);
      o += 1000;
      const y = (await register([CB], a2)).json().client_id as string; // never used
      o += 2 * 60 * 60 * 1000;
      const z = await register([CB], a2);
      expect(z.statusCode).toBe(201);
      const ids = (await own.db.select().from(oauthClients)).map((r) => r.id).sort();
      expect(ids).toEqual([x, z.json().client_id].sort()); // Y (never used) went, though X is older
      expect(ids).not.toContain(y);
      // Now the never-used one is Z, under an hour old: X, the ended one, goes next.
      const w = await register([CB], a2);
      expect(w.statusCode).toBe(201);
      const after = (await own.db.select().from(oauthClients)).map((r) => r.id);
      expect(after).not.toContain(x);
      expect(after).toContain(z.json().client_id);
    } finally {
      await a2.close();
      await own.close();
    }
  }, 60_000);
});

describe("round 3, item 6: a leaked token's open waits stop at once", () => {
  it("a secret in our URL publishes agent.access (key) for the agent whose grant ended", async () => {
    const bus = new InProcessBus();
    const seen: AgentAccessEvent[] = [];
    bus.subscribeAgentAccess((e) => seen.push(e));
    const b = buildApp({ db, clock, publicOrigin: ORIGIN, bus, mcpOAuth: { sweepMs: 0 } });
    try {
      const t = await tokens();
      expect((await b.inject({ method: "GET", url: `/api/v1/health?t=${t.access_token}` })).statusCode).toBe(400);
      expect(seen).toContainEqual({ agentId: t.agent.id, reason: "key" });
    } finally {
      await b.close();
    }
  });
});

describe("round 4, item 2: revoke and exchange lock in the same order (code row, then client row)", () => {
  // PGlite runs one statement at a time, so the race can't be shown here; the order is read from the source instead.
  const src = readFileSync(new URL("./service.ts", import.meta.url), "utf8");
  const body = (name: string) => {
    const at = src.indexOf(`async function ${name}(`);
    expect(at, name).toBeGreaterThan(-1);
    return src.slice(at, src.indexOf("\n}\n", at));
  };
  it("endGrants deletes the codes before it stamps the clients (markEnded)", () => {
    const g = body("endGrants");
    expect(g.indexOf("tx.delete(oauthCodes)")).toBeGreaterThan(-1);
    expect(g.indexOf("markEnded(")).toBeGreaterThan(g.indexOf("tx.delete(oauthCodes)"));
  });
  it("exchangeCode claims the code before it touches the client row", () => {
    const x = body("exchangeCode");
    expect(x.indexOf(".update(oauthCodes)")).toBeGreaterThan(-1);
    expect(x.indexOf(".update(oauthClients)")).toBeGreaterThan(x.indexOf(".update(oauthCodes)"));
  });
});
