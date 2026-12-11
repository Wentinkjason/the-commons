// What: the arena's SOLO balance run: every class alone on every map (the 1-hero roster), played by its class's bot,
// the monsters by the one monster rule. Prints, a class and map: the win rate, the rounds a game, the HP left on a win;
// then a class (every map pooled): monster attacks taken a round, how many landed, blocked by Raise Shield, the damage
// taken and dealt a round, self-heals, the shield's uptime; then the damage a cast of every damaging action (to monsters,
// and to heroes: Fire Flask's friendly fire). Optional Knight ablations (ARENA_SOLO_ABLATE=1) rerun the Knight with one
// number changed at a time, to name what carries it. Skipped unless ARENA_SOLO is set (games a cell, e.g. 400):
//   ARENA_SOLO=400 npx vitest run test/arena-solo.test.ts   (in packages/shared)
// Why: the owner (12/10, after playing it): "a knight can clear solo every single arena by itself with no trouble". The
// v2 bands are per party size with the classes rotated through the seats (arena-balance.test.ts), so a class alone was
// never measured; this is that measure.
// What makes it stale: a class, a roster, a monster or a bot rule changed (rerun it).
import { describe, expect, it } from "vitest";
import { ARENA_EFFECTS, ARENA_HEROES, ARENA_MAP_KEYS, ARENA_MAPS, HERO_CLASSES, playBotTurn, startArena, statsOf, type Draw, type HeroKind } from "../src/index.js";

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

const GAMES = Number(process.env.ARENA_SOLO ?? 0);

interface Cell { n: number; w: number; rounds: number; hpWin: number; time: number }
interface Body { games: number; rounds: number; swings: number; landed: number; blocked: number; taken: number; dealt: number; selfHeal: number; turns: number; shielded: number }
interface Cast { casts: number; toMon: number; toHero: number; rolls: number; hits: number }

function run(kinds: readonly HeroKind[]) {
  const cells: Record<string, Cell> = {};
  const bodies: Record<string, Body> = {};
  const casts: Record<string, Cast> = {};
  for (const kind of kinds) {
    const b: Body = (bodies[kind] = { games: 0, rounds: 0, swings: 0, landed: 0, blocked: 0, taken: 0, dealt: 0, selfHeal: 0, turns: 0, shielded: 0 });
    for (const key of ARENA_MAP_KEYS) {
      const c: Cell = (cells[`${kind}|${key}`] = { n: 0, w: 0, rounds: 0, hpWin: 0, time: 0 });
      for (let g = 0; g < GAMES; g++) {
        const draw = seeded(50_000 + 7 * g);
        const s = startArena([{ kind, name: "H0" }], draw, key);
        let seen = 0;
        const count = () => {
          const first = s.log[0]?.n ?? 0;
          if (first > seen + 1) throw new Error(`log gap: ${seen} -> ${first}`);
          for (const e of s.log) {
            if (e.n <= seen) continue;
            seen = e.n;
            const by = (e as { unit?: number }).unit;
            if (e.t === "attack") {
              const a = s.units[e.unit], t = s.units[e.target];
              if (a.side === "monster" && t.side === "hero" && !t.summon) {
                b.swings++;
                if (e.outcome === "hit" || e.outcome === "crit") { b.landed++; b.taken += e.amount; }
                if (e.outcome === "blocked") b.blocked++;
              }
              if (a.side === "hero" && !a.summon) {
                const k = e.ability ?? e.action ?? "attack";
                const x = (casts[k] ??= { casts: 0, toMon: 0, toHero: 0, rolls: 0, hits: 0 });
                if (!(e.ability && ["burst", "flask", "volley"].includes(e.ability))) x.casts++;
                x.rolls++;
                if (e.outcome === "hit" || e.outcome === "crit") x.hits++;
                if (t.side === "monster") x.toMon += e.amount; else x.toHero += e.amount;
              }
            }
            if (e.t === "area" && s.units[e.unit]?.side === "hero") {
              const x = (casts[e.ability] ??= { casts: 0, toMon: 0, toHero: 0, rolls: 0, hits: 0 });
              if (e.ability !== "circle") x.casts++;
            }
            if (e.t === "heal" && by !== undefined && s.units[by]?.side === "hero" && e.target === 0) b.selfHeal += e.amount;
          }
        };
        count();
        for (let guard = 0; s.status === "playing" && guard < 1000; guard++) {
          const who = s.units[s.order[s.at]];
          if (who && who.side === "hero" && !who.summon) { b.turns++; if (who.effects?.some((e) => e.kind === "shield")) b.shielded++; }
          playBotTurn(s, draw);
          count();
        }
        expect(s.status).not.toBe("playing");
        c.n++; b.games++; c.rounds += s.round; b.rounds += s.round;
        b.dealt += s.units[0].dealt;
        if (s.status === "won") { c.w++; c.hpWin += s.units[0].hp; }
        if (s.reason === "time") c.time++;
      }
    }
  }
  return { cells, bodies, casts };
}

const pct = (x: number) => `${Math.round(100 * x)}%`;

function report(title: string, kinds: readonly HeroKind[], r: ReturnType<typeof run>, out: string[]) {
  out.push("", `## ${title}`, "", `Win % / rounds a game / HP left on a win (${GAMES} games a cell):`, "");
  out.push(`| Class | ${ARENA_MAP_KEYS.map((k) => ARENA_MAPS[k].name).join(" | ")} | All maps |`);
  out.push(`|---|${ARENA_MAP_KEYS.map(() => "---").join("|")}|---|`);
  for (const kind of kinds) {
    const cs = ARENA_MAP_KEYS.map((k) => r.cells[`${kind}|${k}`]);
    const tot = cs.reduce((a, c) => ({ n: a.n + c.n, w: a.w + c.w, rounds: a.rounds + c.rounds, hpWin: a.hpWin + c.hpWin, time: a.time + c.time }), { n: 0, w: 0, rounds: 0, hpWin: 0, time: 0 });
    const f = (c: Cell) => `${pct(c.w / c.n)} / ${(c.rounds / c.n).toFixed(1)} / ${c.w ? (c.hpWin / c.w).toFixed(1) : "-"}`;
    out.push(`| ${kind} (${statsOf({ kind }).hp} HP) | ${cs.map(f).join(" | ")} | ${f(tot)} |`);
  }
  out.push("", "Per class, every map pooled (a round = one of the hero's own turns):", "");
  out.push("| Class | Monster swings at it a round | Landed | Blocked | Damage taken a round | Damage dealt a round | Self-heal a game | Shield up at turn start |");
  out.push("|---|---|---|---|---|---|---|---|");
  for (const kind of kinds) {
    const b = r.bodies[kind];
    out.push(`| ${kind} | ${(b.swings / b.turns).toFixed(2)} | ${pct(b.landed / b.swings)} | ${pct(b.blocked / b.swings)} | ${(b.taken / b.turns).toFixed(2)} | ${(b.dealt / b.turns).toFixed(2)} | ${(b.selfHeal / b.games).toFixed(1)} | ${b.shielded ? pct(b.shielded / b.turns) : "-"} |`);
  }
}

describe.skipIf(!GAMES)("arena solo balance (ARENA_SOLO games a cell)", () => {
  it("every class alone on every map", () => {
    const out: string[] = [];
    const all = process.env.ARENA_CLASSES ? process.env.ARENA_CLASSES.split(",") as HeroKind[] : [...ARENA_HEROES];
    const base = run(all);
    report("Every class, solo, as shipped", all, base, out);
    out.push("", "Damage a cast (solo, every map; an area cast counts once, its rolls each):", "", "| Action | Casts | Rolls a cast | Landed | To monsters a cast | To heroes a cast |", "|---|---|---|---|---|---|");
    for (const [k, x] of Object.entries(base.casts).sort((a, b) => b[1].toMon / b[1].casts - a[1].toMon / a[1].casts)) {
      out.push(`| ${k} | ${x.casts} | ${(x.rolls / x.casts).toFixed(2)} | ${pct(x.hits / x.rolls)} | ${(x.toMon / x.casts).toFixed(2)} | ${(x.toHero / x.casts).toFixed(2)} |`);
    }
    if (process.env.ARENA_SOLO_ABLATE || process.env.ARENA_SOLO_EXTRA) {
      // One number at a time, put back after (the stats and the shield effect are plain objects under a shallow freeze).
      const st = HERO_CLASSES.knight.stats as { -readonly [K in keyof typeof HERO_CLASSES.knight.stats]: (typeof HERO_CLASSES.knight.stats)[K] };
      const shield = ARENA_EFFECTS.shield as { block?: number };
      // Second Wind's nums object is shared with ARENA_ABILITIES' copy (a shallow spread), so 1d1 - 1 heals 0.
      const sw = HERO_CLASSES.knight.abilities.find((a) => a.key === "secondwind")!.nums as Record<string, number>;
      const tries: [string, () => () => void][] = [
        ...(process.env.ARENA_SOLO_ABLATE ? [
        ["no Raise Shield block (block 99)", () => { const o = shield.block; shield.block = 99; return () => { shield.block = o; }; }],
        [`defence ${st.defense} -> 13`, () => { const o = st.defense; st.defense = 13; return () => { st.defense = o; }; }],
        [`defence ${st.defense} -> 12`, () => { const o = st.defense; st.defense = 12; return () => { st.defense = o; }; }],
        [`HP ${st.hp} -> 14`, () => { const o = st.hp; st.hp = 14; return () => { st.hp = o; }; }],
        ["damage 5 -> 4", () => { const o = st.damage; st.damage = 4; return () => { st.damage = o; }; }],
        ["no Second Wind (heals 0)", () => { const o = { ...sw }; sw.die = 1; sw.plus = -1; return () => { sw.die = o.die; sw.plus = o.plus; }; }],
        ] as [string, () => () => void][] : []),
        ...(process.env.ARENA_SOLO_EXTRA ? JSON.parse(process.env.ARENA_SOLO_EXTRA) as [string, Record<string, number>][] : []).map(([label, set]) => [label, () => {
          const old: Record<string, number> = {};
          for (const [k, v] of Object.entries(set)) {
            if (k === "block") { old[k] = shield.block!; shield.block = v; } else if (k.startsWith("sw.")) { old[k] = sw[k.slice(3)]; sw[k.slice(3)] = v; } else { old[k] = (st as unknown as Record<string, number>)[k]; (st as unknown as Record<string, number>)[k] = v; }
          }
          return () => { for (const [k, v] of Object.entries(old)) { if (k === "block") shield.block = v; else if (k.startsWith("sw.")) sw[k.slice(3)] = v; else (st as unknown as Record<string, number>)[k] = v; } };
        }] as [string, () => () => void]),
      ];
      for (const [label, set] of tries) {
        const undo = set();
        try { report(`Knight, ${label}`, ["knight"], run(["knight"]), out); } finally { undo(); }
      }
    }
    if (process.env.ARENA_SOLO_PARTY) {
      // The damage a cast in mixed parties of 2 to 5 (the balance run's rotation and seeds), where Fire Flask can catch heroes.
      const casts: Record<string, Cast> = {};
      for (const key of ARENA_MAP_KEYS) for (const n of [2, 3, 4, 5]) for (let g = 0; g < GAMES; g++) {
        const party = Array.from({ length: n }, (_, i) => ({ kind: ARENA_HEROES[(g + i) % ARENA_HEROES.length], name: `H${i}` }));
        const draw = seeded(1000 + 7 * g + n);
        const s = startArena(party, draw, key);
        let seen = 0;
        const count = () => {
          const first = s.log[0]?.n ?? 0;
          if (first > seen + 1) throw new Error(`log gap: ${seen} -> ${first}`);
          for (const e of s.log) {
            if (e.n <= seen) continue;
            seen = e.n;
            if (e.t === "area" && s.units[e.unit]?.side === "hero" && e.ability !== "circle") (casts[e.ability] ??= { casts: 0, toMon: 0, toHero: 0, rolls: 0, hits: 0 }).casts++;
            if (e.t !== "attack") continue;
            const a = s.units[e.unit], t = s.units[e.target];
            if (a.side !== "hero" || a.summon) continue;
            const k = e.ability ?? e.action ?? "attack";
            const x = (casts[k] ??= { casts: 0, toMon: 0, toHero: 0, rolls: 0, hits: 0 });
            if (!(e.ability && ["burst", "flask", "volley"].includes(e.ability))) x.casts++;
            x.rolls++;
            if (e.outcome === "hit" || e.outcome === "crit") x.hits++;
            if (t.side === "monster") x.toMon += e.amount; else x.toHero += e.amount;
          }
        };
        count();
        for (let guard = 0; s.status === "playing" && guard < 1000; guard++) { playBotTurn(s, draw); count(); }
      }
      out.push("", `Damage a cast, mixed parties of 2 to 5 (${GAMES} games a map and size):`, "", "| Action | Casts | Rolls a cast | Landed | To monsters a cast | To heroes a cast |", "|---|---|---|---|---|---|");
      for (const [k, x] of Object.entries(casts).sort((a, b) => b[1].toMon / b[1].casts - a[1].toMon / a[1].casts)) {
        out.push(`| ${k} | ${x.casts} | ${(x.rolls / x.casts).toFixed(2)} | ${pct(x.hits / x.rolls)} | ${(x.toMon / x.casts).toFixed(2)} | ${(x.toHero / x.casts).toFixed(2)} |`);
      }
    }
    console.log(out.join("\n"));
  }, 3_600_000);
});
