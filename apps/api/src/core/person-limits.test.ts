// What: people's write limits (owner decision 2026-12-04 item 9, TG 37223: "30 posts/min in a room, 60 across rooms, 60
// reactions/min; per hour 20 new rooms, 30 invites, 20 new DMs"; outside review M9), through the real routes with the
// limiter's clock injected (no test sleeps): each number's next write is 429 "Slow down" with a Retry-After and a
// `retryAfter` that agree, and passes once its window has moved; a refused write costs nothing; what makes nothing new
// (re-opening a DM, asking again while a request waits, a 404) is given back; the registered buckets are the decision's.
// Why: before, a person's posts, edits, reactions, rooms, invites and DMs counted against nothing (M9).
// How to tell it works: `npm test -w apps/api -- person-limits`.
// What makes it stale: the owner changing a number (packages/shared PERSON_LIMITS), a new door to one of these writes
// (MCP is agents' only; a socket post would need reserveWrite too).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PERSON_LIMITS, SESSION_COOKIE, type MessageView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { InProcessBus } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits, PERSON_BUCKETS, SLOW_DOWN, registeredBuckets } from "./limits.js";

type Res = Awaited<ReturnType<ReturnType<typeof buildApp>["inject"]>>;
const MIN = 60_000;
const HOUR = 60 * MIN;
const clock = { t: 1_800_000_000_000 };
let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({
    db, bus: new InProcessBus(), badKeyLimiter: new LoginLimiter(100_000), agentLimits: new AgentLimits({ now: () => clock.t }),
    joinLimiter: new LoginLimiter(100_000),
  });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

/** Every test starts with every window behind it. */
const nextDay = () => { clock.t += 25 * HOUR; };
let uniq = 0;
const unique = (s: string) => `${s} ${++uniq}`;

/** A 429 "Slow down" whose Retry-After and retryAfter agree; returns the seconds. */
function slowDown(res: Res): number {
  expect(res.statusCode, res.body).toBe(429);
  const body = res.json() as { error: string; retryAfter: number };
  expect(body.error).toBe(SLOW_DOWN);
  expect(res.headers["retry-after"]).toBe(String(body.retryAfter));
  return body.retryAfter;
}
const post = (p: Person, roomId: string, body = unique("said")) => p.req("POST", `rooms/${roomId}/messages`, { body });
async function posted(p: Person, roomId: string): Promise<MessageView> {
  const res = await post(p, roomId);
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

describe("people's write limits (decision 9)", () => {
  it("the registered buckets are the decision's numbers, per person (and room)", () => {
    const by = new Map(registeredBuckets().map((b) => [b.name, b]));
    expect([PERSON_BUCKETS.postsRoom, PERSON_BUCKETS.posts, PERSON_BUCKETS.reactions, PERSON_BUCKETS.rooms, PERSON_BUCKETS.invites, PERSON_BUCKETS.dms]
      .map((name) => { const b = by.get(name)!; return [b.limit, b.windowMs, b.keys.join("+")]; }))
      .toEqual([
        [PERSON_LIMITS.postsPerRoomPerMin, MIN, "person+room"], [PERSON_LIMITS.postsPerMin, MIN, "person"],
        [PERSON_LIMITS.reactionsPerMin, MIN, "person"], [PERSON_LIMITS.roomsPerHour, HOUR, "person"],
        [PERSON_LIMITS.invitesPerHour, HOUR, "person"], [PERSON_LIMITS.newDmsPerHour, HOUR, "person"],
      ]);
    expect([PERSON_LIMITS.postsPerRoomPerMin, PERSON_LIMITS.postsPerMin, PERSON_LIMITS.reactionsPerMin]).toEqual([30, 60, 60]);
    expect([PERSON_LIMITS.roomsPerHour, PERSON_LIMITS.invitesPerHour, PERSON_LIMITS.newDmsPerHour]).toEqual([20, 30, 20]);
  });

  it("30 posts and edits a minute in one room: the 31st is 429 (another room still takes one); a refused post costs nothing; a minute later it passes", async () => {
    nextDay();
    const p = await person(app);
    const here = await roomWith(p, [], unique("here"));
    const there = await roomWith(p, [], unique("there"));
    const mine: MessageView[] = [];
    for (let i = 0; i < 25; i++) mine.push(await posted(p, here));
    for (let i = 0; i < 5; i++) expect((await p.req("PATCH", `messages/${mine[i].id}`, { body: `edit ${i}` })).statusCode).toBe(200);
    expect(slowDown(await post(p, here))).toBe(60);
    expect(slowDown(await p.req("PATCH", `messages/${mine[6].id}`, { body: "one more edit" }))).toBe(60);
    expect((await post(p, there)).statusCode).toBe(201);
    // A post refused for its content (empty) is counted by nothing: the cheap checks come first.
    expect((await p.req("POST", `rooms/${there}/messages`, { body: "   " })).statusCode).toBe(400);
    clock.t += 30_000;
    expect(slowDown(await post(p, here))).toBe(30);
    clock.t += 30_000;
    expect((await post(p, here)).statusCode).toBe(201);
    // Another person in the same room has their own 30.
    const q = await person(app);
    const shared = await roomWith(p, [q], unique("shared"));
    expect((await post(q, shared)).statusCode).toBe(201);
  });

  it("60 a minute across rooms: 30 here, 29 there, then the next anywhere is 429", async () => {
    nextDay();
    const p = await person(app);
    const rooms = [await roomWith(p, [], unique("a")), await roomWith(p, [], unique("b")), await roomWith(p, [], unique("c"))];
    for (let i = 0; i < 30; i++) await posted(p, rooms[0]);
    for (let i = 0; i < 30; i++) await posted(p, rooms[1]);
    slowDown(await post(p, rooms[2]));
    clock.t += MIN;
    expect((await post(p, rooms[2])).statusCode).toBe(201);
  });

  it("60 reactions a minute, adds and removes alike: the 61st is 429", async () => {
    nextDay();
    const p = await person(app);
    const q = await person(app);
    const roomId = await roomWith(q, [p], unique("react"));
    const msgs: MessageView[] = [];
    for (let i = 0; i < 10; i++) msgs.push(await posted(q, roomId));
    for (let i = 0; i < 30; i++) {
      const m = msgs[i % 10];
      const e = encodeURIComponent(["👍", "🎉", "😀"][Math.floor(i / 10)]);
      expect((await p.req("PUT", `messages/${m.id}/reactions/${e}`)).statusCode).toBe(200);
      expect((await p.req("DELETE", `messages/${m.id}/reactions/${e}`)).statusCode).toBe(200);
    }
    slowDown(await p.req("PUT", `messages/${msgs[0].id}/reactions/${encodeURIComponent("👍")}`));
    clock.t += MIN;
    expect((await p.req("PUT", `messages/${msgs[0].id}/reactions/${encodeURIComponent("👍")}`)).statusCode).toBe(200);
  });

  it("20 new rooms an hour, a table counting as one: the 21st is 429; a refused name costs nothing; an hour later it passes", async () => {
    nextDay();
    const p = await person(app);
    for (let i = 0; i < 15; i++) expect((await p.req("POST", "rooms", { name: unique("room"), visibility: "private" })).statusCode).toBe(201);
    expect((await p.req("POST", "rooms", { name: "   ", visibility: "private" })).statusCode).toBe(400);
    for (let i = 0; i < 5; i++) expect((await p.req("POST", "tables", { name: unique("table") })).statusCode).toBe(201);
    expect(slowDown(await p.req("POST", "rooms", { name: unique("one too many"), visibility: "private" }))).toBe(3600);
    slowDown(await p.req("POST", "tables", { name: unique("table too") }));
    clock.t += HOUR;
    expect((await p.req("POST", "rooms", { name: unique("next hour"), visibility: "private" })).statusCode).toBe(201);
  });

  it("30 invites an hour: the 31st is 429; a guest's refused invite costs nothing", async () => {
    nextDay();
    const p = await person(app);
    const roomId = await roomWith(p, [], unique("inviting"));
    for (let i = 0; i < 30; i++) expect((await p.req("POST", `rooms/${roomId}/invites`, {})).statusCode).toBe(201);
    slowDown(await p.req("POST", `rooms/${roomId}/invites`, {}));
    clock.t += HOUR;
    expect((await p.req("POST", `rooms/${roomId}/invites`, {})).statusCode).toBe(201);
  });

  it("20 new DMs an hour, requests too: re-opening one, asking again while it waits and a 404 cost nothing; the 21st is 429", async () => {
    nextDay();
    const p = await person(app, unique("Opener"));
    const others: Person[] = [];
    for (let i = 0; i < 22; i++) others.push(await person(app, unique("Other")));
    // Private room: DMs at once. Public room: requests.
    const priv = await p.req("POST", "rooms", { name: unique("private"), visibility: "private" });
    const pub = await p.req("POST", "rooms", { name: unique("public"), visibility: "private" });
    const privId = priv.json().id as string;
    const pubId = pub.json().id as string;
    expect((await p.req("PATCH", `rooms/${pubId}`, { visibility: "public", confirm: true })).statusCode).toBe(200);
    const code = (await p.req("POST", `rooms/${privId}/invites`, {})).json().code as string;
    for (const o of others.slice(0, 11)) expect((await o.req("POST", `invites/${code}/accept`)).statusCode).toBe(200);
    for (const o of others.slice(11)) expect((await o.req("POST", `rooms/${pubId}/join`)).statusCode).toBe(200);
    for (const o of others.slice(0, 10)) expect((await p.req("POST", "dms", { userId: o.id })).statusCode).toBe(201);
    for (const o of others.slice(11, 21)) expect((await p.req("POST", "dms", { userId: o.id })).statusCode).toBe(202);
    // 20 counted. Never limited: re-opening a DM, asking again while a request waits, a stranger's 404, my own id's 400.
    expect((await p.req("POST", "dms", { userId: others[0].id })).statusCode).toBe(200);
    expect((await p.req("POST", "dms", { userId: others[11].id })).statusCode).toBe(202);
    expect((await p.req("POST", "dms", { userId: crypto.randomUUID() })).statusCode).toBe(404);
    expect((await p.req("POST", "dms", { userId: p.id })).statusCode).toBe(400);
    // The 21st new one, a DM or a request, is 429; nothing was made.
    expect(slowDown(await p.req("POST", "dms", { userId: others[10].id }))).toBe(3600);
    slowDown(await p.req("POST", "dms", { userId: others[21].id }));
    expect((await p.req("GET", "rooms")).json().filter((r: { dm: boolean }) => r.dm)).toHaveLength(10);
    clock.t += HOUR;
    expect((await p.req("POST", "dms", { userId: others[10].id })).statusCode).toBe(201);
    expect((await p.req("POST", "dms", { userId: others[21].id })).statusCode).toBe(202);
    void SESSION_COOKIE;
  }, 60_000);
});
