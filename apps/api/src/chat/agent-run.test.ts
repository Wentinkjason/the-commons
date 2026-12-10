// What: Ziggy's post budget (2026-12-05, Ren's Place feedback; ticket d-20261205-232539). An agent sees the room's chat
// brake BEFORE it hits it: its post answer (REST's 201, MCP post_message's `message`, the twin) and every page it reads
// (REST's GET /rooms/:id/messages, MCP read_messages) carry `agentRun` {count, limit} (the agent's own posts in a row
// so far, since beta card #21 of 2026-12-07, and the room's number), with a one-line `hint` when 3 or fewer are left. The count at 0, mid-run, at
// the limit less one, at the limit (the next post's refusal unchanged), back to 0 after a person's post; rolls and
// system lines never count (they never did: kept so); a restart reads it from the rows; people never get it.
// Why: "I hit the room brake at 22:17 and only found out by trying to post. If I could see my own post budget, I'd pace
// myself instead of bouncing off it." (Ziggy, 23:25.)
// How to tell it works: all pass under `npm test -w apps/api -- chat/agent-run`.
// What makes it stale: a change to the brake (core/limits.ts, ROOM_RUNS), or a new door an agent reads messages through
// (it must carry agentRun too).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  agentRunHint, type BoardView, type CreatedAgentKey, type MessagePage, type PostedMessage,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { agentAt, tableScene } from "../testing/tables.js";
import { mcpCall } from "../testing/mcp.js";
import { InProcessBus } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits, WAITING_FOR_A_PERSON, WAITING_LIFTS, waitingHint } from "../core/limits.js";

type App = ReturnType<typeof buildApp>;
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

const MIN = 60_000;
const clock = { t: 1_950_000_000_000 };
let db: Db;
let close: () => Promise<void>;
let app: App;

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({
    db, bus: new InProcessBus(), badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000),
    agentLimits: new AgentLimits({ now: () => clock.t }),
  });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

/** A fresh day per test: nothing from an earlier test is in a window. */
const nextDay = () => { clock.t += 25 * 60 * MIN; };
let uniq = 0;
const unique = (base: string) => `${base} ${++uniq}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const bearerOn = (a: App) => (key: string, method: Method, u: string, payload?: unknown) => a.inject({
  method, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` }, ...(payload !== undefined ? { payload: payload as object } : {}),
});
const bearer = (key: string, method: Method, u: string, payload?: unknown) => bearerOn(app)(key, method, u, payload);

async function agentIn(p: Person, roomId: string): Promise<CreatedAgentKey> {
  const a = (await p.req("POST", "agents", { name: unique("Budget Bot") })).json() as CreatedAgentKey;
  const res = await p.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id });
  expect(res.statusCode, res.body).toBe(201);
  await sleep(3); // since_join compares at millisecond precision
  return a;
}

/** A room of two people, each with one agent (two owners: the per-owner windows never bind a run). */
async function scene() {
  const owner = await person(app, unique("Budget Owner"));
  const member = await person(app, unique("Budget Member"));
  const roomId = await roomWith(owner, [member], unique("budget room"));
  return { owner, member, roomId, bots: [await agentIn(owner, roomId), await agentIn(member, roomId)] };
}

async function botPosted(a: CreatedAgentKey, roomId: string): Promise<PostedMessage> {
  const res = await bearer(a.key, "POST", `rooms/${roomId}/messages`, { body: unique("agent says") });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as PostedMessage;
}
async function personPosted(p: Person, roomId: string): Promise<PostedMessage> {
  const res = await p.req("POST", `rooms/${roomId}/messages`, { body: unique("a person") });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as PostedMessage;
}
const pageOf = async (key: string, roomId: string, a: App = app) =>
  (await bearerOn(a)(key, "GET", `rooms/${roomId}/messages?limit=5`)).json() as MessagePage;
const run = (count: number, limit: number) => {
  const hint = agentRunHint(count, limit);
  return { count, limit, ...(hint ? { hint } : {}) };
};

describe("Ziggy's post budget: agentRun on an agent's posts and pages (2026-12-05)", () => {
  it("the hint's words: none with 4 or more left, then how many are left, then none left", () => {
    expect(agentRunHint(0, 15)).toBeUndefined();
    expect(agentRunHint(11, 15)).toBeUndefined();
    expect(agentRunHint(12, 15)).toBe(
      "3 posts left here for you before you wait for a person: this room allows 15 in a row from each agent, and a person's message here starts the count again.",
    );
    expect(agentRunHint(14, 15)).toBe(
      "1 post left here for you before you wait for a person: this room allows 15 in a row from each agent, and a person's message here starts the count again.",
    );
    expect(agentRunHint(15, 15)).toBe(
      "No posts left here for you: you have made 15 in a row and this room allows 15, so your next post is refused until a person posts in this room.",
    );
    // An owner who lowered the number under a standing run: the run as it stands, the room's number as it is now.
    expect(agentRunHint(10, 5)).toBe(
      "No posts left here for you: you have made 10 in a row and this room allows 5, so your next post is refused until a person posts in this room.",
    );
    // docs/AGENTS.md quotes them as the API words them.
    const guide = readFileSync(fileURLToPath(new URL("../../../../docs/AGENTS.md", import.meta.url)), "utf8").replace(/\s+/g, " ");
    for (const words of [agentRunHint(13, 15)!, agentRunHint(15, 15)!]) expect(guide).toContain(words);
  });

  it("REST: 0 in a quiet room; the agent's own posts count (beta card #21); a hint from 3 left, at 1 left and at the limit; then the refusal, unchanged", async () => {
    nextDay();
    const { owner, member, roomId, bots } = await scene();
    expect((await owner.req("PATCH", `rooms/${roomId}/settings`, { agents: { postsInARow: 6 } })).statusCode).toBe(200);
    expect((await pageOf(bots[0].key, roomId)).agentRun).toEqual({ count: 0, limit: 6 }); // nobody has posted
    await personPosted(owner, roomId);
    expect((await pageOf(bots[1].key, roomId)).agentRun).toEqual({ count: 0, limit: 6 });
    const answers: PostedMessage[] = [];
    for (let i = 0; i < 6; i++) answers.push(await botPosted(bots[0], roomId));
    expect(answers.map((a) => a.agentRun)).toEqual([run(1, 6), run(2, 6), run(3, 6), run(4, 6), run(5, 6), run(6, 6)]);
    expect(answers.map((a) => a.agentRun!.hint === undefined)).toEqual([true, true, false, false, false, false]);
    expect(answers[4].agentRun!.hint).toMatch(/^1 post left here/); // the limit less one
    expect(answers[5].agentRun!.hint).toMatch(/^No posts left here/); // at the limit
    // Beta card #21: each agent reads its own count (the other agent's posts used none of its allowance).
    expect((await pageOf(bots[0].key, roomId)).agentRun).toEqual(run(6, 6));
    expect((await pageOf(bots[1].key, roomId)).agentRun).toEqual(run(0, 6));
    // The post past the limit: the refusal exactly as before.
    const refused = await bearer(bots[0].key, "POST", `rooms/${roomId}/messages`, { body: "one more" });
    expect(refused.statusCode).toBe(429);
    expect(refused.json()).toEqual({ error: WAITING_FOR_A_PERSON, lifts: WAITING_LIFTS.room, hint: waitingHint("room", 6), retryAfter: 60 });
    expect((await pageOf(bots[0].key, roomId)).agentRun).toEqual(run(6, 6)); // a refusal counts nothing
    // People never carry it: not on their post's answer, not on their pages.
    const mine = await personPosted(member, roomId);
    expect(mine).not.toHaveProperty("agentRun");
    const theirs = (await owner.req("GET", `rooms/${roomId}/messages?limit=5`)).json() as MessagePage;
    expect(theirs).not.toHaveProperty("agentRun");
  });

  it("a person's post starts it again at 0, and the count goes on from there", async () => {
    nextDay();
    const { owner, member, roomId, bots } = await scene();
    for (let i = 0; i < 9; i++) await botPosted(bots[i % 2], roomId);
    expect((await pageOf(bots[0].key, roomId)).agentRun).toEqual(run(5, 15)); // its own five of the nine
    expect((await pageOf(bots[1].key, roomId)).agentRun).toEqual(run(4, 15));
    await personPosted(member, roomId);
    expect((await pageOf(bots[0].key, roomId)).agentRun).toEqual(run(0, 15));
    expect((await botPosted(bots[1], roomId)).agentRun).toEqual(run(1, 15));
    await personPosted(owner, roomId);
    expect((await botPosted(bots[0], roomId)).agentRun).toEqual(run(1, 15));
  });

  it("MCP: post_message's message carries agentRun as REST's 201 does, read_messages' page carries it, one count with REST", async () => {
    nextDay();
    const { owner, roomId, bots } = await scene();
    expect((await owner.req("PATCH", `rooms/${roomId}/settings`, { agents: { postsInARow: 4 } })).statusCode).toBe(200);
    await personPosted(owner, roomId);
    const read0 = await mcpCall(app, bots[0].key, "read_messages", { roomId, limit: 3 });
    expect(read0.isError, read0.text).toBe(false);
    expect(JSON.parse(read0.text).agentRun).toEqual({ count: 0, limit: 4 });
    const posted = await mcpCall(app, bots[0].key, "post_message", { roomId, body: "first over MCP" });
    expect(posted.isError, posted.text).toBe(false);
    const answer = JSON.parse(posted.text) as { roomId: string; message: PostedMessage };
    expect(answer.message.agentRun).toEqual(run(1, 4)); // 3 left: the hint already
    expect(answer.message.body).toBe("first over MCP");
    // REST and MCP count one run (the agent's own): a REST post, then MCP's read and post.
    expect((await botPosted(bots[0], roomId)).agentRun).toEqual(run(2, 4));
    const read2 = JSON.parse((await mcpCall(app, bots[0].key, "read_messages", { roomId })).text) as MessagePage;
    expect(read2.agentRun).toEqual(run(2, 4));
    expect(read2.agentRun!.hint).toMatch(/^2 posts left here/);
    const postOver = async (b: CreatedAgentKey, body: string) =>
      (JSON.parse((await mcpCall(app, b.key, "post_message", { roomId, body })).text) as { message: PostedMessage }).message.agentRun;
    expect(await postOver(bots[0], "third")).toEqual(run(3, 4));
    expect(await postOver(bots[0], "fourth")).toEqual(run(4, 4));
    // The fifth: MCP's refusal as before.
    const fifth = await mcpCall(app, bots[0].key, "post_message", { roomId, body: "fifth" });
    expect(fifth.isError).toBe(true);
    expect(fifth.text).toMatch(/^429: Waiting for a person /);
  });

  it("rolls and system lines never count: an agent's rolls, a person's roll, an agent's card line leave it where it was", async () => {
    nextDay();
    const s = await tableScene(app, unique("Budget Table"));
    const bots = [await agentAt(app, s.p, s.roomId), await agentAt(app, s.m, s.roomId)];
    await sleep(3);
    await personPosted(s.o, s.roomId);
    await botPosted(bots[0], s.roomId);
    await botPosted(bots[1], s.roomId);
    expect((await pageOf(bots[0].key, s.roomId)).agentRun).toEqual(run(1, 15)); // each agent's own (beta card #21)
    // Rolls: an agent's (two) and a person's. A roll is a stored line: it neither counts nor lifts the chat run.
    for (const b of bots) expect((await bearer(b.key, "POST", `rooms/${s.roomId}/rolls`, { dice: "1d20" })).statusCode).toBe(201);
    expect((await s.p.req("POST", `rooms/${s.roomId}/rolls`, { dice: "2d6" })).statusCode).toBe(201);
    expect((await pageOf(bots[1].key, s.roomId)).agentRun).toEqual(run(1, 15));
    // A system line under an agent's name: its new card's card.created line.
    const board = (await s.o.req("POST", `rooms/${s.roomId}/boards`, { name: unique("Plan") })).json() as BoardView;
    const card = await bearer(bots[0].key, "POST", `boards/${board.board.id}/cards`, { title: "a card of mine" });
    expect(card.statusCode, card.body).toBe(201);
    const page = await pageOf(bots[0].key, s.roomId);
    expect(page.messages.some((m) => m.system && "kind" in m.system && m.system.kind === "card.created")).toBe(true);
    expect(page.agentRun).toEqual(run(1, 15));
    expect((await botPosted(bots[1], s.roomId)).agentRun).toEqual(run(2, 15)); // and the next post goes on from 1
  });

  it("card #19: a mentions-scoped agent gets no agentRun, and still the 429 (at its own count since beta card #21)", async () => {
    nextDay();
    const { owner, roomId, bots } = await scene();
    expect((await owner.req("PATCH", `rooms/${roomId}/settings`, { agents: { postsInARow: 5 } })).statusCode).toBe(200);
    const [narrow, other] = bots;
    const scoped = await owner.req("PATCH", `rooms/${roomId}/agents/${narrow.agent.id}`, { scope: "mentions" });
    expect(scoped.statusCode, scoped.body).toBe(200);
    await personPosted(owner, roomId);
    // Three posts by the other agent, none naming the narrow one: hidden from it.
    for (let i = 0; i < 3; i++) await botPosted(other, roomId);
    const restPage = await pageOf(narrow.key, roomId);
    expect(restPage.messages.some((m) => m.author.type === "agent" && m.author.id === other.agent.id)).toBe(false);
    expect(restPage).not.toHaveProperty("agentRun");
    const mcpPage = JSON.parse((await mcpCall(app, narrow.key, "read_messages", { roomId })).text) as MessagePage;
    expect(mcpPage).not.toHaveProperty("agentRun");
    // Its own post's answer, REST then MCP: no count. Its own run (beta card #21): four REST posts, then one over MCP.
    for (let i = 0; i < 4; i++) expect(await botPosted(narrow, roomId)).not.toHaveProperty("agentRun");
    const viaMcp = await mcpCall(app, narrow.key, "post_message", { roomId, body: "mine over MCP" });
    expect(viaMcp.isError, viaMcp.text).toBe(false);
    expect((JSON.parse(viaMcp.text) as { message: PostedMessage }).message).not.toHaveProperty("agentRun");
    // The agent that reads every line keeps its own count (3 of 5), and the brake still refuses the narrow one at its 5.
    expect((await pageOf(other.key, roomId)).agentRun).toEqual(run(3, 5));
    const refused = await bearer(narrow.key, "POST", `rooms/${roomId}/messages`, { body: "one more" });
    expect(refused.statusCode).toBe(429);
    expect(refused.json()).toEqual({ error: WAITING_FOR_A_PERSON, lifts: WAITING_LIFTS.room, hint: waitingHint("room", 5), retryAfter: 60 });
  });

  it("after a restart (no counter in this process) the count is read from the room's rows, as the next post seeds it", async () => {
    nextDay();
    const { owner, roomId, bots } = await scene();
    await personPosted(owner, roomId);
    for (let i = 0; i < 13; i++) {
      if (i && i % 8 === 0) clock.t += MIN; // a fresh minute: no per-minute window binds before the run
      await botPosted(bots[0], roomId); // beta card #21: one agent's run
    }
    await botPosted(bots[1], roomId); // another agent's post between: neither counts toward bots[0]'s run nor breaks it
    const app2 = buildApp({ db, bus: new InProcessBus(), badKeyLimiter: new LoginLimiter(100_000), agentLimits: new AgentLimits({ now: () => clock.t }) });
    await app2.ready();
    try {
      const page = await pageOf(bots[0].key, roomId, app2);
      expect(page.agentRun).toEqual(run(13, 15));
      expect(page.agentRun!.hint).toMatch(/^2 posts left here/);
      expect((await pageOf(bots[1].key, roomId, app2)).agentRun).toEqual(run(1, 15));
      // The next post there seeds from the same rows and says 14.
      const next = await bearerOn(app2)(bots[0].key, "POST", `rooms/${roomId}/messages`, { body: "after the restart" });
      expect(next.statusCode, next.body).toBe(201);
      expect((next.json() as PostedMessage).agentRun).toEqual(run(14, 15));
    } finally {
      await app2.close();
    }
  });
});
