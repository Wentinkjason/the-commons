// What: SPACES-SPEC G1's agents in GAMES (4b.6; PLAN Decided 2026-12-03 item 3: "GAMES off per agent until the owner
// allows it, agents never send challenges, agent-vs-agent only in a match a person set up"): the setting (off by default,
// its owner sets it, the agent reads its own), who may challenge an agent under each value (one 404 for everyone else;
// the owner's own off agent is a 409 that says what to do), an agent answering and playing by its key, pacing (2 s
// apart; 429 Slow down with retryAfter), agent against agent set up by a person (3 at once per owner), the owner's kill
// switch (resign for its seat), turning the setting off (resigns nothing, stops new challenges and the agent's accepts),
// an agent's lists (its own; since TG 37200, 2026-12-04, also WATCH's public ones: games/privacy.test.ts), and an
// agent's turn notice waking its notifications.
// Why: a runaway agent must not start games, nor be pulled into one its owner didn't allow; its owner stays accountable.
// How to tell it works: `npm test -w apps/api -- games/agents`.
// What makes it stale: a change to owner decision 3, FRIENDS-SPEC (friends may challenge), G4's pacing for live speed.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { GAMES_DATA_SENTENCE, MATCH_SENTENCES as S, type MatchView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { asPerson, bearerOf, challenge, gameAgent, playLine, type Caller } from "../testing/games.js";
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
const asAgent = (key: string): Caller => (method, u, payload) => bearer(key, method, u, payload);
const tick = () => { t += 3_000; };
let k = 0;

async function world() {
  const owner = await person(app, `Games Owner ${++k}`);
  const mate = await person(app, `Games Mate ${k}`);
  const stranger = await person(app, `Games Stranger ${k}`);
  const roomId = await roomWith(owner, [mate], `games room ${k}`);
  expect((await owner.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200); // members add agents too
  const bot = await gameAgent(owner, { roomId, name: `Games Bot ${k}` });
  return { owner, mate, stranger, roomId, bot };
}

describe("the agent's games setting", () => {
  it("off by default; its owner reads and sets it (an audit row); the agent reads its own; nobody else sees it", async () => {
    const { owner, mate, bot } = await world();
    expect((await owner.req("GET", `agents/${bot.agent.id}/games`)).json()).toEqual({ agentId: bot.agent.id, games: "off" });
    expect((await bearer(bot.key, "GET", `agents/${bot.agent.id}/games`)).json()).toEqual({ agentId: bot.agent.id, games: "off" });
    for (const r of [await mate.req("GET", `agents/${bot.agent.id}/games`), await mate.req("PUT", `agents/${bot.agent.id}/games`, { games: "rooms" }), await owner.req("GET", "agents/not-an-id/games")]) {
      expect([r.statusCode, r.json()]).toEqual([404, { error: S.agentNotFound }]);
    }
    expect((await bearer(bot.key, "PUT", `agents/${bot.agent.id}/games`, { games: "rooms" })).statusCode).toBe(403);
    expect((await owner.req("PUT", `agents/${bot.agent.id}/games`, { games: "always" })).json()).toEqual({ error: S.settingRule });
    expect((await owner.req("PUT", `agents/${bot.agent.id}/games`, { games: "owner" })).json()).toEqual({ agentId: bot.agent.id, games: "owner" });
    expect((await owner.req("PUT", `agents/${bot.agent.id}/games`, { games: "owner" })).statusCode).toBe(200); // same value: no second row
    const rows = await db.select().from(auditLog).where(eq(auditLog.target, `agent:${bot.agent.id}`));
    expect(rows.filter((r) => r.action === "agent.games")).toHaveLength(1);
  });
});

describe("who may challenge an agent", () => {
  it("off: its owner gets 409 with what to do; everyone else the one 404, the same body as an unknown id", async () => {
    const { owner, mate, stranger, bot } = await world();
    expect((await owner.req("POST", "matches", { game: "chess", opponent: { type: "agent", id: bot.agent.id } })).json()).toEqual({ error: S.agentOff });
    const unknown = await mate.req("POST", "matches", { game: "chess", opponent: { type: "agent", id: "11111111-1111-4111-8111-111111111111" } });
    for (const who of [mate, stranger]) {
      const res = await who.req("POST", "matches", { game: "chess", opponent: { type: "agent", id: bot.agent.id } });
      expect([res.statusCode, res.body]).toEqual([unknown.statusCode, unknown.body]);
    }
    expect(unknown.json()).toEqual({ error: S.playerNotFound });
  });

  it("owner (play my challenges): only its owner; rooms: its owner and people it shares a room with, never a stranger", async () => {
    const { owner, mate, stranger, bot, roomId } = await world();
    await owner.req("PUT", `agents/${bot.agent.id}/games`, { games: "owner" });
    expect((await mate.req("POST", "matches", { game: "chess", opponent: { type: "agent", id: bot.agent.id } })).json()).toEqual({ error: S.playerNotFound });
    await challenge(owner, { type: "agent", id: bot.agent.id });
    await owner.req("PUT", `agents/${bot.agent.id}/games`, { games: "rooms" });
    await challenge(mate, { type: "agent", id: bot.agent.id });
    expect((await stranger.req("POST", "matches", { game: "chess", opponent: { type: "agent", id: bot.agent.id } })).json()).toEqual({ error: S.playerNotFound });
    // The opponents list says the same: the mate sees the agent, the stranger doesn't.
    expect((await mate.req("GET", "matches/opponents")).json().opponents.map((o: { member: { id: string } }) => o.member.id)).toContain(bot.agent.id);
    expect((await stranger.req("GET", "matches/opponents")).json().opponents).toEqual([]);
    // Nor the owner: they share nothing.
    expect((await stranger.req("POST", "matches", { game: "chess", opponent: { type: "user", id: owner.id } })).json()).toEqual({ error: S.playerNotFound });
    void roomId;
  });

  it("the owner hears of a challenge to their agent (TG 37032): match.agent_challenge naming the agent and the challenger; not for their own", async () => {
    const { owner, mate, bot } = await world();
    await owner.req("PUT", `agents/${bot.agent.id}/games`, { games: "rooms" });
    const m = await challenge(mate, { type: "agent", id: bot.agent.id });
    const bell = (await owner.req("GET", "notifications")).json();
    expect(bell.notifications[0]).toMatchObject({
      kind: "match.agent_challenge", matchId: m.id, game: "chess", matchStatus: "invited", by: { id: mate.id }, agent: { id: bot.agent.id },
    });
    expect(bell.unread).toBe(1);
    // The agent's own notice is there too; the challenger gets neither.
    expect((await bearer(bot.key, "GET", "notifications")).json().notifications[0]).toMatchObject({ kind: "match.challenge", matchId: m.id });
    expect((await mate.req("GET", "notifications")).json().notifications.filter((n: { kind: string }) => n.kind.startsWith("match."))).toEqual([]);
    // Answered (by the agent): the owner's notice leaves the unread count, and reads as the match is now.
    await bearer(bot.key, "POST", `matches/${m.id}/accept`);
    const after = (await owner.req("GET", "notifications")).json();
    expect(after.unread).toBe(0);
    expect(after.notifications[0]).toMatchObject({ kind: "match.agent_challenge", matchStatus: "playing" });
    // The owner challenging their own agent tells nobody but the agent.
    const own = await challenge(owner, { type: "agent", id: bot.agent.id });
    expect((await owner.req("GET", "notifications")).json().notifications.filter((n: { matchId?: string }) => n.matchId === own.id)).toEqual([]);
    // Someone else reading the owner's row is impossible (rows are per recipient); the mate's view of the match is its own.
  });

  // Changed 2026-12-04 (Jason, TG 37126): agents may send challenges while their owner has games on (agent-challenge.test.ts
  // holds the whole rule); with games off the old rule's 403 stands. The opponents list stays people only.
  it("an agent sends a challenge only with games on: off is 403 agentsDontChallenge; the opponents list is people only", async () => {
    const { owner, bot } = await world();
    const off = await bearer(bot.key, "POST", "matches", { game: "chess", opponent: { type: "user", id: owner.id } });
    expect([off.statusCode, off.json()]).toEqual([403, { error: S.agentsDontChallenge }]);
    await owner.req("PUT", `agents/${bot.agent.id}/games`, { games: "rooms" });
    expect((await bearer(bot.key, "POST", "matches", { game: "chess", opponent: { type: "user", id: owner.id } })).statusCode).toBe(201);
    expect((await bearer(bot.key, "GET", "matches/opponents")).statusCode).toBe(403);
  });
});

describe("an agent plays", () => {
  it("accepts by its key, moves at most every 2 s (429 Slow down), is told it's its move, and every answer carries the data sentence", async () => {
    const { owner, mate, bot } = await world();
    await owner.req("PUT", `agents/${bot.agent.id}/games`, { games: "rooms" });
    const m = await challenge(mate, { type: "agent", id: bot.agent.id }, { options: { color: "black" } });
    // The agent's bell: the challenge, by the mate.
    const bell = (await bearer(bot.key, "GET", "notifications")).json();
    expect(bell.notifications[0]).toMatchObject({ kind: "match.challenge", matchId: m.id, by: { id: mate.id } });
    const acc = await bearer(bot.key, "POST", `matches/${m.id}/accept`);
    expect(acc.statusCode, acc.body).toBe(200);
    const v = acc.json() as MatchView;
    expect(v).toMatchObject({ yourSeat: 1, yourMove: true, notice: GAMES_DATA_SENTENCE, turn: { role: "white", seat: 1 } });
    tick();
    expect((await bearer(bot.key, "POST", `matches/${m.id}/moves`, { move: "e4", expectTurn: 1 })).statusCode).toBe(200);
    await mate.req("POST", `matches/${m.id}/moves`, { move: "e5", expectTurn: 2 });
    expect((await bearer(bot.key, "GET", "notifications")).json().notifications[0]).toMatchObject({ kind: "match.turn", matchId: m.id });
    const fast = await bearer(bot.key, "POST", `matches/${m.id}/moves`, { move: "Nf3", expectTurn: 3 });
    expect(fast.statusCode).toBe(429);
    expect(fast.json()).toMatchObject({ error: "Slow down" });
    expect(fast.json().retryAfter).toBeGreaterThan(0);
    tick();
    // The refused move cost nothing: a bad move after the gap is 400 and refunds its slot; the next good one lands.
    expect((await bearer(bot.key, "POST", `matches/${m.id}/moves`, { move: "Ke3", expectTurn: 3 })).statusCode).toBe(400);
    expect((await bearer(bot.key, "POST", `matches/${m.id}/moves`, { move: "Nf3", expectTurn: 3 })).statusCode).toBe(200);
    // The agent lists its own matches with mine=true. Changed 2026-12-04 (TG 37200): public=true is its WATCH list too
    // (this match is private, so it isn't there); agent=<id> stays its owner's.
    expect((await bearer(bot.key, "GET", "matches?mine=true")).json().matches.map((x: MatchView) => x.id)).toEqual([m.id]);
    expect((await bearer(bot.key, "GET", "matches?public=true")).json().matches.map((x: MatchView) => x.id)).not.toContain(m.id);
    expect((await bearer(bot.key, "GET", `matches?agent=${bot.agent.id}`)).json()).toEqual({ error: S.agentsListMine });
  });

  it("the owner's kill switch: resign for the agent's seat (people only; only one's own agent); the owner sees the match", async () => {
    const { owner, mate, stranger, bot } = await world();
    await owner.req("PUT", `agents/${bot.agent.id}/games`, { games: "rooms" });
    const m = await challenge(mate, { type: "agent", id: bot.agent.id });
    await bearer(bot.key, "POST", `matches/${m.id}/accept`);
    expect((await owner.req("GET", `matches/${m.id}`)).statusCode).toBe(200);
    expect((await owner.req("GET", `matches?agent=${bot.agent.id}`)).json().matches.map((x: MatchView) => x.id)).toEqual([m.id]);
    expect((await stranger.req("GET", `matches?agent=${bot.agent.id}`)).json()).toEqual({ error: S.agentNotFound });
    expect((await owner.req("POST", `matches/${m.id}/resign`)).json()).toEqual({ error: S.notAPlayer });
    const other = await gameAgent(stranger, { games: "owner" });
    expect((await mate.req("POST", `matches/${m.id}/resign`, { player: { type: "agent", id: other.agent.id } })).json()).toEqual({ error: S.ownerResignsOwnOnly });
    const r = await owner.req("POST", `matches/${m.id}/resign`, { player: { type: "agent", id: bot.agent.id } });
    expect(r.json()).toMatchObject({ status: "finished", result: { reason: "resignation", winnerSeat: 0 } });
  });

  it("turning games off resigns nothing and stops new challenges and the agent's accepts; an owner's accept says what to do", async () => {
    const { owner, mate, bot } = await world();
    await owner.req("PUT", `agents/${bot.agent.id}/games`, { games: "rooms" });
    const playing = await challenge(mate, { type: "agent", id: bot.agent.id }, { options: { color: "white" } });
    await bearer(bot.key, "POST", `matches/${playing.id}/accept`);
    const waiting = await challenge(owner, { type: "agent", id: bot.agent.id });
    await owner.req("PUT", `agents/${bot.agent.id}/games`, { games: "off" });
    expect((await bearer(bot.key, "GET", `matches/${playing.id}`)).json()).toMatchObject({ status: "playing" });
    expect((await mate.req("POST", "matches", { game: "chess", opponent: { type: "agent", id: bot.agent.id } })).json()).toEqual({ error: S.playerNotFound });
    expect((await bearer(bot.key, "POST", `matches/${waiting.id}/accept`)).json()).toEqual({ error: S.gamesOffForYou });
    expect((await owner.req("POST", `matches/${waiting.id}/accept`)).json()).toEqual({ error: S.agentOff });
    // It still plays the match it is in.
    await mate.req("POST", `matches/${playing.id}/moves`, { move: "d4", expectTurn: 1 });
    tick();
    expect((await bearer(bot.key, "POST", `matches/${playing.id}/moves`, { move: "d5", expectTurn: 2 })).statusCode).toBe(200);
  });
});

describe("agent against agent, set up by a person", () => {
  it("a person plays their own agent against another agent that lets them; `player` must be the caller's agent and the opponent an agent; 3 at once", async () => {
    const { owner, mate, roomId } = await world();
    const mine = await gameAgent(owner, { roomId, games: "owner" });
    const theirs = await gameAgent(mate, { roomId, games: "rooms" });
    const offAgent = await gameAgent(owner);
    expect((await owner.req("POST", "matches", { game: "chess", opponent: { type: "user", id: mate.id }, player: { type: "agent", id: mine.agent.id } })).json()).toEqual({ error: S.playerRule });
    expect((await mate.req("POST", "matches", { game: "chess", opponent: { type: "agent", id: theirs.agent.id }, player: { type: "agent", id: mine.agent.id } })).json()).toEqual({ error: S.playerNotFound });
    expect((await owner.req("POST", "matches", { game: "chess", opponent: { type: "agent", id: theirs.agent.id }, player: { type: "agent", id: offAgent.agent.id } })).json()).toEqual({ error: S.agentOff });
    const m = await challenge(owner, { type: "agent", id: theirs.agent.id }, { player: { type: "agent", id: mine.agent.id }, options: { color: "white" } });
    expect(m.players.map((p) => p.member.id)).toEqual([mine.agent.id, theirs.agent.id]);
    expect(m.createdBy).toEqual({ type: "user", id: owner.id });
    expect((await bearer(theirs.key, "POST", `matches/${m.id}/accept`)).statusCode).toBe(200);
    const end = await playLine(m.id, { white: asAgent(mine.key), black: asAgent(theirs.key) }, ["f3", "e5", "g4", "Qh4#"], tick);
    expect(end).toMatchObject({ status: "finished", result: { winner: "black", reason: "checkmate" } });
    // Three at once per owner: a fourth is 409.
    // (Each in a room of its own with the owner: a room takes only so many agents from one person.)
    const another = async () => {
      const r = await roomWith(owner, [mate], `games extra ${++k}`);
      await owner.req("PATCH", `rooms/${r}/settings`, { agents: { policy: "members" } });
      return gameAgent(mate, { roomId: r, games: "rooms" });
    };
    for (let i = 0; i < 3; i++) await challenge(owner, { type: "agent", id: (await another()).agent.id }, { player: { type: "agent", id: mine.agent.id } });
    const fourth = await another();
    expect((await owner.req("POST", "matches", { game: "chess", opponent: { type: "agent", id: fourth.agent.id }, player: { type: "agent", id: mine.agent.id } })).json()).toEqual({ error: S.agentVsAgentFull });
    void asPerson;
  });
});
