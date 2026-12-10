// What: WEBHOOK-SPEC section 8, "API with a stub receiver": the whole path over real HTTPS. The stub is an HTTPS server
// on 127.0.0.1 with a certificate for hooks.test from a test-only CA; the app's WebhookSender gets a resolver that
// answers hooks.test with a public address (1.1.1.1), a dialer that connects that address to the stub, and the CA, all
// as constructor options (testing/hooks.ts). The app clock and the attempt deadlines are the test's; sends happen when
// the test calls runOnce().
// Why: these are the promises the owner and a receiver rely on: which events ring, what a notice carries (and never
// carries), signatures that verify, retries and the pause, bursts, restarts, stops, the unread rule, the limits, the
// secret and the logs.
// How to tell it works: every test here passes; "no other key in the body" and the SSRF tests (ssrf.test.ts) were run
// red first by breaking their rule.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import type { AgentView, NotificationsPage, WebhookNoticesPage, WebhookTestResult } from "@commons/shared";
import { agentWebhookNotices, agentWebhooks, auditLog, notifications, users } from "../db/schema.js";
import { bearerIn, HOOKS_HOST, hookScene, hookWorld, mentionIn, stubDial, verifyNotice, type HookScene, type HookWorld } from "../testing/hooks.js";
import { person } from "../testing/people.js";
import { postSystemLine } from "../chat/system-lines.js";
import { injectPlayRandom } from "../play/random.js";
import { AgentLimits } from "../core/limits.js";

let w: HookWorld;
let bearer: ReturnType<typeof bearerIn>;
beforeAll(async () => {
  w = await hookWorld();
  bearer = bearerIn(w);
}, 60_000);
afterAll(async () => {
  injectPlayRandom(null);
  await w?.close();
});
// Each test starts with nothing pending from an earlier one (a retry left waiting would come due as this test moves the
// clock and take a stub answer meant for this test's agent).
beforeEach(async () => {
  await w.db.update(agentWebhookNotices).set({ state: "skipped", lastError: "agent_off", finishedAt: new Date(w.clock.t) })
    .where(inArray(agentWebhookNotices.state, ["queued", "retry"]));
});
afterEach(() => {
  w.stub.answers.length = 0;
  w.stub.perAgent.clear();
  w.stub.fallback = { status: 200 };
});

/** Past the 10 s gap, then one pass of the sender. */
async function deliver(): Promise<void> {
  w.clock.t += 11_000;
  await w.sender.runOnce();
}
const notices = async (s: HookScene) => (await s.o.req("GET", `agents/${s.a.agent.id}/webhook/notices`)).json() as WebhookNoticesPage;
/** The POSTs that carried a notice about this scene's agent, from stub index `from` on (other tests' leftovers never count). */
const sent = (s: HookScene, from: number) => w.stub.forAgent(s.a.agent.id, from);
const bodyOf = (s: HookScene, from: number, k = 0) => JSON.parse(sent(s, from)[k].body);
const agentView = async (s: HookScene): Promise<AgentView> =>
  ((await s.o.req("GET", "agents")).json() as AgentView[]).find((a) => a.id === s.a.agent.id)!;

describe("a mention rings once, signed, with nothing from the room in it", () => {
  it("a chat mention by id: one POST, the six headers (plus Host and Connection), a signature that verifies, exactly four keys, no room text", async () => {
    const s = await hookScene(w);
    const before = w.stub.received.length;
    const msgId = await mentionIn(s, "the door code is 4471, Juno");
    await w.sender.runOnce();
    expect(sent(s, before)).toHaveLength(1);
    const got = sent(s, before)[0];
    expect(got.method).toBe("POST");
    expect(got.url).toBe("/commons-hook?token=CANARY123");
    const names = [...new Set(got.rawHeaders.filter((_, i) => i % 2 === 0).map((h) => h.toLowerCase()))].sort();
    expect(names).toEqual(["connection", "content-length", "content-type", "host", "user-agent", "webhook-id", "webhook-signature", "webhook-timestamp"]);
    expect(got.headers).toMatchObject({ "content-type": "application/json", "user-agent": "TheCommons-Webhook/1", host: HOOKS_HOST });
    expect(got.headers["webhook-timestamp"]).toBe(String(Math.floor(w.clock.t / 1000)));
    expect(verifyNotice(s.secret, got.headers, got.body, w.clock.t / 1000)).toBe(true);
    const body = JSON.parse(got.body);
    expect(Object.keys(body)).toEqual(["type", "timestamp", "data"]);
    expect(Object.keys(body.data)).toEqual(["eventId", "agentId", "kinds", "count"]);
    expect(body).toEqual({
      type: "mention", timestamp: new Date(w.clock.t).toISOString(),
      data: { eventId: got.headers["webhook-id"], agentId: s.a.agent.id, kinds: ["mention"], count: 1 },
    });
    expect(body.data.eventId).toMatch(/^evt_[A-Za-z0-9_-]{22}$/);
    // Nothing from the room, the people or the key, searched in the raw bytes.
    for (const secretish of [s.roomId, msgId, "hook room", s.o.name, s.m.name, s.a.agent.name, "door code", "4471", s.a.key, s.o.id, s.m.id]) {
      expect(got.body, secretish).not.toContain(secretish);
    }
    // The owner's views: delivered, and the address on.
    const list = await notices(s);
    expect(list.notices[0]).toMatchObject({ eventId: body.data.eventId, type: "mention", kinds: ["mention"], count: 1, state: "delivered", attempts: 1, lastStatus: 200 });
    expect((await agentView(s)).webhook).toMatchObject({ state: "on", failCount: 0, lastStatus: 200, host: HOOKS_HOST, lastSuccessAt: expect.any(String) });
  });
});

// ---------------------------------------------------------------- which events ring (section 1)

/** The agent's notice rows, oldest first. */
const rowsOf = (s: HookScene) => w.db.select().from(agentWebhookNotices).where(eq(agentWebhookNotices.agentId, s.a.agent.id)).orderBy(agentWebhookNotices.createdAt);

/** A board and a card in the scene's room, made by its owner. */
async function cardIn(s: HookScene): Promise<string> {
  const board = await s.o.req("POST", `rooms/${s.roomId}/boards`, { name: "Hook board" });
  expect(board.statusCode, board.body).toBe(201);
  const card = await s.o.req("POST", `boards/${board.json().board.id}/cards`, { title: "a card" });
  expect(card.statusCode, card.body).toBe(201);
  return card.json().id as string;
}
/** The scene's agent plays chess with M (games `rooms`); M challenges, white. */
async function matchWith(s: HookScene): Promise<string> {
  expect((await s.o.req("PUT", `agents/${s.a.agent.id}/games`, { games: "rooms" })).statusCode).toBe(200);
  const res = await s.m.req("POST", "matches", { game: "chess", opponent: { type: "agent", id: s.a.agent.id }, options: { color: "white" } });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}
const move = async (caller: (m: "GET" | "POST", u: string, p?: unknown) => Promise<{ statusCode: number; body: string; json: () => unknown }>, mid: string, san: string) => {
  const view = (await caller("GET", `matches/${mid}`)).json() as { turn: { number: number } };
  const res = await caller("POST", `matches/${mid}/moves`, { move: san, expectTurn: view.turn.number });
  expect(res.statusCode, res.body).toBe(200);
};

describe("which events ring (section 1)", () => {
  it("a card mention by id, an assignment, a challenge, a match turn (written, then a new row for the next turn), a table turn: one POST each, with its kind", async () => {
    const s = await hookScene(w);
    const asAgent = (m: "GET" | "POST", u: string, p?: unknown) => bearer(s.a.key, m, u, p);
    const asM = (m: "GET" | "POST", u: string, p?: unknown) => s.m.req(m, u, p);
    const kindsSent: string[] = [];
    const expectOne = async (kind: string) => {
      const before = w.stub.received.length;
      await deliver();
      expect(sent(s, before), kind).toHaveLength(1);
      const b = bodyOf(s, before);
      expect(b.type, kind).toBe(kind);
      expect(b.data, kind).toMatchObject({ kinds: [kind], count: 1 });
      kindsSent.push(kind);
    };
    const cardId = await cardIn(s);
    expect((await s.m.req("POST", `cards/${cardId}/comments`, { body: "look", mentions: [{ type: "agent", id: s.a.agent.id }] })).statusCode).toBe(201);
    await expectOne("card.mention");
    expect((await s.o.req("PUT", `cards/${cardId}/assignees/agent/${s.a.agent.id}`)).statusCode).toBe(200);
    await expectOne("card.assigned");
    const mid = await matchWith(s);
    await expectOne("match.challenge");
    expect((await asAgent("POST", `matches/${mid}/accept`)).statusCode).toBe(200);
    await move(asM, mid, "e4"); // M is white: now the agent's move (a match.turn row written)
    await expectOne("match.turn");
    const turnRow = async () => {
      const rows = await w.db.select().from(notifications).where(and(eq(notifications.agentId, s.a.agent.id), eq(notifications.kind, "match.turn")));
      expect(rows).toHaveLength(1); // one row a match
      return rows[0]!;
    };
    const first = await turnRow();
    await move(asAgent, mid, "e5");
    // Turn notices (2026-12-04): the next turn is a NEW row (new id) replacing the first, written through addressMembers,
    // which queues the agent's webhook notice exactly as the old in-place renewal did.
    await move(asM, mid, "Nf3");
    await expectOne("match.turn");
    const second = await turnRow();
    expect(second.id).not.toBe(first.id);
    expect(second.payload).toMatchObject({ replaces: first.id });
    // A table: the agent seated alone, the owner its GM; initiative puts the turn on the agent.
    const made = await s.o.req("POST", "tables", { name: "Hook table" });
    expect(made.statusCode, made.body).toBe(201);
    const tableRoom = made.json().roomId as string;
    expect((await s.o.req("POST", `rooms/${tableRoom}/agents`, { agentId: s.a.agent.id })).statusCode).toBe(201);
    const tid = ((await s.o.req("GET", `rooms/${tableRoom}/table`)).json() as { id: string }).id;
    expect((await s.o.req("PUT", `tables/${tid}/gm`, {})).statusCode).toBe(200);
    expect((await bearer(s.a.key, "POST", `tables/${tid}/seats`, { characterName: "Bolt" })).statusCode).toBe(201);
    injectPlayRandom(() => 0);
    try {
      expect((await s.o.req("POST", `tables/${tid}/initiative`, {})).statusCode).toBe(200);
    } finally {
      injectPlayRandom(null);
    }
    await expectOne("table.turn");
    expect(kindsSent).toEqual(["card.mention", "card.assigned", "match.challenge", "match.turn", "match.turn", "table.turn"]);
  });

  it("none for: a typed @name, card.comment, match.finished, a plain message, a system line naming it, the moved card row, a second assignment in the collapse window, an owner's notification", async () => {
    const s = await hookScene(w);
    // Every message rings (2026-12-05): a plain message (a typed @name's too) rings an agent left at every message, with
    // kind `message` ("every message rings the doorbell" below). Here its owner turned the room down to mentions only,
    // so those two ring nothing at all: no mention, no message.
    expect((await s.o.req("PUT", `rooms/${s.roomId}/agents/${s.a.agent.id}/notify`, { notify: "mentions" })).statusCode).toBe(200);
    const quiet = async (what: string) => {
      const rows = (await rowsOf(s)).length;
      const before = w.stub.received.length;
      await deliver();
      expect(sent(s, before), what).toHaveLength(0);
      expect((await rowsOf(s)).length, what).toBe(rows);
    };
    expect((await s.m.req("POST", `rooms/${s.roomId}/messages`, { body: `hey @${s.a.agent.name} typed only` })).statusCode).toBe(201);
    await quiet("typed @name");
    expect((await s.m.req("POST", `rooms/${s.roomId}/messages`, { body: "just chatting" })).statusCode).toBe(201);
    await quiet("a plain message");
    const full = { db: w.db, bus: { publish: async () => {}, publishToMember: async () => {} }, names: { ready: true }, limits: new AgentLimits(), now: () => new Date(w.clock.t) } as never;
    await postSystemLine(full, { roomId: s.roomId, actor: { type: "user", id: s.o.id }, system: { kind: "doc.created", docId: s.roomId }, mentions: [{ type: "agent", id: s.a.agent.id }] },
      { error: (o: object) => { throw new Error(JSON.stringify(o)); } } as never);
    await quiet("a system line naming it");
    // card.comment: the agent made the card, so it follows it; a person's comment without a mention.
    const board = (await s.o.req("POST", `rooms/${s.roomId}/boards`, { name: "Bot board" })).json();
    const mine = await bearer(s.a.key, "POST", `boards/${board.board.id}/cards`, { title: "the agent's card" });
    expect(mine.statusCode, mine.body).toBe(201);
    expect((await s.m.req("POST", `cards/${mine.json().id}/comments`, { body: "a comment, no mention" })).statusCode).toBe(201);
    expect((await w.db.select().from(notifications).where(and(eq(notifications.agentId, s.a.agent.id), eq(notifications.kind, "card.comment"))))).toHaveLength(1);
    await quiet("card.comment");
    // The moved row: named again while an unread card.mention for that card stands.
    const cardId = await cardIn(s);
    expect((await s.m.req("POST", `cards/${cardId}/comments`, { body: "first", mentions: [{ type: "agent", id: s.a.agent.id }] })).statusCode).toBe(201);
    await deliver(); // that one rings
    expect((await s.m.req("POST", `cards/${cardId}/comments`, { body: "again", mentions: [{ type: "agent", id: s.a.agent.id }] })).statusCode).toBe(201);
    await quiet("the moved card row");
    // A second assignment inside B5's collapse window.
    expect((await s.o.req("PUT", `cards/${cardId}/assignees/agent/${s.a.agent.id}`)).statusCode).toBe(200);
    await deliver(); // the first one rings
    expect((await s.o.req("DELETE", `cards/${cardId}/assignees/agent/${s.a.agent.id}`)).statusCode).toBe(200);
    expect((await s.o.req("PUT", `cards/${cardId}/assignees/agent/${s.a.agent.id}`)).statusCode).toBe(200);
    await quiet("a second assignment in the window");
    // A challenge: the agent's match.challenge rings; its owner's match.agent_challenge is a person's and never does.
    const mid = await matchWith(s);
    expect((await w.db.select().from(notifications).where(and(eq(notifications.userId, s.o.id), eq(notifications.kind, "match.agent_challenge"))))).toHaveLength(1);
    const before = w.stub.received.length;
    await deliver();
    expect(sent(s, before).map((r) => JSON.parse(r.body).data.kinds)).toEqual([["match.challenge"]]);
    // match.finished: the challenger resigns once it is playing.
    expect((await bearer(s.a.key, "POST", `matches/${mid}/accept`)).statusCode).toBe(200);
    await deliver(); // nothing for the agent yet (white, M, moves first), whatever the pass finds
    expect((await s.m.req("POST", `matches/${mid}/resign`)).statusCode).toBe(200);
    expect((await w.db.select().from(notifications).where(and(eq(notifications.agentId, s.a.agent.id), eq(notifications.kind, "match.finished"))))).toHaveLength(1);
    await quiet("match.finished");
  });

  it("a post refused inside its transaction (a mentions id that isn't a member) writes no notice", async () => {
    const s = await hookScene(w);
    const stranger = await person(w.app, "Stranger H");
    const res = await s.m.req("POST", `rooms/${s.roomId}/messages`, { body: "both", mentions: [{ type: "agent", id: s.a.agent.id }, { type: "user", id: stranger.id }] });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(await rowsOf(s)).toEqual([]);
    const before = w.stub.received.length;
    await deliver();
    expect(sent(s, before)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- bursts, retries, the pause (section 4)

describe("delivery (section 4)", () => {
  it("a burst: the stub holds the first answer; 9 more mentions arrive -> exactly 2 POSTs, the second with count 9", async () => {
    const s = await hookScene(w);
    const before = w.stub.received.length;
    await mentionIn(s);
    const release = w.stub.hold();
    const first = w.sender.runOnce();
    await w.stub.waitFor(before + 1);
    for (let i = 0; i < 9; i++) await mentionIn(s, `burst ${i}`);
    release();
    await first;
    await deliver();
    await deliver();
    expect(sent(s, before)).toHaveLength(2);
    expect(bodyOf(s, before).data.count).toBe(1);
    expect(bodyOf(s, before, 1).data).toMatchObject({ kinds: ["mention"], count: 9 });
    expect(bodyOf(s, before, 1).data.eventId).not.toBe(bodyOf(s, before).data.eventId);
  });

  it("500, 500, then 200: three attempts on the ladder, the same webhook-id, a new timestamp and signature each; a new mention during a retry supersedes it", async () => {
    const s = await hookScene(w);
    const before = w.stub.received.length;
    w.stub.answerFor(s.a.agent.id, { status: 500 }, { status: 500 });
    await mentionIn(s);
    await w.sender.runOnce(); // 500: failure 1, next try in 30 s (jitter 0.5: exactly)
    let view = (await agentView(s)).webhook!;
    expect(view).toMatchObject({ state: "failing", failCount: 1, lastStatus: 500 });
    expect(Date.parse(view.retryAt!) - w.clock.t).toBe(30_000);
    w.clock.t += 29_000;
    await w.sender.runOnce();
    expect(sent(s, before)).toHaveLength(1); // not yet
    w.clock.t += 1_000;
    await w.sender.runOnce(); // 500: failure 2, 2 minutes
    view = (await agentView(s)).webhook!;
    expect(view.failCount).toBe(2);
    expect(Date.parse(view.retryAt!) - w.clock.t).toBe(120_000);
    w.clock.t += 120_000;
    await w.sender.runOnce(); // 200
    const three = sent(s, before);
    expect(three).toHaveLength(3);
    expect(new Set(three.map((r) => r.headers["webhook-id"])).size).toBe(1);
    expect(new Set(three.map((r) => r.headers["webhook-timestamp"])).size).toBe(3);
    expect(new Set(three.map((r) => r.headers["webhook-signature"])).size).toBe(3);
    expect(new Set(three.map((r) => r.body)).size).toBe(1); // the body never changes: the same notice
    for (const r of three) expect(verifyNotice(s.secret, r.headers, r.body, Number(r.headers["webhook-timestamp"]))).toBe(true);
    expect((await agentView(s)).webhook).toMatchObject({ state: "on", failCount: 0 });
    expect((await notices(s)).notices[0]).toMatchObject({ state: "delivered", attempts: 3 });

    // A new mention while the notice waits in `retry`: the old one is superseded, the new one carries both events.
    w.stub.answerFor(s.a.agent.id, { status: 503, headers: { "retry-after": "120" } });
    const from = w.stub.received.length;
    await mentionIn(s, "one");
    await deliver(); // 503: retry, Retry-After 120 s beats the ladder's 30 s
    expect(Date.parse((await agentView(s)).webhook!.retryAt!) - w.clock.t).toBe(120_000);
    const firstId = bodyOf(s, from).data.eventId;
    await mentionIn(s, "two");
    const rows = await rowsOf(s);
    const old = rows.find((r) => r.eventId === firstId)!;
    expect(old.state).toBe("superseded");
    const fresh = rows.find((r) => r.eventId === old.supersededBy)!;
    expect(fresh).toMatchObject({ state: "queued", count: 2, kinds: ["mention"] });
    w.clock.t += 120_000;
    await w.sender.runOnce();
    expect(sent(s, from)).toHaveLength(2);
    expect(bodyOf(s, from, 1).data).toMatchObject({ eventId: fresh.eventId, count: 2 });
    expect(bodyOf(s, from, 1).timestamp).toBe(bodyOf(s, from).timestamp); // the first event's time travels with it
  });

  it("six failures pause: the owner's bell, an audit row, nothing for the next mention; TEST against a stub answering 200 resumes, then a mention sends", async () => {
    const s = await hookScene(w);
    w.stub.answerFor(s.a.agent.id, ...Array.from({ length: 6 }, () => ({ status: 500 })));
    await mentionIn(s);
    const before = w.stub.received.length;
    await w.sender.runOnce();
    for (const wait of [30_000, 120_000, 600_000, 3_600_000, 21_600_000]) {
      w.clock.t += wait;
      await w.sender.runOnce();
    }
    expect(sent(s, before)).toHaveLength(6);
    const view = (await agentView(s)).webhook!;
    expect(view).toMatchObject({ state: "paused", pauseReason: "failing", failCount: 6, lastStatus: 500 });
    expect(view.retryAt).toBeUndefined();
    expect((await notices(s)).notices[0]).toMatchObject({ state: "failed", attempts: 6, lastStatus: 500 });
    const bell = (await s.o.req("GET", "notifications")).json() as NotificationsPage;
    expect(bell.notifications[0]).toMatchObject({ kind: "agent.webhook_paused", pauseReason: "failing", agent: { id: s.a.agent.id, name: s.a.agent.name } });
    const pauses = await w.db.select().from(auditLog).where(and(eq(auditLog.action, "agent.webhook.pause"), eq(auditLog.target, `agent:${s.a.agent.id}`)));
    expect(pauses).toHaveLength(1);
    expect(pauses[0]).toMatchObject({ actorType: "agent", actorId: s.a.agent.id, ip: null });
    // Paused: nothing is queued at all.
    await mentionIn(s, "while paused");
    expect((await rowsOf(s)).filter((r) => r.state === "queued")).toEqual([]);
    await deliver();
    expect(sent(s, before)).toHaveLength(6);
    // TEST resumes (the stub answers 200 again).
    const test =await s.o.req("POST", `agents/${s.a.agent.id}/webhook/test`);
    expect(test.statusCode, test.body).toBe(200);
    expect(test.json()).toMatchObject({ ok: true, status: 200, resumed: true });
    expect(bodyOf(s, before, 6)).toMatchObject({ type: "ping", data: { kinds: [], count: 0 } });
    expect((await agentView(s)).webhook).toMatchObject({ state: "on", failCount: 0 });
    expect((await w.db.select().from(auditLog).where(and(eq(auditLog.action, "agent.webhook.resume"), eq(auditLog.target, `agent:${s.a.agent.id}`))))).toHaveLength(1);
    await mentionIn(s, "after the resume");
    await deliver();
    expect(sent(s, before)).toHaveLength(8);
    expect(bodyOf(s, before, 7).type).toBe("mention");
  });

  it("410 pauses at once; 301 is `redirect` and its Location is never asked for; no answer is `timeout` at 10 s; a 1 MB answer is cut early and its status counts", async () => {
    // 410
    const gone = await hookScene(w);
    w.stub.answerFor(gone.a.agent.id, { status: 410 });
    await mentionIn(gone);
    await w.sender.runOnce();
    expect((await agentView(gone)).webhook).toMatchObject({ state: "paused", pauseReason: "gone", lastStatus: 410 });
    expect(((await gone.o.req("GET", "notifications")).json() as NotificationsPage).notifications[0]).toMatchObject({ kind: "agent.webhook_paused", pauseReason: "gone" });
    // 301
    const moved = await hookScene(w);
    w.stub.answerFor(moved.a.agent.id, { status: 301, headers: { location: "https://hooks.test/LOCATION-NEVER-ASKED" } });
    const before = w.stub.received.length;
    await mentionIn(moved);
    await w.sender.runOnce();
    expect(sent(moved, before)).toHaveLength(1);
    expect(w.stub.received.some((r) => r.url.includes("LOCATION-NEVER-ASKED"))).toBe(false);
    expect((await agentView(moved)).webhook).toMatchObject({ state: "failing", lastStatus: 301, lastError: "redirect" });
    // No answer: the attempt's 10 s deadline (the injected timer) ends it as `timeout`.
    const hung = await hookScene(w);
    w.stub.answerFor(hung.a.agent.id, "hang");
    const at = w.stub.received.length;
    await mentionIn(hung);
    const pass = w.sender.runOnce();
    await w.stub.waitFor(at + 1);
    expect(w.timer.count(10_000)).toBe(1);
    expect(w.timer.fire(10_000)).toBe(1);
    await pass;
    expect((await agentView(hung)).webhook).toMatchObject({ state: "failing", lastError: "timeout" });
    expect((await notices(hung)).notices[0]).toMatchObject({ state: "retry", lastError: "timeout" });
    // A huge answer: at most 4 KB is read, then the socket is cut; the 200 still delivers.
    const big = await hookScene(w);
    w.stub.answerFor(big.a.agent.id, { status: 200, stream: 64 * 1024 * 1024 });
    await mentionIn(big);
    await w.sender.runOnce();
    expect((await notices(big)).notices[0]).toMatchObject({ state: "delivered", lastStatus: 200 });
    expect(w.stub.streamed).toBeLessThan(64 * 1024 * 1024);
  });

  it("restart: a queued notice outlives its app and is sent once by the next; a notice left `sending` goes again with the same id", async () => {
    const two = await hookWorld({ db: w.db, sealKey: w.sealKey }); // the same infra/.env: the same sealing key
    try {
      const s = await hookScene(w);
      await mentionIn(s);
      // `w`'s app never sends it; a second app on the same store does, once.
      const id = (await rowsOf(s))[0].eventId;
      two.clock.t = w.clock.t;
      await two.sender.runOnce();
      await two.sender.runOnce();
      expect(two.stub.received.map((r) => r.headers["webhook-id"])).toEqual([id]);
      // A crash between a POST and its record: the row says `sending`, claimed long ago.
      await mentionIn(s, "again");
      const [row] = (await rowsOf(s)).filter((r) => r.state === "queued");
      await w.db.update(agentWebhookNotices).set({ state: "sending", attempts: 1, claimedAt: new Date(w.clock.t - 61_000) }).where(eq(agentWebhookNotices.id, row.id));
      two.clock.t = w.clock.t + 11_000;
      await two.sender.runOnce();
      expect(two.stub.received.map((r) => r.headers["webhook-id"])).toEqual([id, row.eventId]);
      expect((await rowsOf(s)).find((r) => r.id === row.id)).toMatchObject({ state: "delivered", attempts: 2 });
    } finally {
      await two.close();
    }
  });
});

// ---------------------------------------------------------------- stops (4.6)

describe("stops while a send is in flight (4.6)", () => {
  const cases: [string, "agent_off" | "no_address", (s: HookScene) => Promise<void>][] = [
    ["suspend", "agent_off", async (s) => {
      const admin = await person(w.app, "Site Admin H");
      await w.db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, admin.id));
      const res = await admin.req("POST", `admin/agents/${s.a.agent.id}/suspend`);
      expect(res.statusCode, res.body).toBe(200);
    }],
    ["delete", "agent_off", async (s) => expect((await s.o.req("DELETE", `agents/${s.a.agent.id}`)).statusCode).toBe(204)],
    ["revoke the key", "agent_off", async (s) => expect((await s.o.req("DELETE", `agents/${s.a.agent.id}/key`)).statusCode).toBe(200)],
    ["clear the address", "no_address", async (s) => expect((await s.o.req("DELETE", `agents/${s.a.agent.id}/webhook`)).statusCode).toBe(200)],
  ];
  for (const [what, reason, act] of cases) {
    it(`${what}: the stub sees the connection cut, the notice is skipped (${reason}), no later POST`, async () => {
      const s = await hookScene(w);
      const before = w.stub.received.length;
      const cutBefore = w.stub.cut;
      await mentionIn(s);
      const release = w.stub.hold();
      const pass = w.sender.runOnce();
      await w.stub.waitFor(before + 1);
      await act(s);
      await pass; // the send was aborted and recorded
      for (let i = 0; i < 300 && w.stub.cut === cutBefore; i++) await new Promise((r) => setTimeout(r, 10));
      expect(w.stub.cut).toBe(cutBefore + 1);
      release();
      const [row] = await rowsOf(s);
      expect(row).toMatchObject({ state: "skipped", lastError: reason });
      await mentionIn(s, "after the stop").catch(() => undefined); // may be refused (a deleted or suspended agent isn't mentioned)
      await deliver();
      expect(sent(s, before)).toHaveLength(1);
    });
  }
});

// ---------------------------------------------------------------- the unread rule and the limits

describe("the unread rule and the limits", () => {
  it("the agent reads its notifications before the notice goes (held by the 10 s gap): skipped nothing_unread, no POST", async () => {
    const s = await hookScene(w);
    await mentionIn(s);
    await deliver(); // the first one goes, and starts the agent's 10 s gap
    const before = w.stub.received.length;
    w.clock.t += 2_000;
    await mentionIn(s, "second");
    await w.sender.runOnce(); // held by the gap
    expect(sent(s, before)).toHaveLength(0);
    expect((await bearer(s.a.key, "POST", "notifications/read", { all: true })).statusCode).toBe(200);
    w.clock.t += 9_000;
    await w.sender.runOnce();
    expect(sent(s, before)).toHaveLength(0);
    expect((await notices(s)).notices[0]).toMatchObject({ state: "skipped", lastError: "nothing_unread", attempts: 0 });
  });

  it("the 10 s gap folds three mentions 2 s apart into one notice, sent at 10 s", async () => {
    const s = await hookScene(w);
    await mentionIn(s);
    await w.sender.runOnce();
    const start = w.clock.t;
    const before = w.stub.received.length;
    for (const dt of [2_000, 4_000, 6_000]) {
      w.clock.t = start + dt;
      await mentionIn(s, `at ${dt}`);
      await w.sender.runOnce();
      expect(sent(s, before), `at ${dt}`).toHaveLength(0);
    }
    w.clock.t = start + 9_999;
    await w.sender.runOnce();
    expect(sent(s, before)).toHaveLength(0);
    w.clock.t = start + 10_000;
    await w.sender.runOnce();
    expect(sent(s, before)).toHaveLength(1);
    expect(bodyOf(s, before).data.count).toBe(3);
  });
});

// ---------------------------------------------------------------- every message rings (2026-12-05)

describe("every message rings the doorbell (kind `message`, 2026-12-05)", () => {
  /** M (or O) says something plain in the scene's room. */
  const say = async (s: HookScene, who: "m" | "o", body: string, extra: Record<string, unknown> = {}) => {
    const res = await s[who].req("POST", `rooms/${s.roomId}/messages`, { body, ...extra });
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as { id: string };
  };

  it("a plain message rings an agent at `all` (its owner's setting since beta card #20): one POST, kinds [message], count 1, nothing from the room in it", async () => {
    const s = await hookScene(w);
    const before = w.stub.received.length;
    const m = await say(s, "m", "the gate code is 9902, anyone?");
    await deliver();
    expect(sent(s, before)).toHaveLength(1);
    const got = sent(s, before)[0];
    expect(verifyNotice(s.secret, got.headers, got.body, w.clock.t / 1000)).toBe(true);
    const body = JSON.parse(got.body);
    expect(Object.keys(body.data)).toEqual(["eventId", "agentId", "kinds", "count"]);
    expect(body).toMatchObject({ type: "message", data: { agentId: s.a.agent.id, kinds: ["message"], count: 1 } });
    for (const secretish of [s.roomId, m.id, "hook room", s.m.name, "gate code", "9902", s.m.id]) expect(got.body, secretish).not.toContain(secretish);
  });

  it("a burst shares one notice (section 1 rule 2): the first held, 9 more messages -> exactly 2 POSTs, the second count 9; a mention among them adds its kind in arrival order", async () => {
    const s = await hookScene(w);
    const before = w.stub.received.length;
    await say(s, "m", "one");
    const release = w.stub.hold();
    const first = w.sender.runOnce();
    await w.stub.waitFor(before + 1);
    for (let i = 0; i < 8; i++) await say(s, i % 2 ? "m" : "o", `chatter ${i}`);
    await mentionIn(s, "and you, specifically");
    release();
    await first;
    await deliver();
    await deliver();
    expect(sent(s, before)).toHaveLength(2);
    expect(bodyOf(s, before).data).toMatchObject({ kinds: ["message"], count: 1 });
    expect(bodyOf(s, before, 1)).toMatchObject({ type: "message", data: { kinds: ["message", "mention"], count: 9 } });
    // The agent's own bell: one `message` row (renewed in place: count 9, the nine plain messages, none read) and the
    // mention (the message that mentions it renews no `message` row).
    const rows = await w.db.select().from(notifications).where(eq(notifications.agentId, s.a.agent.id));
    expect(rows.map((r) => r.kind).sort()).toEqual(["mention", "message"]);
    expect(rows.find((r) => r.kind === "message")!.payload).toMatchObject({ count: 9 });
  });

  it("none for: the agent's own message, a room it turned down to mentions only, a message its `mentions` scope hides (a reply to its own does ring), a DM", async () => {
    const s = await hookScene(w);
    const quiet = async (what: string) => {
      const before = w.stub.received.length;
      await deliver();
      expect(sent(s, before), what).toHaveLength(0);
    };
    // Its own post (rule 3) rings nobody's doorbell of its own.
    expect((await bearer(s.a.key, "POST", `rooms/${s.roomId}/messages`, { body: "mine" })).statusCode).toBe(201);
    await quiet("its own message");
    // Mentions only: the owner's switch.
    expect((await s.o.req("PUT", `rooms/${s.roomId}/agents/${s.a.agent.id}/notify`, { notify: "mentions" })).statusCode).toBe(200);
    await say(s, "m", "plain, at mentions only");
    await quiet("mentions only");
    expect((await s.o.req("PUT", `rooms/${s.roomId}/agents/${s.a.agent.id}/notify`, { notify: "all" })).statusCode).toBe(200);
    // Scope `mentions` (the room's say): a plain message is hidden from it, so it isn't rung by it.
    expect((await s.o.req("PATCH", `rooms/${s.roomId}/agents/${s.a.agent.id}`, { scope: "mentions" })).statusCode).toBe(200);
    const ownMsg = (await bearer(s.a.key, "POST", `rooms/${s.roomId}/messages`, { body: "a question from the agent" })).json() as { id: string };
    await deliver();
    await say(s, "m", "plain, hidden from it");
    await quiet("scope mentions");
    // A reply to its own message is one it may read: that rings.
    const before = w.stub.received.length;
    await say(s, "m", "an answer to you", { replyTo: ownMsg.id });
    await deliver();
    expect(sent(s, before).map((r) => JSON.parse(r.body).data.kinds)).toEqual([["message"]]);
  });

  it("an address on port 8443: the notice is dialed there, Host says hooks.test:8443, and it verifies (the stub receiver, question 4)", async () => {
    const ports: number[] = [];
    const v = await hookWorld({ dial: (stub) => stubDial(stub, { ports }) });
    try {
      for (const [port, host] of [[8443, `${HOOKS_HOST}:8443`], [10000, `${HOOKS_HOST}:10000`]] as const) {
        const s = await hookScene(v, `https://${HOOKS_HOST}:${port}/commons-hook?token=CANARY123`);
        expect(((await s.o.req("GET", "agents")).json() as AgentView[]).find((a) => a.id === s.a.agent.id)!.webhook)
          .toMatchObject({ url: `https://${HOOKS_HOST}:${port}/commons-hook?token=CANARY123`, host: HOOKS_HOST });
        const before = v.stub.received.length;
        ports.length = 0;
        await mentionIn(s);
        v.clock.t += 11_000;
        await v.sender.runOnce();
        expect(ports, String(port)).toEqual([port]);
        const got = v.stub.forAgent(s.a.agent.id, before);
        expect(got, String(port)).toHaveLength(1);
        expect(got[0].headers.host).toBe(host);
        expect(got[0].url).toBe("/commons-hook?token=CANARY123");
        expect(verifyNotice(s.secret, got[0].headers, got[0].body, v.clock.t / 1000)).toBe(true);
        // TEST goes to the same port.
        ports.length = 0;
        const t = await s.o.req("POST", `agents/${s.a.agent.id}/webhook/test`);
        expect(t.json()).toMatchObject({ ok: true, status: 200 });
        expect(ports).toEqual([port]);
      }
      // 443 (named or not): the bare name, as before.
      const s = await hookScene(v, `https://${HOOKS_HOST}:443/commons-hook`);
      const before = v.stub.received.length;
      ports.length = 0;
      await mentionIn(s);
      v.clock.t += 11_000;
      await v.sender.runOnce();
      expect(ports).toEqual([443]);
      expect(v.stub.forAgent(s.a.agent.id, before)[0].headers.host).toBe(HOOKS_HOST);
      // 8080 and 22 are refused at save, and the address stays as it was.
      for (const bad of [8080, 22]) {
        const res = await s.o.req("PUT", `agents/${s.a.agent.id}/webhook`, { url: `https://${HOOKS_HOST}:${bad}/commons-hook` });
        expect(res.statusCode, String(bad)).toBe(400);
        expect(res.json()).toEqual({ error: "Webhook addresses use port 443, 8443 or 10000" });
      }
    } finally {
      await v.close();
    }
  });
});

// ---------------------------------------------------------------- the secret and the logs

describe("the secret and the logs", () => {
  it("the secret: returned by the first PUT only, never by a second PUT, GET /agents, a log line or an audit row; after rotate only the new one verifies", async () => {
    const s = await hookScene(w);
    const again = await s.o.req("PUT", `agents/${s.a.agent.id}/webhook`, { url: s.url });
    expect(again.statusCode).toBe(200);
    expect(again.json()).not.toHaveProperty("secret");
    const elsewhere = await s.o.req("PUT", `agents/${s.a.agent.id}/webhook`, { url: "https://hooks.test/other-path" });
    expect(elsewhere.json()).not.toHaveProperty("secret");
    const list = await s.o.req("GET", "agents");
    expect(list.body).not.toContain(s.secret.slice(6));
    const [stored] = await w.db.select().from(agentWebhooks).where(eq(agentWebhooks.agentId, s.a.agent.id));
    expect(stored.secretSealed).not.toContain(s.secret.slice(6));
    const rotated = await s.o.req("POST", `agents/${s.a.agent.id}/webhook/secret`);
    expect(rotated.statusCode).toBe(200);
    expect(rotated.headers["cache-control"]).toBe("no-store");
    const fresh = rotated.json().secret as string;
    expect(fresh).toMatch(/^whsec_/);
    expect(fresh).not.toBe(s.secret);
    const before = w.stub.received.length;
    await mentionIn(s);
    await deliver();
    const got = sent(s, before)[0];
    expect(verifyNotice(fresh, got.headers, got.body, w.clock.t / 1000)).toBe(true);
    expect(verifyNotice(s.secret, got.headers, got.body, w.clock.t / 1000)).toBe(false);
    const audits = await w.db.select().from(auditLog).where(eq(auditLog.target, `agent:${s.a.agent.id}`));
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["agent.webhook.set", "agent.webhook.rotate"]));
    const all = JSON.stringify(audits) + w.logs.join("\n");
    for (const sec of [s.secret, fresh, s.secret.slice(6), fresh.slice(6)]) expect(all).not.toContain(sec);
  });

  it("logs: a URL with ?token=CANARY123: neither the token nor the path appears in any log line, success or failure; no body, signature or secret either", async () => {
    const s = await hookScene(w, "https://hooks.test/secret-path-XYZ?token=CANARY123");
    const from = w.logs.length;
    await mentionIn(s);
    await deliver(); // delivered (debug line)
    w.stub.answerFor(s.a.agent.id, { status: 500 });
    await mentionIn(s, "fail");
    await deliver(); // failed (warn line)
    w.stub.answerFor(s.a.agent.id, { status: 500 });
    expect((await s.o.req("POST", `agents/${s.a.agent.id}/webhook/test`)).json()).toMatchObject({ ok: false, status: 500 });
    const lines = w.logs.slice(from);
    const ours = lines.filter((l) => /"msg":"webhook/.test(l));
    expect(ours.some((l) => /webhook delivered/.test(l))).toBe(true);
    expect(ours.some((l) => /webhook attempt failed/.test(l))).toBe(true);
    expect(ours.some((l) => /webhook test failed/.test(l))).toBe(true);
    const failed = JSON.parse(ours.find((l) => /webhook attempt failed/.test(l))!);
    expect(failed).toMatchObject({ level: 40, agentId: s.a.agent.id, host: "hooks.test", attempt: 1, status: 500 });
    expect(failed.eventId).toMatch(/^evt_/);
    const text = lines.join("\n");
    for (const never of ["CANARY123", "secret-path-XYZ", s.secret.slice(6), "v1,", '"count"', "whsec_"]) expect(text, never).not.toContain(never);
  });
});

// ---------------------------------------------------------------- the sender on its own (no runOnce by hand)

describe("the sender wakes on the event", () => {
  it("with its timer on, a mention reaches the receiver by itself, through the bus's wake-up alone (no runOnce, no sweep)", async () => {
    const auto = await hookWorld({ everyMs: 60 * 60_000 }); // a timer that never fires during the test: only the wake-up
    try {
      const s = await hookScene(auto);
      await mentionIn(s);
      // Well under a second when the machine is quiet (the spec's "within a second"); 5 s here so a loaded test box
      // doesn't make it flaky: without the wake-up nothing would arrive for an hour.
      await auto.stub.waitFor(1, 5000);
      const got = auto.stub.received[0];
      expect(verifyNotice(s.secret, got.headers, got.body, auto.clock.t / 1000)).toBe(true);
    } finally {
      await auto.close();
    }
  });
});

// ---------------------------------------------------------------- TEST

describe("TEST (5.2)", () => {
  it("one ping now, recorded, never retried; a failed TEST doesn't count toward the pause; allowed with no key", async () => {
    const s = await hookScene(w);
    w.stub.answerFor(s.a.agent.id, { status: 500 });
    const failed = (await s.o.req("POST", `agents/${s.a.agent.id}/webhook/test`)).json() as WebhookTestResult;
    expect(failed).toMatchObject({ ok: false, status: 500 });
    expect(failed.eventId).toMatch(/^evt_/);
    expect((await agentView(s)).webhook).toMatchObject({ state: "on", failCount: 0 });
    expect((await notices(s)).notices[0]).toMatchObject({ type: "ping", kinds: [], count: 0, state: "failed", attempts: 1, lastStatus: 500 });
    w.clock.t += 600_000;
    const before = w.stub.received.length;
    await w.sender.runOnce();
    expect(sent(s, before)).toHaveLength(0); // never retried
    expect((await s.o.req("DELETE", `agents/${s.a.agent.id}/key`)).statusCode).toBe(200);
    expect((await agentView(s)).webhook).toMatchObject({ state: "off", offReason: "no_key" });
    const ok = (await s.o.req("POST", `agents/${s.a.agent.id}/webhook/test`)).json() as WebhookTestResult;
    expect(ok).toMatchObject({ ok: true, status: 200 });
    expect(ok.ms).toEqual(expect.any(Number));
    const got = sent(s, before)[0];
    expect(JSON.parse(got.body)).toEqual({ type: "ping", timestamp: new Date(w.clock.t).toISOString(), data: { eventId: ok.eventId, agentId: s.a.agent.id, kinds: [], count: 0 } });
    expect(verifyNotice(s.secret, got.headers, got.body, w.clock.t / 1000)).toBe(true);
  });
});

// ---------------------------------------------------------------- shutdown (review B-14)

describe("review B-14: close() waits for a claim already under way", () => {
  it("a pass inside its claim when close() starts sends nothing after close() returns, and nothing is left in flight", async () => {
    const v = await hookWorld();
    try {
      const s = await hookScene(v);
      await mentionIn(s, "due at shutdown");
      v.clock.t += 11_000;
      // Hold the pass just after its claim committed (the review's window: past the closed check, before the sends).
      const sender = v.sender as unknown as { claim: () => Promise<unknown[]> };
      const realClaim = sender.claim.bind(v.sender);
      let reached!: () => void;
      const inClaim = new Promise<void>((r) => { reached = r; });
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      sender.claim = async () => {
        const got = await realClaim();
        reached();
        await gate;
        return got;
      };
      const before = v.stub.received.length;
      const pass = v.sender.runOnce();
      await inClaim;
      const closing = v.sender.close();
      release();
      await closing;
      expect(v.sender.sending(s.a.agent.id)).toBe(false); // nothing still in flight once close() returned
      await pass;
      await new Promise((r) => setTimeout(r, 50));
      expect(v.stub.received.length).toBe(before); // and nothing went out after it
    } finally {
      await v.close();
    }
  });
});
