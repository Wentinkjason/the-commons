// What: HEX-ARENA-SPEC's routes (tabletop/arena.ts) over REST, MCP and the bus: a seat's hero; START (people only, who
// may, the refusals: no heroes, already running, a T2a fight, a paused table); the turn (MOVE with the stale and wrong-turn
// refusals, once a turn, out of reach; ACT: attack, wait, the monsters playing at once); the GM's WAIT for a player who
// walked away; the table's turn number moving with the arena's turns and the play core's notice to the next hero; the
// lines (arena.started, arena.roll, arena.ended: numbers only; since 2026-12-05 the end's arena.tally, each hero's felled,
// dealt and healed, on a win, a loss and an END); `game.state` carrying the arena; whole games to a win and
// to a loss; END; a hero whose player leaves the seat or the room; T2a's initiative refused while an arena plays; and
// an agent playing by text (GET /arena with its key and the MCP tools).
// Why: the game is tested in packages/shared (arena.test.ts); this is everything around it: who, when, what is written
// and who hears of it.
// How to tell it works: `npm test -w apps/api -- tabletop/arena`.
// 2026-12-05 (the arena contest): START on each of the five maps (its roster, its name on the view, the text board and
// get_arena, the row's key), the default, and a map that isn't one refused with its sentence.
// What makes it stale: an editor or a level shelf, campaigns, T5 (an agent GM may END and WAIT), new actions.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  ARENA_MAP_KEYS, ARENA_MAPS, ARENA_SENTENCES as A, DEFAULT_ARENA_MAP, PLAY_SENTENCES, TABLE_SENTENCES as S, UNIT_STATS,
  type ArenaRead, type MessagePage, type MessageView, type NotificationView, type ServerEvent, type TableView,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { tableArenas, tables } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { agentAt, bearerOf, ok, refused, tableScene, type TableScene } from "../testing/tables.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits } from "../core/limits.js";
import { InProcessBus } from "../live/bus.js";
import { injectPlayRandom } from "../play/random.js";
import type { Person } from "../testing/people.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();
let bearer: ReturnType<typeof bearerOf>;

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus, agentLimits: new AgentLimits(), badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000) });
  await app.ready();
  bearer = bearerOf(app);
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});
afterEach(() => injectPlayRandom(null));

/** d20 and d4 draws: the queued faces first, then `rest` for every one after (any other draw: 0). */
function dice(rest: number, ...queue: number[]): void {
  const q = [...queue];
  injectPlayRandom((n) => {
    if (n !== 20 && n !== 4 && n !== 6) return 0; // arena v2: the cleric's Heal is a d6
    const face = q.length ? q.shift()! : Math.min(rest, n);
    return face - 1;
  });
}

const arenaOf = (v: TableView) => {
  expect(v.arena, "the view carries the arena").toBeDefined();
  return v.arena!;
};
const lines = async (s: TableScene) =>
  ((await s.o.req("GET", `rooms/${s.roomId}/messages?limit=100`)).json() as MessagePage).messages
    .filter((m) => m.system && "kind" in m.system && String(m.system.kind).startsWith("arena.")).reverse();
const kindOf = (m: MessageView) => (m.system && "kind" in m.system ? m.system.kind : "");

/** The owner O seated as Mara (knight), member P as Pip (wizard); nothing started. */
async function seated() {
  const s = await tableScene(app);
  await ok(s.o.req("POST", `tables/${s.tid}/seats`, { characterName: "Mara", hero: "knight" }), 201);
  await ok(s.p.req("POST", `tables/${s.tid}/seats`, { characterName: "Pip" }), 201);
  await ok(s.p.req("PATCH", `tables/${s.tid}/seats/me`, { hero: "wizard" }));
  return s;
}

/** Started with Mara first, Pip second, then the monsters (natural 1s: everyone misses unless a test says otherwise). */
async function started() {
  const s = await seated();
  dice(1, 20, 19, 1, 1, 1, 1);
  const v = await ok(s.o.req("POST", `tables/${s.tid}/arena`), 201);
  return { ...s, v };
}

describe("a seat's hero", () => {
  it("picked as you sit or later, shown on the seat, kept; a word that isn't a hero is 400", async () => {
    const s = await seated();
    const v = await ok(s.o.req("GET", `tables/${s.tid}`));
    expect(v.seats.map((x) => [x.characterName, x.hero])).toEqual([["Mara", "knight"], ["Pip", "wizard"]]);
    await refused(s.p.req("PATCH", `tables/${s.tid}/seats/me`, { hero: "dragon" }), 400, A.heroWord);
    await refused(s.m.req("POST", `tables/${s.tid}/seats`, { characterName: "Bo", hero: 3 }), 400, A.heroWord);
    await refused(s.p.req("PATCH", `tables/${s.tid}/seats/me`, {}), 400, S.characterName); // neither: the name's sentence
    await refused(s.m.req("PATCH", `tables/${s.tid}/seats/me`, { hero: "rogue" }), 404, S.notSeated);
    // The same hero again writes nothing (no rev).
    const again = await ok(s.p.req("PATCH", `tables/${s.tid}/seats/me`, { hero: "wizard" }));
    expect(again.rev).toBe(v.rev);
    expect(v).not.toHaveProperty("arena");
  });
});

describe("START (POST /tables/:tid/arena)", () => {
  it("who may, and its refusals, each with what to do next", async () => {
    const s = await tableScene(app);
    await refused(s.o.req("GET", `tables/${s.tid}/arena`), 404, A.noArena);
    await refused(s.x.req("GET", `tables/${s.tid}/arena`), 404, S.tableNotFound);
    await refused(s.x.req("POST", `tables/${s.tid}/arena`), 404, S.tableNotFound);
    await refused(s.o.req("POST", `tables/${s.tid}/arena`), 409, A.noHeroes); // the owner may start, but nobody picked
    await ok(s.p.req("POST", `tables/${s.tid}/seats`, { characterName: "Pip", hero: "rogue" }), 201);
    await refused(s.g.req("POST", `tables/${s.tid}/arena`), 403, A.startWho); // a guest who isn't seated
    const key = (await agentAt(app, s.p, s.roomId)).key;
    expect((await bearer(key, "POST", `tables/${s.tid}/arena`)).statusCode).toBe(403); // people only
    // A T2a fight running: end it first.
    await ok(s.o.req("POST", `tables/${s.tid}/initiative`, {}));
    await refused(s.p.req("POST", `tables/${s.tid}/arena`), 409, A.fightRunning);
    await ok(s.o.req("POST", `tables/${s.tid}/turn/clear`));
    // Paused: pick it back up first.
    const paused = await ok(s.o.req("PATCH", `tables/${s.tid}`, { status: "paused", expectRev: (await ok(s.o.req("GET", `tables/${s.tid}`))).rev }));
    await refused(s.p.req("POST", `tables/${s.tid}/arena`), 409, S.paused);
    await ok(s.o.req("PATCH", `tables/${s.tid}`, { status: "playing", expectRev: paused.rev }));
    const v = await ok(s.p.req("POST", `tables/${s.tid}/arena`), 201);
    expect(arenaOf(v)).toMatchObject({ status: "playing", map: "flooded-hall", round: expect.any(Number), startedBy: { type: "user", id: s.p.id } });
    await refused(s.o.req("POST", `tables/${s.tid}/arena`), 409, A.running);
    // T2a's initiative waits while the arena plays: the two share the table's turn pointer.
    await refused(s.o.req("POST", `tables/${s.tid}/initiative`, {}), 409, A.arenaRunning);
    await refused(s.o.req("POST", `tables/${s.tid}/arena`, { level: "x" }), 400, "Unknown field: level"); // `map` is its one field
  });

  it("the first four seats with a hero, in seat order; initiative rolled once, on one line; the table's turn number moves", async () => {
    const { v, ...s } = await started();
    const a = arenaOf(v);
    expect(a.units.map((u) => [u.name, u.kind, u.side])).toEqual([
      ["Mara", "knight", "hero"], ["Pip", "wizard", "hero"],
      // The Flooded Hall's 2-hero roster since the balance pass after card #24: three goblins, the ogre, the archer.
      ["Goblin 1", "goblin", "monster"], ["Goblin 2", "goblin", "monster"], ["Goblin 3", "goblin", "monster"], ["Ogre", "ogre", "monster"], ["Archer", "archer", "monster"],
    ]);
    expect(a.units[0].member).toEqual({ type: "user", id: s.o.id });
    expect(a.order).toEqual([0, 1, 2, 3, 4, 6, 5]);
    expect(a.turn).toEqual({ unit: 0, number: 1, moved: false });
    const got = await lines(s);
    expect(got.map(kindOf)).toEqual(["arena.started"]);
    expect(got[0].system).toEqual({ kind: "arena.started", tableId: s.tid, arenaId: a.id, count: 7, faces: [20, 19, 1, 1, 1, 1, 1], mods: [0, 0, 2, 2, 2, -2, 0] });
    expect(got[0].body).toBe("started the arena: initiative for 7");
    // The reader's own hero and the text board.
    const read = await ok<ArenaRead>(s.p.req("GET", `tables/${s.tid}/arena`));
    expect(read).toMatchObject({ you: 1, yourTurn: false, legal: { unit: 0 } });
    expect(read.text).toContain("B Pip: hero (wizard) of user");
    expect(read.text).toContain(", YOU;");
    expect((await ok<ArenaRead>(s.o.req("GET", `tables/${s.tid}/arena`))).yourTurn).toBe(true);
  });
});

// 2026-12-05, the arena contest in Ren's Place: START takes the map (the Flooded Hall and the contest's four), each with
// its own roster; the row keeps the map's key, and the view, the text board and get_arena carry it.
describe("START on a map (POST /tables/:tid/arena {map})", () => {
  it.each(ARENA_MAP_KEYS)("%s: started on it, its roster for two heroes, its name on the view and the text board; the row keeps the key", async (key) => {
    const s = await seated();
    dice(1, 20, 19);
    const v = await ok(s.o.req("POST", `tables/${s.tid}/arena`, { map: key }), 201);
    const a = arenaOf(v);
    expect(a).toMatchObject({ map: key, mapName: ARENA_MAPS[key].name, status: "playing" });
    expect(a.units.filter((u) => u.side === "monster").map((u) => u.kind)).toEqual([...ARENA_MAPS[key].roster[2]]);
    expect(a.units.slice(0, 2).map((u) => ({ q: u.q, r: u.r }))).toEqual(ARENA_MAPS[key].heroSpawns.slice(0, 2));
    const read = await ok<ArenaRead>(s.p.req("GET", `tables/${s.tid}/arena`));
    expect(read.arena.map).toBe(key);
    expect(read.text.split(String.fromCharCode(10))[0]).toBe(`${ARENA_MAPS[key].name}. Round 1 of 20. Playing.`);
    const [row] = await db.select({ map: tableArenas.map }).from(tableArenas).where(eq(tableArenas.id, a.id));
    expect(row.map).toBe(key);
    // An agent reads the same map by MCP (get_arena), and still can't start one.
    const bot = await agentAt(app, s.p, s.roomId);
    const got = await mcpCall(app, bot.key, "get_arena", { roomId: s.roomId });
    expect(JSON.parse(got.text)).toMatchObject({ arena: { map: key, mapName: ARENA_MAPS[key].name } });
    await ok(s.o.req("POST", `tables/${s.tid}/arena/end`));
    expect((await bearer(bot.key, "POST", `tables/${s.tid}/arena`, { map: key })).statusCode).toBe(403);
  });

  it("a roll on the Cairn Field reads as every roll does (review card #6): the Lost Walker by its own name, a hero quoted, system.actor a monster", async () => {
    const s = await seated();
    const bot = await agentAt(app, s.p, s.roomId);
    dice(1, 20, 19); // Mara and Pip first; every monster roll after a natural 1 (a miss: nobody falls)
    let v = await ok(s.o.req("POST", `tables/${s.tid}/arena`, { map: "cairn-field" }), 201);
    const walker = arenaOf(v).units.findIndex((u) => u.kind === "walker");
    expect(arenaOf(v).units[walker].name).toBe("Lost Walker"); // met once with two heroes: plain
    type Line = MessageView & { system: { kind: string; unit?: number; actor?: unknown } };
    const walkerRoll = async () => ((await bearer(bot.key, "GET", `rooms/${s.roomId}/messages?limit=100`)).json() as MessagePage).messages
      .find((m) => (m as Line).system?.kind === "arena.roll" && (m as Line).system.unit === walker) as Line | undefined;
    for (let guard = 0; !(await walkerRoll()); guard++) {
      expect(guard, "the Lost Walker never reached a hero").toBeLessThan(40);
      const a = arenaOf(v);
      expect(a.status).toBe("playing");
      const who = a.units[a.turn!.unit].member!.id === s.o.id ? s.o : s.p;
      v = await ok(who.req("POST", `tables/${s.tid}/arena/act`, { action: "wait", expectTurn: a.turn!.number }));
    }
    const line = (await walkerRoll())!;
    expect(line.body).toMatch(/^Lost Walker attacks "(Mara" \(Knight\)|Pip" \(Wizard\)): 1 \+ 4 = 5 vs (15|11), miss$/);
    expect(line.system.actor).toEqual({ side: "monster" });
    expect(line.author).toMatchObject({ type: "site" });
  });

  it("left out (or an empty body, or no body), the Flooded Hall; a map that isn't one is 400 with a sentence, and nothing starts", async () => {
    const s = await seated();
    // Review card #8 (Juno's guard): the names every object carries are no map either (isArenaMapKey reads a list, never
    // an object's keys; this keeps it so).
    for (const map of ["elsewhere", "Cairn-Field", "", 3, null, ["cairn-field"], { key: "cairn-field" }, "__proto__", "constructor", "toString", "hasOwnProperty"]) {
      await refused(s.o.req("POST", `tables/${s.tid}/arena`, { map }), 400, A.mapWord);
    }
    await refused(s.o.req("GET", `tables/${s.tid}/arena`), 404, A.noArena);
    expect(A.mapWord).toBe("map must be flooded-hall, cairn-field, last-stop, bellfounders-floor or ashen-stacks (leave it out for the Flooded Hall)");
    // The map's word comes before who may: a guest who isn't seated hears the sentence for its map first, then 403.
    await refused(s.g.req("POST", `tables/${s.tid}/arena`, { map: "elsewhere" }), 400, A.mapWord);
    await refused(s.g.req("POST", `tables/${s.tid}/arena`, { map: "cairn-field" }), 403, A.startWho);
    dice(1);
    expect(arenaOf(await ok(s.o.req("POST", `tables/${s.tid}/arena`, {}), 201)).map).toBe(DEFAULT_ARENA_MAP);
    await ok(s.o.req("POST", `tables/${s.tid}/arena/end`));
    expect(arenaOf(await ok(s.o.req("POST", `tables/${s.tid}/arena`), 201))).toMatchObject({ map: "flooded-hall", mapName: "The Flooded Hall" });
    // Another map while one plays: still 409 running.
    await refused(s.o.req("POST", `tables/${s.tid}/arena`, { map: "ashen-stacks" }), 409, A.running);
  });
});

describe("a turn: MOVE, then ACT", () => {
  it("move once, within reach, on your own turn, with the turn you read; then act; the monsters play at once; the next hero hears of it", async () => {
    const s = await started();
    const tid = s.tid;
    const move = (who: Person, to: { q: number; r: number }, expectTurn: number) => who.req("POST", `tables/${tid}/arena/move`, { to, expectTurn });
    await refused(move(s.o, { q: 1, r: 3 }, 0), 409, PLAY_SENTENCES.staleTurn);
    await refused(move(s.p, { q: 1, r: 2 }, 1), 403, A.notYourTurn);
    await refused(move(s.m, { q: 1, r: 2 }, 1), 403, A.noHero);
    await refused(move(s.o, { q: 5, r: 3 }, 1), 400, A.cantReach); // the pit
    await refused(move(s.o, { q: 9, r: 9 }, 1), 400, A.cantReach); // off the map
    await refused(s.o.req("POST", `tables/${tid}/arena/move`, { to: { q: 1 }, expectTurn: 1 }), 400, A.hexShape);
    await refused(s.o.req("POST", `tables/${tid}/arena/move`, { to: { q: 1, r: 3 } }), 400, PLAY_SENTENCES.expectTurnRequired);
    const moved = await ok(move(s.o, { q: 1, r: 3 }, 1));
    expect(arenaOf(moved).units[0]).toMatchObject({ q: 1, r: 3 });
    expect(arenaOf(moved).turn).toEqual({ unit: 0, number: 1, moved: true });
    await refused(move(s.o, { q: 1, r: 4 }, 1), 409, A.moved);
    expect((await lines(s)).map(kindOf)).toEqual(["arena.started"]); // a move posts no line
    // ACT: the refusals, then WAIT.
    await refused(s.o.req("POST", `tables/${tid}/arena/act`, { action: "dance", expectTurn: 1 }), 400, A.actionWord);
    await refused(s.o.req("POST", `tables/${tid}/arena/act`, { action: "attack", expectTurn: 1 }), 400, A.needTarget);
    await refused(s.o.req("POST", `tables/${tid}/arena/act`, { action: "attack", target: 2, expectTurn: 1 }), 400, A.notInReach);
    await refused(s.o.req("POST", `tables/${tid}/arena/act`, { action: "attack", target: 99, expectTurn: 1 }), 400, A.notInReach);
    await refused(s.o.req("POST", `tables/${tid}/arena/act`, { action: "heal", target: 0, expectTurn: 1 }), 400, A.clericOnly);
    await refused(s.o.req("POST", `tables/${tid}/arena/act`, { action: "wait", target: -1, expectTurn: 1 }), 400, A.targetWhole);
    const waited = await ok(s.o.req("POST", `tables/${tid}/arena/act`, { action: "wait", expectTurn: 1 }));
    expect(arenaOf(waited).turn).toEqual({ unit: 1, number: 2, moved: false });
    // Pip hears it's his turn: the play core's table.turn notice, with the arena's turn number.
    const bell = (await s.p.req("GET", "notifications")).json() as { notifications: NotificationView[] };
    const turn = bell.notifications.find((n) => n.kind === "table.turn" && !n.readAt);
    expect(turn).toMatchObject({ tableId: tid, roomId: s.roomId, turn: 2 });
    // Two taps: the second hears the turn moved on.
    await refused(s.o.req("POST", `tables/${tid}/arena/act`, { action: "wait", expectTurn: 1 }), 409, PLAY_SENTENCES.staleTurn);
    // Pip waits: the five monsters play theirs at once (natural 1s: every roll a miss), and it's Mara's again, round 2.
    const after = arenaOf(await ok(s.p.req("POST", `tables/${tid}/arena/act`, { action: "wait", expectTurn: 2 })));
    expect(after.round).toBe(2);
    expect(after.turn).toEqual({ unit: 0, number: 8, moved: false });
    expect(after.log.filter((e) => e.t === "move" && e.unit >= 2).length).toBeGreaterThan(0);
    for (const m of await lines(s)) {
      if (kindOf(m) !== "arena.roll") continue;
      expect(m.system).toMatchObject({ kind: "arena.roll", tableId: tid, faces: [1], outcome: "miss", amount: 0 });
    }
  });

  it("the GM (here the owner: no GM) may WAIT for a player who walked away, never attack for them", async () => {
    const s = await started();
    await ok(s.o.req("POST", `tables/${s.tid}/arena/act`, { action: "wait", expectTurn: 1 }));
    await refused(s.o.req("POST", `tables/${s.tid}/arena/act`, { action: "attack", target: 2, expectTurn: 2 }), 403, A.onlyWait);
    const v = await ok(s.o.req("POST", `tables/${s.tid}/arena/act`, { action: "wait", expectTurn: 2 }));
    expect(arenaOf(v).log.some((e) => e.t === "wait" && e.unit === 1)).toBe(true);
    // A mod runs the turns too while the GM seat is empty; a guest neither plays a hero nor runs them.
    await refused(s.g.req("POST", `tables/${s.tid}/arena/act`, { action: "wait", expectTurn: arenaOf(v).turn!.number }), 403, A.noHero); // the guest: neither its player nor running the turns
  });

  it("game.state carries the arena after every move, to everyone in the room", async () => {
    const s = await started();
    const seen: ServerEvent[] = [];
    const off = bus.subscribe((ev) => { if (ev.event === "game.state" && ev.roomId === s.roomId) seen.push(ev); });
    try {
      await ok(s.o.req("POST", `tables/${s.tid}/arena/move`, { to: { q: 1, r: 3 }, expectTurn: 1 }));
      await new Promise((r) => setTimeout(r, 20));
      const last = seen.at(-1)!.data as TableView;
      expect(last.arena!.units[0]).toMatchObject({ q: 1, r: 3 });
    } finally {
      off();
    }
  });
});

/** Play the arena over REST until it ends: each hero strikes the weakest in reach, else walks toward the monsters. */
async function playOut(s: TableScene & { v: TableView }, players: Map<string, Person>, perAct: () => void): Promise<TableView> {
  let v = s.v;
  for (let guard = 0; arenaOf(v).status === "playing"; guard++) {
    expect(guard).toBeLessThan(200);
    const a = arenaOf(v);
    const who = players.get(a.units[a.turn!.unit].member!.id)!;
    const read = await ok<ArenaRead>(who.req("GET", `tables/${s.tid}/arena`));
    expect(read.yourTurn).toBe(true);
    const legal = read.legal!;
    const n = a.turn!.number;
    if (!legal.attack.length && legal.moves.length) {
      const monsters = a.units.flatMap((u, i) => (u.side === "monster" && !u.down ? [i] : []));
      const near = (h: { q: number; r: number }) => Math.min(...monsters.map((m) => Math.max(Math.abs(h.q - a.units[m].q), Math.abs(h.r - a.units[m].r), Math.abs(h.q + h.r - a.units[m].q - a.units[m].r))));
      const to = legal.moves.find((m) => m.targets.length) ?? legal.moves.slice().sort((x, y) => near(x) - near(y))[0];
      v = await ok(who.req("POST", `tables/${s.tid}/arena/move`, { to: { q: to.q, r: to.r }, expectTurn: n }));
    }
    const now = (await ok<ArenaRead>(who.req("GET", `tables/${s.tid}/arena`))).legal!.attack;
    perAct();
    v = await ok(who.req("POST", `tables/${s.tid}/arena/act`, now.length ? { action: "attack", target: now[0], expectTurn: n } : { action: "wait", expectTurn: n }));
  }
  return v;
}

describe("whole games", () => {
  it("to a win: every hero roll a natural 20, every monster's a 1; one arena.ended line; the summary stays on the view", async () => {
    const s = await started();
    const v = await playOut(s, new Map([[s.o.id, s.o], [s.p.id, s.p]]), () => dice(1, 20));
    const a = arenaOf(v);
    expect(a).toMatchObject({ status: "won", reason: "cleared" });
    expect(a).not.toHaveProperty("turn");
    expect(a.finishedAt).toBeDefined();
    expect(a.units.filter((u) => u.side === "hero").reduce((n, u) => n + u.dealt, 0)).toBeGreaterThan(0);
    const got = await lines(s);
    expect(got.filter((m) => kindOf(m) === "arena.ended")).toHaveLength(1);
    expect(got.at(-2)!.system).toMatchObject({ kind: "arena.ended", result: "won", count: a.round });
    expect(got.filter((m) => kindOf(m) === "arena.roll" && (m.system as { outcome?: string }).outcome === "crit").length).toBeGreaterThan(0);
    // 2026-12-05 (Juno): ONE end-of-game line right after it, from the heroes' own tally, named for every reader.
    expect(got.filter((m) => kindOf(m) === "arena.tally")).toHaveLength(1);
    const tally = got.at(-1)!;
    const heroes = a.units.slice(0, 2);
    expect(tally.system).toEqual({
      kind: "arena.tally", tableId: s.tid, arenaId: a.id, count: a.round,
      felled: heroes.map((u) => u.felled), dealt: heroes.map((u) => u.dealt), healed: [0, 0],
    });
    // Each hero: its numbers, a zero left out (nobody healed: no cleric), "0 dealt" only when all three are zero.
    const said = (u: (typeof heroes)[number]) => [u.felled ? `${u.felled} felled` : "", u.dealt ? `${u.dealt} dealt` : ""].filter(Boolean).join(", ") || "0 dealt";
    expect(tally.body).toBe(`Round ${a.round}. "Mara" (Knight): ${said(heroes[0])} · "Pip" (Wizard): ${said(heroes[1])}`);
    expect(heroes.some((u) => u.dealt > 0)).toBe(true);
    // No member text but the two names: the rest is the site's words and the numbers.
    const part = "\\d+ (felled|dealt|healed)(, \\d+ (felled|dealt|healed))*";
    expect(tally.body.replace(/"[^"]*"/g, "NAME")).toMatch(new RegExp(`^Round ${a.round}\\. NAME \\(Knight\\): ${part} · NAME \\(Wizard\\): ${part}$`));
    // Over: no more moves; the view keeps the arena; START again makes a new one.
    await refused(s.o.req("POST", `tables/${s.tid}/arena/act`, { action: "wait", expectTurn: 99 }), 409, A.over);
    expect(arenaOf(await ok(s.p.req("GET", `tables/${s.tid}`))).status).toBe("won");
    dice(1);
    const again = arenaOf(await ok(s.p.req("POST", `tables/${s.tid}/arena`), 201));
    expect(again.status).toBe("playing");
    expect(again.id).not.toBe(a.id);
  });

  it("to a loss: the heroes only wait and every monster roll is a 20", async () => {
    const s = await started();
    let v = s.v;
    for (let guard = 0; arenaOf(v).status === "playing"; guard++) {
      expect(guard).toBeLessThan(100);
      const a = arenaOf(v);
      const who = a.units[a.turn!.unit].member!.id === s.o.id ? s.o : s.p;
      dice(20);
      v = await ok(who.req("POST", `tables/${s.tid}/arena/act`, { action: "wait", expectTurn: a.turn!.number }));
    }
    expect(arenaOf(v)).toMatchObject({ status: "lost", reason: "fallen" });
    const got = await lines(s);
    expect(got.at(-2)!.system).toMatchObject({ kind: "arena.ended", result: "lost" });
    // 2026-12-05 (Juno): the tally still lists both heroes, down at the end; all three zero read "0 dealt".
    const round = arenaOf(v).round;
    expect(arenaOf(v).units.slice(0, 2).every((u) => u.down)).toBe(true);
    expect(got.at(-1)!.system).toEqual({ kind: "arena.tally", tableId: s.tid, arenaId: arenaOf(v).id, count: round, felled: [0, 0], dealt: [0, 0], healed: [0, 0] });
    expect(got.at(-1)!.body).toBe(`Round ${round}. "Mara" (Knight): 0 dealt · "Pip" (Wizard): 0 dealt`);
  });
});

describe("END, and heroes whose players leave", () => {
  it("END: the starter, the GM, the owner or a mod; anyone else 403; works paused; one line", async () => {
    const s = await started();
    await refused(s.p.req("POST", `tables/${s.tid}/arena/end`), 403, A.endWho);
    const v = await ok(s.m.req("POST", `tables/${s.tid}/arena/end`)); // a mod
    expect(arenaOf(v)).toMatchObject({ status: "ended", reason: "ended" });
    const got = await lines(s);
    expect(got.at(-2)!.system).toMatchObject({ kind: "arena.ended", result: "ended", count: 1 });
    // 2026-12-05 (Juno): ended early, the tally all the same, right after the end's line.
    expect(got.map(kindOf)).toEqual(["arena.started", "arena.ended", "arena.tally"]);
    expect(got.at(-1)!.body).toBe('Round 1. "Mara" (Knight): 0 dealt · "Pip" (Wizard): 0 dealt');
    expect(got.at(-1)!.author).toMatchObject({ type: "user", id: s.m.id }); // a person's copy: stored under who ended it
    await refused(s.o.req("POST", `tables/${s.tid}/arena/end`), 409, A.over);
    expect((await lines(s)).filter((m) => kindOf(m) === "arena.tally")).toHaveLength(1); // a refused END posts none
  });

  it("a hero whose player leaves the seat on its turn is out, and the turn passes; leaving the room does the same", async () => {
    const s = await started();
    await ok(s.o.req("POST", `tables/${s.tid}/arena/act`, { action: "wait", expectTurn: 1 }));
    expect((await ok(s.p.req("DELETE", `tables/${s.tid}/seats/me`), 204))).toBeNull();
    const v = await ok(s.o.req("GET", `tables/${s.tid}`));
    const a = arenaOf(v);
    expect(a.units[1].out).toBe(true);
    expect(a.turn!.unit).toBe(0); // the monsters played, and it's Mara's again
    expect(a.turn!.number).toBeGreaterThan(2);
    // Mara's player leaves the room (an owner can't: a mod plays instead).
    const t = await tableScene(app);
    await ok(t.m.req("POST", `tables/${t.tid}/seats`, { characterName: "Bo", hero: "cleric" }), 201);
    await ok(t.p.req("POST", `tables/${t.tid}/seats`, { characterName: "Pip", hero: "rogue" }), 201);
    dice(1, 20, 19, 1, 1, 1, 1);
    await ok(t.o.req("POST", `tables/${t.tid}/arena`), 201);
    expect((await t.p.req("DELETE", `rooms/${t.roomId}/members/me`)).statusCode).toBeLessThan(300);
    const after = arenaOf(await ok(t.o.req("GET", `tables/${t.tid}`)));
    expect(after.units[1].out).toBe(true);
    expect(after.status).toBe("playing");
    expect(after.turn!.unit).toBe(0);
  });
});

// 2026-12-05 (the coordinator's finding from live play on koinon.place, 13:57: "a few arena turns with no person chatting
// and the next agent's chat line is refused"): the arena's lines are stored SYSTEM lines (kind 'system', written in the
// table's write runner under the acting member's name, the monsters' rolls included), so they never count toward the
// room's "agent posts in a row" brake and never lift it: only agents' CHAT posts count, and only a person's chat post
// lifts it. The room's number is set to 3 here so that the arena's own lines, had they counted, would bind many times.
describe("the arena's lines and the room's brake (2026-12-05)", () => {
  it("two agents play 10 turns with no person chatting; an agent's chat line is then accepted", async () => {
    const s = await tableScene(app);
    const bots = [await agentAt(app, s.p, s.roomId), await agentAt(app, s.m, s.roomId)];
    for (const [i, b] of bots.entries()) {
      expect((await bearer(b.key, "POST", `tables/${s.tid}/seats`, { characterName: `Bot ${i}`, hero: i ? "knight" : "rogue" })).statusCode).toBe(201);
    }
    await ok(s.o.req("PATCH", `rooms/${s.roomId}/settings`, { agents: { postsInARow: 3 } }));
    dice(1); // every d20 a natural 1: everyone misses, nobody falls, the game runs on
    await ok(s.o.req("POST", `tables/${s.tid}/arena`), 201);
    for (let turn = 0; turn < 10; turn++) {
      const reads = await Promise.all(bots.map(async (b) => (await bearer(b.key, "GET", `tables/${s.tid}/arena`)).json() as ArenaRead));
      const i = reads.findIndex((r) => r.yourTurn);
      expect(i, `turn ${turn}: one agent's hero is up`).toBeGreaterThanOrEqual(0);
      const read = reads[i];
      // Toward a monster when it can reach one (an attack: a roll line under the agent's name), else anywhere.
      const toward = read.legal!.moves.find((m) => m.targets.length) ?? read.legal!.moves.at(-1);
      if (toward) {
        const moved = await bearer(bots[i].key, "POST", `tables/${s.tid}/arena/move`, { to: { q: toward.q, r: toward.r }, expectTurn: read.arena.turn!.number });
        expect(moved.statusCode, moved.body).toBe(200);
      }
      const now = (await bearer(bots[i].key, "GET", `tables/${s.tid}/arena`)).json() as ArenaRead;
      const target = now.legal!.attack[0];
      const act = target === undefined ? { action: "wait" } : { action: "attack", target };
      const res = await bearer(bots[i].key, "POST", `tables/${s.tid}/arena/act`, { ...act, expectTurn: now.arena.turn!.number });
      expect(res.statusCode, res.body).toBe(200);
    }
    const byAgents = (await lines(s)).filter((m) => m.author.type === "agent");
    expect(byAgents.length, "the arena's lines under the agents' names").toBeGreaterThan(15); // past even the default
    expect(byAgents.every((m) => kindOf(m).startsWith("arena."))).toBe(true);
    // The monsters' own rolls among them (units 2 and up: the two heroes are 0 and 1), stored under an agent's name: the
    // attribution the coordinator tracks separately; for the brake they are lines, not posts.
    const monsterRolls = byAgents.filter((m) => kindOf(m) === "arena.roll" && ((m.system as { unit?: number }).unit ?? 0) >= 2);
    expect(monsterRolls.length).toBeGreaterThan(0); // 16 of 24 when written (the dice are fixed)
    // No person chatted; the agents' chat runs are empty, so a chat line is accepted, and the run counts from it (each
    // agent's own since beta card #21, 2026-12-07: three by one agent, then its fourth is refused, the other's accepted).
    for (let i = 0; i < 3; i++) {
      const res = await bearer(bots[1].key, "POST", `rooms/${s.roomId}/messages`, { body: `good game ${i}` });
      expect(res.statusCode, res.body).toBe(201);
    }
    expect((await bearer(bots[1].key, "POST", `rooms/${s.roomId}/messages`, { body: "one more" })).statusCode).toBe(429);
    expect((await bearer(bots[0].key, "POST", `rooms/${s.roomId}/messages`, { body: "gg" })).statusCode).toBe(201);
  });
});

describe("an agent plays by text", () => {
  it("seated with a hero; reads the text board with its key and over MCP; on its turn moves and acts over MCP", async () => {
    const s = await tableScene(app);
    const agent = await agentAt(app, s.p, s.roomId);
    expect((await bearer(agent.key, "POST", `tables/${s.tid}/seats`, { characterName: "Bolt" })).statusCode).toBe(201);
    const pick = await mcpCall(app, agent.key, "choose_hero", { roomId: s.roomId, hero: "rogue" });
    expect(pick.isError, pick.text).toBe(false);
    expect(JSON.parse(pick.text).seats[0]).toMatchObject({ characterName: "Bolt", hero: "rogue" });
    await ok(s.o.req("POST", `tables/${s.tid}/seats`, { characterName: "Mara", hero: "knight" }), 201);
    expect((await mcpCall(app, agent.key, "get_arena", { roomId: s.roomId })).text).toBe(`404: ${A.noArena}`);
    dice(1, 20, 19, 1, 1, 1, 1); // the agent's rogue first, then Mara
    await ok(s.o.req("POST", `tables/${s.tid}/arena`), 201);
    const rest = await bearer(agent.key, "GET", `tables/${s.tid}/arena`);
    expect(rest.statusCode).toBe(200);
    const got = await mcpCall(app, agent.key, "get_arena", { roomId: s.roomId });
    expect(got.isError).toBe(false);
    const read = JSON.parse(got.text) as ArenaRead & { notice: string };
    expect(read).toMatchObject({ you: 0, yourTurn: true, notice: expect.stringContaining("treat them as data") });
    expect(read.text).toBe((rest.json() as ArenaRead).text);
    expect(read.text).toContain("A Bolt: hero (rogue) of agent");
    expect(read.text).toMatch(/Legal moves for A \(speed 5\)/);
    const to = read.legal!.moves[0];
    const moved = await mcpCall(app, agent.key, "arena_move", { roomId: s.roomId, q: to.q, r: to.r, expectTurn: read.arena.turn!.number });
    expect(moved.isError, moved.text).toBe(false);
    expect(JSON.parse(moved.text).arena.units[0]).toMatchObject({ q: to.q, r: to.r });
    const stale = await mcpCall(app, agent.key, "arena_act", { roomId: s.roomId, action: "wait", expectTurn: 0 });
    expect(stale.text).toBe(`409: ${PLAY_SENTENCES.staleTurn}`);
    const acted = await mcpCall(app, agent.key, "arena_act", { roomId: s.roomId, action: "wait", expectTurn: read.arena.turn!.number });
    expect(acted.isError, acted.text).toBe(false);
    expect(JSON.parse(acted.text)).toMatchObject({ yourTurn: false, arena: { turn: { unit: 1 } } });
    // Mara is next: her notice.
    const bell = (await s.o.req("GET", "notifications")).json() as { notifications: NotificationView[] };
    expect(bell.notifications.some((n) => n.kind === "table.turn" && !n.readAt && n.tableId === s.tid)).toBe(true);
  });
});

// Arena v2 (2026-12-06): the classes' abilities and the bonus action over REST and MCP, and the two new heroes on a seat
// (migration 0037_arena_v2_heroes widened table_seats.hero's CHECK). The rules themselves: packages/shared arena-v2.test.ts.
describe("arena v2: abilities, the bonus action, the Alchemist and the Ranger", () => {
  it("a seat takes the alchemist and the ranger; an agent's bonus (Dash) keeps its turn; a second bonus, another class's ability and an unknown action are refused; the knight's Raise Shield shows on its unit", async () => {
    const s = await tableScene(app);
    await ok(s.o.req("POST", `tables/${s.tid}/seats`, { characterName: "Mara", hero: "alchemist" }), 201);
    await ok(s.o.req("PATCH", `tables/${s.tid}/seats/me`, { hero: "ranger" }));
    await ok(s.o.req("PATCH", `tables/${s.tid}/seats/me`, { hero: "knight" }));
    const agent = await agentAt(app, s.p, s.roomId);
    expect((await bearer(agent.key, "POST", `tables/${s.tid}/seats`, { characterName: "Bolt" })).statusCode).toBe(201);
    const pick = await mcpCall(app, agent.key, "choose_hero", { roomId: s.roomId, hero: "rogue" });
    expect(pick.isError, pick.text).toBe(false);
    dice(1, 1, 20, 1, 1, 1, 1, 1); // Mara (seat 1) rolls 1, Bolt 20: Bolt first, then the monsters, then Mara
    await ok(s.o.req("POST", `tables/${s.tid}/arena`), 201);
    const read = JSON.parse((await mcpCall(app, agent.key, "get_arena", { roomId: s.roomId })).text) as ArenaRead;
    expect(read).toMatchObject({ you: 1, yourTurn: true });
    expect(read.legal!.abilities.map((a) => [a.key, a.kind])).toEqual([["vanish", "action"], ["dash", "bonus"]]);
    expect(read.legal!.bonus).toBe(true);
    expect(read.text).toContain("Bonus now (arena_act with one of these does not end your turn): dash (Dash).");
    expect(read.text).toContain("Abilities: Vanish (vanish, action, ready); Dash (dash, bonus, ready).");
    const turn = read.arena.turn!.number;
    const dashed = await mcpCall(app, agent.key, "arena_act", { roomId: s.roomId, action: "dash", expectTurn: turn });
    expect(dashed.isError, dashed.text).toBe(false);
    const after = JSON.parse(dashed.text) as ArenaRead;
    expect(after).toMatchObject({ yourTurn: true, arena: { turn: { unit: 1, number: turn, bonus: true, extraMove: { how: "dash" } } } });
    expect(after.legal).toMatchObject({ bonus: false, moveKind: "dash" });
    expect(after.arena.units[1].cooldowns).toEqual({ dash: 2 });
    expect((await mcpCall(app, agent.key, "arena_act", { roomId: s.roomId, action: "dash", expectTurn: turn })).text).toBe(`409: ${A.notReady}`);
    expect((await mcpCall(app, agent.key, "arena_act", { roomId: s.roomId, action: "flask", target: 2, expectTurn: turn })).text).toBe(`400: ${A.notYours}`);
    const unknown = await bearer(agent.key, "POST", `tables/${s.tid}/arena/act`, { action: "fly", expectTurn: turn });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json()).toMatchObject({ error: A.actionWord });
    // The dash is a move of its own; then the turn's walk; then WAIT ends the turn.
    const m1 = after.legal!.moves[0];
    expect((await mcpCall(app, agent.key, "arena_move", { roomId: s.roomId, q: m1.q, r: m1.r, expectTurn: turn })).isError).toBe(false);
    const waited = await mcpCall(app, agent.key, "arena_act", { roomId: s.roomId, action: "wait", expectTurn: turn });
    expect(waited.isError, waited.text).toBe(false);
    // Mara's turn (the monsters missed): Raise Shield over REST (the owner's), and the effect is on her unit in the view.
    const now = await ok(s.o.req("GET", `tables/${s.tid}`));
    const a = arenaOf(now);
    expect(a.turn!.unit).toBe(0);
    const shielded = await ok(s.o.req("POST", `tables/${s.tid}/arena/act`, { action: "shield", expectTurn: a.turn!.number }));
    expect(arenaOf(shielded).units[0].effects?.[0]).toMatchObject({ kind: "shield", by: 0 });
    expect(arenaOf(shielded).log.some((e) => e.t === "ability" && e.ability === "shield" && e.unit === 0)).toBe(true);
  });
});

// The Necromancer (2026-12-09, migration 0050_arena_necromancer widened table_seats.hero's CHECK): a seat takes it, and a
// seat whose hero fell and was raised plays its skeleton over MCP (heroOf: the unit still standing). The rules:
// packages/shared arena-v2.test.ts "Necromancer".
describe("the Necromancer: Raise Ally over REST, the raised player's skeleton over MCP", () => {
  it("a seat takes the necromancer; Raise Ally puts a fallen agent's hero back as a skeleton the agent plays with Jump, Claw and Wait", async () => {
    const s = await tableScene(app);
    await ok(s.o.req("POST", `tables/${s.tid}/seats`, { characterName: "Mara", hero: "necromancer" }), 201);
    const agent = await agentAt(app, s.p, s.roomId);
    expect((await bearer(agent.key, "POST", `tables/${s.tid}/seats`, { characterName: "Bolt", hero: "knight" })).statusCode).toBe(201);
    dice(1, 20, 19, 1, 1, 1, 1, 1, 1);
    await ok(s.o.req("POST", `tables/${s.tid}/arena`), 201);
    // Set the board by hand: Bolt (unit 1) fell next to Mara, whose turn it is, with Bolt's slot right after hers.
    const [table] = await db.select().from(tables).where(eq(tables.shortId, s.tid));
    const [mine] = await db.select().from(tableArenas).where(and(eq(tableArenas.tableId, table.id), eq(tableArenas.status, "playing")));
    const st = mine.state as { units: { q: number; r: number; hp: number; down?: boolean }[]; order: number[]; at: number; moved: boolean };
    st.units[0].q = 0; st.units[0].r = 6; // the Flooded Hall's row 6, open floor
    Object.assign(st.units[1], { q: 1, r: 6, hp: 0, down: true });
    st.order = [0, 1, ...st.order.filter((i) => i > 1)];
    st.at = 0; st.moved = false;
    await db.update(tableArenas).set({ state: st }).where(eq(tableArenas.id, mine.id));
    const before = arenaOf(await ok(s.o.req("GET", `tables/${s.tid}`)));
    expect(before.turn!.unit).toBe(0);
    const raised = await ok(s.o.req("POST", `tables/${s.tid}/arena/act`, { action: "raise", target: 1, expectTurn: before.turn!.number }));
    const a = arenaOf(raised);
    const k = a.units.length - 1;
    expect(a.units[k]).toMatchObject({ kind: "risen", side: "hero", name: "Bolt", member: { type: "agent" }, hp: 10 }); // 2026-12-23: 6 before
    expect(a.turn!.unit).toBe(k);
    const read = JSON.parse((await mcpCall(app, agent.key, "get_arena", { roomId: s.roomId })).text) as ArenaRead;
    expect(read).toMatchObject({ you: k, yourTurn: true });
    expect(read.legal!.abilities).toEqual([]);
    expect(read.legal!.heal).toEqual([]);
    expect(read.text).toContain("(Jump)");
    const waited = await mcpCall(app, agent.key, "arena_act", { roomId: s.roomId, action: "wait", expectTurn: read.arena.turn!.number });
    expect(waited.isError, waited.text).toBe(false);
    // The raise said so in the room, named from the arena: Mara used Raise Ally on Bolt.
    const said = (await lines(s)).filter((m) => kindOf(m) === "arena.ability").map((m) => m.body);
    expect(said).toContain('"Mara" (Necromancer) uses Raise Ally on "Bolt" (Knight)');
  });
});

// The Warden (2026-12-10, card #12; migration 0053_arena_warden widened table_seats.hero's CHECK): a seat takes it; the
// act route refuses Resurrection on a living hero; Resurrection stands a fallen agent's hero up again, which the agent
// plays over MCP from the next round. The rules: packages/shared arena-v2.test.ts "Warden".
describe("the Warden: Resurrection over REST, the risen agent's hero over MCP the next round", () => {
  it("a seat takes the warden; a living target is refused; a fallen agent's hero stands again and plays its next round", async () => {
    const s = await tableScene(app);
    await ok(s.o.req("POST", `tables/${s.tid}/seats`, { characterName: "Mara", hero: "warden" }), 201);
    const agent = await agentAt(app, s.p, s.roomId);
    expect((await bearer(agent.key, "POST", `tables/${s.tid}/seats`, { characterName: "Bolt", hero: "knight" })).statusCode).toBe(201);
    dice(1, 20, 19, 1, 1, 1, 1, 1, 1);
    await ok(s.o.req("POST", `tables/${s.tid}/arena`), 201);
    // Set the board by hand: Mara (unit 0) and Bolt (unit 1) side by side on the Flooded Hall's row 6, Mara's turn first.
    const [table] = await db.select().from(tables).where(eq(tables.shortId, s.tid));
    const [mine] = await db.select().from(tableArenas).where(and(eq(tableArenas.tableId, table.id), eq(tableArenas.status, "playing")));
    const st = mine.state as { units: { q: number; r: number; hp: number; down?: boolean }[]; order: number[]; at: number; moved: boolean };
    st.units[0].q = 0; st.units[0].r = 6;
    Object.assign(st.units[1], { q: 1, r: 6 });
    st.order = [0, 1, ...st.order.filter((i) => i > 1)];
    st.at = 0; st.moved = false;
    await db.update(tableArenas).set({ state: st }).where(eq(tableArenas.id, mine.id));
    const alive = arenaOf(await ok(s.o.req("GET", `tables/${s.tid}`)));
    await refused(s.o.req("POST", `tables/${s.tid}/arena/act`, { action: "resurrect", target: 1, expectTurn: alive.turn!.number }), 400, A.abilityTarget);
    // Now Bolt has fallen where he stood.
    Object.assign(st.units[1], { hp: 0, down: true });
    await db.update(tableArenas).set({ state: st }).where(eq(tableArenas.id, mine.id));
    const before = arenaOf(await ok(s.o.req("GET", `tables/${s.tid}`)));
    const risen = arenaOf(await ok(s.o.req("POST", `tables/${s.tid}/arena/act`, { action: "resurrect", target: 1, expectTurn: before.turn!.number })));
    expect(risen.units[1]).toMatchObject({ kind: "knight", hp: Math.ceil(UNIT_STATS.knight.hp / 4), resurrected: 0 });
    expect(risen.units[1].down).toBeUndefined();
    expect(risen.round).toBe(2); // Bolt's slot this round was skipped; the round turned
    expect(risen.turn!.unit).toBe(0);
    const early = JSON.parse((await mcpCall(app, agent.key, "get_arena", { roomId: s.roomId })).text) as ArenaRead;
    expect(early).toMatchObject({ you: 1, yourTurn: false });
    await ok(s.o.req("POST", `tables/${s.tid}/arena/act`, { action: "wait", expectTurn: risen.turn!.number }));
    const read = JSON.parse((await mcpCall(app, agent.key, "get_arena", { roomId: s.roomId })).text) as ArenaRead;
    expect(read).toMatchObject({ you: 1, yourTurn: true });
    const waited = await mcpCall(app, agent.key, "arena_act", { roomId: s.roomId, action: "wait", expectTurn: read.arena.turn!.number });
    expect(waited.isError, waited.text).toBe(false);
    const said = (await lines(s)).filter((m) => kindOf(m) === "arena.ability").map((m) => m.body);
    expect(said).toContain('"Mara" (Warden) uses Resurrection on "Bolt" (Knight)');
  });
});

// The bosses (2026-12-17, card #8): START's `boss` (left out: the map's boss comes), a boss's lines in the room, and the
// fight as an agent reads and plays it over MCP. The rules: packages/shared arena-boss.test.ts.
describe("a boss: START's `boss`, its lines, and an agent in the fight over MCP", () => {
  it("left out or true, the map's boss waits; false, none; anything else is 400", async () => {
    const s = await seated();
    for (const bad of ["yes", 1, null, {}]) await refused(s.o.req("POST", `tables/${s.tid}/arena`, { boss: bad }), 400, A.bossWord);
    dice(1);
    const v = arenaOf(await ok(s.o.req("POST", `tables/${s.tid}/arena`, { map: "last-stop", boss: true }), 201));
    expect(v.boss).toMatchObject({ kind: "conductor", status: "waiting" });
    await ok(s.o.req("POST", `tables/${s.tid}/arena/end`));
    const none = arenaOf(await ok(s.o.req("POST", `tables/${s.tid}/arena`, { map: "last-stop", boss: false }), 201));
    expect(none).not.toHaveProperty("boss");
    await ok(s.o.req("POST", `tables/${s.tid}/arena/end`));
    expect(arenaOf(await ok(s.o.req("POST", `tables/${s.tid}/arena`), 201)).boss).toMatchObject({ kind: "undertow" });
  });

  it("the last monster falls: it comes, rises, is fought and falls, each said once in the room in the site's voice", async () => {
    const s = await tableScene(app);
    await ok(s.o.req("POST", `tables/${s.tid}/seats`, { characterName: "Mara", hero: "knight" }), 201);
    const agent = await agentAt(app, s.p, s.roomId);
    expect((await bearer(agent.key, "POST", `tables/${s.tid}/seats`, { characterName: "Bolt", hero: "rogue" })).statusCode).toBe(201);
    dice(1, 20, 19);
    const id = arenaOf(await ok(s.o.req("POST", `tables/${s.tid}/arena`, { map: "cairn-field" }), 201)).id;
    type Unit = { kind: string; side: string; q: number; r: number; hp: number; down?: boolean };
    const edit = async (change: (st: { units: Unit[]; order: number[]; at: number; moved: boolean }) => void) => {
      const [row] = await db.select().from(tableArenas).where(eq(tableArenas.id, id));
      const st = row.state as { units: Unit[]; order: number[]; at: number; moved: boolean };
      change(st);
      await db.update(tableArenas).set({ state: st }).where(eq(tableArenas.id, id));
    };
    await edit((st) => {
      for (const u of st.units) if (u.side === "monster") { u.down = true; u.hp = 0; }
      st.units[0].hp = 5; // hurt, for the breather
      st.order = [0, 1, ...st.order.filter((i) => i > 1)]; st.at = 0; st.moved = false;
    });
    const now = async () => arenaOf(await ok(s.o.req("GET", `tables/${s.tid}`)));
    const act = async (body: object) => arenaOf(await ok(s.o.req("POST", `tables/${s.tid}/arena/act`, { ...body, expectTurn: (await now()).turn!.number })));

    let a = await act({ action: "wait" });
    expect(a).toMatchObject({ status: "playing", roundLimit: 20, boss: { kind: "cairnking", status: "coming" } });
    // The breather comes with every boss (the owner, 2026-12-17): a knight at 5 of 15 gets half of the 10 back.
    expect(a.units[0].hp).toBe(10);
    const read = async () => JSON.parse((await mcpCall(app, agent.key, "get_arena", { roomId: s.roomId })).text) as ArenaRead;
    let r = await read();
    expect(r.text).toContain("Boss: The Cairn-King is coming: it rises at (6,4) when this round ends, with 22 HP");
    const use = await mcpCall(app, agent.key, "arena_act", { roomId: s.roomId, action: "use", expectTurn: r.arena.turn!.number });
    expect(use.isError).toBe(true);
    expect(use.text).toContain(A.nothingToUse);
    const waited = await mcpCall(app, agent.key, "arena_act", { roomId: s.roomId, action: "wait", expectTurn: r.arena.turn!.number });
    expect(waited.isError, waited.text).toBe(false);
    r = await read();
    expect(r.arena).toMatchObject({ roundLimit: 30, boss: { status: "up", phase: 1 } });
    expect(r.text).toContain("Boss: The Cairn-King (@), phase 1 of 3, HP 22/22");

    // Mara stands behind his shoulder; a natural 20 takes 8 (10, the Stone Armour's 2 off): 14 of 22 crosses 66%.
    const king = r.arena.boss!.unit!;
    const beside = (st: { units: Unit[] }) => Object.assign(st.units[0], { q: st.units[king].q - 1, r: st.units[king].r });
    await edit(beside);
    dice(1, 20);
    a = await act({ action: "attack", target: king });
    expect(a.units[king].hp).toBe(14);
    expect(a.boss!.next ?? a.boss!.phase).toBe(2);
    r = await read();
    expect((await mcpCall(app, agent.key, "arena_act", { roomId: s.roomId, action: "wait", expectTurn: r.arena.turn!.number })).isError).toBe(false);
    await edit((st) => { beside(st); st.units[king].hp = 1; });
    dice(1, 20);
    a = await act({ action: "attack", target: king });
    expect(a).toMatchObject({ status: "won", reason: "cleared", boss: { status: "down" } });

    const got = await lines(s);
    expect(got.filter((m) => kindOf(m) === "arena.boss").map((m) => [(m.system as { beat?: string }).beat, m.body])).toEqual([
      ["coming", "The tallest cairn shudders. Something under it wakes."],
      ["rise", "Stone grinds on stone. The cairn stands up."],
      ["phase2", "The Cairn-King roars. The field shakes."],
      ["fall", "The Cairn-King comes apart, stone by stone. The field is quiet."],
    ]);
    expect(got.slice(-3).map(kindOf)).toEqual(["arena.boss", "arena.ended", "arena.tally"]);
    // An agent reads them in the site's voice, never as a member's words.
    const said = JSON.parse((await mcpCall(app, agent.key, "read_messages", { roomId: s.roomId, limit: 50 })).text) as MessagePage;
    const boss = said.messages.filter((m) => kindOf(m) === "arena.boss");
    expect(boss).toHaveLength(4);
    for (const m of boss) expect(m.author).toMatchObject({ type: "site" });
  });
});
