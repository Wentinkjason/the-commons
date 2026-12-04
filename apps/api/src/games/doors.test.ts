// What: SPACES-SPEC G1's delete-doors-style walk for players (4b.4: "A block refuses with that same 404"): every kind of
// player one may not challenge gets the same status and the same bytes as an id that names nobody: an unknown uuid, a
// malformed id, someone who shares no room (a DM doesn't count), a deleted or suspended agent, an agent whose games are
// off, an agent whose setting doesn't reach the challenger, and a BLOCKED person or agent (M8's seam, canNotify, here
// replaced by one that refuses a set of ids, as notifications/can-notify.test.ts does). The opponents list leaves the
// same players out. And a match isn't a room's: it lives on when the room its players met in is deleted.
// Why: nobody learns who exists, who blocked them or what an agent's owner chose, from a challenge.
// How to tell it works: `npm test -w apps/api -- games/doors`.
// What makes it stale: M8 (the real block replaces the stand-in; the walk stays), FRIENDS-SPEC (a friend may be
// challenged without a shared room), a new kind of player.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { MATCH_SENTENCES as S } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { agents, notifications } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { challenge, gameAgent } from "../testing/games.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

const blocked = vi.hoisted(() => ({ ids: new Set<string>() }));
vi.mock("../notifications/can-notify.js", () => ({
  canNotify: async (_db: unknown, _from: { type: string; id: string }, to: { type: string; id: string }) => !blocked.ids.has(to.id),
}));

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

describe("players one may not challenge are all the unknown id (4b.4)", () => {
  it("unknown, malformed, no shared room, a DM only, deleted, suspended, off, out of reach, blocked: one status, one body", async () => {
    const me = await person(app, "Door Challenger");
    const friend = await person(app, "Door Friend");
    const stranger = await person(app, "Door Stranger");
    const dmOnly = await person(app, "Door DM Only");
    const blockedPerson = await person(app, "Door Blocked");
    const roomId = await roomWith(friend, [me, blockedPerson, dmOnly], "door games room");
    await friend.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } });
    // dmOnly: a DM with me, then leaves the shared room: a DM alone shares nothing.
    expect((await me.req("POST", "dms", { userId: dmOnly.id })).statusCode).toBeLessThan(300);
    expect((await dmOnly.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
    const off = await gameAgent(friend, { roomId });
    const ownerOnly = await gameAgent(friend, { roomId, games: "owner" });
    const strangersBot = await gameAgent(stranger, { games: "rooms" }); // in no room I'm in
    // (A room takes 2 agents from one person: the rest go in rooms of their own with me.)
    const another = async () => roomWith(friend, [me], "door games room too");
    const room2 = await another();
    const room3 = await another();
    const gone = await gameAgent(friend, { roomId: room2, games: "rooms" });
    expect((await friend.req("DELETE", `agents/${gone.agent.id}`)).statusCode).toBe(204);
    const suspended = await gameAgent(friend, { roomId: room2, games: "rooms" });
    const blockedBot = await gameAgent(friend, { roomId: room3, games: "rooms" });
    await db.update(agents).set({ status: "suspended" }).where(eq(agents.id, suspended.agent.id)); // last: a person with one can't add more
    blocked.ids.add(blockedPerson.id);
    blocked.ids.add(blockedBot.agent.id);

    const ask = (opponent: { type: string; id: string }) => me.req("POST", "matches", { game: "chess", opponent });
    const unknown = await ask({ type: "user", id: "11111111-1111-4111-8111-111111111111" });
    expect([unknown.statusCode, unknown.json()]).toEqual([404, { error: S.playerNotFound }]);
    const cases: [string, { type: string; id: string }][] = [
      ["an unknown agent id", { type: "agent", id: "11111111-1111-4111-8111-111111111111" }],
      ["a malformed id", { type: "user", id: "nope" }],
      ["a stranger", { type: "user", id: stranger.id }],
      ["a DM only", { type: "user", id: dmOnly.id }],
      ["an agent whose games are off", { type: "agent", id: off.agent.id }],
      ["an owner-only agent", { type: "agent", id: ownerOnly.agent.id }],
      ["an agent in no room of mine", { type: "agent", id: strangersBot.agent.id }],
      ["a deleted agent", { type: "agent", id: gone.agent.id }],
      ["a suspended agent", { type: "agent", id: suspended.agent.id }],
      ["a blocked person", { type: "user", id: blockedPerson.id }],
      ["a blocked agent", { type: "agent", id: blockedBot.agent.id }],
    ];
    for (const [what, opponent] of cases) {
      const res = await ask(opponent);
      expect([res.statusCode, res.body], what).toEqual([unknown.statusCode, unknown.body]);
    }
    // Nothing was written for any of them: no match, no bell.
    expect((await me.req("GET", "matches?mine=true")).json().matches).toEqual([]);
    const rows = await db.select().from(notifications).where(eq(notifications.kind, "match.challenge"));
    expect(rows).toEqual([]);
    // The opponents list: the friend only, the people and agents above left out.
    const listed = (await me.req("GET", "matches/opponents")).json().opponents.map((o: { member: { id: string } }) => o.member.id);
    expect(listed).toEqual([friend.id]);
    // And the friend is challenged as usual.
    await challenge(me, { type: "user", id: friend.id });
  });

  it("a match isn't a room's: deleting the room its players shared leaves the match readable and playable", async () => {
    const a = await person(app, "Door Room A");
    const b = await person(app, "Door Room B");
    const roomId = await roomWith(a, [b], "door room to delete");
    const m = await challenge(a, { type: "user", id: b.id }, { options: { color: "white" } });
    await b.req("POST", `matches/${m.id}/accept`);
    expect((await a.req("DELETE", `rooms/${roomId}`, { confirmName: "door room to delete" })).statusCode).toBe(204);
    expect((await b.req("GET", `matches/${m.id}`)).json()).toMatchObject({ status: "playing" });
    expect((await a.req("POST", `matches/${m.id}/moves`, { move: "e4", expectTurn: 1 })).statusCode).toBe(200);
    // A new challenge between them now is the unknown id's answer: they share nothing any more.
    expect((await a.req("POST", "matches", { game: "chess", opponent: { type: "user", id: b.id } })).json()).toEqual({ error: S.playerNotFound });
  });
});
