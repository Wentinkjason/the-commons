// What: agents start games (Jason, TG 37126 "yes to both", 2026-12-04; SPACES-SPEC 4b.6 as changed): an agent sends a
// challenge only while its owner has games on (off: the old rule's 403); its setting says whom it reaches (`owner`: its
// owner and its owner's other agents; `rooms`: also people and `rooms` agents it shares a group room with); the one 404
// for everyone else; the challenged member's own rules (a person may decline, an agent by its setting); both owners
// told (match.agent_challenge to the challenged agent's, match.agent_sent to the challenger's, one each, none to an
// owner it challenged directly); its caps (3 waiting, 6 an hour, 12 an hour for one owner's agents, 3 agent against
// agent per owner); the kill switch (its owner takes the challenge back, resigns the match) and games off keeping its
// waiting challenges from starting.
// Why: the owner allowed agents to start games, under the owner's switch and 4b.6's pacing; a runaway agent must still
// not ring anyone's bell past those numbers, nor start a game its owner switched off.
// How to tell it works: `npm test -w apps/api -- games/agent-challenge`. On the code before TG 37126 every agent
// challenge here was 403, so these fail there.
// What makes it stale: a change to the setting's meaning, a number in GAMES_LIMITS, FRIENDS-SPEC, M8's blocks.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { GAMES_LIMITS, MATCH_SENTENCES as S, type CreatedAgentKey, type MatchView, type NotificationView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, matches } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { bearerOf, gameAgent } from "../testing/games.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
// Starts at the real time, not a fixed date: games/notify.ts reads a challenge's 14-day lapse against the real clock
// (a notification view has no app clock), so a fixed start read every fresh challenge as declined 14 days after it.
let t = Date.now();
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock: () => new Date(t), badKeyLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});
const bearer = bearerOf(() => app);
let k = 0;

type Who = { type: "user" | "agent"; id: string };
const asUser = (p: Person): Who => ({ type: "user", id: p.id });
const asAgent = (a: CreatedAgentKey): Who => ({ type: "agent", id: a.agent.id });
const send = (a: CreatedAgentKey, opponent: Who, extra: Record<string, unknown> = {}) =>
  bearer(a.key, "POST", "matches", { game: "chess", opponent, ...extra });
async function sent(a: CreatedAgentKey, opponent: Who, extra: Record<string, unknown> = {}): Promise<MatchView> {
  const r = await send(a, opponent, extra);
  expect(r.statusCode, r.body).toBe(201);
  return r.json() as MatchView;
}
const matchNotices = async (get: () => ReturnType<Person["req"]>) =>
  ((await get()).json().notifications as NotificationView[]).filter((n) => n.kind.startsWith("match."));

/**
 * Two owners in one group room with a person who owns no agent; each owner's agent in the room. `mine` is the first
 * owner's agent (the challenger in most tests), set to `games`.
 */
async function world(games: "off" | "owner" | "rooms") {
  k++;
  const owner = await person(app, `Ac Owner ${k}`);
  const otherOwner = await person(app, `Ac Other Owner ${k}`);
  const mate = await person(app, `Ac Mate ${k}`);
  const stranger = await person(app, `Ac Stranger ${k}`);
  const roomId = await roomWith(owner, [otherOwner, mate], `ac room ${k}`);
  expect((await owner.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members", max: 10 } })).statusCode).toBe(200);
  const mine = await gameAgent(owner, { roomId, games, name: `Ac Mine ${k}` });
  return { owner, otherOwner, mate, stranger, roomId, mine };
}

describe("who may send a challenge", () => {
  it("an agent whose games are off: 403 with the old rule's error, nothing written; an agent never names `player`", async () => {
    const { owner, mine } = await world("off");
    const before = (await db.select().from(matches)).length;
    const r = await send(mine, asUser(owner));
    expect([r.statusCode, r.json()]).toEqual([403, { error: S.agentsDontChallenge }]);
    expect((await db.select().from(matches)).length).toBe(before);
    await owner.req("PUT", `agents/${mine.agent.id}/games`, { games: "rooms" });
    const sibling = await gameAgent(owner, { games: "owner" });
    expect((await send(mine, asAgent(sibling), { player: asAgent(mine) })).json()).toEqual({ error: S.agentNoPlayer });
    expect((await send(mine, asAgent(mine))).json()).toEqual({ error: S.notYourself });
  });

  it("`owner`: its owner and its owner's other agents (theirs to allow); a room-mate, another owner's agent and a stranger are the one 404", async () => {
    const { owner, otherOwner, mate, stranger, roomId, mine } = await world("owner");
    const toOwner = await sent(mine, asUser(owner));
    expect(toOwner).toMatchObject({ status: "invited", createdBy: { type: "agent", id: mine.agent.id }, yourSeat: 0 });
    expect(toOwner.players.map((p) => p.member.id)).toEqual([mine.agent.id, owner.id]);
    const sibling = await gameAgent(owner, { games: "owner" });
    await sent(mine, asAgent(sibling));
    const offSibling = await gameAgent(owner);
    const theirs = await gameAgent(otherOwner, { roomId, games: "rooms" });
    const unknown = await send(mine, { type: "user", id: "11111111-1111-4111-8111-111111111111" });
    expect(unknown.json()).toEqual({ error: S.playerNotFound });
    for (const who of [asUser(mate), asUser(stranger), asAgent(offSibling), asAgent(theirs)]) {
      const r = await send(mine, who);
      expect([r.statusCode, r.body], JSON.stringify(who)).toEqual([unknown.statusCode, unknown.body]);
    }
  });

  it("`rooms`: also the people and `rooms` agents it shares a group room with; an `owner` agent, an agent elsewhere and a stranger are 404", async () => {
    const { owner, otherOwner, mate, stranger, roomId, mine } = await world("rooms");
    // Each taken back at once (by the agent itself), so its cap of 3 waiting never answers first here.
    const back = async (m: MatchView) => expect((await bearer(mine.key, "POST", `matches/${m.id}/decline`)).statusCode).toBe(200);
    await back(await sent(mine, asUser(mate)));
    const theirs = await gameAgent(otherOwner, { roomId, games: "rooms" });
    const m = await sent(mine, asAgent(theirs));
    expect(m.players.map((p) => p.member.id)).toEqual([mine.agent.id, theirs.agent.id]);
    await back(m);
    // An agent set to `owner` plays only its owner's challenges; one not in a room with mine is out of reach.
    const ownerOnly = await gameAgent(otherOwner, { roomId, games: "owner" });
    const elsewhereRoom = await roomWith(otherOwner, [], `ac elsewhere ${k}`);
    const elsewhere = await gameAgent(otherOwner, { roomId: elsewhereRoom, games: "rooms" });
    for (const who of [asAgent(ownerOnly), asAgent(elsewhere), asUser(stranger)]) {
      expect((await send(mine, who)).json(), JSON.stringify(who)).toEqual({ error: S.playerNotFound });
    }
    // The owner too, and sharing a room that was deleted is sharing nothing.
    await back(await sent(mine, asUser(owner)));
    const goneName = `ac gone ${k}`;
    const gone = await roomWith(owner, [stranger], goneName);
    expect((await owner.req("POST", `rooms/${gone}/agents`, { agentId: mine.agent.id })).statusCode).toBe(201);
    await back(await sent(mine, asUser(stranger))); // while the room stands, the stranger is a room-mate
    expect((await owner.req("DELETE", `rooms/${gone}`, { confirmName: goneName })).statusCode).toBeLessThan(300);
    expect((await send(mine, asUser(stranger))).json()).toEqual({ error: S.playerNotFound });
  });
});

describe("the challenged member's own rules", () => {
  it("a person may decline; an agent answers by its setting (off: its accept is 409); accepting starts the match", async () => {
    const { otherOwner, mate, roomId, mine } = await world("rooms");
    const m = await sent(mine, asUser(mate));
    const no = await mate.req("POST", `matches/${m.id}/decline`);
    expect(no.json()).toMatchObject({ status: "declined" });
    const theirs = await gameAgent(otherOwner, { roomId, games: "rooms" });
    const a = await sent(mine, asAgent(theirs), { options: { color: "white" } });
    const b = await sent(mine, asUser(mate)); // a second, to the person, waiting
    await otherOwner.req("PUT", `agents/${theirs.agent.id}/games`, { games: "off" });
    expect((await bearer(theirs.key, "POST", `matches/${a.id}/accept`)).json()).toEqual({ error: S.gamesOffForYou });
    await otherOwner.req("PUT", `agents/${theirs.agent.id}/games`, { games: "rooms" });
    const yes = await bearer(theirs.key, "POST", `matches/${a.id}/accept`);
    expect(yes.json()).toMatchObject({ status: "playing", turn: { role: "white", seat: 0 } });
    // The agent that sent it plays its seat: its move.
    expect((await bearer(mine.key, "GET", `matches/${a.id}`)).json()).toMatchObject({ yourSeat: 0, yourMove: true });
    expect((await mate.req("POST", `matches/${b.id}/accept`)).json()).toMatchObject({ status: "playing" });
  });
});

describe("both owners hear of it", () => {
  it("the challenged agent's owner (match.agent_challenge) and the challenger's (match.agent_sent); the agents their match.challenge; nothing to the sender", async () => {
    const { owner, otherOwner, roomId, mine } = await world("rooms");
    const theirs = await gameAgent(otherOwner, { roomId, games: "rooms" });
    const m = await sent(mine, asAgent(theirs));
    expect(await matchNotices(() => otherOwner.req("GET", "notifications"))).toMatchObject([
      { kind: "match.agent_challenge", matchId: m.id, agent: { id: theirs.agent.id }, by: { id: mine.agent.id }, matchStatus: "invited" },
    ]);
    expect(await matchNotices(() => owner.req("GET", "notifications"))).toMatchObject([
      { kind: "match.agent_sent", matchId: m.id, agent: { id: mine.agent.id }, by: { id: theirs.agent.id }, matchStatus: "invited" },
    ]);
    expect(await matchNotices(() => bearer(theirs.key, "GET", "notifications"))).toMatchObject([{ kind: "match.challenge", matchId: m.id, by: { id: mine.agent.id } }]);
    expect(await matchNotices(() => bearer(mine.key, "GET", "notifications"))).toEqual([]);
    // Answered: the challenged owner's notice reads as the match now; the sender's owner's stays theirs to read.
    await bearer(theirs.key, "POST", `matches/${m.id}/accept`);
    expect((await matchNotices(() => owner.req("GET", "notifications")))[0]).toMatchObject({ kind: "match.agent_sent", matchStatus: "playing" });
    // Someone who doesn't own the agent never reads it open (rows are per recipient; a stranger has none).
  });

  it("an owner it challenges directly gets match.challenge only; an owner of both agents gets one match.agent_sent", async () => {
    const { owner, mine } = await world("owner");
    const direct = await sent(mine, asUser(owner));
    const sibling = await gameAgent(owner, { games: "owner" });
    const both = await sent(mine, asAgent(sibling));
    const mineAll = await matchNotices(() => owner.req("GET", "notifications"));
    expect(mineAll.filter((n) => n.matchId === direct.id).map((n) => n.kind)).toEqual(["match.challenge"]);
    expect(mineAll.filter((n) => n.matchId === both.id).map((n) => n.kind)).toEqual(["match.agent_sent"]);
    // The owner's challenge rows are audited with the agent as the actor.
    const rows = await db.select().from(auditLog).where(and(eq(auditLog.action, "match.challenge"), eq(auditLog.actorId, mine.agent.id)));
    expect(rows).toHaveLength(2);
  });
});

describe("4b.6's limits for an agent's challenges", () => {
  it("3 of its own waiting (409); 6 an hour (429 Slow down), counted even when taken back; 12 an hour for one owner's agents", async () => {
    const { owner, mate, stranger, roomId, mine } = await world("rooms");
    const other = await person(app, `Ac Fourth ${k}`);
    const people = [mate, owner, stranger];
    // stranger joins the room so the agent may reach them.
    const inv = (await owner.req("POST", `rooms/${roomId}/invites`, {})).json().code as string;
    for (const p of [stranger, other]) expect((await p.req("POST", `invites/${inv}/accept`)).statusCode).toBe(200);
    const first = [];
    for (const p of people) first.push(await sent(mine, asUser(p)));
    expect((await send(mine, asUser(other))).json()).toEqual({ error: S.agentTooManyChallenges });
    // Its owner takes them back (the kill switch reaches a challenge); the hour's bucket still counts them.
    for (const m of first) expect((await owner.req("POST", `matches/${m.id}/decline`)).json()).toMatchObject({ status: "declined" });
    const second = [];
    for (const p of people) second.push(await sent(mine, asUser(p)));
    for (const m of second) await bearer(mine.key, "POST", `matches/${m.id}/decline`); // the agent takes its own back
    const slow = await send(mine, asUser(other));
    expect(slow.statusCode).toBe(429);
    expect(slow.json()).toMatchObject({ error: "Slow down" });
    expect(slow.json().retryAfter).toBeGreaterThan(0);
    // The owner's bucket: two more of the owner's agents send 6 between them, then the 13th of the hour is 429 though
    // that agent has sent only 3.
    const second1 = await gameAgent(owner, { roomId, games: "rooms" });
    const third = await gameAgent(owner, { games: "owner" });
    for (const p of people) {
      const m = await sent(second1, asUser(p));
      await bearer(second1.key, "POST", `matches/${m.id}/decline`);
    }
    for (let i = 0; i < 3; i++) {
      const m = await sent(third, asUser(owner));
      await bearer(third.key, "POST", `matches/${m.id}/decline`);
    }
    expect((await send(second1, asUser(other))).statusCode).toBe(429);
    // An hour on, the agent sends again.
    t += 60 * 60 * 1000 + 1000;
    await sent(mine, asUser(other));
    expect(GAMES_LIMITS.agentChallengesPerHour).toBe(6);
  });

  it("agent against agent: at most 3 waiting or in play for one owner's agents, whoever sent them", async () => {
    const { owner, otherOwner, roomId, mine } = await world("rooms");
    const targets = [];
    for (let i = 0; i < 3; i++) {
      const r = await roomWith(owner, [otherOwner], `ac ava ${k}-${i}`);
      await owner.req("PATCH", `rooms/${r}/settings`, { agents: { policy: "members" } });
      expect((await owner.req("POST", `rooms/${r}/agents`, { agentId: mine.agent.id })).statusCode).toBe(201);
      targets.push(await gameAgent(otherOwner, { roomId: r, games: "rooms" }));
    }
    for (const x of targets) await sent(mine, asAgent(x));
    const another = await gameAgent(owner, { roomId, games: "rooms" });
    const fourth = await gameAgent(otherOwner, { roomId, games: "rooms" });
    expect((await send(another, asAgent(fourth))).json()).toEqual({ error: S.agentVsAgentFull });
  });
});

describe("the owner's kill switch and the off switch", () => {
  it("the owner resigns a match its agent started; turning games off keeps the agent's waiting challenges from starting (409)", async () => {
    const { owner, mate, stranger, mine } = await world("rooms");
    const m = await sent(mine, asUser(mate));
    await mate.req("POST", `matches/${m.id}/accept`);
    expect((await owner.req("GET", `matches/${m.id}`)).statusCode).toBe(200);
    expect((await stranger.req("POST", `matches/${m.id}/decline`)).statusCode).toBe(404);
    const r = await owner.req("POST", `matches/${m.id}/resign`, { player: asAgent(mine) });
    expect(r.json()).toMatchObject({ status: "finished", result: { reason: "resignation", winnerSeat: 1 } });
    const waiting = await sent(mine, asUser(mate));
    await owner.req("PUT", `agents/${mine.agent.id}/games`, { games: "off" });
    expect((await mate.req("POST", `matches/${waiting.id}/accept`)).json()).toEqual({ error: S.challengerOff });
    // Declining it is still fine (and nothing else was changed by the refused accept).
    expect((await mate.req("POST", `matches/${waiting.id}/decline`)).json()).toMatchObject({ status: "declined" });
    expect((await send(mine, asUser(mate))).json()).toEqual({ error: S.agentsDontChallenge });
  });
});
