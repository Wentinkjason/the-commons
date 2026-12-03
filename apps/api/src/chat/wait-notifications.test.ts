// What: PHASE3-SPEC B6's change to Phase 2's wait (chat/wait.ts): GET /messages/wait also hears notifications. Every
// 200 answer carries `unreadNotifications` when the agent has any; an open wait ends early when a notification for its
// agent goes out; one that went out while the agent was between two waits is heard by its next wait at once; and only
// a NEW notification wakes a wait, never a standing unread count.
// Why: a card comment posts no room line, so an agent that only waits (no socket) would hear of a mention, or of a
// comment on a card it holds, only by polling GET /notifications. And the rule must not turn into a spin: an agent
// that never marks its notifications read must still be able to wait.
// How to tell it works: `npm test -w apps/api` (in-memory PGlite, app.inject, the wait's timeout on an injected timer
// that only a test fires, so nothing here waits on the real clock).
// What makes it stale: a second API process (the "between waits" flags are per process), a notification kind that
// should not wake a wait. (X1, 2026-12-03: MCP's wait after an assignment and a card mention is in mcp/boards.test.ts.)
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BoardView, CardView, CreatedAgentKey, NotificationsPage, WaitResult } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { MessageWaits } from "./wait.js";

/** Timers a test fires by hand: the wait's timeout never runs on the real clock here. */
class Timers {
  private pending = new Map<number, () => void>();
  private n = 0;
  set = (fn: () => void) => {
    const id = ++this.n;
    this.pending.set(id, fn);
    return () => { this.pending.delete(id); };
  };
  get count() { return this.pending.size; }
  fireAll() {
    const all = [...this.pending.values()];
    this.pending.clear();
    for (const fn of all) fn();
  }
}

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const timers = new Timers();
const waits = new MessageWaits({ setTimer: timers.set });
let t = Date.parse("2026-12-03T16:00:00Z");
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock: () => new Date(t), badKeyLimiter: new LoginLimiter(100_000), waits });
  await app.ready();
}, 60_000);
afterAll(async () => {
  timers.fireAll();
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Polls in 2 ms steps (never one long sleep) until `cond` holds, at most `ms`. */
async function until(cond: () => boolean, ms = 3000, what = "condition") {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(2)) if (cond()) return;
  throw new Error(`timed out waiting for ${what}`);
}
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
const bearer = (key: string, method: Method, url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
const done = (res: { statusCode: number; body: string }, status = 200) => expect(res.statusCode, res.body).toBe(status);
const waitRaw = (k: CreatedAgentKey, q: string) => bearer(k.key, "GET", `messages/wait${q ? `?${q}` : ""}`);
const result = async (res: Promise<{ statusCode: number; body: string; json: () => unknown }>) => {
  const r = await res;
  expect(r.statusCode, r.body).toBe(200);
  return r.json() as WaitResult;
};
const wait = (k: CreatedAgentKey, q: string) => result(waitRaw(k, q));
const unread = async (k: CreatedAgentKey) => ((await bearer(k.key, "GET", "notifications")).json() as NotificationsPage).unread;
const readAll = async (k: CreatedAgentKey) => done(await bearer(k.key, "POST", "notifications/read", { all: true }));

/**
 * Owner O and member P; a board and a card made before the agents joined; `ment` under mentions (the card is hidden
 * from it) and `other` under mentions too. `say` posts a comment on the card, as P, naming whoever is given.
 */
async function world() {
  const [o, p] = [await person(app, unique("Owner")), await person(app, unique("Member"))];
  const roomId = await roomWith(o, [p], unique("wait room"));
  done(await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } }));
  const board = (await o.req("POST", `rooms/${roomId}/boards`, { name: "Waits" })).json() as BoardView;
  t += 1000;
  const made = await o.req("POST", `boards/${board.board.id}/cards`, { title: "HIDE-ME title" });
  done(made, 201);
  const card = made.json() as CardView;
  t += 1000;
  const agentIn = async (owner: Person) => {
    const k = (await owner.req("POST", "agents", { name: unique("Wait Bot") })).json() as CreatedAgentKey;
    done(await owner.req("POST", `rooms/${roomId}/agents`, { agentId: k.agent.id }), 201);
    done(await o.req("PATCH", `rooms/${roomId}/agents/${k.agent.id}`, { scope: "mentions" }));
    return k;
  };
  const ment = await agentIn(o);
  const other = await agentIn(p);
  t += 1000;
  const say = async (body: string, ...to: CreatedAgentKey[]) => {
    t += 1000;
    done(await p.req("POST", `cards/${card.id}/comments`, { body, mentions: to.map((k) => ({ type: "agent", id: k.agent.id })) }), 201);
  };
  return { o, p, roomId, board, card, ment, other, say };
}

describe("B6: GET /messages/wait hears notifications", () => {
  it("an open wait ends when a notification for its agent arrives: no messages, the cursor unchanged, unreadNotifications", async () => {
    const { ment, other, say } = await world();
    const c = (await wait(ment, "")).cursor;
    const cOther = (await wait(other, "")).cursor;
    const pending = wait(ment, `cursor=${c}&timeout=20`);
    const bystander = wait(other, `cursor=${cOther}&timeout=20`);
    await until(() => waits.open(ment.agent.id) === 1 && waits.open(other.agent.id) === 1);
    expect(timers.count).toBe(2);
    await say("HIDE-ME: over to you", ment); // a comment posts no message: only the notification can wake the wait
    expect(await pending).toEqual({ messages: [], rooms: [], cursor: c, unreadNotifications: 1 });
    expect(waits.open(ment.agent.id)).toBe(0);
    // Nobody else's wait moved: the other agent's is still open, and ends empty at its timeout with no count.
    await sleep(30);
    expect(waits.open(other.agent.id)).toBe(1);
    timers.fireAll();
    expect(await bystander).toEqual({ messages: [], rooms: [], cursor: cOther });
  });

  it("only a new notification wakes a wait: a standing unread count does not, and it rides on the timeout's answer", async () => {
    const { ment, say } = await world();
    const c = (await wait(ment, "")).cursor;
    await say("first", ment);
    // Heard once (it arrived between two waits) ...
    expect(await wait(ment, `cursor=${c}&timeout=20`)).toEqual({ messages: [], rooms: [], cursor: c, unreadNotifications: 1 });
    // ... and not again: the agent has not read it, and its next wait still waits.
    const pending = wait(ment, `cursor=${c}&timeout=20`);
    await until(() => waits.open(ment.agent.id) === 1);
    await sleep(30);
    expect(waits.open(ment.agent.id)).toBe(1);
    // Four more comments while that one is unread write no new row and send no new notification: still waiting.
    for (let i = 0; i < 4; i++) await say(`more ${i}`, ment);
    await sleep(30);
    expect(waits.open(ment.agent.id)).toBe(1);
    expect(await unread(ment)).toBe(1);
    timers.fireAll();
    expect(await pending).toEqual({ messages: [], rooms: [], cursor: c, unreadNotifications: 1 });
  });

  it("a notification while the agent is between waits is heard by its next wait at once; one it has read meanwhile wakes nothing", async () => {
    const { ment, say } = await world();
    const c = (await wait(ment, "")).cursor;
    await say("while you were away", ment);
    const fired = timers.count;
    expect(await wait(ment, `cursor=${c}&timeout=20`)).toEqual({ messages: [], rooms: [], cursor: c, unreadNotifications: 1 });
    expect(timers.count).toBe(fired); // answered by the notification, not by a timer a test fired
    // It reads them; a second one arrives between waits and is read too: the next wait has no news and waits.
    await readAll(ment);
    await say("and again", ment);
    expect(await unread(ment)).toBe(1);
    await readAll(ment);
    const pending = wait(ment, `cursor=${c}&timeout=20`);
    await until(() => waits.open(ment.agent.id) === 1);
    await sleep(30);
    expect(waits.open(ment.agent.id)).toBe(1);
    timers.fireAll();
    expect(await pending).toEqual({ messages: [], rooms: [], cursor: c });
  });

  it("the head answer and a timeout=0 check carry the count; a check clears the 'while away' flag it reported", async () => {
    const { ment, say } = await world();
    const before = await wait(ment, "");
    expect(before).not.toHaveProperty("unreadNotifications");
    await say("counted", ment);
    const head = await wait(ment, "");
    expect(head).toMatchObject({ messages: [], head: true, unreadNotifications: 1 });
    await say("still one row", ment); // collapsed: the first is unread
    expect(await wait(ment, `cursor=${head.cursor}&timeout=0`)).toEqual({ messages: [], rooms: [], cursor: head.cursor, unreadNotifications: 1 });
    // Those answers told the agent; its next wait is not ended by the same news.
    const pending = wait(ment, `cursor=${head.cursor}&timeout=20`);
    await until(() => waits.open(ment.agent.id) === 1);
    await sleep(30);
    expect(waits.open(ment.agent.id)).toBe(1);
    timers.fireAll();
    await pending;
  });

  it("a message that mentions the agent comes back with the count beside it, once", async () => {
    const { p, roomId, ment } = await world();
    const c = (await wait(ment, "")).cursor;
    const pending = wait(ment, `cursor=${c}&timeout=20`);
    await until(() => waits.open(ment.agent.id) === 1);
    done(await p.req("POST", `rooms/${roomId}/messages`, { body: "a chat mention", mentions: [{ type: "agent", id: ment.agent.id }] }), 201);
    const got = await pending;
    expect(got.messages.map((m) => m.body)).toEqual(["a chat mention"]);
    expect(got.unreadNotifications).toBe(1);
    // Its notification went out after the wait had answered; once the agent has read it, the next wait just waits.
    await readAll(ment);
    const next = wait(ment, `cursor=${got.cursor}&timeout=20`);
    await until(() => waits.open(ment.agent.id) === 1);
    await sleep(30);
    expect(waits.open(ment.agent.id)).toBe(1);
    timers.fireAll();
    expect(await next).toEqual({ messages: [], rooms: [], cursor: got.cursor });
  });

  it("an assigned agent that only waits hears a comment on its card; MCP's wait says the same", async () => {
    const { o, p, card, ment } = await world();
    done(await o.req("PUT", `cards/${card.id}/assignees/agent/${ment.agent.id}`));
    const head = await wait(ment, "");
    expect(head.unreadNotifications).toBe(1); // the assignment
    await readAll(ment);
    const pending = wait(ment, `cursor=${head.cursor}&timeout=20`);
    await until(() => waits.open(ment.agent.id) === 1);
    t += 1000;
    done(await p.req("POST", `cards/${card.id}/comments`, { body: "any progress?" }), 201); // no mention: it is the assignee
    const got = await pending;
    expect(got.unreadNotifications).toBe(1);
    // The assignment's own line may ride along (it is a message); the comment itself never does.
    expect(JSON.stringify(got)).not.toContain("any progress?");
    const viaMcp = await mcpCall(app, ment.key, "wait_for_messages", { cursor: got.cursor, timeoutSec: 0 });
    expect(viaMcp.isError, viaMcp.text).toBe(false);
    expect(JSON.parse(viaMcp.text)).toMatchObject({ unreadNotifications: 1 });
    const listed = await mcpCall(app, ment.key, "list_notifications", {});
    expect(listed.text).toContain("card.comment");
    expect(listed.text).toContain("any progress?");
  });
});
