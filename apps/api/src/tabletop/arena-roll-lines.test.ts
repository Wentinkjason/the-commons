// What: every line the real arena engine (packages/shared arena) writes goes through the real systemLineOf, over many
// seeded games: random legal play for every class (each turn: maybe a bonus ability, maybe a move, then a random
// action or ability with a random legal target), and the bots. It also checks the shapes the live 500s came from.
// Why: 2026-12-09 (ticket d-20261209-074631; table 2S5255WQ that evening): arena acts answered 500 with
// "system: the arena roll doesn't fit its action". The engine wrote `damage: 0` on a `blocked` attack (Raise Shield's
// die stopped a hit on a Knight), and the validator holds `damage` to a hit or a crit, so the whole act rolled back and
// the retry re-rolled the dice. The bots alone found it (a monster's blow on a shielded Knight, a Fire Flask on one).
// What makes it stale: a new arena line kind or field, a new effect that writes a roll (rerun; it should stay green).
import { describe, expect, it, vi } from "vitest";
import {
  ARENA_BOSSES, ARENA_HEROES, ARENA_MAP_KEYS, BOSS_BEATS, BOSS_RULES, actHero, arenaLineSystems, bossApi, bossBeatWords, currentUnit, legalFor, moveHero, playBotTurn,
  startArena, systemLineBody,
  type ArenaLogEntry, type ArenaState, type Draw, type HeroKind,
} from "@commons/shared";
import { systemLineOf } from "../chat/system-lines.js";
import { arenaLineOrSkip } from "./service.js";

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

const TABLE = "ABCD1234";
const ARENA = "00000000-0000-4000-8000-000000000000";

/** Every line a step wrote, through systemLineOf; the refused ones (the line, the entry, why) by shape. */
type Refusal = { line: unknown; entries: ArenaLogEntry[]; why: string };
function check(s: ArenaState, before: number, refused: Map<string, Refusal>, seen: Set<string>): void {
  const added = s.log.filter((e) => e.n >= before);
  for (const line of arenaLineSystems(TABLE, ARENA, s, added)) {
    const l = line as unknown as Record<string, unknown>;
    seen.add(`${l.kind}/${l.outcome ?? ""}/${l.ability ?? ""}${Array.isArray(l.faces) && l.faces.length === 2 ? "/2faces" : ""}`);
    try { systemLineOf(line); } catch (err) {
      const key = `${l.kind}/${l.outcome}/${l.ability ?? "-"}: ${(err as Error).message}`;
      if (!refused.has(key)) refused.set(key, { line, entries: added, why: (err as Error).message });
    }
  }
}

/** One hero turn of random legal play: maybe a bonus, maybe a move, then an action (an ability, attack, heal or wait). */
function randomTurn(s: ArenaState, draw: Draw, pick: Draw): void {
  const legal = legalFor(s)!;
  const me = legal.unit;
  const any = <T>(xs: readonly T[]): T | undefined => (xs.length ? xs[pick(xs.length)] : undefined);
  const bonus = legal.bonus ? any(legal.abilities.filter((a) => a.kind === "bonus" && (a.targets.length || a.radius === undefined))) : undefined;
  if (bonus && pick(4) > 0) {
    if (actHero(s, me, bonus.key, any(bonus.targets), draw) === null && s.status !== "playing") return;
  }
  if (s.status !== "playing" || legalFor(s)?.unit !== me) return;
  const l2 = legalFor(s)!;
  const to = any(l2.moves);
  if (to && pick(3) > 0) moveHero(s, me, to, draw);
  if (s.status !== "playing" || legalFor(s)?.unit !== me) return;
  const l3 = legalFor(s)!;
  const options: Array<[string, number | undefined]> = [
    ...l3.attack.map((t) => ["attack", t] as [string, number]),
    ...l3.heal.map((t) => ["heal", t] as [string, number]),
    ...l3.abilities.filter((a) => a.kind === "action").flatMap((a) => (a.targets.length ? a.targets.map((t) => [a.key, t] as [string, number]) : [[a.key, undefined] as [string, undefined]])),
  ];
  const [action, target] = any(options) ?? ["wait", undefined];
  if (actHero(s, me, action, target, draw) !== null) actHero(s, me, "wait", undefined, draw);
}

function play(party: { kind: HeroKind; name: string }[], seed: number, key: (typeof ARENA_MAP_KEYS)[number], bots: boolean,
  refused: Map<string, Refusal>, seen: Set<string>, boss = false): void {
  const draw = seeded(seed);
  const pick = seeded(seed * 31 + 7);
  const s = startArena(party, draw, key, { boss });
  check(s, 0, refused, seen);
  for (let guard = 0; s.status === "playing" && guard < 1500; guard++) {
    const before = s.seq;
    if (bots || !legalFor(s)) playBotTurn(s, draw);
    else randomTurn(s, draw, pick);
    check(s, before, refused, seen);
  }
}

const report = (refused: Map<string, Refusal>) => [...refused.entries()]
  .map(([k, r]) => `${k}\n  line: ${JSON.stringify(r.line)}\n  log: ${JSON.stringify(r.entries.filter((e) => e.t === "attack" || e.t === "heal"))}`).join("\n");

describe("every arena line the engine writes passes systemLineOf (the 2026-12-09 500s)", () => {
  it("random legal play and the bots, every class, every map, 1 to 5 heroes", () => {
    const refused = new Map<string, Refusal>();
    const seen = new Set<string>();
    let g = 0;
    for (const key of ARENA_MAP_KEYS) {
      for (let i = 0; i < 30; i++, g++) {
        const n = 1 + (g % 5);
        const party = Array.from({ length: n }, (_, j) => ({ kind: ARENA_HEROES[(g + j) % ARENA_HEROES.length], name: `H${j}` }));
        play(party, 5000 + g, key, false, refused, seen);
        play(party, 9000 + g, key, true, refused, seen);
      }
    }
    expect(refused.size, report(refused)).toBe(0);
    // The shapes the reports named were all played (so a green run means something).
    for (const shape of [
      "arena.roll/hit/", "arena.roll/crit/", "arena.roll/miss/", "arena.roll/blocked//2faces", "arena.roll/hit//2faces",
      "arena.roll/heal/lifetap", "arena.roll/heal/circle", "arena.roll/hit/burst", "arena.roll/miss/burst",
      "arena.ability//lifetap", "arena.ability//bones", "arena.ability//raise",
    ]) expect([...seen].some((x) => x.startsWith(shape)), shape).toBe(true);
  });

  it("a Necromancer party: Life Tap on an ally and on itself, Grave Bolt hits, crits and kills, skeletons", () => {
    const refused = new Map<string, Refusal>();
    const seen = new Set<string>();
    const parties: HeroKind[][] = [["necromancer"], ["necromancer", "knight"], ["knight", "necromancer", "wizard"], ["necromancer", "cleric", "knight", "rogue"]];
    for (const key of ARENA_MAP_KEYS) for (let i = 0; i < 20; i++) for (const p of parties) {
      const party = p.map((kind, j) => ({ kind, name: `H${j}` }));
      play(party, 20000 + i * 13 + p.length, key, false, refused, seen);
      play(party, 30000 + i * 13 + p.length, key, true, refused, seen);
    }
    expect([...seen].some((x) => x.startsWith("arena.roll/heal/lifetap")), "a Life Tap payout").toBe(true);
    expect(refused.size, report(refused)).toBe(0);
  });

  // 2026-12-10 (the Warden): a bubbled hit's line carries `damage` over `amount` with the target still standing (and an
  // `amount` of 0 when the bubble took it all); a guarded hit is a roll on the Warden; a resurrection an ability line.
  it("a Warden party: Bubble's absorbed hits, Guard's redirected hits and Resurrection all write lines the check takes", () => {
    const refused = new Map<string, Refusal>();
    const seen = new Set<string>();
    const parties: HeroKind[][] = [["warden", "wizard"], ["knight", "warden", "rogue"], ["warden", "cleric", "wizard", "ranger"], ["necromancer", "warden", "rogue", "wizard", "alchemist"]];
    for (const key of ARENA_MAP_KEYS) for (let i = 0; i < 20; i++) for (const p of parties) {
      const party = p.map((kind, j) => ({ kind, name: `H${j}` }));
      play(party, 40000 + i * 13 + p.length, key, false, refused, seen);
      play(party, 50000 + i * 13 + p.length, key, true, refused, seen);
    }
    for (const shape of ["arena.ability//bubble", "arena.ability//guard", "arena.ability//resurrect"]) expect([...seen].some((x) => x.startsWith(shape)), shape).toBe(true);
    expect(refused.size, report(refused)).toBe(0);
    const bubbled = { kind: "arena.roll", tableId: TABLE, arenaId: ARENA, unit: 3, target: 1, faces: [15], mods: [4], outcome: "hit", amount: 0, hp: 10, versus: 11, damage: 3 };
    expect(() => systemLineOf(bubbled)).not.toThrow();
  });

  // 2026-12-17 (card #8): a boss fight's lines. The bots' games reach every boss; then every special of every boss is
  // rolled at a plain, a shielded, a bubbled and a guarded hero, with every face of the die, so a special its rule seldom
  // lands is checked too (its key is a stored word: one the validator doesn't know would make the act a 500).
  it("a boss on every map: its moments and every special's roll write lines the check takes", () => {
    const refused = new Map<string, Refusal>();
    const seen = new Set<string>();
    for (const key of ARENA_MAP_KEYS) for (let i = 0; i < 24; i++) {
      const party = Array.from({ length: 1 + (i % 5) }, (_, j) => ({ kind: ARENA_HEROES[(i + j) % ARENA_HEROES.length], name: `H${j}` }));
      play(party, 60000 + i, key, true, refused, seen, true);
      play(party, 70000 + i, key, false, refused, seen, true);
    }
    for (const kind of ARENA_BOSSES) {
      const rule = BOSS_RULES[kind];
      const s = startArena([{ kind: "knight", name: "A" }, { kind: "warden", name: "B" }], seeded(3), rule.map, { boss: true });
      for (const u of s.units) if (u.side === "monster") { u.down = true; u.hp = 0; }
      while (s.boss!.status !== "up") actHero(s, currentUnit(s)!, "wait", undefined, seeded(4));
      for (const special of Object.keys(rule.specials)) for (let face = 0; face < 20; face++) {
        for (const effects of [undefined, [{ kind: "shield", by: 0, turns: 3 }], [{ kind: "bubble", by: 1, pool: 2 }], [{ kind: "guarded", by: 1 }]]) {
          s.units.slice(0, 2).forEach((u) => { u.hp = 5; delete u.down; delete u.effects; });
          if (effects) s.units[0].effects = effects;
          const from = s.seq;
          const api = bossApi(s, () => face);
          if (!api.hit(0, special)) api.swing();
          check(s, from, refused, seen);
          expect(s.log.filter((e) => e.n >= from).length).toBeLessThan(40);
        }
        if (rule.specials[special].toHit !== undefined) expect([...seen].some((x) => x.startsWith("arena.roll/hit/")), special).toBe(true);
      }
      for (const beat of BOSS_BEATS) {
        const line = systemLineOf({ kind: "arena.boss", tableId: TABLE, arenaId: ARENA, boss: kind, beat, count: 4 });
        expect(systemLineBody(line)).toBe(bossBeatWords(kind, beat));
      }
    }
    expect(refused.size, report(refused)).toBe(0);
    for (const [k, r] of Object.entries(BOSS_RULES)) for (const sp of Object.values(r.specials)) {
      if (sp.toHit !== undefined) for (const o of ["hit", "crit", "miss", "blocked"]) expect(seen.has(`arena.roll/${o}/${sp.key}${o === "blocked" ? "/2faces" : ""}`), `${k} ${sp.key} ${o}`).toBe(true);
    }
    expect([...seen].some((x) => x.startsWith("arena.boss/"))).toBe(true);
    expect(() => systemLineOf({ kind: "arena.boss", tableId: TABLE, arenaId: ARENA, boss: "nobody", beat: "rise", count: 4 })).toThrow();
    expect(() => systemLineOf({ kind: "arena.boss", tableId: TABLE, arenaId: ARENA, boss: "corvin", beat: "a line of someone's", count: 4 })).toThrow();
  });

  it("the refused shape itself: a blocked hit carries no `damage` (nothing landed)", () => {
    // The 12/9 line as the engine wrote it before the fix; a blocked roll is a whole line without `damage`.
    const blocked = {
      kind: "arena.roll", tableId: TABLE, arenaId: ARENA, unit: 3, target: 0, faces: [17, 14], mods: [3], outcome: "blocked",
      amount: 0, hp: 14, versus: 15,
    };
    expect(() => systemLineOf(blocked)).not.toThrow();
    expect(() => systemLineOf({ ...blocked, damage: 0 })).toThrow();
  });

  it("the safety net: an arena line the check refuses is left out (the move stands); any other kind still fails", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const bad = { kind: "arena.roll", tableId: TABLE, arenaId: ARENA, unit: 0, target: 1, faces: [9], mods: [2], outcome: "miss", amount: 0, hp: 5, versus: 12, damage: 3 };
    expect(arenaLineOrSkip(bad, TABLE)).toBeNull();
    expect(err).toHaveBeenCalledTimes(1);
    const { damage: _damage, ...good } = bad;
    expect(arenaLineOrSkip(good, TABLE)).toEqual(good);
    expect(() => arenaLineOrSkip({ kind: "table.turn", tableId: TABLE, count: 0 }, TABLE)).toThrow();
    expect(() => arenaLineOrSkip({ kind: "dice.rolled", dice: "1d6", rolls: [[7]], total: 7 }, TABLE)).toThrow();
    err.mockRestore();
  });
});
