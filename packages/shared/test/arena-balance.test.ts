// What: arena v2's balance run (docs/HEX-ARENA-SPEC.md "Arena v2", the table there): every map at 1 to 5 heroes, mixed
// parties of the six classes (seats rotate through them with the game number, so each class sits as often as the
// others), each hero played by its class's bot (arena-classes.ts botRule), the monsters by the one monster rule. Prints
// the win rate a map and party size, and each class's damage to monsters, kills and downs a game it played, and the
// win rate of the parties it was in. Skipped unless ARENA_BALANCE is set (a game count a cell, e.g. 400):
//   ARENA_BALANCE=400 npx vitest run test/arena-balance.test.ts   (in packages/shared)
// Why: the owner's band is 70-90% at 4 heroes with the simple bots, and no single class should dominate; the numbers in
// the spec come from this file, not by hand.
// What makes it stale: a class, a roster or a bot rule changed (rerun it and paste the table into the spec).
import { describe, expect, it } from "vitest";
import { ARENA_HEROES, ARENA_MAP_KEYS, ARENA_MAPS, isActive, playBotTurn, startArena, type Draw, type HeroKind } from "../src/index.js";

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

const GAMES = Number(process.env.ARENA_BALANCE ?? 0);

describe.skipIf(!GAMES)("arena v2 balance (ARENA_BALANCE games a cell)", () => {
  it("every map, 1 to 5 heroes, mixed parties of the six classes", () => {
    const sizes = (process.env.ARENA_SIZES ? process.env.ARENA_SIZES.split(",").map(Number) : [1, 2, 3, 4, 5]) as number[];
    const only = process.env.ARENA_CLASSES ? process.env.ARENA_CLASSES.split(",") as HeroKind[] : [...ARENA_HEROES];
    const win: Record<string, number[]> = {};
    type Tally = { seats: number; dealt: number; felled: number; downed: number; wins: number };
    const perClass: Record<HeroKind, Tally> = Object.fromEntries(ARENA_HEROES.map((k) => [k, { seats: 0, dealt: 0, felled: 0, downed: 0, wins: 0 }])) as Record<HeroKind, Tally>;
    const per4: Record<HeroKind, Tally> = Object.fromEntries(ARENA_HEROES.map((k) => [k, { seats: 0, dealt: 0, felled: 0, downed: 0, wins: 0 }])) as Record<HeroKind, Tally>;
    let rounds = 0, timeouts = 0;
    // How often each action fires (every log entry an action makes, counted as it lands; the log keeps only 40), and
    // the Rogue's backstabs and the Knight's blocks.
    const uses: Record<string, number> = {};
    let backstabs = 0, blocks = 0, blockRolls = 0;
    // Card #24: Raise Shield's uptime: of every Knight turn, how many began with its shield up.
    let knightTurns = 0, shieldedTurns = 0;
    let games = 0;
    // 2026-12-09, the Necromancer's report (ticket d-20261209-084536): per party size, win rate with and without one;
    // Borrow Bones skeletons (raised, claws swung and landed, attacks drawn and hits taken: "did we build a pet or just a
    // better decoy"); Raise Ally skeletons (raised, claws swung and landed, turns taken); Life Tap's HP healed.
    const necro: Record<number, { w: number; n: number; wo: number; no: number }> = {};
    const nb = { raised: 0, swings: 0, landed: 0, drawn: 0, taken: 0, guards: 0 };
    const nr = { raised: 0, swings: 0, landed: 0, turns: 0, drawn: 0, taken: 0 };
    let tapHealed = 0, taps = 0, necroGames = 0;
    const paired: Record<number, { w: number; alt: number; n: number }> = {};
    for (const key of ARENA_MAP_KEYS) {
      win[key] = [];
      for (const n of sizes) {
        let w = 0;
        for (let g = 0; g < GAMES; g++) {
          const party = Array.from({ length: n }, (_, i) => ({ kind: only[(g + i) % only.length], name: `H${i}` }));
          const draw = seeded(1000 + 7 * g + n);
          const s = startArena(party, draw, key);
          games++;
          let seen = 0;
          // An area ability counts once (its area entry), never its rolls or heals.
          const AREA = new Set(["burst", "flask", "volley", "circle"]);
          const count = () => {
            for (const e of s.log) {
              if (e.n <= seen) continue;
              const sum = (i: number | undefined) => (i === undefined ? undefined : s.units[i]?.summon?.ability);
              if (e.t === "summon") (e.ability === "bones" ? nb : nr).raised++;
              if (e.t === "attack") {
                const by = sum(e.unit), on = sum(e.target);
                const landed = e.outcome === "hit" || e.outcome === "crit";
                if (by) { const x = by === "bones" ? nb : nr; x.swings++; if (landed) x.landed++; }
                if (on) { const x = on === "bones" ? nb : nr; x.drawn++; if (landed) x.taken++; }
              }
              if (e.t === "wait" && e.action === "guard") nb.guards++;
              if (e.t === "heal" && e.ability === "lifetap") tapHealed += e.amount;
              if (e.t === "ability" && e.ability === "lifetap") taps++;
              if (s.units[(e as { unit?: number }).unit ?? -1]?.summon) { seen = e.n; continue; } // a summon's isn't a hero's use
              seen = e.n;
              if (s.units[(e as { unit?: number }).unit ?? -1]?.side !== "hero") continue;
              const a = (e as { action?: string }).action;
              const ab = (e as { ability?: string }).ability;
              if (a && (e.t === "area" || !ab || !AREA.has(ab))) uses[a] = (uses[a] ?? 0) + 1;
              if (e.t === "attack" && e.behind) backstabs++;
            }
          };
          count();
          for (let guard = 0; s.status === "playing" && guard < 1000; guard++) {
            const before = s.seq;
            const who = s.units[s.order[s.at]];
            if (who?.summon?.ability === "raise") nr.turns++;
            if (who?.kind === "knight") { knightTurns++; if (who.effects?.some((e) => e.kind === "shield")) shieldedTurns++; }
            playBotTurn(s, draw);
            for (const e of s.log) if (e.n >= before && e.t === "attack" && e.block !== undefined) { blockRolls++; if (e.outcome === "blocked") blocks++; }
            count();
          }
          expect(s.status).not.toBe("playing");
          if (s.status === "won") w++;
          const has = party.some((p) => p.kind === "necromancer");
          const x = (necro[n] ??= { w: 0, n: 0, wo: 0, no: 0 });
          if (has) { x.n++; if (s.status === "won") x.w++; necroGames++; } else { x.no++; if (s.status === "won") x.wo++; }
          if (has) {
            // Paired (Ren's balance pass, 12/9): the same game (seed, map, the other seats) with the Necromancer's seat
            // given to another class (the six in turn by game number), so the comparison isn't the rotation's mix.
            const others = ARENA_HEROES.filter((k) => k !== "necromancer");
            const alt = party.map((p) => (p.kind === "necromancer" ? { ...p, kind: others[g % others.length] } : p));
            const d2 = seeded(1000 + 7 * g + n);
            const s2 = startArena(alt, d2, key);
            for (let guard = 0; s2.status === "playing" && guard < 1000; guard++) playBotTurn(s2, d2);
            const y = (paired[n] ??= { w: 0, alt: 0, n: 0 });
            y.n++; if (s.status === "won") y.w++; if (s2.status === "won") y.alt++;
          }
          if (s.reason === "time") timeouts++;
          rounds += s.round;
          s.units.forEach((u) => {
            if (u.side !== "hero" || u.summon) return;
            for (const t of n === 4 ? [perClass[u.kind as HeroKind], per4[u.kind as HeroKind]] : [perClass[u.kind as HeroKind]]) {
              t.seats++; t.dealt += u.dealt; t.felled += u.felled; t.downed += u.down ? 1 : 0; t.wins += s.status === "won" ? 1 : 0;
            }
            void isActive;
          });
        }
        win[key].push(w / GAMES);
      }
    }
    const pct = (x: number) => `${Math.round(100 * x)}%`;
    const out: string[] = [];
    out.push(`| Map | ${sizes.map((n) => `${n} hero${n > 1 ? "es" : ""}`).join(" | ")} |`);
    out.push(`|---|${sizes.map(() => "---").join("|")}|`);
    for (const key of ARENA_MAP_KEYS) out.push(`| ${ARENA_MAPS[key].name} | ${win[key].map(pct).join(" | ")} |`);
    const table = (title: string, t: Record<HeroKind, Tally>) => {
      out.push("", title, "", "| Class | Seats | Damage to monsters a game | Kills a game | Downed | Its parties won |", "|---|---|---|---|---|---|");
      for (const k of only) {
        const x = t[k];
        out.push(`| ${k} | ${x.seats} | ${(x.dealt / x.seats).toFixed(1)} | ${(x.felled / x.seats).toFixed(2)} | ${pct(x.downed / x.seats)} | ${pct(x.wins / x.seats)} |`);
      }
    };
    table("Every party size:", perClass);
    table("4 heroes:", per4);
    out.push("", "Uses a game (heroes' actions, every party size; an area counts once):", "", Object.entries(uses).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${(v / games).toFixed(2)}`).join(" · "));
    out.push("", `Backstabs ${(backstabs / games).toFixed(2)} a game; shield rolls ${(blockRolls / games).toFixed(2)} a game, ${blockRolls ? Math.round((100 * blocks) / blockRolls) : 0}% blocked; the Knight's shield was up at the start of ${knightTurns ? Math.round((100 * shieldedTurns) / knightTurns) : 0}% of its turns.`);
    out.push("", `${GAMES} games a cell; ${timeouts} ended on time; ${(rounds / (GAMES * sizes.length * ARENA_MAP_KEYS.length)).toFixed(1)} rounds a game on average.`);
    out.push("", "The Necromancer (every map): the heroes won, parties with one vs without:", "", "| Heroes | With a Necromancer | Without |", "|---|---|---|");
    for (const n of sizes) { const x = necro[n]; if (x) out.push(`| ${n} | ${x.n ? pct(x.w / x.n) : "-"} (${x.n} games) | ${x.no ? pct(x.wo / x.no) : "-"} (${x.no} games) |`); }
    out.push("", "Paired (the same games, the Necromancer's seat given to another class instead):", "", "| Heroes | With the Necromancer | Another class in its seat | Difference |", "|---|---|---|---|");
    for (const n of sizes) { const y = paired[n]; if (y) out.push(`| ${n} | ${pct(y.w / y.n)} | ${pct(y.alt / y.n)} | ${Math.round(100 * (y.w - y.alt) / y.n)} points (${y.n} games) |`); }
    const per = (v: number) => (necroGames ? (v / necroGames).toFixed(2) : "0");
    out.push("", `Borrow Bones skeletons: ${nb.raised} raised (${per(nb.raised)} a Necromancer game); claws ${nb.swings} swung, ${nb.landed} landed; ${nb.guards} activations guarded (nobody next to it); attacks drawn ${nb.drawn}, hits taken ${nb.taken}.`);
    out.push(`Raise Ally skeletons: ${nr.raised} raised (${per(nr.raised)} a Necromancer game); claws ${nr.swings} swung, ${nr.landed} landed; ${nr.turns} turns taken (${nr.raised ? (nr.turns / nr.raised).toFixed(2) : 0} a skeleton); attacks drawn ${nr.drawn}, hits taken ${nr.taken}.`);
    out.push(`Life Tap: ${taps} taps, ${tapHealed} HP healed (${per(tapHealed)} HP a Necromancer game, ${per(taps)} taps).`);
    console.log(out.join("\n"));
  }, 3_600_000);
});
