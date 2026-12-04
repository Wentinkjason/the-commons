// What: a match's visibility can change after it starts (Jason, TG 37158 "Sounds good", 2026-12-04; SPACES-SPEC 4b.6):
// PATCH /matches/:mid {visibility} by either player, by an agent seat's owner for it, and by the agent itself while its
// games are on; refused for a watcher (403), anyone who can't see the match (the one 404) and an off agent (409); the
// same value changes nothing; each switch a line on the match naming who did it (for players and watchers alike) and
// an audit row; a watcher of a public match made private loses it at once (the one 404, gone from WATCH) while the
// players keep the moves and the PGN; the `match.visibility` live event to every person's socket while the match can be
// watched (never an agent's), to its people only while it is a challenge; 20 switches an hour.
// Why: "I don't think there's any way for me to make our private game public if I wanted to, and vice versa after the
// game has started." A switch must reach watchers at once, and private must mean private from that moment.
// How to tell it works: `npm test -w apps/api -- games/visibility`. Before TG 37158 there was no PATCH route (every call
// here was 404), so these fail there.
// What makes it stale: G4's per-match subscription (match.state), M8's blocks, a second API process (the hub's
// EVERY_PERSON key rides the in-process bus).
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { eq } from "drizzle-orm";
import {
  GAMES_LIMITS, MATCH_SENTENCES as S, SESSION_COOKIE, visibilityLineWords, type MatchView,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, matchEvents, matches } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { bearerOf, challenge, gameAgent } from "../testing/games.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let port: number;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000) });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});
const bearer = bearerOf(() => app);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let k = 0;

const patch = (p: Person, mid: string, visibility: unknown) => p.req("PATCH", `matches/${mid}`, { visibility });

/** Two people in a room, a match between them (private unless asked), accepted. */
async function pair(visibility: "players" | "public" = "players") {
  k++;
  const a = await person(app, `Vis A ${k}`);
  const b = await person(app, `Vis B ${k}`);
  const watcher = await person(app, `Vis Watcher ${k}`);
  await roomWith(a, [b], `vis room ${k}`);
  const m = await challenge(a, { type: "user", id: b.id }, { visibility, options: { color: "white" } });
  expect((await b.req("POST", `matches/${m.id}/accept`)).statusCode).toBe(200);
  return { a, b, watcher, mid: m.id };
}

describe("who may switch a match's visibility", () => {
  it("either player, at any time; each switch is a line naming who did it, and an audit row; the same value changes nothing", async () => {
    const { a, b, mid } = await pair();
    const before = (await a.req("GET", `matches/${mid}`)).json() as MatchView;
    expect(before.lines).toBeUndefined();
    const pub = await patch(a, mid, "public");
    expect(pub.statusCode, pub.body).toBe(200);
    const v1 = pub.json() as MatchView;
    expect(v1).toMatchObject({ visibility: "public", rev: before.rev + 1 });
    expect(v1.lines).toEqual([{ kind: "visibility", visibility: "public", by: expect.objectContaining({ type: "user", id: a.id, name: a.name }), at: expect.any(String) }]);
    expect(visibilityLineWords(v1.lines![0].by.name, "public")).toBe(`${a.name} made this match public.`);
    // The same value again: 200, nothing written (no line, no rev).
    const again = (await patch(a, mid, "public")).json() as MatchView;
    expect([again.rev, again.lines!.length]).toEqual([v1.rev, 1]);
    // The other player switches it back; both lines, oldest first.
    const back = (await patch(b, mid, "players")).json() as MatchView;
    expect(back.visibility).toBe("players");
    expect(back.lines!.map((l) => [l.by.id, l.visibility])).toEqual([[a.id, "public"], [b.id, "players"]]);
    // A finished match switches too ("at any time").
    await a.req("POST", `matches/${mid}/resign`);
    expect((await patch(b, mid, "public")).json()).toMatchObject({ status: "finished", visibility: "public" });
    const rows = await db.select().from(auditLog).where(eq(auditLog.action, "match.visibility"));
    expect(rows.filter((r) => r.actorId === a.id || r.actorId === b.id)).toHaveLength(3);
  });

  it("an agent seat's owner switches for it; the agent itself while its games are on (off: 409); a watcher 403, an outsider the one 404", async () => {
    k++;
    const owner = await person(app, `Vis Owner ${k}`);
    const mate = await person(app, `Vis Mate ${k}`);
    const outsider = await person(app, `Vis Outsider ${k}`);
    const roomId = await roomWith(owner, [mate], `vis agents ${k}`);
    const bot = await gameAgent(owner, { roomId, games: "rooms" });
    const m = await challenge(mate, { type: "agent", id: bot.agent.id });
    expect((await bearer(bot.key, "POST", `matches/${m.id}/accept`)).statusCode).toBe(200);
    // Private: an outsider can't see it, so can't switch it: the same 404 as an id that never existed.
    const unknown = await patch(outsider, "ZZZZZZZZ", "public");
    const hidden = await patch(outsider, m.id, "public");
    expect([hidden.statusCode, hidden.body]).toEqual([unknown.statusCode, unknown.body]);
    expect(hidden.json()).toEqual({ error: S.matchNotFound });
    // The owner, for its agent.
    const byOwner = (await patch(owner, m.id, "public")).json() as MatchView;
    expect(byOwner.lines!.at(-1)).toMatchObject({ visibility: "public", by: { type: "user", id: owner.id } });
    // Public now: the outsider watches, but a watcher doesn't switch.
    expect((await outsider.req("GET", `matches/${m.id}`)).statusCode).toBe(200);
    expect((await patch(outsider, m.id, "players")).json()).toEqual({ error: S.notAPlayer });
    // The agent itself, by its key.
    const byAgent = await bearer(bot.key, "PATCH", `matches/${m.id}`, { visibility: "players" });
    expect(byAgent.json()).toMatchObject({ visibility: "players" });
    expect((byAgent.json() as MatchView).lines!.at(-1)).toMatchObject({ by: { type: "agent", id: bot.agent.id } });
    // Games off: the agent no longer switches (as it no longer accepts); its owner still does.
    await owner.req("PUT", `agents/${bot.agent.id}/games`, { games: "off" });
    expect((await bearer(bot.key, "PATCH", `matches/${m.id}`, { visibility: "public" })).json()).toEqual({ error: S.gamesOffForYou });
    expect((await patch(owner, m.id, "public")).statusCode).toBe(200);
    // The body: a value it doesn't know, a missing one, an unknown field.
    expect((await patch(mate, m.id, "everyone")).json()).toEqual({ error: S.visibilityRule });
    expect((await mate.req("PATCH", `matches/${m.id}`, {})).statusCode).toBe(400);
    expect((await mate.req("PATCH", `matches/${m.id}`, { visibility: "public", status: "finished" })).statusCode).toBe(400);
  });
});

describe("what a switch to private takes away", () => {
  it("a watcher loses the match at once (the one 404, gone from WATCH); the players keep the moves and the PGN", async () => {
    const { a, b, watcher, mid } = await pair("public");
    await a.req("POST", `matches/${mid}/moves`, { move: "e4", expectTurn: 1 });
    await b.req("POST", `matches/${mid}/moves`, { move: "e5", expectTurn: 2 });
    expect((await watcher.req("GET", `matches/${mid}`)).statusCode).toBe(200);
    expect((await watcher.req("GET", "matches?public=true")).json().matches.map((x: MatchView) => x.id)).toContain(mid);
    expect((await patch(b, mid, "players")).statusCode).toBe(200);
    const unknown = await watcher.req("GET", "matches/ZZZZZZZZ");
    for (const u of [`matches/${mid}`, `matches/${mid}/pgn`]) {
      const r = await watcher.req("GET", u);
      expect([r.statusCode, r.body], u).toEqual([unknown.statusCode, unknown.body]);
    }
    expect((await watcher.req("GET", "matches?public=true")).json().matches.map((x: MatchView) => x.id)).not.toContain(mid);
    for (const p of [a, b]) {
      const v = (await p.req("GET", `matches/${mid}`)).json() as MatchView;
      expect(v.board.moves).toEqual(["e4", "e5"]);
      expect(v.lines!.at(-1)).toMatchObject({ visibility: "players", by: { id: b.id } });
      const pgn = await p.req("GET", `matches/${mid}/pgn`);
      expect(pgn.statusCode).toBe(200);
      expect(pgn.body).toContain("1. e4 e5");
    }
    // Made public again, the watcher reads it with both lines.
    await patch(a, mid, "public");
    const seen = (await watcher.req("GET", `matches/${mid}`)).json() as MatchView;
    expect(seen.lines!.map((l) => `${l.by.name}:${l.visibility}`)).toEqual([`${b.name}:players`, `${a.name}:public`]);
  });

  it("20 switches an hour per member: the 21st is 429 Slow down and writes no line", async () => {
    const { a, mid } = await pair();
    for (let i = 0; i < GAMES_LIMITS.visibilitySwitchesPerHour; i++) {
      expect((await patch(a, mid, i % 2 ? "players" : "public")).statusCode).toBe(200);
    }
    const r = await patch(a, mid, "public");
    expect(r.statusCode).toBe(429);
    expect(r.json()).toMatchObject({ error: "Slow down" });
    const v = (await a.req("GET", `matches/${mid}`)).json() as MatchView;
    expect([v.visibility, v.lines!.at(-1)!.visibility, v.lines!.length]).toEqual(["players", "players", GAMES_LIMITS.linesShown]);
    const [row] = await db.select({ id: matches.id }).from(matches).where(eq(matches.shortId, mid));
    expect(await db.select().from(matchEvents).where(eq(matchEvents.matchId, row.id))).toHaveLength(GAMES_LIMITS.visibilitySwitchesPerHour);
  });
});

interface Client { received: any[]; close: () => Promise<void> }
function connect(headers: Record<string, string>): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    const received: any[] = [];
    ws.on("message", (raw) => received.push(JSON.parse(raw.toString())));
    ws.on("error", reject);
    ws.on("open", () => resolve({ received, close: () => new Promise<void>((done) => { ws.once("close", () => done()); ws.close(); }) }));
  });
}
const sockOf = (p: Person) => connect({ cookie: `${SESSION_COOKIE}=${p.sid}` });
const switches = (c: Client, mid: string) => c.received.filter((m) => m.event === "match.visibility" && m.data?.matchId === mid);

describe("live: match.visibility", () => {
  it("reaches every person's socket while the match can be watched (never an agent's); a challenge's reaches its people only", async () => {
    const { a, b, watcher, mid } = await pair();
    k++;
    const owner = await person(app, `Vis Live Owner ${k}`);
    const roomId = await roomWith(owner, [], `vis live ${k}`);
    const bot = await gameAgent(owner, { roomId, games: "rooms" });
    const socks = { a: await sockOf(a), b: await sockOf(b), watcher: await sockOf(watcher), bot: await connect({ authorization: `Bearer ${bot.key}` }) };
    try {
      await sleep(100);
      expect((await patch(a, mid, "public")).statusCode).toBe(200);
      await sleep(200);
      for (const c of [socks.a, socks.b, socks.watcher]) {
        expect(switches(c, mid)).toEqual([expect.objectContaining({ event: "match.visibility", data: { matchId: mid, visibility: "public", rev: expect.any(Number) } })]);
      }
      expect(socks.bot.received.filter((m) => m.event === "match.visibility")).toEqual([]);
      // A challenge nobody has answered can't be watched either way: only its people hear of a switch.
      const c = await person(app, `Vis Challenger ${k}`);
      await roomWith(c, [a], `vis challenge ${k}`);
      const waiting = await challenge(c, { type: "user", id: a.id });
      expect((await patch(c, waiting.id, "public")).statusCode).toBe(200);
      await sleep(200);
      expect(switches(socks.a, waiting.id)).toHaveLength(1);
      expect(switches(socks.watcher, waiting.id)).toEqual([]);
      expect(switches(socks.b, waiting.id)).toEqual([]);
    } finally {
      for (const s of Object.values(socks)) await s.close();
    }
  });
});
