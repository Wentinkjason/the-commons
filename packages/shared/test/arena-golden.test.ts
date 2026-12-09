// What: the arena engine's golden record. Seeded games on every map (bots play the heroes, the monster rule the
// monsters) for a fixed number of hero turns, and at every step: the agent-facing text (arenaText, a hash of each, the
// first and last in full), every log entry as it lands (its shape and its words), the stored lines it makes
// (arenaLineSystems), the legal options, the view; plus the refusals, a hero leaving, END, and the module's export
// names. Snapshotted in __snapshots__/arena-golden.test.ts.snap.
// Why: the 2026-12-07 split of src/arena.ts into src/arena/ (a pure refactor, owner's "Yes" for the weekly patch,
// before boss phases and campaigns land on it) must not change a byte an agent reads, an event's shape, or the order
// the dice are drawn in. The snapshot was captured on the single file BEFORE the split and asserted after it.
// How to tell it works: `npx vitest run test/arena-golden.test.ts` (in packages/shared). A red here after an engine
// change that MEANS to change the output: read the diff, then `-u` it on purpose.
// What makes it stale: any deliberate rule, roster, text or log change (update the snapshot in the same commit).
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import * as arena from "../src/arena.js";
import {
  ARENA_HEROES, ARENA_MAP_KEYS, actHero, arenaLineSystems, arenaText, arenaView, currentUnit, endArena, exitHeroes,
  legalFor, logWords, monsterPlan, moveHero, playBotTurn, startArena, stateOfView,
  type ArenaLogEntry, type ArenaState, type Draw,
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

/** A draw that records every n it was asked for (the dice call order). */
function recording(d: Draw, calls: number[]): Draw {
  return (n) => { calls.push(n); return d(n); };
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
// The six classes the record was taken with (2026-12-07); a class added since (the Necromancer, 12/9) has its own tests.
const V2_HEROES = ARENA_HEROES.slice(0, 6);
const NAMES = ["Mara", "Scout \"the quiet\"", "Bo\nline", "Sol", "Pip‮evil"];

function game(key: (typeof ARENA_MAP_KEYS)[number], size: number, seed: number, offset: number, steps: number) {
  const calls: number[] = [];
  const draw = recording(seeded(seed), calls);
  const party = Array.from({ length: size }, (_, i) => ({
    kind: V2_HEROES[(offset + i) % V2_HEROES.length], name: NAMES[i],
    ...(i % 2 === 0 ? { member: { type: "person" as const, id: `p${i}` } } : {}),
  }));
  const s = startArena(party, draw, key);
  const entries: ArenaLogEntry[] = [];
  const words: string[] = [];
  const lines: unknown[] = [];
  let seen = 0;
  const collect = () => {
    const added = s.log.filter((e) => e.n > seen);
    if (added.length) seen = added.at(-1)!.n;
    entries.push(...added.map((e) => ({ ...e })));
    words.push(...added.map((e) => logWords(s, e)));
    lines.push(...arenaLineSystems("t1", "a1", s, added));
  };
  collect();
  const texts: string[] = [arenaText(s, 1, 0)];
  const legals: unknown[] = [legalFor(s)];
  const plans: unknown[] = [];
  for (let k = 0; k < steps && s.status === "playing"; k++) {
    plans.push(s.units.map((u, i) => (u.side === "monster" && !u.down ? monsterPlan(s, i) : null)));
    playBotTurn(s, draw);
    collect();
    texts.push(arenaText(s, k + 2, currentUnit(s)));
    legals.push(legalFor(s));
  }
  const view = arenaView(s, { id: "a1", turnNumber: 9, startedBy: { type: "person", id: "p0" }, startedAt: "2026-12-07T00:00:00Z" });
  return {
    s, draw, calls,
    record: {
      key, size, seed, status: s.status, round: s.round, turns: s.turns,
      firstText: texts[0], lastText: texts.at(-1), textHashes: texts.map(sha),
      // Full samples to read, hashes of the whole (a hash's input is JSON.stringify: key order counts too).
      entriesHead: entries.slice(0, 16), entriesHash: sha(JSON.stringify(entries)), entryCount: entries.length,
      wordsHash: sha(JSON.stringify(words)), wordsTail: words.slice(-8),
      linesHead: lines.slice(0, 6), linesHash: sha(JSON.stringify(lines)), lineCount: lines.length,
      legalHash: sha(JSON.stringify(legals)), planHash: sha(JSON.stringify(plans)),
      viewHash: sha(JSON.stringify(view)), viewTextHash: sha(arenaText(stateOfView(view), 9)),
      drawCalls: calls.length, drawHash: sha(calls.join(",")),
    },
  };
}

describe("arena golden record (byte-identical across the 2026-12-07 split)", () => {
  it("exports the same names", () => {
    expect(Object.keys(arena).sort()).toMatchSnapshot();
  });

  for (const [i, key] of ARENA_MAP_KEYS.entries()) {
    it(`a seeded bot game on ${key}, 5 heroes`, () => {
      expect(game(key, 5, 4242 + i, i, 60).record).toMatchSnapshot();
    });
    it(`a seeded bot game on ${key}, ${(i % 4) + 1} heroes`, () => {
      expect(game(key, (i % 4) + 1, 777 + 13 * i, i + 3, 40).record).toMatchSnapshot();
    });
  }

  it("refusals, a hero leaving, and END, in words and state", () => {
    const { s, draw } = game("flooded-hall", 3, 99, 0, 2);
    const out: unknown[] = [];
    const now = currentUnit(s);
    const st = (x: ArenaState) => ({ log: x.log.slice(-6), status: x.status, at: x.at, turns: x.turns });
    out.push(moveHero(s, 99, { q: 0, r: 0 }));
    if (now !== undefined) {
      out.push(moveHero(s, now, { q: -9, r: -9 }));
      out.push(actHero(s, now, "attack", undefined, draw));
      out.push(actHero(s, now, "attack", s.units.length - 1, draw));
      out.push(actHero(s, now, "heal", now, draw));
      out.push(actHero(s, now, "nonsense", undefined, draw));
      out.push(actHero(s, now, "bash", 0, draw));
      out.push(actHero(s, now, "wait", undefined, draw));
    }
    out.push(st(s), arenaText(s, 5));
    out.push(exitHeroes(s, [{ type: "person", id: "p0" }], draw), st(s), arenaText(s, 6));
    out.push(endArena(s), endArena(s), st(s), arenaText(s, 7));
    out.push(arenaLineSystems("t", "a", s, s.log.slice(-3)));
    expect(out).toMatchSnapshot();
  });
});
