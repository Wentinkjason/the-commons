// What: NPC heroes at a real table (tabletop/arena.ts, 2026-12-10, the owner: "At the very least you should be able to
// choose a party of NPCs to play with you"): START's `npcs` (a class a seat, "auto", "fill", left out: the last arena's)
// and its refusals; a solo player and three NPCs playing whole fights over REST on every map and several seeds with no
// stall (the server plays each NPC turn in the write that brings it up: the turn is never an NPC's between writes), the
// NPCs' rolls posted as arena lines labelled NPC; nobody acts for an NPC (a player, the GM, an agent: 409 npcTurn); a
// real player and an invited agent taking an NPC's seat between fights; and NPCs counted as nobody (no seat row, no
// member, no notice).
// How to tell it works: `npx vitest run src/tabletop/arena-npc.test.ts` (in apps/api).
// What makes it stale: a new way an arena's turn moves (it must drive the NPCs too), people counted from arena units.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  ARENA_MAP_KEYS, ARENA_SENTENCES as A, actHero, currentUnit, driveNpcs, hexDistance, isNpc, npcHeroes, startArena, type ArenaRead, type ArenaState, type ArenaView, type Draw, type MessagePage,
  type MessageView, type NotificationView, type TableView,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { tableArenas, tables } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { agentAt, bearerOf, ok, refused, tableScene, type TableScene } from "../testing/tables.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits } from "../core/limits.js";
import { InProcessBus } from "../live/bus.js";
import { injectPlayRandom } from "../play/random.js";
import type { Person } from "../testing/people.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let bearer: ReturnType<typeof bearerOf>;

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus: new InProcessBus(), agentLimits: new AgentLimits(), badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000) });
  await app.ready();
  bearer = bearerOf(app);
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});
afterEach(() => injectPlayRandom(null));

/** arena-balance.test.ts's generator: the dice of a seeded game. */
function seeded(seed: number): Draw {
  let a = seed >>> 0;
  return (n) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}

const arenaOf = (v: TableView): ArenaView => {
  expect(v.arena, "the view carries the arena").toBeDefined();
  return v.arena!;
};
const arenaLines = async (s: TableScene) =>
  ((await s.o.req("GET", `rooms/${s.roomId}/messages?limit=100`)).json() as MessagePage).messages
    .filter((m) => m.system && "kind" in m.system && String(m.system.kind).startsWith("arena.")).reverse();
type Line = MessageView & { system: { kind: string; unit?: number; actor?: unknown } };

/** Between writes the turn is a played hero's, never an NPC's (or the arena is over). */
function neverAnNpcsTurn(a: ArenaView): void {
  if (a.status !== "playing") return;
  expect(isNpc(a.units[a.turn!.unit]), `round ${a.round}: an NPC holds the turn between writes`).toBe(false);
}

/**
 * The player's turn as a person might play it: strike the weakest in reach; else step to a lit hex that puts one in
 * reach and strike; else close in on the nearest monster and wait. One or two writes.
 */
async function playMyTurn(who: Person, tid: string): Promise<TableView> {
  let read = await ok<ArenaRead>(who.req("GET", `tables/${tid}/arena`));
  expect(read.yourTurn).toBe(true);
  const weakest = (ts: number[]) => ts.slice().sort((a, b) => read.arena.units[a].hp - read.arena.units[b].hp || a - b)[0];
  let legal = read.legal!;
  if (!legal.attack.length && legal.moves.length) {
    const me = read.arena.units[read.you!];
    const monsters = read.arena.units.filter((u) => u.side === "monster" && !u.down);
    const near = (h: { q: number; r: number }) => Math.min(...monsters.map((m) => hexDistance(h, m)));
    const to = legal.moves.find((m) => m.targets.length) ?? legal.moves.slice().sort((a, b) => near(a) - near(b) || a.cost - b.cost)[0];
    if (to.targets.length || near(to) < near(me)) {
      await ok(who.req("POST", `tables/${tid}/arena/move`, { to: { q: to.q, r: to.r }, expectTurn: read.arena.turn!.number }));
      read = await ok<ArenaRead>(who.req("GET", `tables/${tid}/arena`));
      legal = read.legal!;
    }
  }
  const body = legal.attack.length ? { action: "attack", target: weakest(legal.attack) } : { action: "wait" };
  return ok(who.req("POST", `tables/${tid}/arena/act`, { ...body, expectTurn: read.arena.turn!.number }));
}

/** O seated as Mara, the knight. */
async function soloKnight() {
  const s = await tableScene(app);
  await ok(s.o.req("POST", `tables/${s.tid}/seats`, { characterName: "Mara", hero: "knight" }), 201);
  return s;
}

describe("START with NPCs (POST /tables/:tid/arena {npcs})", () => {
  it("a class a seat: the NPCs after the seated heroes, named by class, no member, labelled NPC on the text board", async () => {
    const s = await soloKnight();
    injectPlayRandom(seeded(1));
    const v = await ok(s.o.req("POST", `tables/${s.tid}/arena`, { npcs: ["cleric", "wizard", "cleric"] }), 201);
    const a = arenaOf(v);
    expect(a.units.slice(0, 4).map((u) => [u.name, u.kind, u.side, !!u.npc, u.member ?? null])).toEqual([
      ["Mara", "knight", "hero", false, { type: "user", id: s.o.id }],
      ["Cleric", "cleric", "hero", true, null], ["Wizard", "wizard", "hero", true, null], ["Cleric 2", "cleric", "hero", true, null],
    ]);
    neverAnNpcsTurn(a);
    const read = await ok<ArenaRead>(s.p.req("GET", `tables/${s.tid}/arena`));
    expect(read.text).toContain("B NPC Cleric: hero (cleric), an NPC the server plays;");
    expect(read.text).toContain("D NPC Cleric 2: hero (cleric), an NPC the server plays;");
    // The seats: only Mara's. The NPCs are the arena's units, never a seat.
    expect(v.seats.map((x) => x.characterName)).toEqual(["Mara"]);
  });

  it("FILL: every empty hero seat up to five, a balanced party (a healer beside the knight); \"auto\" a seat at a time", async () => {
    const s = await soloKnight();
    injectPlayRandom(seeded(2));
    const a = arenaOf(await ok(s.o.req("POST", `tables/${s.tid}/arena`, { npcs: "fill", map: "last-stop" }), 201));
    const npcs = a.units.filter((u) => u.npc);
    expect(npcs).toHaveLength(4);
    expect(npcs.map((u) => u.kind)).toContain("cleric");
    expect(new Set(npcs.map((u) => u.kind)).size).toBe(4);
    await ok(s.o.req("POST", `tables/${s.tid}/arena/end`));
    const b = arenaOf(await ok(s.o.req("POST", `tables/${s.tid}/arena`, { npcs: ["auto"] }), 201));
    expect(b.units.filter((u) => u.npc).map((u) => u.kind)).toEqual(["cleric"]);
  });

  it("the refusals, each with what to do next", async () => {
    const s = await tableScene(app);
    await refused(s.o.req("POST", `tables/${s.tid}/arena`, { npcs: "fill" }), 409, A.noHeroes); // NPCs play beside somebody
    await ok(s.o.req("POST", `tables/${s.tid}/seats`, { characterName: "Mara", hero: "knight" }), 201);
    await ok(s.p.req("POST", `tables/${s.tid}/seats`, { characterName: "Pip", hero: "rogue" }), 201);
    for (const bad of ["dragon", 3, null, ["dragon"], [3], { knight: 1 }, ["knight", "cleric", "wizard", "rogue", "ranger", "alchemist"]]) {
      await refused(s.o.req("POST", `tables/${s.tid}/arena`, { npcs: bad }), 400, A.npcsWord);
    }
    await refused(s.o.req("POST", `tables/${s.tid}/arena`, { npcs: ["cleric", "wizard", "ranger", "alchemist"] }), 409, A.partyFull);
    await refused(s.o.req("POST", `tables/${s.tid}/arena`, { npcs: [], level: 1 }), 400, "Unknown field: level");
    // An agent still can't START, NPCs or not.
    const bot = await agentAt(app, s.p, s.roomId);
    expect((await bearer(bot.key, "POST", `tables/${s.tid}/arena`, { npcs: "fill" })).statusCode).toBe(403);
    const v = await ok(s.o.req("POST", `tables/${s.tid}/arena`, { npcs: ["cleric", "wizard", "ranger"] }), 201);
    expect(arenaOf(v).units.filter((u) => u.side === "hero")).toHaveLength(5);
  });
});

describe("a solo player and three NPCs play whole fights (the server plays every NPC turn)", () => {
  it("every map, several seeds: no stall, the turn never an NPC's between writes, NPC rolls posted and labelled", async () => {
    const results: string[] = [];
    for (const key of ARENA_MAP_KEYS) {
      for (const seed of [11, 12, 13]) {
        const s = await soloKnight();
        injectPlayRandom(seeded(seed * 97 + key.length));
        let v = await ok(s.o.req("POST", `tables/${s.tid}/arena`, { map: key, npcs: "fill" }), 201);
        expect(arenaOf(v).units.filter((u) => u.npc)).toHaveLength(4);
        let writes = 0;
        while (arenaOf(v).status === "playing") {
          expect(writes++, `${key} seed ${seed}: a stall`).toBeLessThan(60);
          neverAnNpcsTurn(arenaOf(v));
          v = await playMyTurn(s.o, s.tid);
        }
        const a = arenaOf(v);
        expect(["won", "lost"]).toContain(a.status); // a whole fight, never the NPC cap's "ended"
        results.push(`${key} ${seed}: ${a.status} in round ${a.round} (${writes} turns of mine)`);
        // The table's turn number moved with every NPC and monster turn (a stale act is refused).
        const [t] = await db.select({ turnNumber: tables.turnNumber }).from(tables).where(eq(tables.shortId, s.tid));
        expect(t.turnNumber).toBeGreaterThan(writes);
        // The NPCs' rolls are in the room, named "NPC <Class>", their actor a hero no member plays.
        const lines = await arenaLines(s);
        const npcRolls = lines.filter((m) => ((m as Line).system.kind === "arena.roll" || (m as Line).system.kind === "arena.ability")
          && isNpc(a.units[(m as Line).system.unit!])) as Line[];
        expect(npcRolls.length, `${key} seed ${seed}: the NPCs rolled nothing`).toBeGreaterThan(0);
        for (const m of npcRolls) {
          expect(m.body).toMatch(/^NPC (Knight|Rogue|Wizard|Cleric|Alchemist|Ranger|Necromancer|Warden)/);
          expect(m.system.actor).toEqual({ side: "hero", npc: true });
        }
        expect(lines.map((m) => (m as Line).system.kind)).toContain("arena.tally");
        expect(lines.find((m) => (m as Line).system.kind === "arena.tally")!.body).toContain("NPC ");
      }
    }
    console.log(`Solo knight + FILL over REST:\n${results.join("\n")}`);
  }, 600_000);
});

// The API runs the engine's own driveNpcs with its own dice: the same seeded fight over REST and in packages/shared alone
// (the player WAITing every turn) ends the same, round for round and HP for HP. With packages/shared's
// test/arena-npc.test.ts (an NPC party plays the sims' games, seed for seed) this ties the table's NPCs to the sims.
describe("the table's NPCs are the engine's: the same seeded fight over REST and in the engine", () => {
  it.each(ARENA_MAP_KEYS)("%s", async (key) => {
    const kinds = ["cleric", "wizard", "ranger"] as const;
    const s = await soloKnight();
    injectPlayRandom(seeded(4242 + key.length));
    let v = await ok(s.o.req("POST", `tables/${s.tid}/arena`, { map: key, npcs: kinds }), 201);
    for (let i = 0; arenaOf(v).status === "playing"; i++) {
      expect(i).toBeLessThan(40);
      v = await ok(s.o.req("POST", `tables/${s.tid}/arena/act`, { action: "wait", expectTurn: arenaOf(v).turn!.number }));
    }
    const draw = seeded(4242 + key.length);
    const e = startArena([{ kind: "knight", name: "Mara", member: { type: "user", id: s.o.id } }, ...npcHeroes(kinds)], draw, key, { boss: true, breather: true }); // REST's default since 12/17: with the map's boss and its breather
    driveNpcs(e, draw);
    while (e.status === "playing") {
      actHero(e, currentUnit(e)!, "wait", undefined, draw);
      driveNpcs(e, draw);
    }
    const a = arenaOf(v);
    const result = (x: { status: string; reason?: string; round: number; units: { hp: number; down?: true }[] }) =>
      JSON.stringify([x.status, x.reason, x.round, x.units.map((u) => [u.hp, !!u.down])]);
    expect(result(a)).toBe(result(e));
  });
});

describe("nobody acts for an NPC", () => {
  /** A playing arena whose turn is put on an NPC by hand (as a stale or broken state would leave it). */
  async function npcHoldsTheTurn() {
    const s = await soloKnight();
    injectPlayRandom(seeded(5));
    const v = await ok(s.o.req("POST", `tables/${s.tid}/arena`, { npcs: ["cleric"] }), 201);
    const a = arenaOf(v);
    const [row] = await db.select().from(tableArenas).where(eq(tableArenas.id, a.id));
    const st = row.state as ArenaState;
    st.at = st.order.indexOf(1); // unit 1: the NPC cleric
    st.moved = false;
    await db.update(tableArenas).set({ state: st }).where(eq(tableArenas.id, a.id));
    return { s, turn: (await ok<ArenaRead>(s.o.req("GET", `tables/${s.tid}/arena`))).arena.turn!.number };
  }

  it("a player, the GM (or the owner) and an agent are refused: move, act and the GM's WAIT", async () => {
    const { s, turn } = await npcHoldsTheTurn();
    await refused(s.o.req("POST", `tables/${s.tid}/arena/act`, { action: "wait", expectTurn: turn }), 409, A.npcTurn); // the owner, who runs turns
    await refused(s.o.req("POST", `tables/${s.tid}/arena/move`, { to: { q: 0, r: 0 }, expectTurn: turn }), 409, A.npcTurn);
    await ok(s.o.req("PUT", `tables/${s.tid}/gm`, {}));
    await refused(s.o.req("POST", `tables/${s.tid}/arena/act`, { action: "attack", target: 5, expectTurn: turn }), 409, A.npcTurn);
    await refused(s.p.req("POST", `tables/${s.tid}/arena/act`, { action: "wait", expectTurn: turn }), 409, A.npcTurn); // no hero: still the NPC's turn
    const bot = await agentAt(app, s.p, s.roomId);
    const r = await bearer(bot.key, "POST", `tables/${s.tid}/arena/act`, { action: "wait", expectTurn: turn });
    expect(r.statusCode, r.body).toBe(409);
    expect((r.json() as { error: string }).error).toBe(A.npcTurn);
    // The read says whose: an NPC, and nobody's turn to take.
    const read = await ok<ArenaRead>(s.o.req("GET", `tables/${s.tid}/arena`));
    expect(read.yourTurn).toBe(false);
    expect(read.text).toContain("Turn number");
    expect(read.text).toContain("B NPC Cleric");
  });

  it("no NPC holds a member, so no client's key is an NPC's hero", async () => {
    const s = await soloKnight();
    injectPlayRandom(seeded(6));
    const a = arenaOf(await ok(s.o.req("POST", `tables/${s.tid}/arena`, { npcs: "fill" }), 201));
    for (const u of a.units.filter((x) => x.npc)) expect(u).not.toHaveProperty("member");
    expect((await ok<ArenaRead>(s.o.req("GET", `tables/${s.tid}/arena`))).you).toBe(0);
    expect((await ok<ArenaRead>(s.p.req("GET", `tables/${s.tid}/arena`))).you).toBeUndefined();
  });
});

describe("taking an NPC's seat between fights", () => {
  it("a person who sits down takes the NPC of their class; an invited agent takes the last NPC's; START left without npcs keeps the rest", async () => {
    const s = await soloKnight();
    injectPlayRandom(seeded(7));
    let a = arenaOf(await ok(s.o.req("POST", `tables/${s.tid}/arena`, { npcs: ["cleric", "wizard", "rogue"] }), 201));
    expect(a.units.filter((u) => u.npc).map((u) => u.kind)).toEqual(["cleric", "wizard", "rogue"]);
    // Mid-fight a person can sit, but the running arena keeps its party.
    await ok(s.p.req("POST", `tables/${s.tid}/seats`, { characterName: "Pip", hero: "cleric" }), 201);
    await ok(s.o.req("POST", `tables/${s.tid}/arena/end`));
    // The next fight: Pip in the cleric's seat; the wizard and rogue NPCs again.
    a = arenaOf(await ok(s.o.req("POST", `tables/${s.tid}/arena`), 201));
    expect(a.units.filter((u) => u.side === "hero").map((u) => [u.name, !!u.npc])).toEqual([
      ["Mara", false], ["Pip", false], ["Wizard", true], ["Rogue", true],
    ]);
    neverAnNpcsTurn(a);
    await ok(s.o.req("POST", `tables/${s.tid}/arena/end`));
    // An agent its owner invited sits as a ranger (no ranger NPC): it takes the last NPC's seat, the rogue's.
    const bot = await agentAt(app, s.p, s.roomId);
    expect((await bearer(bot.key, "POST", `tables/${s.tid}/seats`, { characterName: "Bolt", hero: "ranger" })).statusCode).toBe(201);
    a = arenaOf(await ok(s.p.req("POST", `tables/${s.tid}/arena`), 201));
    expect(a.units.filter((u) => u.side === "hero").map((u) => [u.name, u.kind, !!u.npc])).toEqual([
      ["Mara", "knight", false], ["Pip", "cleric", false], ["Bolt", "ranger", false], ["Wizard", "wizard", true],
    ]);
    expect(a.units[2].member).toEqual({ type: "agent", id: bot.agent.id });
  });
});

describe("NPCs are nobody: no seat, no member, no notice", () => {
  it("the table's seats and the room's members are the people and agents only; every turn notice goes to a member", async () => {
    const s = await soloKnight();
    const members = async () => ((await s.o.req("GET", `rooms/${s.roomId}/members`)).json() as unknown[]).length;
    const before = await members();
    injectPlayRandom(seeded(8));
    let v = await ok(s.o.req("POST", `tables/${s.tid}/arena`, { npcs: "fill" }), 201);
    for (let i = 0; i < 3 && arenaOf(v).status === "playing"; i++) v = await playMyTurn(s.o, s.tid);
    expect(v.seats).toHaveLength(1);
    expect(await members()).toBe(before);
    // Every arena turn notice at this table is a member's: O's (the only one who plays here).
    for (const who of [s.o, s.p, s.m]) {
      const bell = (await who.req("GET", "notifications")).json() as { notifications: NotificationView[] };
      const here = bell.notifications.filter((n) => n.kind === "table.turn" && n.tableId === s.tid);
      if (who !== s.o) expect(here).toEqual([]);
    }
  });
});
