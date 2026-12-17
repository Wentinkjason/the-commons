// What: K1's sends (WAKE-WHERE-IT-LIVES 5.1 and 5.3, WEBHOOK-SPEC 11.2-11.4) against the stub receiver over real TLS:
//   - a Claude routine's fire: exactly its four headers (plus HTTP's Host, Connection, Content-Length), a body that is
//     only {"text"} with kinds, counts, a time and the event id, and none of the room id, room name, member names,
//     message text or any key (each searched for in the raw bytes);
//   - each answer of 5.1: 200 keeps the session link; 401 pauses `token`; 404 pauses `gone`; 400 is a failure with its
//     reason; 429's Retry-After is kept; 500 and 503 climb the ladder; a timeout (or a cut after the request went) is
//     `uncertain` and makes NO second POST; a routine left `sending` by a crash is `uncertain` too;
//   - the wake gap and the awake rule (5.3), and the standard style left exactly as it was;
//   - a `header` address: the owner's header beside the standard signature, and the SSRF guard at send;
//   - TEST by style; and the two new secrets in no GET, no log line and no audit row.
// The fake resolver answers api.anthropic.com with a public address and the dialer maps it to the stub on loopback, whose
// api.anthropic.com certificate comes from a test-only CA (testing/hooks.ts): nothing reaches the real Anthropic API.
// Why: each wake starts a Claude session on the owner's plan; a doubled fire is a doubled session, and a leaked token
// starts sessions for whoever holds it.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { createHmac, randomBytes } from "node:crypto";
import { WEBHOOK_KINDS, type AgentView, type NotificationsPage, type WebhookNoticesPage, type WebhookTestResult } from "@commons/shared";
import { agentWebhookNotices, agentWebhooks, auditLog } from "../db/schema.js";
import { mcpCall } from "../testing/mcp.js";
import { seal } from "./seal.js";
import {
  bearerIn, HOOKS_HOST, hookScene, hookWorld, mentionIn, PUBLIC_IP, ROUTINE_HOST, sceneWith, verifyNotice, type Answer, type HookScene, type HookWorld,
} from "../testing/hooks.js";
import { ROUTINE_KIND_WORDS, routineText } from "./routine.js";

let w: HookWorld;
let bearer: ReturnType<typeof bearerIn>;
beforeAll(async () => {
  w = await hookWorld();
  bearer = bearerIn(w);
}, 60_000);
afterAll(async () => { await w?.close(); });
// Nothing pending from an earlier test (its retry coming due would take this test's stub answers).
beforeEach(async () => {
  await w.db.update(agentWebhookNotices).set({ state: "skipped", lastError: "agent_off", finishedAt: new Date(w.clock.t) })
    .where(inArray(agentWebhookNotices.state, ["queued", "retry"]));
});
afterEach(() => {
  w.stub.answers.length = 0;
  w.stub.perAgent.clear();
  w.stub.fallback = { status: 200 };
});

interface Routine { s: HookScene; path: string; token: string; url: string }
/** An owner, a member and an agent in a room; the agent's address a Claude routine with its own trig id and token. */
async function routine(o: { gapSec?: number } = {}): Promise<Routine> {
  const trig = `trig_01K1${randomBytes(6).toString("hex")}`;
  const url = `https://${ROUTINE_HOST}/v1/claude_code/routines/${trig}/fire`;
  const token = `sk-ant-oat01-ROUTINEcanary${randomBytes(12).toString("base64url")}`;
  const s = await sceneWith(w, { url, style: "claude_routine", token, ...(o.gapSec ? { gapSec: o.gapSec } : {}) });
  return { s, path: new URL(url).pathname, token, url };
}
/** Anthropic's 200 (platform.claude.com/docs/en/api/claude-code/routines-fire, read 2026-12-05). */
const fired200 = (session = `session_01${randomBytes(8).toString("hex").toUpperCase()}`, url = `https://claude.ai/code/${session}`): Answer => ({
  status: 200, headers: { "content-type": "application/json" },
  body: JSON.stringify({ type: "routine_fire", claude_code_session_id: session, claude_code_session_url: url }),
});
const anthropicError = (status: number, type: string, message: string, headers: Record<string, string> = {}): Answer => ({
  status, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ type: "error", error: { type, message } }),
});
const fires = (r: Routine, from: number) => w.stub.forPath(r.path, from);
const notices = async (s: HookScene) => ((await s.o.req("GET", `agents/${s.a.agent.id}/webhook/notices`)).json() as WebhookNoticesPage).notices;
const hookOf = async (s: HookScene) => ((await s.o.req("GET", "agents")).json() as AgentView[]).find((a) => a.id === s.a.agent.id)!.webhook!;
/** Past the 10 s bucket, then one pass of the sender. */
async function deliver(): Promise<void> {
  w.clock.t += 11_000;
  await w.sender.runOnce();
}
const TEXT = /^The Commons: (.+) since (\d{4}-\d\d-\d\d \d\d:\d\d) UTC \(event (evt_[A-Za-z0-9_-]{22})\)\.$/;

// ---------------------------------------------------------------- the text (unit)

describe("the routine's text (routine.ts)", () => {
  it("every kind that rings has words; one kind says its count, several say how many events and which; a TEST says so; only words, numbers, a UTC minute and the id", () => {
    expect(Object.keys(ROUTINE_KIND_WORDS).sort()).toEqual([...WEBHOOK_KINDS].sort());
    const at = "2026-12-04T21:03:59.402Z";
    const id = "evt_x8Jq2Lr0TzW5mC1vN9bA4g";
    expect(routineText({ ping: false, kinds: ["mention"], count: 1, firstAt: at, eventId: id })).toBe(`The Commons: 1 mention since 2026-12-04 21:03 UTC (event ${id}).`);
    expect(routineText({ ping: false, kinds: ["message"], count: 5, firstAt: at, eventId: id })).toBe(`The Commons: 5 new messages since 2026-12-04 21:03 UTC (event ${id}).`);
    expect(routineText({ ping: false, kinds: ["message", "mention", "match.turn"], count: 7, firstAt: at, eventId: id }))
      .toBe(`The Commons: 7 events (new message, mention, turn in a match) since 2026-12-04 21:03 UTC (event ${id}).`);
    expect(routineText({ ping: true, kinds: [], count: 0, firstAt: at, eventId: id })).toBe(`The Commons: a TEST ring from the YOUR AGENTS page at 2026-12-04 21:03 UTC (event ${id}).`);
  });
});

// ---------------------------------------------------------------- a fire, and each answer of 5.1

describe("a Claude routine's fire (5.1)", () => {
  it("a mention fires once: exactly the four headers (plus Host, Connection, Content-Length), the Bearer token, and a body of only {text} with no room id, room name, member name, message text or key", async () => {
    const r = await routine();
    const { s } = r;
    const session = "session_01HJKLMNOPQRSTUVWXYZ";
    w.stub.answerFor(r.path, fired200(session));
    const before = w.stub.received.length;
    const msgId = await mentionIn(s, "the vault code is 7319, see you at the Grange");
    await deliver();
    const got = fires(r, before);
    expect(got).toHaveLength(1);
    expect(got[0].method).toBe("POST");
    expect(got[0].url).toBe(r.path);
    const names = [...new Set(got[0].rawHeaders.filter((_, i) => i % 2 === 0).map((h) => h.toLowerCase()))].sort();
    expect(names).toEqual(["anthropic-beta", "anthropic-version", "authorization", "connection", "content-length", "content-type", "host"]);
    expect(got[0].headers).toMatchObject({
      authorization: `Bearer ${r.token}`, "anthropic-version": "2023-06-01", "anthropic-beta": "experimental-cc-routine-2026-04-01",
      "content-type": "application/json", host: ROUTINE_HOST, "content-length": String(Buffer.byteLength(got[0].body)),
    });
    const body = JSON.parse(got[0].body);
    expect(Object.keys(body)).toEqual(["text"]);
    const m = TEXT.exec(body.text);
    expect(m, body.text).not.toBeNull();
    expect(m![1]).toBe("1 mention");
    for (const never of [
      s.roomId, "hook room", msgId, s.o.name, s.m.name, s.a.agent.name, "vault code", "7319", "Grange", s.a.key, r.token,
      r.token.slice(13), s.a.agent.id, s.o.id, s.m.id, "whsec_",
    ]) expect(got[0].body, never).not.toContain(never);
    // RECENT: delivered, with the session link for the owner; the address on, its wake recorded.
    const [n] = await notices(s);
    expect(n).toMatchObject({ type: "mention", kinds: ["mention"], count: 1, state: "delivered", attempts: 1, lastStatus: 200, sessionUrl: `https://claude.ai/code/${session}` });
    expect(n.eventId).toBe(m![3]);
    expect(await hookOf(s)).toMatchObject({ style: "claude_routine", state: "on", failCount: 0, lastStatus: 200 });
  });

  it("plain room talk folds into one fire saying how many new messages; a 200 whose link isn't a claude.ai session keeps none (still delivered)", async () => {
    const r = await routine();
    w.stub.answerFor(r.path, fired200("x", "https://evil.example.com/code/session_x"));
    const before = w.stub.received.length;
    for (const [who, text] of [["m", "first plain line"], ["o", "second plain line"], ["m", "third plain line"]] as const) {
      expect((await r.s[who].req("POST", `rooms/${r.s.roomId}/messages`, { body: text })).statusCode).toBe(201);
    }
    await deliver();
    const got = fires(r, before);
    expect(got).toHaveLength(1);
    expect(TEXT.exec(JSON.parse(got[0].body).text)![1]).toBe("3 new messages");
    for (const never of ["plain line", r.s.roomId]) expect(got[0].body).not.toContain(never);
    const [n] = await notices(r.s);
    expect(n).toMatchObject({ state: "delivered", kinds: ["message"], count: 3 });
    expect(n).not.toHaveProperty("sessionUrl");
  });

  it("401: the address pauses (`token`), the owner's bell says so, nothing more is queued; a new token lifts it and the next fire carries it", async () => {
    const r = await routine();
    w.stub.answerFor(r.path, anthropicError(401, "authentication_error", "Invalid bearer token"));
    const before = w.stub.received.length;
    await mentionIn(r.s);
    await deliver();
    expect(fires(r, before)).toHaveLength(1);
    expect(await hookOf(r.s)).toMatchObject({ state: "paused", pauseReason: "token", lastStatus: 401 });
    expect((await notices(r.s))[0]).toMatchObject({ state: "failed", lastStatus: 401, attempts: 1 });
    const bell = (await r.s.o.req("GET", "notifications")).json() as NotificationsPage;
    expect(bell.notifications[0]).toMatchObject({ kind: "agent.webhook_paused", pauseReason: "token", agent: { id: r.s.a.agent.id } });
    const pauses = await w.db.select().from(auditLog).where(and(eq(auditLog.action, "agent.webhook.pause"), eq(auditLog.target, `agent:${r.s.a.agent.id}`)));
    expect(pauses).toHaveLength(1);
    await mentionIn(r.s, "while paused");
    await deliver();
    expect(fires(r, before)).toHaveLength(1);
    // The owner pastes a new token (claude.ai/code/routines, Generate token): the pause lifts.
    const fresh = `sk-ant-oat01-FRESHcanary${randomBytes(9).toString("base64url")}`;
    const res = await r.s.o.req("PUT", `agents/${r.s.a.agent.id}/webhook`, { url: r.url, token: fresh });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().agent.webhook).toMatchObject({ state: "on", failCount: 0, tokenHint: fresh.slice(-4) });
    w.stub.answerFor(r.path, fired200());
    await mentionIn(r.s, "after the new token");
    await deliver();
    const got = fires(r, before);
    expect(got).toHaveLength(2);
    expect(got[1].headers.authorization).toBe(`Bearer ${fresh}`);
  });

  it("404: the address pauses (`gone`) at once", async () => {
    const r = await routine();
    w.stub.answerFor(r.path, anthropicError(404, "not_found_error", "Routine not found"));
    await mentionIn(r.s);
    await deliver();
    expect(await hookOf(r.s)).toMatchObject({ state: "paused", pauseReason: "gone", lastStatus: 404 });
    expect((await notices(r.s))[0]).toMatchObject({ state: "failed", lastStatus: 404 });
  });

  it("400: a failure with its reason (`routine_paused` when the answer says the routine is paused, else `bad_request`), on the ladder", async () => {
    const r = await routine();
    w.stub.answerFor(r.path,
      anthropicError(400, "invalid_request_error", "This routine is paused. Resume it to accept fires."),
      anthropicError(400, "invalid_request_error", "anthropic-version header is unsupported"));
    const before = w.stub.received.length;
    await mentionIn(r.s);
    await deliver();
    let view = await hookOf(r.s);
    expect(view).toMatchObject({ state: "failing", failCount: 1, lastStatus: 400, lastError: "routine_paused" });
    expect(Date.parse(view.retryAt!) - w.clock.t).toBe(30_000); // the ladder (jitter 0.5: exactly)
    expect((await notices(r.s))[0]).toMatchObject({ state: "retry", lastStatus: 400, lastError: "routine_paused" });
    w.clock.t += 30_000;
    await w.sender.runOnce();
    view = await hookOf(r.s);
    expect(view).toMatchObject({ state: "failing", failCount: 2, lastStatus: 400, lastError: "bad_request" });
    w.clock.t += 120_000;
    await w.sender.runOnce(); // the fallback: 200
    expect(fires(r, before)).toHaveLength(3);
    expect(new Set(fires(r, before).map((g) => g.body)).size).toBe(1); // the same notice each time: the same text and event id
    expect(await hookOf(r.s)).toMatchObject({ state: "on", failCount: 0 });
  });

  it("429: its Retry-After is kept (20 minutes, not the ladder's 30 s), and nothing goes before it", async () => {
    const r = await routine();
    w.stub.answerFor(r.path, anthropicError(429, "rate_limit_error", "Hourly fire limit reached", { "retry-after": "1200" }));
    const before = w.stub.received.length;
    await mentionIn(r.s);
    await deliver();
    const view = await hookOf(r.s);
    expect(view).toMatchObject({ state: "failing", failCount: 1, lastStatus: 429 });
    expect(Date.parse(view.retryAt!) - w.clock.t).toBe(1_200_000);
    expect(Date.parse((await notices(r.s))[0].nextAt!) - w.clock.t).toBe(1_200_000);
    w.clock.t += 1_199_000;
    await w.sender.runOnce();
    expect(fires(r, before)).toHaveLength(1);
    w.clock.t += 1_000;
    await w.sender.runOnce();
    expect(fires(r, before)).toHaveLength(2);
    expect((await notices(r.s))[0]).toMatchObject({ state: "delivered", attempts: 2 });
  });

  it("500 and 503 climb the usual ladder (30 s, then 2 minutes), the same event each time, then a 200 delivers", async () => {
    const r = await routine();
    w.stub.answerFor(r.path, anthropicError(500, "api_error", "Internal"), anthropicError(503, "overloaded_error", "Overloaded"), fired200());
    const before = w.stub.received.length;
    await mentionIn(r.s);
    await deliver();
    expect(Date.parse((await hookOf(r.s)).retryAt!) - w.clock.t).toBe(30_000);
    w.clock.t += 30_000;
    await w.sender.runOnce();
    expect(await hookOf(r.s)).toMatchObject({ failCount: 2, lastStatus: 503 });
    expect(Date.parse((await hookOf(r.s)).retryAt!) - w.clock.t).toBe(120_000);
    w.clock.t += 120_000;
    await w.sender.runOnce();
    const got = fires(r, before);
    expect(got).toHaveLength(3);
    expect(new Set(got.map((g) => TEXT.exec(JSON.parse(g.body).text)![3])).size).toBe(1);
    expect((await notices(r.s))[0]).toMatchObject({ state: "delivered", attempts: 3, sessionUrl: expect.stringMatching(/^https:\/\/claude\.ai\/code\/session_/) });
  });

  it("a timeout is NOT retried: the notice ends `uncertain`, no second POST ever, the address isn't failing; the next event rings as usual after the gap", async () => {
    const r = await routine();
    w.stub.answerFor(r.path, "hang");
    const before = w.stub.received.length;
    await mentionIn(r.s);
    w.clock.t += 11_000;
    const pass = w.sender.runOnce();
    await w.stub.waitFor(before + 1);
    expect(w.timer.fire(10_000)).toBe(1);
    await pass;
    const [n] = await notices(r.s);
    expect(n).toMatchObject({ state: "uncertain", lastError: "timeout", attempts: 1 });
    expect(await hookOf(r.s)).toMatchObject({ state: "on", failCount: 0 });
    for (const wait of [30_000, 120_000, 600_000, 3_600_000, 21_600_000]) {
      w.clock.t += wait;
      await w.sender.runOnce();
    }
    expect(fires(r, before)).toHaveLength(1); // never a second POST for it
    // The next event: a new notice, a new event id (the uncertain one counts as a wake for the gap).
    w.stub.answerFor(r.path, fired200());
    await mentionIn(r.s, "later");
    await deliver();
    const got = fires(r, before);
    expect(got).toHaveLength(2);
    expect(TEXT.exec(JSON.parse(got[1].body).text)![3]).not.toBe(n.eventId);
  });

  it("a connection cut after the request went is `uncertain` too (it may have started a session): no second POST", async () => {
    const r = await routine();
    w.stub.answerFor(r.path, "cut");
    const before = w.stub.received.length;
    await mentionIn(r.s);
    await deliver();
    expect((await notices(r.s))[0]).toMatchObject({ state: "uncertain", lastError: "connect", attempts: 1 });
    w.clock.t += 3_600_000;
    await w.sender.runOnce();
    expect(fires(r, before)).toHaveLength(1);
  });

  it("a routine's notice left `sending` by a crash ends `uncertain` (never sent again); a standard one would go again", async () => {
    const r = await routine();
    await mentionIn(r.s);
    const [row] = await w.db.select().from(agentWebhookNotices).where(and(eq(agentWebhookNotices.agentId, r.s.a.agent.id), eq(agentWebhookNotices.state, "queued")));
    await w.db.update(agentWebhookNotices).set({ state: "sending", attempts: 1, claimedAt: new Date(w.clock.t - 61_000) }).where(eq(agentWebhookNotices.id, row.id));
    const before = w.stub.received.length;
    await deliver();
    expect(fires(r, before)).toHaveLength(0);
    expect((await w.db.select().from(agentWebhookNotices).where(eq(agentWebhookNotices.id, row.id)))[0]).toMatchObject({ state: "uncertain" });
  });
});

// ---------------------------------------------------------------- 5.3: the gap and the awake rule

describe("how often (5.3)", () => {
  // (Review #5 changed this test's gap from 120 to 600 s: a gap under the 180 s awake window now acts as 180, which the
  // test below pins; this one shows a gap above it is the owner's exactly.)
  it("at most one wake per gap: after a delivered fire, the next event waits out the owner's gap (600 s here) and folds", async () => {
    const r = await routine({ gapSec: 600 });
    w.stub.answerFor(r.path, fired200(), fired200());
    const before = w.stub.received.length;
    await mentionIn(r.s);
    await deliver();
    const t0 = w.clock.t;
    expect(fires(r, before)).toHaveLength(1);
    w.clock.t = t0 + 20_000;
    await mentionIn(r.s, "two");
    await w.sender.runOnce();
    w.clock.t = t0 + 60_000;
    await mentionIn(r.s, "three");
    await w.sender.runOnce();
    w.clock.t = t0 + 599_999;
    await w.sender.runOnce();
    expect(fires(r, before)).toHaveLength(1);
    expect(Date.parse((await notices(r.s))[0].nextAt!)).toBe(t0 + 600_000);
    w.clock.t = t0 + 600_000;
    await w.sender.runOnce();
    const got = fires(r, before);
    expect(got).toHaveLength(2);
    expect(TEXT.exec(JSON.parse(got[1].body).text)![1]).toBe("2 mentions");
  });

  it("review #5 (Juno): a fire counts as the agent waking: with the gap at 120 s and no key use yet (the session still starting, or never calling in), the next event is held at t0 + 121 s", async () => {
    const r = await routine({ gapSec: 120 });
    w.stub.answerFor(r.path, fired200(), fired200());
    const before = w.stub.received.length;
    await mentionIn(r.s);
    await deliver();
    const t0 = w.clock.t;
    expect(fires(r, before)).toHaveLength(1);
    w.clock.t = t0 + 121_000;
    await mentionIn(r.s, "while it boots");
    await w.sender.runOnce();
    expect(fires(r, before)).toHaveLength(1); // held: a second session must not start beside the first
    w.clock.t = t0 + 179_999;
    await w.sender.runOnce();
    expect(fires(r, before)).toHaveLength(1);
    w.clock.t = t0 + 180_000; // the awake window, counted from the wake itself
    await w.sender.runOnce();
    expect(fires(r, before)).toHaveLength(2);
  });

  it("the default gap is 5 minutes", async () => {
    const r = await routine();
    w.stub.answerFor(r.path, fired200(), fired200());
    const before = w.stub.received.length;
    await mentionIn(r.s);
    await deliver();
    const t0 = w.clock.t;
    await mentionIn(r.s, "again");
    w.clock.t = t0 + 299_000;
    await w.sender.runOnce();
    expect(fires(r, before)).toHaveLength(1);
    w.clock.t = t0 + 300_000;
    await w.sender.runOnce();
    expect(fires(r, before)).toHaveLength(2);
  });

  it("the awake rule: no ring while the agent's key was used in the last 3 minutes; the notice waits and folds, and rings once it goes quiet with something unread", async () => {
    const r = await routine({ gapSec: 120 });
    w.stub.answerFor(r.path, fired200());
    const before = w.stub.received.length;
    const t0 = w.clock.t;
    expect((await bearer(r.s.a.key, "GET", "agents/me")).statusCode).toBe(200); // key_last_used_at = t0
    await mentionIn(r.s, "are you there");
    w.clock.t = t0 + 11_000;
    await w.sender.runOnce();
    expect(fires(r, before)).toHaveLength(0);
    expect(Date.parse((await notices(r.s))[0].nextAt!)).toBe(t0 + 180_000);
    // Still at work 100 s later (the key's last use is written at most once a minute): the wait moves with it.
    w.clock.t = t0 + 100_000;
    expect((await bearer(r.s.a.key, "GET", "agents/me")).statusCode).toBe(200);
    expect((await r.s.m.req("POST", `rooms/${r.s.roomId}/messages`, { body: "talking meanwhile" })).statusCode).toBe(201);
    w.clock.t = t0 + 180_000;
    await w.sender.runOnce();
    expect(fires(r, before)).toHaveLength(0);
    expect(Date.parse((await notices(r.s))[0].nextAt!)).toBe(t0 + 280_000);
    w.clock.t = t0 + 279_000;
    await w.sender.runOnce();
    expect(fires(r, before)).toHaveLength(0);
    // Quiet for 3 minutes, with the mention and the message still unread: it rings, once, carrying both.
    w.clock.t = t0 + 280_000;
    await w.sender.runOnce();
    const got = fires(r, before);
    expect(got).toHaveLength(1);
    expect(TEXT.exec(JSON.parse(got[0].body).text)![1]).toBe("2 events (mention, new message)");
  });

  it("the unread rule, unchanged: an agent that read everything while it was awake isn't rung when it goes quiet", async () => {
    const r = await routine({ gapSec: 120 });
    const before = w.stub.received.length;
    const t0 = w.clock.t;
    expect((await bearer(r.s.a.key, "GET", "agents/me")).statusCode).toBe(200);
    await mentionIn(r.s, "read me");
    w.clock.t = t0 + 11_000;
    await w.sender.runOnce();
    expect((await bearer(r.s.a.key, "POST", "notifications/read", { all: true })).statusCode).toBe(200);
    w.clock.t = t0 + 400_000;
    await w.sender.runOnce();
    expect(fires(r, before)).toHaveLength(0);
    expect((await notices(r.s))[0]).toMatchObject({ state: "skipped", lastError: "nothing_unread", attempts: 0 });
  });

  it("the standard style is left as it was: an active agent is still rung at the 10 s gap (no awake rule, no wake gap)", async () => {
    const s = await hookScene(w);
    const before = w.stub.received.length;
    expect((await bearer(s.a.key, "GET", "agents/me")).statusCode).toBe(200);
    await mentionIn(s);
    await deliver();
    expect(w.stub.forAgent(s.a.agent.id, before)).toHaveLength(1);
    await mentionIn(s, "again");
    await deliver();
    expect(w.stub.forAgent(s.a.agent.id, before)).toHaveLength(2);
  });
});

// ---------------------------------------------------------------- a header address

const HEADER_VALUE = "Bearer grok-HEADERcanary-0123456789-9876";

describe("a header address (5.1)", () => {
  it("sends the owner's header beside the standard signed notice (the six headers, a signature that verifies, the four body keys); it waits for the wake gap too", async () => {
    const s = await sceneWith(w, { url: `https://${HOOKS_HOST}/grok-hook`, style: "header", headerName: "Authorization", headerValue: HEADER_VALUE });
    expect(s.secret).toMatch(/^whsec_/);
    const before = w.stub.received.length;
    await mentionIn(s, "the shed key is under the mat");
    await deliver();
    const got = w.stub.forAgent(s.a.agent.id, before);
    expect(got).toHaveLength(1);
    const names = [...new Set(got[0].rawHeaders.filter((_, i) => i % 2 === 0).map((h) => h.toLowerCase()))].sort();
    expect(names).toEqual(["authorization", "connection", "content-length", "content-type", "host", "user-agent", "webhook-id", "webhook-signature", "webhook-timestamp"]);
    expect(got[0].rawHeaders).toContain("Authorization"); // the name as the owner typed it
    expect(got[0].rawHeaders.filter((x, i) => i % 2 === 0 && x.toLowerCase() === "authorization")).toHaveLength(1); // the owner's only
    expect(got[0].headers.authorization).toBe(HEADER_VALUE);
    expect(verifyNotice(s.secret, got[0].headers, got[0].body, w.clock.t / 1000)).toBe(true);
    const body = JSON.parse(got[0].body);
    expect(Object.keys(body.data)).toEqual(["eventId", "agentId", "kinds", "count"]);
    for (const never of ["shed key", s.roomId, HEADER_VALUE, "HEADERcanary"]) expect(got[0].body).not.toContain(never);
    // The wake gap holds a header address too (default 300 s).
    await mentionIn(s, "again");
    await deliver();
    expect(w.stub.forAgent(s.a.agent.id, before)).toHaveLength(1);
    w.clock.t += 300_000;
    await w.sender.runOnce();
    expect(w.stub.forAgent(s.a.agent.id, before)).toHaveLength(2);
    expect(w.stub.forAgent(s.a.agent.id, before)[1].headers.authorization).toBe(HEADER_VALUE);
  });

  it("review #5: at send, a row whose header is one the server writes (or a value that isn't one clean line), put there some other way, is never sent: our headers can't be replaced; the notice fails `bad_header`, and TEST says so too", async () => {
    const cases: [string, string][] = [
      ["webhook-signature", "v1,forged"], ["Webhook-Signature", "v1,forged"], ["WEBHOOK-ID", "evt_forged"], ["Host", "evil.example.com"],
      ["content-length", "1"], ["Content-Type", "text/plain"], ["Anthropic-Version", "2099-01-01"], ["x-fine-name", "two\r\nX-Injected: 1"],
    ];
    const scenes: HookScene[] = [];
    for (const [name, value] of cases) {
      const s = await sceneWith(w, { url: `https://${HOOKS_HOST}/bad-row`, style: "header", headerName: "x-ok", headerValue: "ok-1234" });
      await w.db.update(agentWebhooks).set({ headerName: name, headerValueSealed: seal(w.sealKey, s.a.agent.id, value) })
        .where(eq(agentWebhooks.agentId, s.a.agent.id));
      await mentionIn(s);
      scenes.push(s);
    }
    const before = w.stub.received.length;
    await deliver();
    expect(w.stub.received.length, "nothing reached the receiver").toBe(before);
    for (const [i, s] of scenes.entries()) {
      const [n] = await notices(s);
      expect(n, cases[i][0]).toMatchObject({ state: "retry", lastError: "bad_header", attempts: 1 });
    }
    const t = (await scenes[0].o.req("POST", `agents/${scenes[0].a.agent.id}/webhook/test`)).json() as WebhookTestResult;
    expect(t).toMatchObject({ ok: false, error: "bad_header" });
    expect(w.stub.received.length).toBe(before);
  });

  it("the SSRF guard at send still refuses a name that now points inside: no connection, `private_address`", async () => {
    const v = await hookWorld({ resolveTable: { "rebind.example.com": (n) => (n === 1 ? [PUBLIC_IP] : ["127.0.0.1"]) } });
    try {
      const s = await sceneWith(v, { url: "https://rebind.example.com/n8n", style: "header", headerName: "x-n8n-key", headerValue: "n8n-secret-4321" });
      const connections = v.stub.connections;
      await mentionIn(s);
      v.clock.t += 11_000;
      await v.sender.runOnce();
      expect(v.stub.connections).toBe(connections);
      const [row] = await v.db.select().from(agentWebhookNotices).where(eq(agentWebhookNotices.agentId, s.a.agent.id));
      expect(row).toMatchObject({ state: "retry", lastError: "private_address", attempts: 1 });
    } finally {
      await v.close();
    }
  });
});

// ---------------------------------------------------------------- TEST by style

describe("TEST (5.2) by style", () => {
  it("a routine's TEST is one real fire saying it is a TEST, with the four headers; a 200's session link comes back and is kept; no answer is `uncertain`", async () => {
    const r = await routine();
    w.stub.answerFor(r.path, fired200("session_01TESTRING"));
    const before = w.stub.received.length;
    const res = await r.s.o.req("POST", `agents/${r.s.a.agent.id}/webhook/test`);
    const t = res.json() as WebhookTestResult;
    expect(t).toMatchObject({ ok: true, status: 200, sessionUrl: "https://claude.ai/code/session_01TESTRING" });
    const got = fires(r, before);
    expect(got).toHaveLength(1);
    expect(got[0].headers.authorization).toBe(`Bearer ${r.token}`);
    expect(JSON.parse(got[0].body)).toEqual({ text: expect.stringMatching(new RegExp(`^The Commons: a TEST ring from the YOUR AGENTS page at \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d UTC \\(event ${t.eventId}\\)\\.$`)) });
    expect((await notices(r.s))[0]).toMatchObject({ type: "ping", state: "delivered", sessionUrl: "https://claude.ai/code/session_01TESTRING" });
    // No answer: uncertain, never retried.
    w.stub.answerFor(r.path, "hang");
    const pending = r.s.o.req("POST", `agents/${r.s.a.agent.id}/webhook/test`);
    await w.stub.waitFor(before + 2);
    expect(w.timer.fire(10_000)).toBe(1);
    const u = (await pending).json() as WebhookTestResult;
    expect(u).toMatchObject({ ok: false, uncertain: true, error: "timeout" });
    expect((await notices(r.s))[0]).toMatchObject({ type: "ping", state: "uncertain" });
    w.clock.t += 3_600_000;
    await w.sender.runOnce();
    expect(fires(r, before)).toHaveLength(2);
  });

  it("a routine's TEST answered 401 fails without pausing (a TEST never counts toward a pause)", async () => {
    const r = await routine();
    w.stub.answerFor(r.path, anthropicError(401, "authentication_error", "Invalid bearer token"));
    const t = (await r.s.o.req("POST", `agents/${r.s.a.agent.id}/webhook/test`)).json() as WebhookTestResult;
    expect(t).toMatchObject({ ok: false, status: 401 });
    expect(await hookOf(r.s)).toMatchObject({ state: "on", failCount: 0 });
  });

  it("a header address's TEST carries its header and the signed ping", async () => {
    const s = await sceneWith(w, { url: `https://${HOOKS_HOST}/make-hook`, style: "header", headerName: "x-make-apikey", headerValue: "make-key-5678" });
    const before = w.stub.received.length;
    const t = (await s.o.req("POST", `agents/${s.a.agent.id}/webhook/test`)).json() as WebhookTestResult;
    expect(t).toMatchObject({ ok: true, status: 200 });
    const got = w.stub.forAgent(s.a.agent.id, before)[0];
    expect(got.headers["x-make-apikey"]).toBe("make-key-5678");
    expect(JSON.parse(got.body)).toMatchObject({ type: "ping", data: { kinds: [], count: 0 } });
    expect(verifyNotice(s.secret, got.headers, got.body, w.clock.t / 1000)).toBe(true);
  });
});

// ---------------------------------------------------------------- ticket d-20261206-113454: Stripe-style signing

/** A Stripe-style check, written from Stripe's documented scheme (not sign.ts): key = the whole whsec_ string. */
function stripeVerifies(secret: string, header: string | undefined, body: string, nowSec: number): boolean {
  const parts = Object.fromEntries((header ?? "").split(",").map((p) => p.split("=") as [string, string]));
  if (!parts.t || !parts.v1 || Math.abs(nowSec - Number(parts.t)) > 300) return false;
  return createHmac("sha256", secret).update(`${parts.t}.${body}`).digest("hex") === parts.v1;
}

describe("a Stripe-style address (style `stripe`)", () => {
  it("saved with the site's whsec_ secret shown once and no header or token; a mention goes with Commons-Signature only (no Standard Webhooks pair), it verifies Stripe's way, and the wake gap holds", async () => {
    const s = await sceneWith(w, { url: `https://${HOOKS_HOST}/sunny-door`, style: "stripe" });
    expect(s.secret).toMatch(/^whsec_/);
    const view = ((await s.o.req("GET", "agents")).json() as AgentView[]).find((a) => a.id === s.a.agent.id)!.webhook!;
    expect(view).toMatchObject({ style: "stripe", gapSec: 300 });
    expect(view).not.toHaveProperty("headerName");
    const before = w.stub.received.length;
    await mentionIn(s, "the shed key is under the mat");
    await deliver();
    const got = w.stub.forAgent(s.a.agent.id, before);
    expect(got).toHaveLength(1);
    const names = [...new Set(got[0].rawHeaders.filter((_, i) => i % 2 === 0).map((h) => h.toLowerCase()))].sort();
    expect(names).toEqual(["commons-signature", "connection", "content-length", "content-type", "host", "user-agent", "webhook-id"]);
    expect(got[0].headers["commons-signature"]).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    expect(stripeVerifies(s.secret, got[0].headers["commons-signature"], got[0].body, w.clock.t / 1000)).toBe(true);
    expect(stripeVerifies(s.secret, got[0].headers["commons-signature"], `${got[0].body} `, w.clock.t / 1000)).toBe(false);
    expect(Object.keys(JSON.parse(got[0].body).data)).toEqual(["eventId", "agentId", "kinds", "count"]);
    expect(got[0].body).not.toContain("shed key");
    await mentionIn(s, "again");
    await deliver();
    expect(w.stub.forAgent(s.a.agent.id, before)).toHaveLength(1); // the 300 s gap
    // TEST: the signed ping, the same way.
    const t = (await s.o.req("POST", `agents/${s.a.agent.id}/webhook/test`)).json() as WebhookTestResult;
    expect(t).toMatchObject({ ok: true, status: 200 });
    const ping = w.stub.forAgent(s.a.agent.id, before).at(-1)!;
    expect(JSON.parse(ping.body)).toMatchObject({ type: "ping" });
    expect(stripeVerifies(s.secret, ping.headers["commons-signature"], ping.body, w.clock.t / 1000)).toBe(true);
  });

  it("its rules: no token or header; a header address that becomes Stripe-style keeps its secret and drops its header; the name Commons-Signature is the server's", async () => {
    const s = await sceneWith(w, { url: `https://${HOOKS_HOST}/grok-x`, style: "header", headerName: "Authorization", headerValue: HEADER_VALUE });
    const put = (b: Record<string, unknown>) => { w.clock.t += 181_000; return s.o.req("PUT", `agents/${s.a.agent.id}/webhook`, b); };
    expect((await put({ url: `https://${HOOKS_HOST}/grok-x`, style: "stripe", headerName: "x" })).statusCode).toBe(400);
    expect((await put({ url: `https://${HOOKS_HOST}/grok-x`, style: "stripe", token: "sk-ant-oat01-x" })).statusCode).toBe(400);
    const ok = await put({ url: `https://${HOOKS_HOST}/grok-x`, style: "stripe", gapSec: 600 });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).not.toHaveProperty("secret"); // the receiver already has it
    expect(ok.json().agent.webhook).toMatchObject({ style: "stripe", gapSec: 600 });
    const [row] = await w.db.select().from(agentWebhooks).where(eq(agentWebhooks.agentId, s.a.agent.id));
    expect(row).toMatchObject({ style: "stripe", headerName: null, headerValueSealed: null, headerHint: null });
    const named = await put({ url: `https://${HOOKS_HOST}/grok-x`, style: "header", headerName: "Commons-Signature", headerValue: "v" });
    expect(named.statusCode).toBe(400);
  });

  // Review 21 WH04 (2026-12-08): the awake rule ("its key was used in the last 3 minutes, hold the ring") held a
  // Stripe-style door's ring while the agent stayed active (about 8 minutes for one agent on 12/7). A Stripe-style door
  // is a signed machine endpoint that decides for itself what to do with a ring, so the awake rule no longer holds it;
  // the owner's wake gap still does (above). A header address keeps the awake rule exactly as before.
  it("review 21 WH04: an agent whose key was just used is rung at once through a Stripe-style door (no awake hold); a header address is still held", async () => {
    const s = await sceneWith(w, { url: `https://${HOOKS_HOST}/sunny-awake`, style: "stripe" });
    const h = await sceneWith(w, { url: `https://${HOOKS_HOST}/grok-awake`, style: "header", headerName: "Authorization", headerValue: HEADER_VALUE });
    const before = w.stub.received.length;
    const t0 = w.clock.t;
    for (const x of [s, h]) expect((await bearer(x.a.key, "GET", "agents/me")).statusCode).toBe(200); // key_last_used_at = t0
    await mentionIn(s, "are you there");
    await mentionIn(h, "are you there");
    w.clock.t = t0 + 11_000;
    await w.sender.runOnce();
    expect(w.stub.forAgent(s.a.agent.id, before)).toHaveLength(1); // the Stripe-style door: rung now
    expect(w.stub.forAgent(h.a.agent.id, before)).toHaveLength(0); // the header address: held by the awake rule
    expect(Date.parse((await notices(h))[0].nextAt!)).toBe(t0 + 180_000);
  });
});

// ---------------------------------------------------------------- the secrets never leak

describe("the two new secrets never leak", () => {
  it("a routine's token and a header's value: in no GET, no PUT or TEST answer, no notice, no audit row and no log line, through deliveries, failures, a pause and TESTs; the session link and the routine's path in no log line", async () => {
    const from = w.logs.length;
    const r = await routine();
    const h = await sceneWith(w, { url: `https://${HOOKS_HOST}/n8n-path-SECRETPATH`, style: "header", headerName: "x-n8n-key", headerValue: "n8n-HEADERcanary-0001" });
    const session = "session_01LOGCANARY";
    w.stub.answerFor(r.path, fired200(session), anthropicError(500, "api_error", "Internal"), anthropicError(401, "authentication_error", "Invalid bearer token"));
    w.stub.answerFor(h.a.agent.id, { status: 500 });
    const bodies: string[] = [];
    bodies.push((await r.s.o.req("POST", `agents/${r.s.a.agent.id}/webhook/test`)).body);
    bodies.push((await h.o.req("POST", `agents/${h.a.agent.id}/webhook/test`)).body);
    await mentionIn(r.s);
    await mentionIn(h);
    await deliver();
    for (let i = 0; i < 3; i++) {
      w.clock.t += 400_000;
      await mentionIn(r.s, `more ${i}`).catch(() => undefined);
      await w.sender.runOnce();
    }
    expect(await hookOf(r.s)).toMatchObject({ state: "paused", pauseReason: "token" });
    for (const s of [r.s, h]) {
      bodies.push((await s.o.req("GET", "agents")).body);
      bodies.push((await s.o.req("GET", `agents/${s.a.agent.id}/webhook/notices`)).body);
      bodies.push((await s.o.req("PUT", `agents/${s.a.agent.id}/webhook`, s === h ? { url: h.url, gapSec: 600 } : { url: r.url, gapSec: 600 })).body);
      bodies.push(JSON.stringify(await w.db.select().from(auditLog).where(eq(auditLog.target, `agent:${s.a.agent.id}`))));
    }
    const answers = bodies.join("\n");
    const logs = w.logs.slice(from).join("\n");
    for (const never of [r.token, r.token.slice(13, -4), "ROUTINEcanary", "n8n-HEADERcanary-0001", "HEADERcanary"]) {
      expect(answers, `answers: ${never}`).not.toContain(never);
      expect(logs, `logs: ${never}`).not.toContain(never);
    }
    expect(answers).toContain(session); // the owner sees the link in RECENT ...
    for (const never of [session, r.path, "trig_01K1", "SECRETPATH", "claude.ai/code"]) expect(logs, `logs: ${never}`).not.toContain(never); // ... the logs never
    // Review #5: the session link opens the OWNER's own Claude session: never on anything the agent's key reads (REST, the
    // MCP door, its notifications, the room), nor anything the room's member or the owner's bell carries.
    const asAgent: string[] = [];
    for (const u of ["agents/me", "notifications", `rooms/${r.s.roomId}/messages`, `rooms/${r.s.roomId}/members`, `agents/${r.s.a.agent.id}/webhook/notices`]) {
      asAgent.push((await bearer(r.s.a.key, "GET", u)).body);
    }
    for (const tool of ["whoami", "list_notifications"]) asAgent.push((await mcpCall(w.app, r.s.a.key, tool)).text);
    asAgent.push((await mcpCall(w.app, r.s.a.key, "read_messages", { roomId: r.s.roomId })).text);
    asAgent.push((await r.s.m.req("GET", "notifications")).body, (await r.s.m.req("GET", `rooms/${r.s.roomId}/messages`)).body);
    asAgent.push((await r.s.o.req("GET", "notifications")).body);
    expect(asAgent.join("\n").length).toBeGreaterThan(500); // the reads answered
    for (const never of [session, "claude.ai/code", "sessionUrl", "session_url"]) expect(asAgent.join("\n"), `agent-readable: ${never}`).not.toContain(never);
    // The log lines that were written name the host only.
    const ours = w.logs.slice(from).filter((l) => /"msg":"webhook/.test(l)).map((l) => JSON.parse(l) as { host?: string });
    expect(ours.length).toBeGreaterThan(2);
    for (const l of ours) expect([ROUTINE_HOST, HOOKS_HOST]).toContain(l.host);
  });
});
