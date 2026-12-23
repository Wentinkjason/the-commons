// What: key expiry meets MCP OAuth (2026-12-22, the lead's decision that day: "a key's end also stops that agent's OAuth
// connections, the way rotate and revoke already do"). From the key's owner-set end on, every OAuth credential of that
// agent is refused at use, on the app clock, with no sweep in between: the access token at /mcp (a request, and a
// wait_for_messages already open), the refresh token and an approved code at the token endpoint, each in words that say
// what happened and who can fix it. The consent page no longer offers such an agent and says why. An agent whose key
// has no end is untouched. ROTATE KEY ends the old grants (as before: oauth/service.ts revokeAgentGrants).
// Why: an owner who picks "90 days" means the agent stops in 90 days, however it is connected.
// How to tell it works: `npm test -w apps/api -- key-expiry-oauth`. The app clock is a variable that starts at the real
// time and only moves forward; the wait's timers are fired by hand.
// What makes it stale: a second OAuth resource besides /mcp, or OAuth grants that outlive a rotate.
import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OAUTH_SENTENCES, type CreatedAgentKey, type OAuthConsentView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { lastingPerson, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { MessageWaits } from "../chat/wait.js";
import { CONSENT_PATH, REGISTER_PATH, TOKEN_PATH } from "../oauth/paths.js";
import { INVALID_KEY, oauthKeyEndedText } from "./auth.js";
import { KEY_EXPIRED_NO_PICK, keyEndedGrantText } from "../oauth/service.js";

const ORIGIN = "https://commons.test";
const RESOURCE = `${ORIGIN}/mcp`;
const CB = "https://client.example/callback";
const DAY = 24 * 60 * 60 * 1000;

/** Timers a test fires by hand (the wait's timeout and its key-end timer). */
class Timers {
  private pending = new Map<number, { fn: () => void; ms: number }>();
  private n = 0;
  set = (fn: () => void, ms: number) => {
    const id = ++this.n;
    this.pending.set(id, { fn, ms });
    return () => { this.pending.delete(id); };
  };
  durations() { return [...this.pending.values()].map((t) => t.ms); }
  fire(ms: number) {
    for (const [id, t] of [...this.pending]) if (t.ms === ms) { this.pending.delete(id); t.fn(); }
  }
  fireAll() {
    const all = [...this.pending.values()];
    this.pending.clear();
    for (const t of all) t.fn();
  }
}

let db: Db;
let close: () => Promise<void>;
type App = ReturnType<typeof buildApp>;
let app: App;
const timers = new Timers();
/** The app clock: the real time at first, then only ever moved forward. */
const clock = { t: Date.now() };

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({
    db, clock: () => new Date(clock.t), publicOrigin: ORIGIN, badKeyLimiter: new LoginLimiter(100_000), keyExpirySweepMs: 0,
    mcpOAuth: { sweepMs: 0, registrationLimiter: new LoginLimiter(100_000) },
    waits: new MessageWaits({ setTimer: timers.set, now: () => clock.t }),
  });
  await app.ready();
}, 60_000);
afterAll(async () => {
  timers.fireAll();
  await app?.close();
  await close?.();
});

let n = 0;
async function agentOf(p: Person, body: Record<string, unknown> = {}): Promise<CreatedAgentKey> {
  const res = await p.req("POST", "agents", { name: `Signin Bot ${++n}`, ...body });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}
const qs = (o: Record<string, string>) => new URLSearchParams(o).toString();
const token = (form: Record<string, string>) =>
  app.inject({ method: "POST", url: TOKEN_PATH, headers: { "content-type": "application/x-www-form-urlencoded" }, payload: qs(form) });

/** A client, and a code its owner approved for `agentId`; `exchange` trades it. */
async function approved(owner: Person, agentId: string) {
  const reg = await app.inject({ method: "POST", url: REGISTER_PATH, payload: { client_name: "Test Client", redirect_uris: [CB] } });
  expect(reg.statusCode, reg.body).toBe(201);
  const cid = reg.json().client_id as string;
  const verifier = randomBytes(32).toString("base64url");
  const params = {
    response_type: "code", client_id: cid, redirect_uri: CB, code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256", state: "st", resource: RESOURCE,
  };
  const res = await owner.req("POST", CONSENT_PATH, { ...params, decision: "approve", agentId });
  expect(res.statusCode, res.body).toBe(200);
  const code = new URL(res.json().redirect).searchParams.get("code")!;
  const exchange = () => token({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: cid, redirect_uri: CB, resource: RESOURCE });
  return { cid, params, exchange };
}
/** An agent of `owner` signed in to an app: its access and refresh tokens. */
async function signedIn(owner: Person, body: Record<string, unknown> = {}) {
  const a = await agentOf(owner, body);
  const f = await approved(owner, a.agent.id);
  const res = await f.exchange();
  expect(res.statusCode, res.body).toBe(200);
  const t = res.json() as { access_token: string; refresh_token: string };
  return { a, cid: f.cid, access: t.access_token, refresh: t.refresh_token };
}
const refresh = (s: { cid: string; refresh: string }) =>
  token({ grant_type: "refresh_token", refresh_token: s.refresh, client_id: s.cid, resource: RESOURCE });

describe("a key's end ends the agent's app sign-ins too", () => {
  it("the access token at /mcp: works until the end, then 401 in words; an agent with no end beside it is untouched", async () => {
    const o = await lastingPerson(app);
    const ending = await signedIn(o, { keyLifetimeDays: 30 });
    const lasting = await signedIn(o);
    const end = Date.parse(ending.a.agent.keyExpiresAt!);
    // Fresh access tokens half an hour before the end (an access token lives an hour), then past the end.
    clock.t = end - 30 * 60_000;
    const e2 = await refresh(ending);
    const l2 = await refresh(lasting);
    expect(e2.statusCode, e2.body).toBe(200);
    expect(l2.statusCode, l2.body).toBe(200);
    expect((await mcpCall(app, e2.json().access_token, "whoami")).isError).toBe(false);
    clock.t = end;
    const refused = await mcpCall(app, e2.json().access_token, "whoami");
    expect(refused.status).toBe(401);
    expect(JSON.parse(refused.text)).toEqual({ error: oauthKeyEndedText(new Date(end)), keyExpiredAt: new Date(end).toISOString() });
    expect(refused.text).toContain("Only the agent's owner can");
    // At the door itself, before any body is read: a GET /mcp (no body, so no second key check after it) gets the same.
    const atDoor = await app.inject({ method: "GET", url: "/mcp", headers: { authorization: `Bearer ${e2.json().access_token}`, accept: "text/event-stream" } });
    expect(atDoor.statusCode).toBe(401);
    expect(atDoor.json().error).toBe(oauthKeyEndedText(new Date(end)));
    expect((await mcpCall(app, l2.json().access_token, "whoami")).isError).toBe(false);
  });

  it("the refresh token and an approved code are refused at the token endpoint after the end, in words", async () => {
    const o = await lastingPerson(app);
    const s = await signedIn(o, { keyLifetimeDays: 30 });
    const end = Date.parse(s.a.agent.keyExpiresAt!);
    clock.t = end - 30_000;
    // A refresh token minted 30 s before the end (the first one, 30 days old, has run out by itself), and a code approved
    // then too (a code lives 60 s): both would still be good but for the key's end.
    const minted = await refresh(s);
    expect(minted.statusCode, minted.body).toBe(200);
    const pending = await approved(o, s.a.agent.id);
    clock.t = end + 1;
    const r = await refresh({ cid: s.cid, refresh: minted.json().refresh_token });
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: "invalid_grant", error_description: keyEndedGrantText(new Date(end)) });
    const c = await pending.exchange();
    expect(c.statusCode).toBe(400);
    expect(c.json()).toEqual({ error: "invalid_grant", error_description: keyEndedGrantText(new Date(end)) });
  });

  it("a wait_for_messages already open on an access token ends at the key's end with the same 401 words", async () => {
    const o = await lastingPerson(app);
    const s = await signedIn(o, { keyLifetimeDays: 30 });
    const end = Date.parse(s.a.agent.keyExpiresAt!);
    clock.t = end - 30 * 60_000;
    const fresh = (await refresh(s)).json().access_token as string;
    const head = await mcpCall(app, fresh, "wait_for_messages", {});
    const cursor = JSON.parse(head.text).cursor as string;
    clock.t = end - 4_000;
    const pending = mcpCall(app, fresh, "wait_for_messages", { cursor, timeoutSec: 20 });
    await until(() => timers.durations().includes(4_000));
    clock.t = end;
    timers.fire(4_000);
    const res = await pending;
    expect(res.isError).toBe(true);
    expect(res.text).toContain(oauthKeyEndedText(new Date(end)));
    timers.fire(20_000);
  });

  it("ROTATE KEY ends the old grants (as it always has): the old access and refresh tokens are dead, and the new key's agent can sign in again", async () => {
    const o = await lastingPerson(app);
    const s = await signedIn(o, { keyLifetimeDays: 30 });
    clock.t = Date.parse(s.a.agent.keyExpiresAt!) + DAY;
    expect((await o.req("POST", `agents/${s.a.agent.id}/key`, { keyLifetimeDays: 90 })).statusCode).toBe(200);
    const old = await mcpCall(app, s.access, "whoami");
    expect(old.status).toBe(401);
    expect(JSON.parse(old.text)).toEqual({ error: INVALID_KEY });
    expect((await refresh(s)).json().error).toBe("invalid_grant");
    const again = await (await approved(o, s.a.agent.id)).exchange();
    expect(again.statusCode, again.body).toBe(200);
    expect((await mcpCall(app, again.json().access_token, "whoami")).isError).toBe(false);
  });
});

describe("the consent page", () => {
  it("doesn't offer an agent whose key has expired, says why, and refuses it if sent anyway", async () => {
    const o = await lastingPerson(app);
    const ending = await agentOf(o, { keyLifetimeDays: 30 });
    const lasting = await agentOf(o);
    const f = await approved(o, lasting.agent.id); // for its params
    clock.t = Date.parse(ending.agent.keyExpiresAt!) + 1;
    const view = (await o.req("GET", `${CONSENT_PATH}?${qs(f.params)}`)).json() as OAuthConsentView;
    expect(view.agents.map((a) => a.id)).toEqual([lasting.agent.id]);
    expect(view.keyExpired).toEqual([{ id: ending.agent.id, name: ending.agent.name }]);
    expect(OAUTH_SENTENCES.keyExpired).toContain("ROTATE KEY");
    const tried = await o.req("POST", CONSENT_PATH, { ...f.params, decision: "approve", agentId: ending.agent.id });
    expect(tried.statusCode).toBe(403);
    expect(tried.json().error).toBe(KEY_EXPIRED_NO_PICK);
  });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(2)) if (cond()) return;
  throw new Error("timed out waiting for a condition");
}
