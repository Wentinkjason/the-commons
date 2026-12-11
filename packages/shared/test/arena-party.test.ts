// What: the arena's party-size difficulty run (2026-12-11, the owner: "I don't think the HP pools are large enough
// because the games are trivial... the scariest thing that ever happens is one person might get close to dying"). Every
// map at 1 to 5 heroes, mixed parties of the eight classes (seats rotate with the game number), each hero its class's
// bot; and each class alone on every map. Prints, a party size: the win rate, and the share of WINS in which any hero
// went down (the "was it ever scary" number); then each class's solo win rate. Skipped unless ARENA_PARTY is set (games
// a map and party size, and a class and map for the solo rows):
//   ARENA_PARTY=200 npx vitest run test/arena-party.test.ts   (in packages/shared)
// Why: the scaling rule (maps.ts PARTY_SCALING) is tuned against these numbers: solo as before, full parties near 60%
// with a hero down in most wins. What makes it stale: a class, a roster, a monster, a bot rule or the scaling changed.
import { describe, expect, it } from "vitest";
import { ARENA_HEROES, ARENA_MAP_KEYS, playBotTurn, startArena, type ArenaState, type Draw, type HeroKind } from "../src/index.js";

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

const GAMES = Number(process.env.ARENA_PARTY ?? 0);

/** A hero went down at any point (a resurrected one stood again, so the log is read, not the end state). */
const anyHeroDown = (s: ArenaState, downs: Set<number>) => downs.size > 0 || s.units.some((u) => u.side === "hero" && !u.summon && u.down);

function play(kinds: readonly HeroKind[], seed: number, key: (typeof ARENA_MAP_KEYS)[number]) {
  const draw = seeded(seed);
  const s = startArena(kinds.map((kind, i) => ({ kind, name: `H${i}` })), draw, key);
  const downs = new Set<number>();
  const look = () => { for (const e of s.log) if (e.t === "down" && s.units[e.unit]?.side === "hero" && !s.units[e.unit].summon) downs.add(e.unit); };
  look();
  for (let guard = 0; s.status === "playing" && guard < 1000; guard++) { playBotTurn(s, draw); look(); }
  expect(s.status).not.toBe("playing");
  return { won: s.status === "won", down: anyHeroDown(s, downs), rounds: s.round, time: s.reason === "time" };
}

describe.skipIf(!GAMES)("arena party-size difficulty (ARENA_PARTY games a cell)", () => {
  it("win rate and wins with a hero down a party size; each class alone", () => {
    const sizes = process.env.ARENA_SIZES ? process.env.ARENA_SIZES.split(",").map(Number) : [1, 2, 3, 4, 5];
    const pct = (x: number) => `${Math.round(100 * x)}%`;
    const out: string[] = [`${GAMES} games a map and party size (five maps):`, "", "| Heroes | Won | Wins with a hero down | Rounds | On time |", "|---|---|---|---|---|"];
    const perMap: string[] = ["", "| Map | " + sizes.map((n) => `${n}`).join(" | ") + " |", "|---|" + sizes.map(() => "---").join("|") + "|"];
    const mapRows: Record<string, string[]> = {};
    for (const n of sizes) {
      let w = 0, wd = 0, games = 0, rounds = 0, time = 0;
      for (const key of ARENA_MAP_KEYS) {
        let mw = 0;
        for (let g = 0; g < GAMES; g++) {
          const kinds = Array.from({ length: n }, (_, i) => ARENA_HEROES[(g + i) % ARENA_HEROES.length]);
          const r = play(kinds, 1000 + 7 * g + n, key);
          games++; rounds += r.rounds; if (r.time) time++;
          if (r.won) { w++; mw++; if (r.down) wd++; }
        }
        (mapRows[key] ??= []).push(pct(mw / GAMES));
      }
      out.push(`| ${n} | ${pct(w / games)} | ${w ? pct(wd / w) : "-"} | ${(rounds / games).toFixed(1)} | ${time} |`);
    }
    for (const key of ARENA_MAP_KEYS) perMap.push(`| ${key} | ${mapRows[key].join(" | ")} |`);
    out.push(...perMap);
    if (sizes.includes(1)) {
      out.push("", "Each class alone (every map):", "", "| Class | Won | " + ARENA_MAP_KEYS.join(" | ") + " |", "|---|---|" + ARENA_MAP_KEYS.map(() => "---").join("|") + "|");
      for (const kind of ARENA_HEROES) {
        let w = 0;
        const cells: string[] = [];
        for (const key of ARENA_MAP_KEYS) {
          let mw = 0;
          for (let g = 0; g < GAMES; g++) if (play([kind], 50_000 + 7 * g, key).won) mw++;
          w += mw; cells.push(pct(mw / GAMES));
        }
        out.push(`| ${kind} | ${pct(w / (GAMES * ARENA_MAP_KEYS.length))} | ${cells.join(" | ")} |`);
      }
    }
    console.log(out.join("\n"));
  }, 3_600_000);
});
