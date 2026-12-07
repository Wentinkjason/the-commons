// What: FRIENDS between people (FRIENDS-SPEC FR1b, 2026-12-06; friends/service.ts) through the real routes on PGlite:
// ask, accept, the mutual ask, the quiet decline, cancel, unfriend, the lapse, the 30-day pair rule, the limits counted
// from rows (20 open, 10 a day with retryAfter, 1,000 friends both ways), the three settings and their sentences, the
// one 404, the bell rows and their views, the audit rows; the doors a friendship opens (a DM with no shared room, a
// rooms-only page and its agents, the profile's `friend` states) and does not (a friend's agent key); and a block.
// Why: "every status code below has a test" (FRIENDS-SPEC "Done means").
// How to tell it works: `npm test -w apps/api -- friends/friends`.
// What makes it stale: a rule or a number of the spec's changing.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import {
  FRIEND_LIMITS, FRIEND_SENTENCES as S, friendDate, type CreatedAgentKey, type FriendsList, type NotificationsPage, type PersonProfile,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, friendRequests, friendships } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { orderedPair } from "./service.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const ask = (a: Person, b: { id: string }, field = "userId") => a.req("POST", "friends/requests", { [field]: b.id });
const list = async (p: Person) => (await p.req("GET", "friends")).json() as FriendsList;
const accept = (p: Person, id: string) => p.req("POST", `friends/requests/${id}/accept`);
const audits = async (actorId: string, action: string) =>
  (await db.select().from(auditLog).where(and(eq(auditLog.actorId, actorId), eq(auditLog.action, action))));
const bell = async (p: Person) => (await p.req("GET", "notifications?limit=50")).json() as NotificationsPage;
const DAY = 24 * 60 * 60 * 1000;
/** Move a request back in time (the lapse, the pair rule and the day count read created_at). */
const age = (id: string, days: number) => db.execute(sql`update friend_requests set created_at = created_at - (${days} * interval '1 day') where id = ${id}::uuid`);

/** Two people sharing a private room. */
async function pair() {
  const a = await person(app, unique("Dana"));
  const b = await person(app, unique("Blake"));
  const roomId = await roomWith(a, [b], unique("build-night"));
  return { a, b, roomId };
}

describe("ask and accept", () => {
  it("ask 201, both lists, the bell row; accept 200 friends, again 200 and nothing twice; the asker's friend.accepted", async () => {
    const { a, b } = await pair();
    const asked = await ask(a, b);
    expect(asked.statusCode, asked.body).toBe(201);
    const req = asked.json();
    expect(req).toMatchObject({ kind: "requested", request: { direction: "out", member: { type: "user", id: b.id, name: b.name } } });
    const id = req.request.id as string;
    expect(new Date(req.request.lapsesAt).getTime() - new Date(req.request.createdAt).getTime()).toBe(FRIEND_LIMITS.lapseDays * DAY);
    expect((await list(a)).outgoing.map((r) => r.id)).toEqual([id]);
    expect((await list(b)).incoming.map((r) => [r.id, r.direction, r.member.id])).toEqual([[id, "in", a.id]]);
    const row = (await bell(b)).notifications.find((x) => x.kind === "friend.request")!;
    expect(row).toMatchObject({ by: { id: a.id }, friendRequestId: id, friendState: "open" });

    const yes = await accept(b, id);
    expect(yes.statusCode, yes.body).toBe(200);
    expect(yes.json()).toMatchObject({ kind: "friends", friend: { member: { id: a.id }, online: false } });
    expect((await accept(b, id)).statusCode).toBe(200);
    expect((await list(a)).friends.map((f) => f.member.id)).toEqual([b.id]);
    expect((await list(b)).friends.map((f) => f.member.id)).toEqual([a.id]);
    expect((await list(a)).outgoing).toEqual([]);
    expect((await bell(b)).notifications.find((x) => x.kind === "friend.request")).toMatchObject({ friendState: "accepted" });
    const told = (await bell(a)).notifications.filter((x) => x.kind === "friend.accepted");
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ by: { id: b.id } });
    expect(await audits(a.id, "friend.request")).toHaveLength(1);
    expect(await audits(b.id, "friend.accept")).toHaveLength(1);
    // One row a pair, the smaller key first.
    const rows = await db.select().from(friendships).where(sql`(a_id = ${a.id}::uuid or b_id = ${a.id}::uuid)`);
    expect(rows).toHaveLength(1);
    const o = orderedPair({ type: "user", id: a.id }, { type: "user", id: b.id });
    expect([rows[0].aId, rows[0].bId]).toEqual([o.a.id, o.b.id]);
    expect((await ask(a, b)).json()).toEqual({ error: S.already(b.name) });
  });

  it("asking twice is 409; two who ask each other are friends at the second ask, and the first asker hears it", async () => {
    const { a, b } = await pair();
    expect((await ask(a, b)).statusCode).toBe(201);
    expect((await ask(a, b)).json()).toEqual({ error: S.asked(b.name) });
    const back = await ask(b, a);
    expect(back.statusCode, back.body).toBe(200);
    expect(back.json()).toMatchObject({ kind: "friends", friend: { member: { id: a.id } } });
    expect((await list(a)).friends.map((f) => f.member.id)).toEqual([b.id]);
    expect((await bell(a)).notifications.filter((x) => x.kind === "friend.accepted")).toHaveLength(1);
    const open = await db.select().from(friendRequests).where(and(eq(friendRequests.fromId, a.id), eq(friendRequests.state, "open")));
    expect(open).toEqual([]);
  });

  it("decline is quiet: 204, again 204; the asker still reads it as waiting and a re-ask is 'already asked'", async () => {
    const { a, b } = await pair();
    const id = (await ask(a, b)).json().request.id as string;
    expect((await b.req("POST", `friends/requests/${id}/decline`)).statusCode).toBe(204);
    expect((await b.req("POST", `friends/requests/${id}/decline`)).statusCode).toBe(204);
    expect(await audits(b.id, "friend.decline")).toHaveLength(1);
    expect((await list(a)).outgoing.map((r) => r.id)).toEqual([id]);
    expect((await list(b)).incoming).toEqual([]);
    expect((await bell(a)).notifications.filter((x) => x.kind.startsWith("friend."))).toEqual([]);
    expect((await ask(a, b)).json()).toEqual({ error: S.asked(b.name) });
    expect((await accept(b, id)).json()).toEqual({ error: S.requestNotFound });
  });

  it("someone else's request is the one 404 on accept, decline and cancel; a malformed id too", async () => {
    const { a, b } = await pair();
    const c = await person(app, unique("Casey"));
    const id = (await ask(a, b)).json().request.id as string;
    for (const [m, u] of [["POST", `friends/requests/${id}/accept`], ["POST", `friends/requests/${id}/decline`], ["DELETE", `friends/requests/${id}`]] as const) {
      expect((await c.req(m, u)).json(), u).toEqual({ error: S.requestNotFound });
    }
    expect((await a.req("POST", `friends/requests/${id}/accept`)).json()).toEqual({ error: S.requestNotFound }); // the asker can't accept
    expect((await b.req("DELETE", `friends/requests/${id}`)).json()).toEqual({ error: S.requestNotFound }); // nor the asked cancel
    expect((await b.req("POST", "friends/requests/not-a-uuid/accept")).json()).toEqual({ error: S.requestNotFound });
  });

  it("cancel: 204, again 204, the bell row goes; a re-ask is 409 with the date, and allowed at day 30", async () => {
    const { a, b } = await pair();
    const id = (await ask(a, b)).json().request.id as string;
    expect((await a.req("DELETE", `friends/requests/${id}`)).statusCode).toBe(204);
    expect((await a.req("DELETE", `friends/requests/${id}`)).statusCode).toBe(204);
    expect((await bell(b)).notifications.filter((x) => x.kind === "friend.request")).toEqual([]);
    expect((await list(b)).incoming).toEqual([]);
    const [row] = await db.select().from(friendRequests).where(eq(friendRequests.id, id));
    const again = await ask(a, b);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ error: S.askAgain(b.name, friendDate(row.createdAt), friendDate(new Date(row.createdAt.getTime() + 30 * DAY))) });
    await age(id, 30);
    expect((await ask(a, b)).statusCode).toBe(201);
  });

  it("the lapse at 30 days: gone from both lists, accept 404; a re-ask 201 closes the old row `lapsed`; a mutual ask against it is a new request", async () => {
    const { a, b } = await pair();
    const id = (await ask(a, b)).json().request.id as string;
    await age(id, 30);
    expect((await list(a)).outgoing).toEqual([]);
    expect((await list(b)).incoming).toEqual([]);
    expect((await accept(b, id)).json()).toEqual({ error: S.requestNotFound });
    expect((await bell(b)).notifications.find((x) => x.kind === "friend.request")).toMatchObject({ closed: true });
    // b asks a: a's request lapsed, so this is a new request, not a friendship.
    const back = await ask(b, a);
    expect(back.statusCode, back.body).toBe(201);
    const [old] = await db.select().from(friendRequests).where(eq(friendRequests.id, id));
    expect(old.state).toBe("lapsed");
    expect(old.answeredAt!.getTime()).toBe(old.createdAt.getTime() + 30 * DAY);
    // And a's re-ask is now b's yes.
    expect((await ask(a, b)).json()).toMatchObject({ kind: "friends" });
  });

  it("unfriend: 204 either side, again 204, one audit row, quiet; both lists lose it", async () => {
    const { a, b } = await pair();
    const id = (await ask(a, b)).json().request.id as string;
    await accept(b, id);
    expect((await b.req("DELETE", `friends/${a.id}`)).statusCode).toBe(204);
    expect((await b.req("DELETE", `friends/${a.id}`)).statusCode).toBe(204);
    expect(await audits(b.id, "friend.remove")).toHaveLength(1);
    expect((await list(a)).friends).toEqual([]);
    expect((await bell(a)).notifications.find((x) => x.kind === "friend.accepted")).toMatchObject({ closed: true });
  });
});

describe("who may ask whom", () => {
  it("self 400; neither id or both 400; an unknown id and a page I may not open: the same 404 body", async () => {
    const { a } = await pair();
    const stranger = await person(app, unique("Erin"));
    expect((await ask(a, a)).json()).toEqual({ error: S.self });
    expect((await a.req("POST", "friends/requests", {})).json()).toEqual({ error: S.idRequired });
    expect((await a.req("POST", "friends/requests", { userId: stranger.id, agentId: stranger.id })).json()).toEqual({ error: S.oneId });
    const hidden = await ask(a, stranger);
    const unknown = await ask(a, { id: "00000000-0000-4000-8000-000000000000" });
    const bad = await ask(a, { id: "nope" });
    expect([hidden.statusCode, unknown.statusCode, bad.statusCode]).toEqual([404, 404, 404]);
    expect(hidden.body).toBe(unknown.body);
    expect(bad.body).toBe(unknown.body);
    expect(hidden.json()).toEqual({ error: S.nobody });
    expect((await a.req("POST", "friends/requests", { userId: stranger.id, note: "hi" })).statusCode).toBe(400); // no note on a request
  });

  it("the three settings: rooms (the default) takes only room-mates; everyone, anyone who may open my page; nobody, no one", async () => {
    const { a: dana, b: blake } = await pair();
    const casey = await person(app, unique("Casey"));
    expect((await dana.req("PATCH", "me", { profileVisibility: "everyone" })).statusCode).toBe(200);
    expect((await dana.req("GET", "me")).json().friendRequests).toBe("rooms");
    expect((await ask(casey, dana)).json()).toEqual({ error: S.roomsOnly(dana.name) });
    expect((await dana.req("PATCH", "me", { friendRequests: "nobody" })).statusCode).toBe(200);
    expect((await ask(casey, dana)).json()).toEqual({ error: S.closed(dana.name) });
    expect((await ask(blake, dana)).json()).toEqual({ error: S.closed(dana.name) }); // a room-mate too
    expect((await dana.req("PATCH", "me", { friendRequests: "everyone" })).statusCode).toBe(200);
    expect((await ask(casey, dana)).statusCode).toBe(201);
    expect((await dana.req("PATCH", "me", { friendRequests: "friends" })).json()).toEqual({ error: S.settingRule });
    const before = (await audits(dana.id, "me.update")).length;
    expect((await dana.req("PATCH", "me", { friendRequests: "everyone" })).statusCode).toBe(200); // the same value: no write
    expect(await audits(dana.id, "me.update")).toHaveLength(before);
  });
});

describe("limits, counted from rows", () => {
  /** `k` people `a` shares a room with. */
  async function crowd(a: Person, k: number): Promise<Person[]> {
    const out: Person[] = [];
    for (let i = 0; i < k; i++) out.push(await person(app, unique("Mate")));
    await roomWith(a, out, unique("crowd"));
    return out;
  }

  it("the 21st open request is 409; asks made yesterday don't count toward today, open ones do", async () => {
    const a = await person(app, unique("Asker"));
    const mates = await crowd(a, 21);
    for (let i = 0; i < 20; i++) {
      const r = await ask(a, mates[i]);
      expect(r.statusCode, r.body).toBe(201);
      if (i < 12) await age(r.json().request.id, 2); // spread over days, so the daily cap isn't what answers
    }
    expect((await ask(a, mates[20])).json()).toEqual({ error: S.tooManyOpen });
  });

  it("the 11th ask in 24 hours is 429 with retryAfter, even when some were withdrawn", async () => {
    const a = await person(app, unique("Asker"));
    const mates = await crowd(a, 11);
    for (let i = 0; i < 10; i++) {
      const r = await ask(a, mates[i]);
      expect(r.statusCode, r.body).toBe(201);
      if (i < 5) expect((await a.req("DELETE", `friends/requests/${r.json().request.id}`)).statusCode).toBe(204);
    }
    const eleventh = await ask(a, mates[10]);
    expect(eleventh.statusCode).toBe(429);
    const body = eleventh.json();
    expect(body.retryAfter).toBeGreaterThan(0);
    expect(body.retryAfter).toBeLessThanOrEqual(24 * 3600);
    expect(body.error).toMatch(/^You've asked 10 people today\. You can ask more in about \d+ (hours?|minutes?)\.$/);
  });

  it("1,000 friends: my own ask is 409; asking someone at the cap is 201, and their accept is 409 with the full-list sentence", async () => {
    const { a, b } = await pair();
    const c = await person(app, unique("Casey"));
    await roomWith(c, [a], unique("c-room"));
    // Seed b with 1,000 friendships (fake members: rows only, the count is what is read).
    // "agent:..." sorts before "user:...", so the fake agent is the pair's `a`.
    await db.execute(sql`insert into friendships (a_type, a_id, b_type, b_id, created_at)
      select 'agent', gen_random_uuid(), 'user', ${b.id}::uuid, now() from generate_series(1, ${FRIEND_LIMITS.friendsMax})`);
    // b asking: b's own count says no.
    expect((await ask(b, a)).json()).toEqual({ error: S.full });
    // a asking b (at the cap): made as usual.
    const id = (await ask(a, b)).json().request.id as string;
    expect((await accept(b, id)).json()).toEqual({ error: S.full });
    // c's request to a, a accepts... and b, full, asked a: a's accept says b's list is full.
    await db.delete(friendRequests).where(eq(friendRequests.id, id));
    await db.insert(friendRequests).values({ fromType: "user", fromId: b.id, toType: "user", toId: a.id, state: "open", createdAt: new Date() });
    const [theirs] = await db.select().from(friendRequests).where(and(eq(friendRequests.fromId, b.id), eq(friendRequests.toId, a.id), eq(friendRequests.state, "open")));
    expect((await accept(a, theirs.id)).json()).toEqual({ error: S.theirsFull(b.name) });
    expect((await list(a)).incoming.map((r) => r.id)).toEqual([theirs.id]); // still open
  });
});

describe("a block", () => {
  it("ends the friendship and both requests (theirs declined, mine withdrawn); a blocked asker reads exactly as a declined one", async () => {
    const { a, b } = await pair();
    const id = (await ask(a, b)).json().request.id as string;
    await accept(b, id);
    // A second pair of requests between the two after an unfriend: b asks a, and the block is a's.
    await a.req("DELETE", `friends/${b.id}`);
    await age(id, 31);
    const theirs = (await ask(b, a)).json().request.id as string;
    expect((await a.req("PUT", `blocks/${b.id}`)).statusCode).toBe(204);
    expect((await list(a)).friends).toEqual([]);
    const [t] = await db.select().from(friendRequests).where(eq(friendRequests.id, theirs));
    expect(t.state).toBe("declined");
    expect((await list(b)).outgoing.map((r) => r.id)).toEqual([theirs]); // reads as waiting
    expect((await bell(a)).notifications.filter((x) => x.kind === "friend.request")).toEqual([]);
    // b re-asks: the "already asked" 409, byte for byte a declined asker's.
    const blocked = await ask(b, a);
    const { a: c, b: d } = await pair();
    const did = (await ask(c, d)).json().request.id as string;
    await d.req("POST", `friends/requests/${did}/decline`);
    const declined = await ask(c, d);
    expect(blocked.statusCode).toBe(declined.statusCode);
    expect(blocked.json()).toEqual({ error: S.asked(a.name) });
    expect(declined.json()).toEqual({ error: S.asked(d.name) });
    // a asking b: 409 "you've blocked".
    expect((await ask(a, b)).json()).toEqual({ error: S.blockedThem(b.name) });
    // After the lapse, b's ask is the one 404.
    await age(theirs, 31);
    expect((await ask(b, a)).json()).toEqual({ error: S.nobody });
  });

  it("a block of someone I share no room with but who asked me is allowed (the request is the link)", async () => {
    const dana = await person(app, unique("Dana"));
    const casey = await person(app, unique("Casey"));
    await dana.req("PATCH", "me", { profileVisibility: "everyone", friendRequests: "everyone" });
    expect((await ask(casey, dana)).statusCode).toBe(201);
    expect((await dana.req("PUT", `blocks/${casey.id}`)).statusCode).toBe(204);
    expect((await list(dana)).incoming).toEqual([]);
  });
});

describe("what a friendship opens, and what it doesn't", () => {
  async function friends() {
    const { a, b, roomId } = await pair();
    const id = (await ask(a, b)).json().request.id as string;
    await accept(b, id);
    // b leaves: no shared room is left.
    expect((await b.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
    return { a, b };
  }

  it("a DM with no shared room opens at once (201); a stranger's is still 404", async () => {
    const { a, b } = await friends();
    const dm = await a.req("POST", "dms", { userId: b.id });
    expect(dm.statusCode, dm.body).toBe(201);
    const c = await person(app, unique("Casey"));
    expect((await c.req("POST", "dms", { userId: b.id })).statusCode).toBe(404);
  });

  it("a friend opens my rooms-only page and my agent's page; after unfriend, 404; my friend's agent key still 404", async () => {
    const { a, b } = await friends();
    const made = (await b.req("POST", "agents", { name: unique("Bot") })).json() as CreatedAgentKey;
    const page = await a.req("GET", `users/${b.id}/profile`);
    expect(page.statusCode, page.body).toBe(200);
    expect((page.json() as PersonProfile).friend).toBe("friends");
    expect((page.json() as PersonProfile).agents.map((x) => x.id)).toEqual([made.agent.id]);
    expect((await a.req("GET", `agents/${made.agent.id}/profile`)).statusCode).toBe(200);
    const aBot = (await a.req("POST", "agents", { name: unique("ABot") })).json() as CreatedAgentKey;
    const viaKey = await app.inject({ method: "GET", url: `/api/v1/users/${b.id}/profile`, headers: { authorization: `Bearer ${aBot.key}` } });
    expect(viaKey.statusCode).toBe(404);
    await a.req("DELETE", `friends/${b.id}`);
    expect((await a.req("GET", `users/${b.id}/profile`)).statusCode).toBe(404);
    expect((await a.req("GET", `agents/${made.agent.id}/profile`)).statusCode).toBe(404);
  });

  it("the profile's `friend`: none, asked (with the id), asks-you (with the id), friends; absent on my own page and for a key", async () => {
    const { a, b } = await pair();
    const st = async (viewer: Person, of: Person) => {
      const p = (await viewer.req("GET", `users/${of.id}/profile`)).json() as PersonProfile;
      return [p.friend, p.friendRequestId];
    };
    expect(await st(a, b)).toEqual(["none", undefined]);
    const id = (await ask(a, b)).json().request.id as string;
    expect(await st(a, b)).toEqual(["asked", id]);
    expect(await st(b, a)).toEqual(["asks-you", id]);
    await accept(b, id);
    expect(await st(a, b)).toEqual(["friends", undefined]);
    expect(await st(a, a)).toEqual([undefined, undefined]);
  });
});

describe("routes", () => {
  it("signed out: 401 on every friends route", async () => {
    for (const [m, u] of [["GET", "friends"], ["POST", "friends/requests"], ["DELETE", "friends/x"], ["POST", "friends/approvals/x/approve"]] as const) {
      const r = await app.inject({ method: m, url: `/api/v1/${u}`, headers: { "x-commons": "1" }, ...(m === "POST" ? { payload: {} } : {}) });
      expect(r.statusCode, u).toBe(401);
    }
  });
});
