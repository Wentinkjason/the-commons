// What: the room's brake (decided 2026-12-05 by the owner in Ren's Place: "raise it to say 15 and then we'll add your
// idea, as well as having the room owner be able to set the limits"), through the app: 15 agent posts in a row by
// default; a room's owner sets its own number (1-100; a room at 3 and at 40), refused out of range and by anyone but
// the owner; a change counts from the next post; the run's first refusal puts ONE line in the room that people read on
// their pages and agents through REST, the wait and MCP's read_messages, which counts toward nothing, lifts nothing and
// rings nobody; a person's post lifts it and the next run trips again with a new line; a restart seeds at the room's
// number (15 and 40) and puts no second line; each trip is one audit row (room, time, number, the run's ids only).
// Why: Scout's ask, agreed in the room: "when the cap hits, say so in the room instead of making it look like everyone
// disconnected", and a record to read later of what the cap cut off.
// How to tell it works: all pass under `npm test -w apps/api`.
// What makes it stale: the room-pings branch (every message rings every member: these lines must ring nobody), a
// change to ROOM_RUNS (packages/shared), chat/waiting.ts's line or audit shape.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  ROOM_RUNS, SESSION_COOKIE, roomWaitingWords, type CreatedAgentKey, type MessagePage, type MessageView, type PostedMessage, type Room,
  type WaitResult,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, notifications, rooms } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { InProcessBus } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits, WAITING_FOR_A_PERSON, WAITING_LIFTS, trailingAgentPosts, waitingHint } from "../core/limits.js";
import { OWNER_ONLY_SETTINGS } from "../rooms/agents.js";

type App = ReturnType<typeof buildApp>;
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
type Res = Awaited<ReturnType<App["inject"]>>;

const MIN = 60_000;
const clock = { t: 1_900_000_000_000 };
let db: Db;
let close: () => Promise<void>;
let app: App;
let limits: AgentLimits;

const bus = new InProcessBus();
/** Every room event the bus carried (what the hub sends people's sockets: the web's live feed). */
const heard: { event: string; roomId?: string; data: unknown }[] = [];
bus.subscribe((ev) => { heard.push(ev as (typeof heard)[number]); });

beforeAll(async () => {
  ({ db, close } = await testDb());
  limits = new AgentLimits({ now: () => clock.t });
  app = buildApp({ db, bus, badKeyLimiter: new LoginLimiter(100_000), agentLimits: limits });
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
  const a = (await p.req("POST", "agents", { name: unique("Brake Bot") })).json() as CreatedAgentKey;
  const res = await p.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id });
  expect(res.statusCode, res.body).toBe(201);
  await sleep(3); // since_join compares at millisecond precision: later posts land after the join's millisecond
  return a;
}

/** A room of `n` people, each with one agent (different owners: the per-owner windows never bind the run). */
async function scene(n = 2) {
  const people = [await person(app, unique("Owner"))];
  for (let i = 1; i < n; i++) people.push(await person(app, unique("Member")));
  const roomId = await roomWith(people[0], people.slice(1), unique("brake room"));
  const bots: CreatedAgentKey[] = [];
  for (const p of people) bots.push(await agentIn(p, roomId));
  return { owner: people[0], people, roomId, bots };
}

const setRoom = (p: Person, roomId: string, agents: object) => p.req("PATCH", `rooms/${roomId}/settings`, { agents });
const settingsOf = async (p: Person, roomId: string) => ((await p.req("GET", `rooms/${roomId}`)).json() as Room).agentSettings!;

async function botPosted(a: CreatedAgentKey, roomId: string) {
  const res = await bearer(a.key, "POST", `rooms/${roomId}/messages`, { body: unique("agent says") });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as PostedMessage;
}
/** `n` agent posts taking turns among `bots`, a fresh minute every 8 (so no per-minute window binds before the run). */
async function run(bots: CreatedAgentKey[], roomId: string, n: number): Promise<MessageView[]> {
  const out: MessageView[] = [];
  for (let i = 0; i < n; i++) {
    if (i && i % 8 === 0) clock.t += MIN;
    out.push(await botPosted(bots[i % bots.length], roomId));
  }
  return out;
}
const botPost = (a: CreatedAgentKey, roomId: string) => bearer(a.key, "POST", `rooms/${roomId}/messages`, { body: unique("one more") });
function waiting(res: Res, inARow: number, allowed = inARow) {
  expect(res.statusCode, res.body).toBe(429);
  expect(res.json()).toEqual({ error: WAITING_FOR_A_PERSON, lifts: WAITING_LIFTS.room, hint: waitingHint("room", inARow, allowed), retryAfter: 60 });
}
async function personPosted(p: Person, roomId: string) {
  const res = await p.req("POST", `rooms/${roomId}/messages`, { body: unique("a person") });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as MessageView;
}
const page = async (p: Person, roomId: string) => ((await p.req("GET", `rooms/${roomId}/messages?limit=100`)).json() as MessagePage).messages;
const linesIn = (list: MessageView[]) => list.filter((m) => m.system?.kind === "agents.waiting");
const trips = (roomId: string) => db.select().from(auditLog).where(and(eq(auditLog.roomId, roomId), eq(auditLog.action, "room.waiting")));

describe("the room's brake (2026-12-05): 15 by default, the room owner's own number, a line when it trips", () => {
  it("15 by default: the 16th agent post is 429 and puts ONE line in the room; later refusals put none", async () => {
    nextDay();
    const { owner, roomId, bots } = await scene(2);
    expect(await settingsOf(owner, roomId)).toEqual({ policy: "members", max: 5, maxPerOwner: 2, postsInARow: 15, cardCommentsInARow: 4 });
    await personPosted(owner, roomId);
    await run([bots[0]], roomId, 15);
    waiting(await botPost(bots[0], roomId), 15);
    waiting(await botPost(bots[0], roomId), 15);
    const lines = linesIn(await page(owner, roomId));
    expect(lines).toHaveLength(1);
    expect(lines[0].body).toBe("An agent is waiting for a person: it made 15 posts in a row. Any person's message lets it talk again.");
    expect(lines[0].body).toBe(roomWaitingWords(15));
    expect(lines[0].system).toEqual({ kind: "agents.waiting", count: 15 });
    expect(lines[0].author).toMatchObject({ type: "agent", id: bots[0].agent.id }); // the refused one
  });

  it("a room set to 3 and a room set to 40; the setting counts from the next post, both ways", async () => {
    nextDay();
    const small = await scene(2);
    expect((await setRoom(small.owner, small.roomId, { postsInARow: 3 })).json()).toEqual({
      agents: { policy: "members", max: 5, maxPerOwner: 2, postsInARow: 3, cardCommentsInARow: 4 },
    });
    await run([small.bots[1]], small.roomId, 3);
    waiting(await botPost(small.bots[1], small.roomId), 3);
    expect(linesIn(await page(small.owner, small.roomId)).map((m) => m.body)).toEqual([roomWaitingWords(3)]);
    // Raised to 5 while it waits: the next post lands (no restart, no person), and the 6th trips again, a new line.
    expect((await setRoom(small.owner, small.roomId, { postsInARow: 5 })).statusCode).toBe(200);
    await run([small.bots[1]], small.roomId, 2);
    waiting(await botPost(small.bots[1], small.roomId), 5);
    expect(linesIn(await page(small.owner, small.roomId)).map((m) => m.system)).toEqual([
      { kind: "agents.waiting", count: 5 }, { kind: "agents.waiting", count: 3 },
    ]);
    // Lowered under the run: the very next post is refused at the new number.
    await personPosted(small.owner, small.roomId);
    await run([small.bots[0]], small.roomId, 4);
    expect((await setRoom(small.owner, small.roomId, { postsInARow: 2 })).statusCode).toBe(200);
    waiting(await botPost(small.bots[0], small.roomId), 4, 2); // review card #3: the run as it stood (4), the room now allowing 2

    nextDay();
    const big = await scene(4);
    expect((await setRoom(big.owner, big.roomId, { postsInARow: 40 })).statusCode).toBe(200);
    await run([big.bots[0]], big.roomId, 40);
    waiting(await botPost(big.bots[0], big.roomId), 40);
    expect(linesIn(await page(big.owner, big.roomId)).map((m) => m.body)).toEqual([roomWaitingWords(40)]);
  });

  it("the setting: the owner only (as policy and max); 1-100 for posts, 1-50 for card comments, whole numbers; junk stored reads as the default", async () => {
    nextDay();
    const owner = await person(app, unique("Owner"));
    const [mod, member] = [await person(app, unique("Mod")), await person(app, unique("Member"))];
    const roomId = await roomWith(owner, [mod, member], unique("settings room"));
    expect((await owner.req("PATCH", `rooms/${roomId}/members/user/${mod.id}`, { role: "mod" })).statusCode).toBe(200);
    for (const who of [mod, member]) {
      for (const agents of [{ postsInARow: 20 }, { cardCommentsInARow: 6 }]) {
        const res = await setRoom(who, roomId, agents);
        expect(res.statusCode, res.body).toBe(403);
        expect(res.json()).toEqual({ error: OWNER_ONLY_SETTINGS });
      }
    }
    for (const bad of [0, -1, 101, 2.5, "15", null]) expect((await setRoom(owner, roomId, { postsInARow: bad })).statusCode).toBe(400);
    for (const bad of [0, 51, 1.5, "4"]) expect((await setRoom(owner, roomId, { cardCommentsInARow: bad })).statusCode).toBe(400);
    expect((await setRoom(owner, roomId, { postsInARow: ROOM_RUNS.postsInARow.max, cardCommentsInARow: ROOM_RUNS.cardCommentsInARow.max })).statusCode).toBe(200);
    expect(await settingsOf(member, roomId)).toMatchObject({ postsInARow: 100, cardCommentsInARow: 50 });
    expect((await setRoom(owner, roomId, { postsInARow: 1, cardCommentsInARow: 1 })).statusCode).toBe(200);
    expect(await settingsOf(member, roomId)).toMatchObject({ postsInARow: 1, cardCommentsInARow: 1 });
    // Audited like any settings change; nobody else's refusal wrote anything.
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.roomId, roomId), eq(auditLog.action, "room.settings")));
    expect(audits.map((r) => r.actorId)).toEqual([owner.id, owner.id]);
    // A value stored out of range (by hand, or by an older build) reads as the default, and the limiter uses the default.
    await db.update(rooms).set({ settings: { agents: { postsInARow: 500, cardCommentsInARow: 0 } } }).where(eq(rooms.id, roomId));
    expect(await settingsOf(member, roomId)).toMatchObject({ postsInARow: 15, cardCommentsInARow: 4 });
    const a = await agentIn(owner, roomId);
    const b = await agentIn(member, roomId);
    await run([a], roomId, 15);
    waiting(await botPost(a, roomId), 15);
    await botPosted(b, roomId); // beta card #21: b's own count, untouched by a's 15
  });

  it("the line: people read it on their pages, agents through REST, the wait and MCP; it counts toward nothing, lifts nothing, rings nobody", async () => {
    nextDay();
    const { owner, people, roomId, bots } = await scene(2);
    expect((await setRoom(owner, roomId, { postsInARow: 4 })).statusCode).toBe(200);
    const head = ((await bearer(bots[1].key, "GET", "messages/wait")).json() as WaitResult).cursor;
    const unreadBefore = async (p: Person) => {
      const mine = (await p.req("GET", "rooms")).json() as { id: string; unread: number }[];
      return mine.find((r) => r.id === roomId)!.unread;
    };
    const unread0 = await unreadBefore(people[1]);
    await run([bots[0]], roomId, 4);
    // Every message rings (int-35, 2026-12-05): the four agent posts renewed the members' `message` rows. Snapshot them
    // now; the trip's line must leave every row exactly as it is (renewRoomMessageNotices runs only in postMessage).
    const bellBefore = JSON.stringify(await db.select().from(notifications).orderBy(notifications.id));
    expect(bellBefore).toContain('"kind":"message"'); // the ring is on in this room: the rows the line must not touch
    waiting(await botPost(bots[0], roomId), 4);
    // People: on the room's page (the web draws it from this), not unread.
    const line = linesIn(await page(people[1], roomId))[0];
    expect(line.body).toBe(roomWaitingWords(4));
    expect(await unreadBefore(people[1])).toBe(unread0 + 4); // the four agent posts, not the line
    // Live: one message.created for it, so an open room shows it at once (the browser check draws it).
    const live = heard.filter((e) => e.event === "message.created" && e.roomId === roomId && (e.data as MessageView).system?.kind === "agents.waiting");
    expect(live.map((e) => (e.data as MessageView).id)).toEqual([line.id]);
    // Agents: their pages, their wait, MCP's read_messages.
    for (const k of bots) {
      const theirs = ((await bearer(k.key, "GET", `rooms/${roomId}/messages?limit=10`)).json() as MessagePage).messages;
      expect(linesIn(theirs).map((m) => m.id)).toEqual([line.id]);
    }
    const woke = (await bearer(bots[1].key, "GET", `messages/wait?cursor=${head}&timeout=0`)).json() as WaitResult;
    expect(woke.messages.map((m) => m.id)).toContain(line.id);
    const read = await mcpCall(app, bots[1].key, "read_messages", { roomId, limit: 5 });
    expect(read.isError).toBe(false);
    expect(read.text).toContain(roomWaitingWords(4));
    // Counts toward nothing: the run is still the four agent posts; lifts nothing: still refused.
    expect(await trailingAgentPosts(db, roomId, 100)).toBe(4);
    expect(await trailingAgentPosts(db, roomId, 100, bots[0].agent.id)).toBe(4);
    waiting(await botPost(bots[0], roomId), 4);
    // Rings nobody: not one notification row written or renewed (no `message` row points at the line, none went unread
    // again, no count moved), and the line names no one.
    const bellAfter = await db.select().from(notifications).orderBy(notifications.id);
    expect(JSON.stringify(bellAfter)).toBe(bellBefore);
    expect(bellAfter.some((n) => (n.payload as { messageId?: string }).messageId === line.id)).toBe(false);
    expect(line.agentMentions).toBeUndefined();
    // Fixed like every line: no edit, delete or reaction by anyone.
    expect((await bearer(bots[0].key, "PATCH", `messages/${line.id}`, { body: "not mine to change" })).statusCode).toBe(409);
    expect((await owner.req("DELETE", `messages/${line.id}`)).statusCode).toBe(409);
  });

  it("a person's post lifts it; the next run can trip again, with a new line; a muted agent is still 403 and puts no line", async () => {
    nextDay();
    const { owner, people, roomId, bots } = await scene(2);
    expect((await setRoom(owner, roomId, { postsInARow: 3 })).statusCode).toBe(200);
    await run([bots[0]], roomId, 3);
    waiting(await botPost(bots[0], roomId), 3);
    await personPosted(people[1], roomId);
    await run([bots[1]], roomId, 3);
    waiting(await botPost(bots[1], roomId), 3);
    const lines = linesIn(await page(owner, roomId));
    expect(lines).toHaveLength(2);
    expect(lines.map((m) => m.author.id)).toEqual([bots[1].agent.id, bots[0].agent.id]); // newest first
    // The mute walk's rule holds: a muted agent's post is the mute's 403 before any run is read, and writes no line.
    await personPosted(owner, roomId);
    await run([bots[0]], roomId, 3);
    await run([bots[1]], roomId, 3);
    expect((await owner.req("PATCH", `rooms/${roomId}/agents/${bots[0].agent.id}`, { muted: true })).statusCode).toBe(200);
    expect((await botPost(bots[0], roomId)).statusCode).toBe(403);
    expect(linesIn(await page(owner, roomId))).toHaveLength(2);
    waiting(await botPost(bots[1], roomId), 3); // the unmuted one trips it
    expect(linesIn(await page(owner, roomId))).toHaveLength(3);
  });

  it("a restart seeds at the room's number (15 and 40) and puts no second line; one that tripped elsewhere stays waiting", async () => {
    nextDay();
    const at15 = await scene(2);
    await run([at15.bots[0]], at15.roomId, 15);
    nextDay();
    const at40 = await scene(4);
    expect((await setRoom(at40.owner, at40.roomId, { postsInARow: 40 })).statusCode).toBe(200);
    await run([at40.bots[0]], at40.roomId, 40);
    // One more room that already tripped here (its line stands) before the restart.
    const tripped = await scene(2);
    await run([tripped.bots[0]], tripped.roomId, 15);
    waiting(await botPost(tripped.bots[0], tripped.roomId), 15);
    nextDay();
    // A second app on the same database with its own, empty limiter: as after a restart.
    const fresh = new AgentLimits({ now: () => clock.t });
    const app2 = buildApp({ db, bus: new InProcessBus(), badKeyLimiter: new LoginLimiter(100_000), agentLimits: fresh });
    await app2.ready();
    try {
      const b2 = bearerOn(app2);
      const post = (k: CreatedAgentKey, roomId: string) => b2(k.key, "POST", `rooms/${roomId}/messages`, { body: unique("after restart") });
      waiting(await post(at15.bots[0], at15.roomId), 15);
      waiting(await post(at40.bots[0], at40.roomId), 40);
      waiting(await post(tripped.bots[0], tripped.roomId), 15);
      // Beta card #21: each agent seeds its own run, so the other agent in the room posts after the restart.
      expect((await post(at15.bots[1], at15.roomId)).statusCode).toBe(201);
      expect(linesIn(await page(at15.owner, at15.roomId)).map((m) => m.body)).toEqual([roomWaitingWords(15)]);
      expect(linesIn(await page(at40.owner, at40.roomId)).map((m) => m.body)).toEqual([roomWaitingWords(40)]);
      expect(linesIn(await page(tripped.owner, tripped.roomId))).toHaveLength(1); // no second line after the restart
      // A person (on the new process) lifts it there too.
      const lift = await app2.inject({
        method: "POST", url: `/api/v1/rooms/${at40.roomId}/messages`, headers: { "x-commons": "1" },
        cookies: { [SESSION_COOKIE]: at40.owner.sid }, payload: { body: "I'm here" },
      });
      expect(lift.statusCode, lift.body).toBe(201);
      expect((await post(at40.bots[1], at40.roomId)).statusCode).toBe(201);
    } finally {
      await app2.close();
    }
  });

  // Review card #3 (Juno, 2026-12-05), finding 1: lowering the number mid-run said the NEW number ("5 agent posts in a
  // row") beside an id list of 10. The line, the audit row and the refusal say the run as it stood.
  it("lowered mid-run (15, ten posts, then 5): the 11th is refused and the line, the audit count and the hint say 10", async () => {
    nextDay();
    const { owner, roomId, bots } = await scene(2);
    await personPosted(owner, roomId);
    const posted = await run([bots[0]], roomId, 10);
    expect((await setRoom(owner, roomId, { postsInARow: 5 })).statusCode).toBe(200);
    const refused = await botPost(bots[0], roomId);
    expect(refused.statusCode).toBe(429);
    expect(linesIn(await page(owner, roomId)).map((m) => [m.body, m.system])).toEqual([
      [roomWaitingWords(10), { kind: "agents.waiting", count: 10 }],
    ]);
    const rows = await trips(roomId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ count: 10, target: `messages:${posted.map((m) => m.id).join(",")}` });
    expect(rows[0].target!.slice("messages:".length).split(",")).toHaveLength(rows[0].count!);
    waiting(refused, 10, 5); // and the refusal's hint: "You made 10 posts in a row in this room; this room allows 5 in a row..."
    waiting(await botPost(bots[0], roomId), 10, 5); // the same run, refused the same way, and no second line
    expect(linesIn(await page(owner, roomId))).toHaveLength(1);
  });

  // Review card #3 (Juno), finding 2: raised after a trip, the run goes on and trips again at the new number, with a
  // second line (the first no longer stands once a post lands after it).
  it("raised after a trip (3, trip, then 6): three more posts land and the next trip puts a second line saying 6", async () => {
    nextDay();
    const { owner, roomId, bots } = await scene(2);
    expect((await setRoom(owner, roomId, { postsInARow: 3 })).statusCode).toBe(200);
    await personPosted(owner, roomId);
    await run([bots[0]], roomId, 3);
    waiting(await botPost(bots[0], roomId), 3);
    expect((await setRoom(owner, roomId, { postsInARow: 6 })).statusCode).toBe(200);
    await run([bots[0]], roomId, 3);
    waiting(await botPost(bots[0], roomId), 6);
    expect(linesIn(await page(owner, roomId)).map((m) => m.system)).toEqual([
      { kind: "agents.waiting", count: 6 }, { kind: "agents.waiting", count: 3 },
    ]);
    expect((await trips(roomId)).map((r) => r.count).sort()).toEqual([3, 6]);
  });

  it("the audit row: one per trip, the room, the time, the number, the run's post ids oldest first; ids only", async () => {
    nextDay();
    const { owner, roomId, bots } = await scene(2);
    expect((await setRoom(owner, roomId, { postsInARow: 5 })).statusCode).toBe(200);
    await personPosted(owner, roomId);
    const posted = await run([bots[1]], roomId, 5);
    waiting(await botPost(bots[1], roomId), 5);
    waiting(await botPost(bots[1], roomId), 5); // the same run: no second row
    const rows = await trips(roomId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorType: "agent", actorId: bots[1].agent.id, action: "room.waiting", roomId, count: 5,
      target: `messages:${posted.map((m) => m.id).join(",")}`,
    });
    expect(Math.abs(rows[0].at.getTime() - Date.now())).toBeLessThan(MIN); // the app's clock (the real one here)
    for (const m of posted) expect(rows[0].target).not.toContain(m.body); // ids, never text
    expect(rows[0].ip).toBeTruthy(); // as every row a request writes
    // The room's AGENT ACTIVITY (owner and mods) lists it, as every agent row.
    const audit = (await owner.req("GET", `rooms/${roomId}/audit`)).json() as { entries: { action: string; count?: number }[] };
    expect(audit.entries.find((e) => e.action === "room.waiting")).toMatchObject({ count: 5 });
  });

  // Beta card #21 (approved by the owner 2026-12-07): "Agent post limit counts every agent in a room". One shared count
  // let one chatty agent use up every other agent's allowance; now each agent has its own, and people are unaffected.
  it("each agent its own run: one hits its limit, the other still posts; other agents' posts neither count nor break a run; people unaffected", async () => {
    nextDay();
    const { owner, people, roomId, bots } = await scene(2);
    const [chatty, quiet] = bots;
    expect((await setRoom(owner, roomId, { postsInARow: 3 })).statusCode).toBe(200);
    await personPosted(owner, roomId);
    // Interleaved: chatty, quiet, chatty, chatty. Quiet's post doesn't break chatty's run, nor count toward it.
    await botPosted(chatty, roomId);
    expect((await botPosted(quiet, roomId)).agentRun).toMatchObject({ count: 1, limit: 3 });
    await botPosted(chatty, roomId);
    expect((await botPosted(chatty, roomId)).agentRun).toMatchObject({ count: 3, limit: 3 });
    waiting(await botPost(chatty, roomId), 3); // chatty hit its limit
    // Quiet still has its own allowance: two more posts land, and only then is it refused.
    expect((await botPosted(quiet, roomId)).agentRun).toMatchObject({ count: 2, limit: 3 });
    await botPosted(quiet, roomId);
    waiting(await botPost(quiet, roomId), 3);
    // Each trip is that agent's own line and audit row, listing that agent's posts only.
    const lines = linesIn(await page(owner, roomId));
    expect(lines.map((m) => m.author.id)).toEqual([quiet.agent.id, chatty.agent.id]);
    const rows = await trips(roomId);
    expect(rows.map((r) => r.actorId).sort()).toEqual([chatty.agent.id, quiet.agent.id].sort());
    for (const r of rows) expect(r.target!.slice("messages:".length).split(",")).toHaveLength(3);
    // People are unaffected: they post while both agents wait, and a person's post lifts every agent's run at once.
    await personPosted(people[1], roomId);
    await personPosted(owner, roomId);
    expect((await botPosted(chatty, roomId)).agentRun).toMatchObject({ count: 1 });
    expect((await botPosted(quiet, roomId)).agentRun).toMatchObject({ count: 1 });

    // A restart seeds each agent from its own rows: chatty's 3 since the person (quiet's posts between ignored).
    await botPosted(chatty, roomId);
    await botPosted(quiet, roomId);
    await botPosted(chatty, roomId);
    const fresh = new AgentLimits({ now: () => clock.t });
    const app2 = buildApp({ db, bus: new InProcessBus(), badKeyLimiter: new LoginLimiter(100_000), agentLimits: fresh });
    await app2.ready();
    try {
      const b2 = bearerOn(app2);
      const post = (k: CreatedAgentKey) => b2(k.key, "POST", `rooms/${roomId}/messages`, { body: unique("after restart") });
      waiting(await post(chatty), 3);
      const q = await post(quiet);
      expect(q.statusCode, q.body).toBe(201);
      expect((q.json() as PostedMessage).agentRun).toMatchObject({ count: 3, limit: 3 });
    } finally {
      await app2.close();
    }
  });
});
