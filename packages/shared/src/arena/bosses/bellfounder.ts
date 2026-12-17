// What: the Bellfounder, boss of the Bellfounder's Floor (Sunny's design in Game Boss Design; card #8). The Bell over the pit
// has two notes, each called a full turn ahead: Low rings the rim (2 to 3 hexes from it), High the hall (4 to 5). Phase 1:
// a Toll, then his hammer, by turns, Low and High by turns. Phase 2: a special every turn, a Toll (the note that would catch
// more heroes) and the Clapper Swing (a fan of three hexes beside him) by turns. Phase 3: he wears the Bell, so the notes
// ring from him (Near 1 to 2, Far 3 to 4), and he is easier to hit while it rings. Two damper plates can each silence a Toll.
// Why `due` and not a count of turns: a call with no fair mark must stay owed, and a phase must start on its own beat.
// How to tell it works: test/arena-boss-bellfounder.test.ts (the design's own hex lists are typed out there).
// What makes it stale: a change to the floor's walls or pit (the bands are distances on the real grid), or a Bell that moves.
import type { ArenaBoss, ArenaMark, BossApi, BossRule } from "../boss.js";
import { HEX_DIRECTIONS, hexLine, type Hex } from "../hex.js";
import type { ArenaState } from "../state.js";

type Note = "lownote" | "highnote" | "near" | "far";
/** Each note: how far it rings (from the Bell, or from him once he wears it), and its own line as it lands. */
const NOTES: Readonly<Record<Note, { from: number; to: number; line: string }>> = {
  lownote: { from: 2, to: 3, line: "A low note rolls across the rim." },
  highnote: { from: 4, to: 5, line: "A high note rings off the walls." },
  near: { from: 1, to: 2, line: "The Bell on his shoulders hums, close and heavy." },
  far: { from: 3, to: 4, line: "The Bell on his shoulders throws its voice across the floor." },
};
const isNote = (k: string): k is Note => k in NOTES;
const tolls = (b: ArenaBoss): ArenaMark[] => b.marks.filter((m) => isNote(m.kind));
/** HEX_DIRECTIONS in order round a hex: the fan is three of these side by side. */
const AROUND = [0, 3, 2, 1, 4, 5] as const;

/**
 * The way (an index into HEX_DIRECTIONS) of the first step from one hex toward another; -1 for the same hex. Not state.ts's
 * facingToward: a rule that imports the state's code closes a ring of imports, and the units load empty.
 */
function toward(a: Hex, b: Hex): number {
  const next = hexLine(a, b)[1];
  return next ? HEX_DIRECTIONS.findIndex((d) => d.q === next.q - a.q && d.r === next.r - a.r) : -1;
}

/** The hexes a note rings over. The Bell hangs at (6,3), on the pit's one hex of floor, which nobody can reach: never marked. */
function band(api: BossApi, s: ArenaState, note: Note): Hex[] {
  const me = s.units[api.me];
  const bell = api.cr(6, 3);
  const centre = note === "near" || note === "far" ? { q: me.q, r: me.r } : bell;
  const { from, to } = NOTES[note];
  return api.hexes().filter((h) => { const d = api.dist(centre, h); return d >= from && d <= to && api.dist(bell, h) > 0; });
}

/**
 * Call the Toll: the note whose turn it is (phase 2: the one that would catch more heroes; a tie, the one he didn't call
 * last), or the other when someone in it has no way out. False: neither is fair.
 */
function callToll(api: BossApi, s: ArenaState): boolean {
  const b = api.boss;
  const memo = (b.memo ??= {});
  const [a, z]: [Note, Note] = b.phase === 3 ? ["near", "far"] : ["lownote", "highnote"];
  let order: Note[] = memo.last === a ? [z, a] : [a, z];
  if (b.phase === 2) {
    const real = new Set(api.heroes(false));
    const n = (k: Note) => api.caught(band(api, s, k)).filter((i) => real.has(i)).length;
    if (n(order[1]) > n(order[0])) order = [order[1], order[0]];
  }
  const note = order.find((k) => api.fair(band(api, s, k)));
  if (!note) return false;
  if (b.phase === 2) api.say(`The Bell is out of time. ${note === "lownote" ? "LOW" : "HIGH"}${memo.last === note ? " again" : ""}.`);
  api.call(note, band(api, s, note));
  if (b.phase === 3) api.effect("ringing", 1); // on to the end of his next turn: the turn it lands in
  memo.last = note;
  return true;
}

/** Mark the fan: the hex beside him toward the nearest hero he can see to go for (then the lowest HP), and the one either side of it round him. */
function callSwing(api: BossApi, s: ArenaState): boolean {
  const me = s.units[api.me];
  const foe = api.heroes(false).filter((i) => !(s.units[i].effects ?? []).some((e) => e.kind === "hidden"))
    .sort((x, y) => api.dist(me, s.units[x]) - api.dist(me, s.units[y]) || s.units[x].hp - s.units[y].hp || x - y)[0];
  const way = foe === undefined ? -1 : toward(me, s.units[foe]);
  if (way < 0) return false;
  const k = AROUND.findIndex((d) => d === way);
  const fan = [5, 0, 1].map((n) => HEX_DIRECTIONS[AROUND[(k + n) % 6]]).map((d) => ({ q: me.q + d.q, r: me.r + d.r })).filter((h) => api.open(h));
  if (!fan.length || !api.fair(fan)) return false;
  api.call("swing", fan, { dir: way });
  return true;
}

export const BELLFOUNDER: BossRule = {
  kind: "bellfounder",
  map: "bellfounders-floor",
  author: "Sunny",
  hp: 20,
  soloHp: 12, // alone at 20 he beat 9 heroes in 10 who reached him (docs/HEX-ARENA-SPEC.md "Bosses"; the owner's yes, 2026-12-17)
  anchors: [[10, 4], [11, 4], [10, 3], [10, 5], [9, 3], [9, 5], [11, 3], [11, 5]],
  entrance: [
    "Every shadow on the floor leans toward the pit. Above it, the Great Bell swings once and makes no sound.",
    "ONE. TWO. THREE. The Bell tolls, and the east door answers. The Bellfounder walks out of the molten dark with his hammer on his shoulder.",
  ],
  phases: ["The Bellfounder raps the Bell with his hammer. The note is wrong.", "The chain groans. The Bellfounder grips it."],
  fall: "The hammer falls. The Great Bell rings once, true, and is quiet.",
  specials: {
    lownote: { key: "lownote", name: "Low Note", dodge: "Leave the rim round the pit: stand in the hall or by the walls", toHit: 6, damage: 3 },
    highnote: { key: "highnote", name: "High Note", dodge: "Leave the hall: step in to the rim, or out to the quiet walls", toHit: 6, damage: 3 },
    near: { key: "near", name: "Near Note", dodge: "Step 3 or more hexes away from him", toHit: 6, damage: 3 },
    far: { key: "far", name: "Far Note", dodge: "Step in within 2 hexes of him, or out past 4", toHit: 6, damage: 3 },
    swing: { key: "swing", name: "Clapper Swing", dodge: "Step out of the fan in front of him", toHit: 6, damage: 4 },
  },
  brief: "The Bell has two notes: the low one rings the rim round the pit, the high one the hall beyond it, each marked a full turn ahead. "
    + "From 66% he calls something every turn: a note, then a swing at the three hexes beside him toward the nearest hero. "
    + "Below 33% he wears the Bell: the notes ring from him, and from calling one until his next turn ends his defence is 11, not 15. "
    + "A hero standing on a damper plate can use it to silence a pending note and take 2 off his defence until his next turn ends; each plate works once.",
  rise(api) { api.prop("plate", [api.cr(6, 1), api.cr(6, 5)]); },
  phase(api, _s, phase) {
    (api.boss.memo ??= {}).due = "toll";
    if (phase === 3) api.say("The chain snaps. The Great Bell comes down, and he catches it on his shoulders and puts it on like a helm.");
  },
  land(api, s, m) {
    if (isNote(m.kind)) api.say(NOTES[m.kind].line);
    const hit = api.caught(m.hexes).filter((i) => api.hit(i, m.kind));
    if (m.kind === "swing") {
      for (const i of hit) api.shove(i, toward(s.units[api.me], s.units[i]));
    }
    return hit.length > 0;
  },
  turn(api, s, landed) {
    const b = api.boss;
    const memo = (b.memo ??= {});
    // `due`: "toll" (and at the start, so his first blow is always marked), "hammer" (phase 1), "swing" (phases 2 and 3).
    const due = memo.due ?? "toll";
    const hammer = () => { if (!landed) api.swing(); };
    api.walk();
    if (b.next !== undefined) return hammer(); // the old mark landed this turn: the new phase calls from the next
    if (b.phase === 1) {
      if (due === "toll" && callToll(api, s)) { memo.due = "hammer"; return; }
      hammer(); // his hammer's turn, or a Toll with no fair note, which stays due
      memo.due = "toll";
      return;
    }
    hammer();
    if (!api.heroes(false).length) return; // that was the last of them
    if (due === "swing") {
      // No floor beside him, no way out of it, or nobody he can see: a Toll, and the swing is still owed.
      if (callSwing(api, s)) memo.due = "toll"; else callToll(api, s);
    } else if (callToll(api, s)) memo.due = "swing";
  },
  use: {
    label: (_s, b) => (tolls(b).length ? "Damp the Toll" : undefined),
    run(api, _s, _hero, prop) {
      api.spend(prop.key, prop.hex);
      for (const m of tolls(api.boss)) api.cancel(m.id);
      api.effect("rattled", 1);
    },
    // A whole action for a bot that could strike: worth it when the note would still catch two heroes.
    worth: (s, b) => {
      const on = new Set(tolls(b).flatMap((m) => m.hexes.map((h) => `${h.q},${h.r}`)));
      return s.units.filter((u) => u.side === "hero" && !u.summon && !u.down && !u.out && on.has(`${u.q},${u.r}`)).length >= 2;
    },
  },
  stats: (_s, b) => (b.phase === 3 ? { defense: 15, speed: 3, damage: 5 } : {}),
  look: (_s, b) => (b.phase === 3 ? "phase3" : "base"),
};
