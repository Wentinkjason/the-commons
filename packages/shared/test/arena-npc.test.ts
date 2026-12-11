// What: NPC heroes (src/arena/npc.ts, 2026-12-10, the owner: "choose a party of NPCs to play with you"): each class's
// role read from its numbers, FILL's balanced picks, the last arena's NPCs for the next (a newcomer takes an NPC's seat),
// the NPCs' names and labels, driveNpcs to the end of a game on every map with no stall, its cap, and THE BALANCE CHECK:
// a party of one played hero and NPCs driven by driveNpcs plays the very same games as the same party all played by the
// bot loop (arena-balance.test.ts's way), seed for seed, so the NPC party's win rate IS the sims'.
// How to tell it works: `npx vitest run test/arena-npc.test.ts` (in packages/shared).
// What makes it stale: a class added (its role must still read right: the role table below), a bot rule changed (the
// equality still holds: both sides run the same bot).
import { describe, expect, it } from "vitest";
import {
  ARENA_HEROES, ARENA_LIMITS, ARENA_MAP_KEYS, HERO_CLASSES, NPC_LIMITS, arenaText, currentUnit, driveNpcs, isNpc, logWords, npcHeroes,
  npcLabel, npcParty, npcRole, npcsAgain, playBotTurn, rollActor, startArena, unitWords, type ArenaLogEntry, type ArenaState, type Draw,
  type HeroKind,
} from "../src/index.js";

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

const ME = { type: "user" as const, id: "u1" };

describe("roles and FILL (npcRole, npcParty)", () => {
  it("every class has a role read from its numbers; today's: the Knight tanks, the Cleric heals, the casters and archers range, the Rogue strikes", () => {
    for (const k of ARENA_HEROES) expect(["tank", "healer", "ranged", "striker"]).toContain(npcRole(k));
    expect(npcRole("knight")).toBe("tank");
    expect(npcRole("cleric")).toBe("healer");
    expect(npcRole("rogue")).toBe("striker");
    for (const k of ["wizard", "alchemist", "ranger", "necromancer"] as const) expect(npcRole(k)).toBe("ranged");
  });

  // Since the Warden (2026-12-10) there are two tanks, so the fourth auto finds a tank class nobody has (the Warden)
  // before a second ranged: tank comes first in FILL's order.
  it("FILL beside a solo knight: a healer, a ranged hero, a striker, then the other tank (the Warden); all different classes", () => {
    for (let seed = 1; seed < 30; seed++) {
      const got = npcParty(["knight"], ["auto", "auto", "auto", "auto"], seeded(seed));
      expect(got.map(npcRole)).toEqual(["healer", "ranged", "striker", "tank"]);
      expect(got[3]).toBe("warden");
      expect(new Set(got).size).toBe(4);
      expect(got).not.toContain("knight");
    }
  });

  it("a solo wizard gets a tank first; a named pick counts toward the balance of the autos before it", () => {
    expect(npcRole(npcParty(["wizard"], ["auto"], seeded(3))[0])).toBe("tank");
    // The cleric is named in the second seat: the first auto doesn't pick a healer.
    const got = npcParty(["knight"], ["auto", "cleric"], seeded(4));
    expect(got[1]).toBe("cleric");
    expect(npcRole(got[0])).toBe("ranged");
  });

  it("a party with every role takes a role that still has a class nobody has; with none left, the fewest in order", () => {
    // Tank, healer, striker and ranged at one each: tank (the Warden) and ranged still have fresh classes; tank is first.
    const got = npcParty(["knight", "cleric", "wizard", "rogue"], ["auto"], seeded(5));
    expect(got[0]).toBe("warden");
    // The Warden seated in place of the Knight: the Knight is now the fresh tank.
    expect(npcParty(["warden", "cleric", "wizard", "rogue"], ["auto"], seeded(5))[0]).toBe("knight");
    // Every class seated already: the first role in order among those with the fewest seated. With two tanks (Knight,
    // Warden) that's the healer now; it was the tank while every role had one class.
    const all = [...ARENA_HEROES];
    expect(npcRole(npcParty(all, ["auto"], seeded(6))[0])).toBe("healer");
  });
});

describe("the next arena's NPCs (npcsAgain) and their names (npcHeroes)", () => {
  const last = (seated: { kind: HeroKind; member: typeof ME }[], npcs: HeroKind[]) =>
    startArena([...seated.map((h) => ({ kind: h.kind, name: "Mara", member: h.member })), ...npcHeroes(npcs)], seeded(1)).units;

  it("the same party again keeps every NPC; a newcomer takes the NPC of their class, else the last; cut to the room left", () => {
    const units = last([{ kind: "knight", member: ME }], ["cleric", "wizard", "rogue"]);
    expect(npcsAgain(units, [{ kind: "knight", member: ME }])).toEqual(["cleric", "wizard", "rogue"]);
    const bo = { type: "user" as const, id: "u2" };
    expect(npcsAgain(units, [{ kind: "knight", member: ME }, { kind: "cleric", member: bo }])).toEqual(["wizard", "rogue"]);
    expect(npcsAgain(units, [{ kind: "knight", member: ME }, { kind: "ranger", member: bo }])).toEqual(["cleric", "wizard"]);
    expect(npcsAgain(undefined, [{ kind: "knight", member: ME }])).toEqual([]);
    // Five seated: no room.
    const five = [ME, bo, { type: "user" as const, id: "u3" }, { type: "agent" as const, id: "a1" }, { type: "agent" as const, id: "a2" }];
    expect(npcsAgain(units, five.map((m) => ({ kind: "rogue" as const, member: m })))).toEqual([]);
  });

  it("names: the class's, numbered when it repeats; no member; labelled NPC in every word", () => {
    expect(npcHeroes(["knight", "cleric", "knight"])).toEqual([
      { kind: "knight", name: "Knight", npc: true }, { kind: "cleric", name: "Cleric", npc: true }, { kind: "knight", name: "Knight 2", npc: true },
    ]);
    const s = startArena([{ kind: "knight", name: "Mara", member: ME }, ...npcHeroes(["cleric"])], seeded(2));
    expect(s.units[1]).toMatchObject({ name: "Cleric", npc: true, side: "hero" });
    expect(s.units[1]).not.toHaveProperty("member");
    expect(isNpc(s.units[1])).toBe(true);
    expect(isNpc(s.units[0])).toBe(false);
    expect(npcLabel(s.units[1])).toBe("NPC Cleric");
    expect(unitWords(s.units, 1)).toBe("NPC Cleric");
    expect(unitWords(s.units, 0)).toBe('"Mara" (Knight)');
    expect(rollActor(s.units, 1)).toEqual({ side: "hero", npc: true });
    expect(arenaText(s, 1)).toContain("B NPC Cleric: hero (cleric), an NPC the server plays;");
    expect(logWords(s, { n: 1, t: "wait", round: 1, unit: 1 })).toBe("NPC Cleric waited.");
  });
});

/** Play a game to its end: the played (non-NPC) heroes by playBotTurn, each NPC run by driveNpcs; every entry kept. */
function playDriven(s: ArenaState, draw: Draw): { log: ArenaLogEntry[]; maxDrive: number } {
  const log: ArenaLogEntry[] = [...s.log];
  let maxDrive = 0;
  const drive = () => { const d = driveNpcs(s, draw, (a) => log.push(...a)); maxDrive = Math.max(maxDrive, d.turns); expect(d.capped).toBe(false); };
  drive();
  for (let guard = 0; s.status === "playing"; guard++) {
    expect(guard, "a stall").toBeLessThan(500);
    const u = currentUnit(s)!;
    expect(isNpc(s.units[u]), "an NPC never holds the turn after a drive").toBe(false);
    const seq = s.seq;
    playBotTurn(s, draw);
    log.push(...s.log.filter((e) => e.n >= seq));
    drive();
  }
  return { log, maxDrive };
}

describe("driveNpcs", () => {
  it("a solo hero and three NPCs (FILL) finish every map with no stall, over several seeds; every NPC turn's entries reach the sink, in order", () => {
    for (const key of ARENA_MAP_KEYS) {
      for (let seed = 1; seed <= 6; seed++) {
        const draw = seeded(seed * 31 + key.length);
        const npcs = npcParty(["knight"], ["auto", "auto", "auto"], draw);
        const s = startArena([{ kind: "knight", name: "Mara", member: ME }, ...npcHeroes(npcs)], draw, key);
        const { log } = playDriven(s, draw);
        expect(s.status).not.toBe("playing");
        // The sink saw every entry once, numbered without a gap.
        expect(log.map((e) => e.n)).toEqual(log.map((_, i) => i + 1));
      }
    }
  });

  it("an all-NPC party plays the whole game in one drive, under the cap", () => {
    for (const key of ARENA_MAP_KEYS) {
      const draw = seeded(7 + key.length);
      const s = startArena(npcHeroes(["knight", "cleric", "wizard", "rogue"]), draw, key);
      const d = driveNpcs(s, draw);
      expect(s.status).not.toBe("playing");
      expect(d.capped).toBe(false);
      expect(d.turns).toBeLessThanOrEqual(ARENA_LIMITS.roundLimit * ARENA_LIMITS.heroesMax);
      expect(d.turns).toBeLessThan(NPC_LIMITS.turnsPerWrite);
    }
  });

  it("the cap: past it the arena ends (\"ended\"), never loops; a hero someone plays is never driven", () => {
    const draw = seeded(11);
    const s = startArena(npcHeroes(["knight", "cleric"]), draw);
    const d = driveNpcs(s, draw, undefined, 3);
    expect(d).toEqual({ turns: 3, capped: true });
    expect(s).toMatchObject({ status: "ended", reason: "ended" });
    const p = startArena([{ kind: "knight", name: "Mara", member: ME }], draw);
    const before = JSON.stringify(p);
    expect(driveNpcs(p, draw)).toEqual({ turns: 0, capped: false });
    expect(JSON.stringify(p)).toBe(before);
  });
});

// THE BALANCE CHECK (the brief: "an NPC party wins about as often as the same bot party does in the sims"). The sims
// (arena-balance.test.ts) play every hero with playBotTurn. Here the same party on the same seed, seat 0 a played hero
// and the rest NPCs driven by driveNpcs, plays the same game: the same dice in the same order, the same end, round and HP.
describe("the balance check: an NPC party plays the sims' games", () => {
  it("seed for seed, every map, 2 to 5 heroes: the same result, round and HP as the all-bot loop; win rates printed", () => {
    const rows: string[] = [];
    let total = 0, same = 0;
    for (const key of ARENA_MAP_KEYS) {
      for (const n of [2, 3, 4, 5]) {
        let wBot = 0, wNpc = 0;
        const G = 20;
        for (let g = 0; g < G; g++) {
          const kinds = Array.from({ length: n }, (_, i) => ARENA_HEROES[(g + i) % ARENA_HEROES.length]);
          // The sims' way (arena-balance.test.ts): every hero by playBotTurn.
          const d1 = seeded(1000 + 7 * g + n);
          const a = startArena(kinds.map((k, i) => ({ kind: k, name: `H${i}` })), d1, key);
          for (let guard = 0; a.status === "playing" && guard < 1000; guard++) playBotTurn(a, d1);
          // The table's way: seat 0 played (by the same bot, as a person would press its buttons), the rest NPCs.
          const d2 = seeded(1000 + 7 * g + n);
          const b = startArena([{ kind: kinds[0], name: "H0", member: ME }, ...npcHeroes(kinds.slice(1))], d2, key);
          playDriven(b, d2);
          total++;
          const result = (s: ArenaState) => JSON.stringify([s.status, s.reason, s.round, s.units.map((u) => [u.hp, !!u.down])]);
          if (result(a) === result(b)) same++;
          expect(result(b), `${key} ${n} heroes, game ${g}`).toBe(result(a));
          if (a.status === "won") wBot++;
          if (b.status === "won") wNpc++;
        }
        rows.push(`| ${key} | ${n} | ${Math.round((100 * wBot) / G)}% | ${Math.round((100 * wNpc) / G)}% |`);
      }
    }
    expect(same).toBe(total);
    console.log(["NPC party vs the sims' bot party (20 games a cell, arena-balance.test.ts's seeds and class rotation):", "| Map | Heroes | Bot party (sims) | 1 played + NPCs |", "|---|---|---|---|", ...rows].join("\n"));
  });

  it("each class's NPC uses its own class's bot (HERO_CLASSES[kind].bot): the Knight's 15 HP and defence 14 included", () => {
    expect(HERO_CLASSES.knight.stats).toMatchObject({ hp: 15, defense: 14 });
    const s = startArena([{ kind: "rogue", name: "Mara", member: ME }, ...npcHeroes(["knight"])], seeded(1));
    expect(s.units[1]).toMatchObject({ kind: "knight", hp: 15, npc: true });
  });
});
