// What: arena-pace.ts's rules on their own, and measured on real games: a solo player with NPC partners (1, 3 and 5
// heroes), every map, the classes' own bots and the server's driveNpcs, each write's events handed to the queue as the
// page does. The 2026-12-23 reproduction of the owner's report is the first test: today's rule (MAX_BACKLOG_MS for
// everything) dropped about half of a 3-hero write and two thirds of a 5-hero one.
// How to tell it works: `npm test -w apps/web` (ARENA_PACE_PRINT=1 prints each party's numbers).
import { describe, expect, it } from "vitest";
import {
  ARENA_MAP_KEYS, arenaView, currentUnit, driveNpcs, npcHeroes, playBotTurn, startArena, type ArenaLogEntry, type ArenaState, type HeroKind,
} from "@commons/shared";
import { MAX_BACKLOG_MS, createAnimQueue, drawnState, eventsFromLog, effectVoxels, BONE_COLOUR, DUST_COLOUR, type AnimEvent } from "./arena-anim";
import { crumbledUnits, lastWords, petWords } from "./arena-model";
import { ROUND_BACKLOG_MS, actingNow, actorOf, allowanceFor, holdsTurn, readPace, withTurnBeats, writePace } from "./arena-pace";

function rng(seed: number) { let x = seed >>> 0; return (n: number) => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x % n; }; }
const PARTY: HeroKind[] = ["knight", "cleric", "wizard", "ranger", "necromancer"];

interface Write { log: ArenaLogEntry[]; after: number; events: AnimEvent[]; standing: boolean; units: ReturnType<typeof arenaView>["units"] }
/** Every write of a solo rogue (mine) with `party - 1` NPC partners, as the page sees it. */
function writes(party: number): Write[] {
  const out: Write[] = [];
  for (const map of ARENA_MAP_KEYS) for (let seed = 1; seed <= 4; seed++) {
    const draw = rng(seed * 97 + party);
    const s: ArenaState = startArena([{ kind: "rogue", name: "Me", member: { type: "user", id: "me" } }, ...npcHeroes(PARTY.slice(1, party))], draw, map, { boss: true });
    driveNpcs(s, draw);
    for (let guard = 0; s.status === "playing" && currentUnit(s) !== undefined && guard < 200; guard++) {
      const after = s.log.at(-1)?.n ?? 0;
      playBotTurn(s, draw);
      driveNpcs(s, draw);
      const v = arenaView(s, { id: "a", turnNumber: 1, startedBy: { type: "user", id: "me" }, startedAt: "x" });
      out.push({ log: v.log, after, events: eventsFromLog(v.log, after, v.units, v.map), standing: !s.units[0].down && !s.units[0].out, units: v.units });
    }
  }
  return out;
}
const lengthOf = (ev: readonly AnimEvent[]) => { const q = createAnimQueue({ maxBacklogMs: Infinity }); q.push(ev, 0); return q.backlog(0); };

describe("the owner's report, measured (2026-12-23)", () => {
  for (const party of [1, 3, 5]) {
    it(`${party} hero${party > 1 ? "es" : ""}: a live round plays whole, with a pause between units; the old rule dropped it`, () => {
      const all = writes(party);
      let before = 0, now = 0, events = 0, liveWrites = 0;
      const ms: number[] = [];
      for (const w of all) {
        const old = createAnimQueue();
        old.push(w.events, 0);
        before += old.skipped();
        const paced = withTurnBeats(w.events);
        const q = createAnimQueue();
        const allow = allowanceFor(w.log, w.after, false);
        q.push(paced, 0, allow);
        events += w.events.length;
        if (w.standing) {
          liveWrites++;
          expect(allow).toBe(ROUND_BACKLOG_MS); // every write while I stand is a live round
          now += q.skipped();
          ms.push(q.backlog(0));
        }
      }
      ms.sort((a, b) => a - b);
      const p = (k: number) => Math.round(ms[Math.min(ms.length - 1, Math.floor(k * ms.length))]);
      if (process.env.ARENA_PACE_PRINT) {
        console.log(`party ${party}: ${all.length} writes (${liveWrites} while I stand), ${events} events; dropped before ${before} (${Math.round((100 * before) / events)}%), after (standing) ${now}; one round at NORMAL: median ${p(0.5)} ms, p90 ${p(0.9)} ms, max ${p(1)} ms`);
      }
      expect(now).toBe(0);
      if (party >= 3) expect(before / events).toBeGreaterThan(0.3); // the cause: the old 4 s rule threw most of it away
      expect(p(1)).toBeLessThan(ROUND_BACKLOG_MS);
    }, 120_000);
  }
});

describe("the rules", () => {
  const ev = (kind: string, n: number, unit: number, extra: object = {}) => ({ kind, n, unit, ...extra }) as unknown as AnimEvent;
  it("a TURN pause before each new unit's turn, never before the first, never for a fall; a raise is its caster's", () => {
    const got = withTurnBeats([
      ev("walk", 1, 0, { path: [] }), ev("melee", 2, 0), ev("down", 3, 5),
      ev("walk", 4, 1, { path: [] }), ev("raise", 5, 9, { by: 1 }), ev("melee", 6, 9), ev("shot", 7, 2),
    ]);
    expect(got.map((e) => `${e.kind}${e.kind === "turn" ? e.unit : ""}`)).toEqual(["walk", "melee", "down", "turn1", "walk", "raise", "turn9", "melee", "turn2", "shot"]);
    expect(got.every((e, i) => i === 0 || e.n > got[i - 1].n)).toBe(true);
    expect(actorOf(ev("down", 1, 4))).toBeUndefined();
  });
  it("my turn is held only by another unit's events: my own walk and blow never hold it", () => {
    expect(holdsTurn([ev("walk", 1, 0, { path: [] }), ev("melee", 2, 0), ev("down", 3, 4)], 0)).toBe(false);
    expect(holdsTurn([ev("melee", 2, 0), ev("turn", 2.5, 4), ev("walk", 3, 4, { path: [] })], 0)).toBe(true);
    expect(actingNow({ event: ev("down", 3, 4), t: 0.5 }, [ev("walk", 4, 6, { path: [] })])).toBe(6);
  });
  it("the allowance: a live round ROUND_BACKLOG_MS; a hidden tab, a gap in the log's window, or more than one round mark, the old rule", () => {
    const log = (ns: number[], rounds: number[] = []) => ns.map((n) => (rounds.includes(n) ? { n, t: "round", round: 2 } : { n, t: "wait", round: 1, unit: 0 })) as unknown as ArenaLogEntry[];
    expect(allowanceFor(log([5, 6, 7, 8], [7]), 5, false)).toBe(ROUND_BACKLOG_MS);
    expect(allowanceFor(log([5, 6, 7, 8], [7]), 5, true)).toBe(MAX_BACKLOG_MS); // hidden
    expect(allowanceFor(log([9, 10, 11]), 5, false)).toBe(MAX_BACKLOG_MS); // entries 6..8 fell out of the log's window
    expect(allowanceFor(log([6, 7, 8, 9], [7, 9]), 5, false)).toBe(MAX_BACKLOG_MS); // two rounds: a reconnect, or after my fall
  });
  it("a tab shown again: what is left is cut to the old rule's backlog; the game-ending blow is never cut", () => {
    const q = createAnimQueue();
    const evs = Array.from({ length: 40 }, (_, i) => ev("melee", i + 1, i % 3, { target: 5, outcome: "hit", amount: 1, hp: 3, look: { style: "swing", colour: 0 } }));
    (evs[39] as { keep?: true }).keep = true;
    q.push(evs, 0, ROUND_BACKLOG_MS);
    expect(q.skipped()).toBe(0);
    q.trimTo(0, MAX_BACKLOG_MS);
    expect(q.backlog(0)).toBeLessThanOrEqual(MAX_BACKLOG_MS);
    expect(q.pending().at(-1)!.keep).toBe(true);
  });
  it("FAST halves every event (never a reduced one); remembered per device", () => {
    const q = createAnimQueue();
    const e = ev("melee", 1, 0, { target: 1, outcome: "hit", amount: 1, hp: 3, look: { style: "swing", colour: 0 } });
    const normal = q.lengthOf(e);
    q.setSpeed(0.5);
    expect(q.lengthOf(e)).toBe(normal / 2);
    q.setReduced(true);
    expect(q.lengthOf(e)).toBe(90);
    expect(q.lengthOf(ev("turn", 1, 2))).toBe(0); // no pause under reduced motion
    const store = new Map<string, string>();
    const s = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    expect(readPace(s)).toBe("normal");
    writePace(s, "fast");
    expect(readPace(s)).toBe("fast");
  });
  it("startsIn: when an event begins from now, counting what plays before it", () => {
    const q = createAnimQueue();
    const a = ev("melee", 1, 0, { target: 1, outcome: "hit", amount: 1, hp: 3, look: { style: "swing", colour: 0 } });
    const b = ev("turn", 1.5, 2);
    const c = ev("shot", 2, 2, { target: 1, outcome: "miss", amount: 0, hp: 3, look: { style: "dart", colour: 0 } });
    q.push([a, b, c], 1000);
    expect(q.startsIn(a, 1000)).toBe(0);
    expect(q.startsIn(c, 1000)).toBe(q.lengthOf(a) + q.lengthOf(b));
    expect(q.startsIn(c, 1100)).toBe(q.lengthOf(a) + q.lengthOf(b) - 100);
  });
});

// Round 2 (the lead, 2026-12-23): "It has to be possible to tell a crumble on schedule from a kill, because the owner read
// almost every loss as a one-shot." Before, both were the same `down` event: a topple, a body left lying, "is down".
describe("a pet's crumble is not a kill", () => {
  const units = [
    { kind: "necromancer", side: "hero" as const, q: 1, r: 1, hp: 12 },
    { kind: "goblin", side: "monster" as const, q: 4, r: 1, hp: 0, down: true },
    { kind: "skeleton", side: "hero" as const, q: 3, r: 1, hp: 0, down: true, summon: { by: 0, of: 1, ability: "bones", control: "caster", acts: 0, withCaster: true } },
    { kind: "skeleton", side: "hero" as const, q: 2, r: 2, hp: 0, down: true, summon: { by: 0, of: 1, ability: "bones", control: "caster", acts: 1, withCaster: true } },
  ];
  const log = [
    { n: 7, t: "down", round: 2, unit: 2, crumble: true },
    { n: 8, t: "down", round: 2, unit: 3 },
  ] as unknown as ArenaLogEntry[];
  const view = { units, log, map: "flooded-hall" } as unknown as Parameters<typeof lastWords>[0];
  it("the board's event carries `crumble`; the crumbled one is drawn standing while it crumbles, gone after", () => {
    const ev = eventsFromLog(log, 6, units, "flooded-hall");
    expect(ev[0]).toMatchObject({ kind: "down", unit: 2, crumble: true });
    expect(ev[1]).toMatchObject({ kind: "down", unit: 3 });
    expect((ev[1] as { crumble?: true }).crumble).toBeUndefined();
    const scene = units.map((u, i) => ({ ...u, out: crumbledUnits(view).has(i) }));
    expect(crumbledUnits(view)).toEqual(new Set([2]));
    expect(drawnState(scene, { event: ev[0], t: 0.5 }, [ev[1]]).units[2]).toMatchObject({ down: false, out: false, hp: 6 }); // its HP, not 0
    expect(drawnState(scene, undefined, ev).units[2].hp).toBe(6); // the unit list's before it crumbles
    expect(drawnState(scene, undefined, []).units[2].out).toBe(true);
    expect(drawnState(scene, undefined, []).units[3]).toMatchObject({ down: true, out: false }); // a kill lies there
  });
  it("its dust is pale bone, a kill's is the dark fall dust", () => {
    const places = { from: [0, 10, 0], to: [0, 10, 0], floorFrom: [0, 0, 0], floorTo: [0, 0, 0], hex: 19, colour: 0 } as Parameters<typeof effectVoxels>[2];
    const crumble = effectVoxels({ kind: "down", n: 7, unit: 2, crumble: true }, 0.4, places);
    const kill = effectVoxels({ kind: "down", n: 8, unit: 3 }, 0.7, places);
    expect(crumble.some((v) => v.colour === BONE_COLOUR)).toBe(true);
    expect(crumble.some((v) => v.colour === DUST_COLOUR)).toBe(false);
    expect(kill.some((v) => v.colour === DUST_COLOUR)).toBe(true);
  });
  it("LAST MOVES says which: its time was up, or destroyed", () => {
    expect(petWords(view, log[0])).toMatch(/crumbled: its time was up/);
    expect(petWords(view, log[1])).toMatch(/was destroyed/);
    expect(lastWords(view).map((w) => w.t)).toEqual(["crumble", "down"]);
  });
});
