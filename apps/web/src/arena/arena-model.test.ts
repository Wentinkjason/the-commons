// What: the arena page's rules (arena/arena-model.ts, use-table.ts newerTable, api/mock-arena.ts): hex layout and sizes
// (never under 45 px across), the turn strip's words wide and folded, my options only on my turn (the shared engine's
// legal moves), who may start and end, the summary, an arena line's words (named only from its own arena), the newest
// table by rev, and the mock arena answering like the API (sentences, a whole game, its lines and events).
// Why: the page only draws; these are the rules a person meets.
// How to tell it works: `npm test -w apps/web -- arena`.
// What makes it stale: a second map, new actions, the API's arena routes changing.
import { describe, expect, it } from "vitest";
import {
  ARENA_SENTENCES as A, PLAY_SENTENCES, arenaView, startArena, type ArenaView, type StoredSystemLine, type TableSeat, type TableView,
} from "@commons/shared";
import {
  HEX_MIN, arenaLineWords, canEnd, canStart, hexCenter, hexCorners, hexSizeFor, mapBox, myOptions, myUnit, summaryOf, turnStrip, unitLabel,
} from "./arena-model";
import { newerTable } from "./use-table";
import { mockArena } from "../api/mock-arena";

const ME = "u_me";
/** Faces in order (d20 and d4), then 1s. */
const faces = (...q: number[]) => (n: number) => (n === 20 || n === 4 ? (q.length ? q.shift()! : 1) - 1 : 0);

function arenaFor(first: "me" | "them"): ArenaView {
  const s = startArena([
    { kind: "knight", name: "Mara", member: { type: "user", id: ME } },
    { kind: "wizard", name: "Pip", member: { type: "user", id: "u_blake" } },
  ], faces(first === "me" ? 20 : 2, first === "me" ? 2 : 20, 1, 1, 1, 1));
  return arenaView(s, { id: "a1", turnNumber: 4, startedBy: { type: "user", id: ME }, startedAt: "2026-12-05T20:00:00.000Z" });
}
const players = (m: { id: string }) => (m.id === ME ? "Jason" : m.id === "u_blake" ? "Blake" : undefined);

describe("the map's layout", () => {
  it("pointy-top centres, six corners, the box, and hexes never under 45 px across", () => {
    expect(hexCenter({ q: 0, r: 0 }, 30)).toEqual({ x: 0, y: 0 });
    expect(hexCenter({ q: 1, r: 0 }, 30).x).toBeCloseTo(30 * Math.sqrt(3));
    expect(hexCenter({ q: 0, r: 1 }, 30)).toMatchObject({ y: 45 });
    expect(hexCorners(0, 0, 10).split(" ")).toHaveLength(6);
    expect(hexSizeFor("flooded-hall", 300)).toBe(HEX_MIN); // a phone: the map pans instead
    expect(hexSizeFor("flooded-hall", 300, false)).toBe(16); // a mouse: smaller hexes, the map fits
    expect(HEX_MIN * Math.sqrt(3)).toBeGreaterThanOrEqual(44);
    expect(hexSizeFor("flooded-hall", 5000)).toBe(40);
    const box = mapBox("flooded-hall", 30);
    expect(box.width).toBeCloseTo(11.5 * Math.sqrt(3) * 30);
    expect(box.height).toBe(14 * 30);
  });
});

describe("the turn strip and my options", () => {
  it("Round, NOW with the player, NEXT; folded to NOW on a narrow phone", () => {
    const a = arenaFor("me");
    expect(turnStrip(a, players)).toBe("Round 1 · NOW: Mara (Jason) · NEXT: Goblin 1"); // the goblins rolled 3, Pip 2
    expect(turnStrip(a, players, true)).toBe("R1 · NOW: Mara");
    expect(unitLabel(a, 2, players)).toBe("Goblin 1");
    expect(turnStrip({ ...a, status: "won", round: 7 }, players)).toBe("Won in round 7");
  });

  it("my options only on my hero's turn: the engine's lit hexes; none for a watcher", () => {
    const mine = arenaFor("me");
    expect(myUnit(mine, ME)).toBe(0);
    const legal = myOptions(mine, ME)!;
    expect(legal.unit).toBe(0);
    expect(legal.moves.length).toBeGreaterThan(3);
    expect(myOptions(mine, "u_blake")).toBeUndefined();
    expect(myOptions(mine, "u_nobody")).toBeUndefined();
    const theirs = arenaFor("them");
    expect(myOptions(theirs, ME)).toBeUndefined();
    expect(myOptions(theirs, "u_blake")!.unit).toBe(1);
  });

  it("who may start and end", () => {
    const seat = (id: string): TableSeat => ({ member: { type: "user", id }, characterName: id, seatedAt: "t", hero: "knight" });
    const base = { id: "T", roomId: "r", name: "t", visibility: "private", createdAt: "t", status: "playing", seats: [seat(ME)], order: [], round: 0, rev: 1, lastPlayedAt: "t" } as TableView;
    expect(canStart(base, ME, "member")).toBe(true);
    expect(canStart(base, "u_x", "member")).toBe(false);
    expect(canStart(base, "u_x", "mod")).toBe(true);
    const playing = { ...base, arena: arenaFor("me") };
    expect(canStart(playing, ME, "owner")).toBe(false);
    expect(canEnd(playing, ME, "member")).toBe(true); // who started it
    expect(canEnd(playing, "u_blake", "member")).toBe(false);
    expect(canEnd(playing, "u_blake", "mod")).toBe(true);
  });

  it("the summary of a finished arena", () => {
    const a = arenaFor("me");
    const won: ArenaView = { ...a, status: "won", reason: "cleared", round: 6, turn: undefined, units: a.units.map((u) => (u.side === "monster" ? { ...u, hp: 0, down: true } : { ...u, dealt: 9, felled: 2 })) };
    expect(summaryOf(won, players)).toMatchObject({ title: "VICTORY", why: "Every monster is down, in round 6.", felled: 4, monsters: 4 });
    expect(summaryOf(won, players).heroes[0]).toMatchObject({ label: "Mara (Jason)", stood: true, dealt: 9, felled: 2 });
  });
});

describe("an arena line's words", () => {
  it("names units from its own arena only, by number otherwise", () => {
    const a = arenaFor("me");
    const roll: StoredSystemLine = { kind: "arena.roll", tableId: "T", arenaId: "a1", unit: 2, target: 0, faces: [14], mods: [3], outcome: "hit", amount: 2, hp: 16, versus: 15 };
    // 2026-12-05: the words every reader gets (packages/shared arenaRollBody): the roller and the target, a hero with its kind.
    expect(arenaLineWords(roll, a)).toBe("Goblin 1 attacks \"Mara\" (Knight): 14 + 3 = 17 vs 15, hit for 2");
    expect(arenaLineWords({ ...roll, arenaId: "other" }, a)).toBe("unit 2 attacks unit 0: 14 + 3 = 17 vs 15, hit for 2");
    expect(arenaLineWords({ ...roll, outcome: "miss", amount: 0, hp: 18 }, a)).toBe("Goblin 1 attacks \"Mara\" (Knight): 14 + 3 = 17 vs 15, miss");
    expect(arenaLineWords({ ...roll, unit: 1, target: 1, faces: [3], mods: [2], outcome: "heal", amount: 5, hp: 10, versus: undefined }, a)).toBe("\"Pip\" (Wizard) heals itself: 3 + 2 = 5, now 10 HP");
    // A crit past the target's HP: what it carried, then what it had. A heal capped at full: the sum, then the cap.
    expect(arenaLineWords({ ...roll, unit: 0, target: 2, faces: [20], mods: [4], outcome: "crit", amount: 2, hp: 0, versus: 12, damage: 10 }, a))
      .toBe("\"Mara\" (Knight) attacks Goblin 1: 20 + 4 = 24 vs 12, critical hit for 10 (it had 2: down)");
    expect(arenaLineWords({ ...roll, unit: 1, target: 0, faces: [2], mods: [2], outcome: "heal", amount: 2, hp: 18, versus: undefined }, a))
      .toBe("\"Pip\" (Wizard) heals \"Mara\" (Knight): 2 + 2 = 4, healed 2 (full, 18 HP)");
    expect(arenaLineWords({ kind: "arena.ended", tableId: "T", arenaId: "a1", result: "won", count: 7 }, a)).toBe("The heroes won the arena in round 7.");
    expect(arenaLineWords({ kind: "arena.started", tableId: "T", arenaId: "a1", count: 6, faces: [], mods: [] }, a)).toBe("started the arena: initiative for 6");
  });
});

describe("the live table", () => {
  it("keeps the newest by rev; another table's view replaces it", () => {
    const v = (rev: number, id = "T") => ({ id, rev } as TableView);
    expect(newerTable(undefined, v(3)).rev).toBe(3);
    expect(newerTable(v(5), v(3)).rev).toBe(5);
    expect(newerTable(v(5), v(6)).rev).toBe(6);
    expect(newerTable(v(5), v(2, "U")).id).toBe("U");
  });
});

describe("the mock arena answers like the API", () => {
  function mock() {
    const posted: StoredSystemLine[] = [];
    const events: TableView[] = [];
    const base = (): TableView => ({ id: "7KQ2M9AB", roomId: "r1", name: "t", visibility: "private", createdAt: "t", status: "playing", seats: [], order: [], round: 0, rev: 1, lastPlayedAt: "t" });
    const m = mockArena({
      me: () => ({ type: "user", id: ME }), wait: async () => {}, requireSession: () => {},
      tableRoom: (tid) => (tid.toUpperCase() === "7KQ2M9AB" ? { id: "r1", role: "owner" } : undefined),
      baseView: () => m.decorate(base()),
      postLines: (_r, _a, lines) => posted.push(...lines.map((l) => l.system)),
      emitTable: (_r, v) => events.push(v),
    });
    return { m, posted, events };
  }

  it("seat with a hero, start, the sentences, a whole game to the end with its lines and events", async () => {
    const { m, posted, events } = mock();
    await expect(m.api.getArena("7KQ2M9AB")).rejects.toMatchObject({ status: 404, message: A.noArena });
    await expect(m.api.startArena("7KQ2M9AB")).rejects.toMatchObject({ status: 409, message: A.noHeroes });
    await expect(m.api.takeSeat("7KQ2M9AB", { characterName: "Mara", hero: "dragon" as never })).rejects.toMatchObject({ status: 400, message: A.heroWord });
    await m.api.takeSeat("7KQ2M9AB", { characterName: "Mara", hero: "knight" });
    m.control.queue(20, 1, 1, 1); // the knight first
    m.control.rest(20); // then every roll a natural 20
    let v = await m.api.startArena("7KQ2M9AB");
    expect(v.arena!.turn).toMatchObject({ unit: 0, number: 1 });
    expect(posted[0]).toMatchObject({ kind: "arena.started", count: 4 });
    await expect(m.api.arenaMove("7KQ2M9AB", { to: { q: 1, r: 3 }, expectTurn: 0 })).rejects.toMatchObject({ status: 409, message: PLAY_SENTENCES.staleTurn });
    await expect(m.api.arenaMove("7KQ2M9AB", { to: { q: 4, r: 3 }, expectTurn: 1 })).rejects.toMatchObject({ status: 400, message: A.cantReach });
    for (let guard = 0; v.arena!.status === "playing"; guard++) {
      expect(guard).toBeLessThan(100);
      const read = await m.api.getArena("7KQ2M9AB");
      const legal = read.legal!;
      const n = v.arena!.turn!.number;
      if (!legal.attack.length && legal.moves.length) v = await m.api.arenaMove("7KQ2M9AB", { to: legal.moves.find((x) => x.targets.length) ?? legal.moves.at(-1)!, expectTurn: n });
      const now = (await m.api.getArena("7KQ2M9AB")).legal!.attack;
      v = await m.api.arenaAct("7KQ2M9AB", now.length ? { action: "attack", target: now[0], expectTurn: n } : { action: "wait", expectTurn: n });
    }
    expect(["won", "lost"]).toContain(v.arena!.status);
    expect(posted.at(-1)).toMatchObject({ kind: "arena.ended" });
    expect(events.length).toBeGreaterThan(3);
    await expect(m.api.arenaAct("7KQ2M9AB", { action: "wait", expectTurn: 0 })).rejects.toMatchObject({ status: 409, message: A.over });
  });
});
