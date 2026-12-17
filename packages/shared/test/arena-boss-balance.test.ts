// What: the bosses' balance run (card #8): seeded bot games on a boss's map for 1 to 5 heroes, mixed parties (seats rotate
// through the classes, as in arena-balance.test.ts), each seed played twice, without the boss and with it. Prints, for
// each party size: the win rate without and with; how often the boss was met and beaten once met; how the party stood as
// it was coming (heroes up, their HP share); the same seeds with the breather (a trial, off in the game: every standing
// hero gets back half its missing HP as the boss is coming); the rounds it stood
// before it fell, beside its design's target; what beat the party; its marks and how many hit; and the solo games by
// class. Skipped unless ARENA_BOSS_BALANCE is set (games a cell). ARENA_BOSS picks the bosses (a kind, several with
// commas, or "all"; default the Cairn-King); ARENA_SIZES the party sizes:
//   ARENA_BOSS_BALANCE=400 ARENA_BOSS=cairnking npx vitest run test/arena-boss-balance.test.ts   (in packages/shared)
// Why the same seeds each time: the dice are the same until the last regular falls, so the difference is the boss's own.
// How to tell it works: the "without" column is the map's own rate with no boss (arena-balance.test.ts).
// What makes it stale: a boss's numbers, a class, a roster or a bot rule changed (run it again).
import { describe, expect, it } from "vitest";
import {
  ARENA_BOSSES, ARENA_HEROES, BOSS_RULES, isActive, isBossKind, playBotTurn, startArena, statsOf, type ArenaLogEntry, type BossKind, type Draw, type HeroKind,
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

/** Each design's own kill-time targets, rounds after it rises, for 1 to 5 heroes (its doc's table, latest revision). */
const TARGETS: Record<BossKind, readonly string[]> = {
  cairnking: ["5-7 (melee)", "7-8", "6-7", "6", "5-6"],
  undertow: ["7-9", "6-7", "5-6", "4-5", "none given"],
  conductor: ["8-10", "6-8", "5-7", "5-6", "none given"],
  bellfounder: ["8-10", "6-7", "5-6", "4-5", "none given"],
  corvin: ["8-9", "6", "5-6", "5", "5"],
};

interface Game { /** As it was coming: heroes standing, and their mean share of their own full HP (after the breather, in a run with one). */ up?: number; share?: number; won: boolean; met: boolean; stood?: number; reason: string; downs: number; downsAfter: number; marks: number; marksHit: number; crashes: number }

/** One seeded game to its end. Every log entry is seen as it lands (the log keeps 40). */
function play(kind: BossKind, party: readonly HeroKind[], seed: number, boss: boolean, breather = false): Game {
  const draw = seeded(seed);
  const s = startArena(party.map((k, i) => ({ kind: k, name: `H${i}` })), draw, BOSS_RULES[kind].map, { boss, breather });
  const g: Game = { won: false, met: false, reason: "", downs: 0, downsAfter: 0, marks: 0, marksHit: 0, crashes: 0 };
  let seen = 0;
  let rose: number | undefined;
  let landing = false; // since the last `land`, before anything else of the boss's: a roll that hit counts for that mark
  const read = (e: ArenaLogEntry) => {
    const hero = (i: number) => s.units[i].side === "hero" && !s.units[i].summon;
    if (e.t === "boss" && e.beat === "coming") {
      const up = s.units.filter((u, i) => hero(i) && isActive(u));
      g.up = up.length;
      g.share = up.length ? up.reduce((t, u) => t + u.hp / statsOf(u).hp, 0) / up.length : 0;
    }
    if (e.t === "boss" && e.beat === "rise") { g.met = true; rose = e.round; }
    if (e.t === "down" && hero(e.unit)) { g.downs++; if (rose !== undefined) g.downsAfter++; }
    if (e.t === "land") { g.marks++; landing = true; }
    const special = (e.t === "attack" && e.unit === s.boss?.unit && e.ability && (e.outcome === "hit" || e.outcome === "crit"))
      || (e.t === "harm" && e.by === s.boss?.unit && e.by !== undefined && e.amount > 0);
    if (special && landing) { g.marksHit++; landing = false; }
    if (e.t === "harm" && e.cause === "the crash") g.crashes++;
  };
  const collect = () => { for (const e of s.log) if (e.n > seen) { seen = e.n; read(e); } };
  collect();
  for (let k = 0; k < 2000 && s.status === "playing"; k++) { playBotTurn(s, draw); collect(); }
  if (s.status === "playing") throw new Error(`${kind} seed ${seed}: never ended`);
  g.won = s.status === "won";
  g.reason = s.reason ?? "";
  if (rose !== undefined) g.stood = s.round - rose + 1;
  return g;
}

const GAMES = Number(process.env.ARENA_BOSS_BALANCE ?? 0);
const asked = (process.env.ARENA_BOSS ?? "cairnking").split(",").map((x) => x.trim());
const KINDS: BossKind[] = asked[0] === "all" ? [...ARENA_BOSSES] : asked.filter(isBossKind);
const SIZES = (process.env.ARENA_SIZES ?? "1,2,3,4,5").split(",").map(Number);

const pct = (n: number, of: number) => (of ? `${Math.round((100 * n) / of)}%` : "n/a");
const mean = (xs: number[]) => (xs.length ? (xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(1) : "n/a");
const share = (gs: Game[]) => (gs.length ? `${Math.round((100 * gs.reduce((t, x) => t + x.share!, 0)) / gs.length)}%` : "n/a");
const stoodOf = (gs: Game[]) => gs.map((x) => x.stood!);
const quart = (xs: number[], q: number) => xs.slice().sort((a, b) => a - b)[Math.floor((xs.length - 1) * q)];

describe("the bosses' balance", () => {
  it("the sim knows every boss, and a game with one differs only from its coming on", () => {
    expect(Object.keys(TARGETS).sort()).toEqual([...ARENA_BOSSES].sort());
    expect(KINDS.length, `ARENA_BOSS must name bosses: ${ARENA_BOSSES.join(", ")}, or all`).toBeGreaterThan(0);
    for (const kind of ARENA_BOSSES) {
      const party = ARENA_HEROES.slice(0, 4);
      const without = play(kind, party, 7, false), withIt = play(kind, party, 7, true);
      expect(without.met).toBe(false);
      expect(withIt.met, kind).toBe(without.won); // it comes exactly when the map without it would have been won
    }
  });

  it.skipIf(!GAMES).each(KINDS)("%s: with and without, 1 to 5 heroes (ARENA_BOSS_BALANCE games a cell)", (kind) => {
    const rows: string[] = [];
    const solo: string[] = [];
    const rest: string[] = [];
    for (const n of SIZES) {
      const a: Game[] = [], b: Game[] = [], c: Game[] = [];
      const byClass = new Map<HeroKind, Game[]>();
      for (let g = 0; g < GAMES; g++) {
        const party = Array.from({ length: n }, (_, i) => ARENA_HEROES[(g + i) % ARENA_HEROES.length]);
        const seed = 1000 + 7 * g + n;
        a.push(play(kind, party, seed, false));
        const w = play(kind, party, seed, true);
        b.push(w);
        c.push(play(kind, party, seed, true, true));
        if (n === 1) byClass.set(party[0], [...(byClass.get(party[0]) ?? []), w]);
      }
      const met = b.filter((x) => x.met), won = b.filter((x) => x.won);
      const wonC = c.filter((x) => x.won), metC = c.filter((x) => x.met);
      rest.push(`| ${n} | ${pct(met.length, GAMES)} | ${mean(met.map((x) => x.up!))} | ${share(met)} | ${share(metC)} | ${pct(won.length, met.length)} | ${pct(wonC.length, metC.length)} | `
        + `${pct(a.filter((x) => x.won).length, GAMES)} | ${pct(won.length, GAMES)} | ${pct(wonC.length, GAMES)} | ${mean(stoodOf(won))} | ${mean(stoodOf(wonC))} |`);
      const stood = won.map((x) => x.stood!);
      const marks = b.reduce((t, x) => t + x.marks, 0), hits = b.reduce((t, x) => t + x.marksHit, 0);
      rows.push(`| ${n} | ${pct(a.filter((x) => x.won).length, GAMES)} | ${pct(won.length, GAMES)} | ${pct(met.length, GAMES)} | ${pct(won.length, met.length)} | `
        + `${mean(stood)} (${quart(stood, 0.25) ?? "-"}-${quart(stood, 0.75) ?? "-"}) | ${TARGETS[kind][n - 1]} | ${pct(met.filter((x) => x.reason === "fallen").length, met.length)} / ${pct(met.filter((x) => x.reason === "time").length, met.length)} | `
        + `${mean(met.map((x) => x.downsAfter))} | ${mean(met.map((x) => x.marks))} | ${pct(hits, marks)} | ${mean(met.map((x) => x.crashes))} |`);
      for (const [k, gs] of byClass) {
        const m = gs.filter((x) => x.met), w = gs.filter((x) => x.won);
        solo.push(`| ${k} | ${gs.length} | ${pct(m.length, gs.length)} | ${pct(w.length, gs.length)} | ${pct(w.length, m.length)} | ${mean(w.map((x) => x.stood!))} |`);
      }
    }
    // eslint-disable-next-line no-console
    console.log([
      `${BOSS_RULES[kind].kind}, ${GAMES} games a size, the same seeds with and without the boss`,
      "| heroes | won without | won with | met the boss | beat it once met | rounds it stood, wins: mean (middle half) | design's target | once met, lost: all down / out of time | heroes down after it rose | marks a game | marks that hit | crashes a game |",
      "|---|---|---|---|---|---|---|---|---|---|---|---|", ...rows,
      "", "As the boss was coming, and the same seeds with the breather (a trial, off in the game):",
      "| heroes | met the boss | heroes standing then | their HP share | after the breather | beat it once met | with the breather | won, no boss | won, boss | won, boss and breather | rounds it stood (wins) | with the breather |",
      "|---|---|---|---|---|---|---|---|---|---|---|---|", ...rest,
      ...(solo.length ? ["", "Solo, by class:", "| class | games | met the boss | won | beat it once met | rounds it stood (wins) |", "|---|---|---|---|---|---|", ...solo] : []),
    ].join("\n"));
  }, 3_600_000);
});
