// What: the arena boss's rules on the web (arena/boss-model.ts), on the fixtures (boss-fixtures.ts): each special's
// words (the engine's registry first, the designs' next, a plain fallback last); which hexes are DANGER and which are a
// lane's stop or a crash wall (drawn apart, never danger); which lit moves leave the danger; the MOVE cue only for my own
// hero standing in a mark; the boss bar's numbers (HP, the phase pips at the floor of 66% and 33%, effects in words, the
// round of view.roundLimit); a hex's card; and the fixtures themselves following the contract on the real grids.
// How to tell it works: `npx vitest run src/arena/boss-model.test.ts` (from apps/web).
// What makes it stale: the engine lane merging (its registry's words replace the fallback's; the fixtures may follow).
import { describe, expect, it } from "vitest";
import { ARENA_BOSSES, ARENA_MAPS, BOSS_RULES, hexKey, offsetToAxial, tileAt, type BossSpecial } from "@commons/shared";
import {
  MAP_BOSS, bossBar, bossSpecialsOf, dangerKeys, groundCells, hexInfo, markCells, moveSafety, myDanger, phaseStarts, propCells, specialWords,
} from "./boss-model";
import { FIXTURES, bossMax, fixtureByKey, fixtureLegal, fixtureView } from "./boss-fixtures";

/** The fixtures whose me stands in a pending mark (the MOVE cue's). */
const MARKED = ["cairnking-coming", "cairnking-p1", "cairnking-p2", "cairnking-p3", "undertow-p1", "undertow-p3", "conductor-p1", "conductor-p2", "conductor-p3",
  "bellfounder-coming", "bellfounder-p1", "bellfounder-p2", "bellfounder-p3", "corvin-coming", "corvin-p1", "corvin-p2", "corvin-p3"];
const fx = (k: string) => { const f = fixtureByKey(k)!; const v = fixtureView(f); return { f, v, legal: fixtureLegal(f, v) }; };
const at = (c: number, r: number) => hexKey(offsetToAxial(c, r));

describe("a special's words", () => {
  it("the engine's registry (BOSS_RULES), its entrance from here, then a plain line that is still true", () => {
    expect(specialWords("cairnking", "cairnfall")).toEqual(BOSS_RULES.cairnking.specials.cairnfall);
    expect(specialWords("undertow", "lanterntide")).toMatchObject({ name: "Lantern Tide", damage: 4 });
    const reg: Record<string, BossSpecial> = { cairnfall: { key: "cairnfall", name: "Rockslide", damage: 9, dodge: "Run" } };
    expect(specialWords("cairnking", "cairnfall", reg).name).toBe("Rockslide");
    expect(specialWords("corvin", "embers")).toEqual({ key: "embers", name: "Embers", dodge: "Step off the marked hexes before its next turn" });
    // Every boss: its entrance, and every special of the registry.
    for (const kind of ARENA_BOSSES) {
      const words = bossSpecialsOf(kind);
      expect(words.entrance?.name, kind).toBeTruthy();
      expect(Object.keys(words).sort(), kind).toEqual(["entrance", ...Object.keys(BOSS_RULES[kind].specials)].sort());
      expect(words.entrance.dodge, kind).not.toMatch(/—/); // no em dashes
    }
    expect(MAP_BOSS).toEqual({ "cairn-field": "cairnking", "flooded-hall": "undertow", "last-stop": "conductor", "bellfounders-floor": "bellfounder", "ashen-stacks": "corvin" });
  });
});

describe("which hexes are danger", () => {
  it("a lane's hexes are danger with its way; its stop (the cairn) is drawn apart and never danger", () => {
    const { v } = fx("cairnking-p1");
    const cells = markCells(v.boss);
    const hit = cells.filter((c) => c.role === "hit");
    expect(hit.map((c) => c.key)).toEqual([1, 2, 3, 4, 5, 6, 7].map((c) => at(c, 3)));
    expect(hit.every((c) => c.dir === 0)).toBe(true);
    expect(cells.filter((c) => c.role === "stop").map((c) => c.key)).toEqual([at(8, 3)]);
    expect(dangerKeys(v.boss).has(at(8, 3))).toBe(false);
    expect(dangerKeys(v.boss).size).toBe(7);
  });
  it("a charge into a cairn marks the crash wall as a crash, not a stop", () => {
    const cells = markCells(fx("cairnking-p2").v.boss);
    expect(cells.find((c) => c.key === at(10, 5))?.role).toBe("crash");
    expect(cells.filter((c) => c.role === "hit")).toHaveLength(4);
  });
  it("the entrance: the anchor first, then its open ring (a cairn in the ring is never marked)", () => {
    const cells = markCells(fx("cairnking-coming").v.boss);
    expect(cells.find((c) => c.role === "anchor")?.key).toBe(at(8, 4));
    expect(cells.filter((c) => c.role === "rise").map((c) => c.key).sort()).toEqual([at(7, 4), at(9, 4), at(7, 3), at(7, 5), at(8, 5)].sort());
  });
  it("two lanes at once: both, each its own way", () => {
    const cells = markCells(fx("cairnking-p3").v.boss).filter((c) => c.role === "hit");
    expect(cells).toHaveLength(14);
    expect(new Set(cells.map((c) => c.dir))).toEqual(new Set([5, 4]));
  });
});

describe("which of my lit moves leave the danger", () => {
  it("each lit move in a mark is danger, every other one safe", () => {
    const { v, legal } = fx("cairnking-p1");
    const s = moveSafety(legal, v.boss);
    expect(s.size).toBe(legal!.moves.length);
    const danger = dangerKeys(v.boss);
    for (const [k, x] of s) expect(x, k).toBe(danger.has(k) ? "danger" : "safe");
    expect([...s.values()].filter((x) => x === "danger").length).toBeGreaterThan(0);
    expect([...s.values()].filter((x) => x === "safe").length).toBeGreaterThan(0);
  });
});

describe("the MOVE cue", () => {
  it("my own hero in a mark: what lands, how hard, how to dodge, and how many lit moves get out", () => {
    const { v, legal } = fx("cairnking-p1");
    const cue = myDanger(v, 0, legal)!;
    expect(cue.head).toBe("MOVE: this lands on its next turn");
    expect(cue.lines[0]).toBe(`Cairnfall: 4 damage (+6 to hit). ${BOSS_RULES.cairnking.specials.cairnfall.dodge}.`);
    expect(cue.safe).toBe([...moveSafety(legal, v.boss).values()].filter((x) => x === "safe").length);
  });
  it("nobody else's, nothing outside a mark, and the entrance says it rises", () => {
    const { v } = fx("cairnking-p1");
    expect(myDanger(v, 2)).toBeUndefined(); // Mara at (8,4): beside the lane
    expect(myDanger(v, undefined)).toBeUndefined();
    expect(myDanger(fx("cairnking-dazed").v, 0)).toBeUndefined(); // no marks
    expect(myDanger(fx("cairnking-coming").v, 0)?.head).toBe("MOVE: it rises here when the round turns");
  });
});

describe("the boss bar", () => {
  it("HP of its party's max, the pips at the floor of 66% and 33%, the round of view.roundLimit", () => {
    const b = bossBar(fx("cairnking-p1").v)!;
    expect(bossMax("cairnking", 3)).toBe(30); // 14 + 8 + 8 (the owner's +8 a hero)
    expect(b).toMatchObject({ name: "The Cairn-King", status: "up", hp: 26, max: 30, phase: 1, round: 11, roundLimit: 30, late: false, line: "Phase 1 of 3" });
    expect(b.pips).toEqual([{ phase: 2, hp: 19, frac: 19 / 30, passed: false }, { phase: 3, hp: 9, frac: 9 / 30, passed: false }]);
    expect(phaseStarts(20)).toEqual([13, 6]); // boss.ts's own example
  });
  it("its effects in words, the phase passed, and late on the clock", () => {
    const p2 = bossBar(fx("cairnking-p2").v)!;
    expect(p2.pips.map((p) => p.passed)).toEqual([true, false]);
    expect(p2.effects).toEqual([{ kind: "cracked", word: "CRACKED", long: "Cracked: its armour is down", turns: 1 }]); // ARENA_EFFECTS' words
    expect(bossBar(fx("cairnking-dazed").v)!.effects[0].word).toBe("DAZED");
    expect(bossBar(fx("bellfounder-p2").v)!.effects[0].word).toBe("RATTLED");
    expect(bossBar(fx("bellfounder-p3").v)!.effects[0].word).toBe("RINGING");
    expect(bossBar(fx("undertow-p3").v)!.effects[0].word).toBe("EXPOSED");
    const late = { ...fx("corvin-p3").v, round: 28 };
    expect(bossBar(late)!.late).toBe(true);
  });
  it("before it stands: no HP, and when it comes", () => {
    expect(bossBar(fx("cairnking-waiting").v)).toMatchObject({ status: "waiting", line: "Comes when the last monster falls", pips: [], roundLimit: 20 });
    expect(bossBar(fx("cairnking-waiting").v)!.hp).toBeUndefined();
    const coming = bossBar(fx("corvin-coming").v)!;
    expect(coming).toMatchObject({ status: "coming", line: "Rises when the round turns" });
    expect(coming.marks[0]).toMatchObject({ kind: "entrance", hurt: "a shove one hex, no damage", when: "when the round turns" });
    expect(bossBar({ ...fx("cairnking-p1").v, boss: undefined })).toBeUndefined();
  });
});

describe("a hex's card, the ground and the props", () => {
  it("a lane hex, its stop, a crash wall, the ground and a prop each say what they are", () => {
    const p1 = fx("cairnking-p1").v.boss;
    expect(hexInfo(p1, offsetToAxial(4, 3))).toMatchObject({ tone: "danger", title: "Cairnfall", lines: [expect.stringMatching(/^4 damage \(\+6 to hit\), at the start of the Cairn-King's next turn\.$/), expect.stringMatching(/^Dodge: /)] });
    expect(hexInfo(p1, offsetToAxial(8, 3))).toMatchObject({ tone: "stop", title: "Cairnfall: IT STOPS HERE" });
    expect(hexInfo(fx("cairnking-p2").v.boss, offsetToAxial(10, 5))?.lines[0]).toMatch(/crashes: the Cairn-King takes 2 and is dazed/);
    expect(hexInfo(p1, offsetToAxial(11, 1))).toBeUndefined();
    const c3 = fx("corvin-p3").v.boss;
    expect(hexInfo(c3, offsetToAxial(4, 4))).toMatchObject({ tone: "ground", lines: ["Burning: 2 damage to step in or end your turn here (1 more of its turns)."] });
    expect(groundCells(c3).map((g) => g.kind).sort()).toEqual(["ash", "ash", "ash", "ash", "burning", "burning"]);
    const b2 = fx("bellfounder-p2").v.boss;
    expect(propCells(b2).map((p) => [p.prop, p.spent])).toEqual([["plate", true], ["plate", false]]);
    expect(hexInfo(b2, offsetToAxial(6, 1))?.lines[0]).toBe("Damper plate: used up");
  });
});

describe("the fixtures follow the contract on the real grids", () => {
  it("every mark's hexes are open floor, every stop is a wall, a pit or the rim, the boss last in the order", () => {
    for (const f of FIXTURES) {
      const v = fixtureView(f);
      const map = ARENA_MAPS[v.map];
      for (const m of v.boss!.marks) {
        for (const h of m.hexes) expect(["floor", "water", "door"], `${f.key} ${m.kind} ${hexKey(h)}`).toContain(tileAt(map, h));
        if (m.stop) expect(["wall", "pit", undefined], `${f.key} stop`).toContain(tileAt(map, m.stop));
        if (m.kind !== "entrance" && v.boss!.unit !== undefined) expect(m.hexes.map(hexKey), `${f.key}: never its own hex`).not.toContain(hexKey(v.units[v.boss!.unit]));
      }
      if (v.boss!.unit !== undefined) expect(v.order.at(-1), f.key).toBe(v.boss!.unit);
      // My hero (whose turn it is) stands in a mark in these, and in no other.
      expect(!!myDanger(v, v.turn?.unit), f.key).toBe(MARKED.includes(f.key));
    }
  });
});
