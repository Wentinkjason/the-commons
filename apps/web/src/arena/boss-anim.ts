// What: a boss fight's animations as plain data (no three, no React): each boss log entry (packages/shared boss.ts
// BossLogEntry) turned into stage events the board plays in order with the rest (arena-anim.ts eventsFromLog hands them
// here), the voxels of each moment in 3D (the entrance gathering on its hex, the rise's shock ring and the camera push,
// a phase's shock ring, a mark landing: falling stone, a water surge, the headlamp's sweep, a bell's rings spreading,
// fire up an aisle; a crash, a daze, a USE), each landing's look picked by the special (and the boss, for a key nobody
// named), and the FLAT board's matching CSS effect name.
// Why: the owner (2026-12-06): "We really got to focus on the animations... that's what's going to make or break it",
// and (12/11) "I want the boss fights to feel like boss fights". The room's rule stands: every animation is a log entry
// the server wrote, never guessed (arena-anim.ts); the final state always wins.
// How to tell it works: boss-anim.test.ts (an event from each new entry, the landings' looks, the voxels under the cap,
// reduced motion near instant); e2e/arena-boss.mjs (pictures frozen mid-landing, 3D and FLAT).
// What makes it stale: a new BossLogEntry kind or beat (the engine lane: boss-engine.ts), a sixth boss, a special whose
// look none of LANDING_STYLES fits.
import { HEX_DIRECTIONS, UNIT_STATS, hexKey, isBossKind, type ArenaLogEntry, type BossKind, type Hex } from "@commons/shared";
import type { P3, Voxel, EffectLight } from "./arena-anim";

/** The beats a boss fight adds to the board. */
export type StageBeat =
  | "coming" | "rise" | "phase" | "fall" | "mark" | "land" | "cancel" | "crash" | "use" | "dazed" | "harm" | "say";

/**
 * One stage event. `unit` the boss's unit (-1 before it stands: the `coming` beat); `at` where it centres (the anchor,
 * the boss, a prop); `hexes` a mark's; `target` and `amount`/`hp` for a `harm` on one unit (a burn, the crash, the
 * lantern's heal: amount below 0).
 */
export interface StageEvent {
  kind: "stage";
  n: number;
  unit: number;
  beat: StageBeat;
  boss?: BossKind;
  /** The special's key ("cairnfall"), a prop's ("plate"), or a harm's cause ("burning", "crash"). */
  special?: string;
  hexes?: Hex[];
  at?: Hex;
  dir?: number;
  crash?: boolean;
  hit?: number[];
  target?: number;
  amount?: number;
  hp?: number;
  phase?: number;
  /** The site's own line (the entrance, a phase, the fall, a `say`): the DOM banner shows it. */
  text?: string;
  keep?: true;
}

/** How long each beat plays (ms); under reduced motion every event is REDUCED_MS (arena-anim.ts). */
export const STAGE_MS: Readonly<Record<StageBeat, number>> = Object.freeze({
  coming: 1500, rise: 950, phase: 1100, fall: 1300, mark: 450, land: 1050, cancel: 500, crash: 850, use: 700, dazed: 700,
  harm: 450, say: 0,
});

// ---------------------------------------------------------------- the landings' looks

/** How a mark lands. */
export type LandingStyle = "stone" | "rush" | "surge" | "drag" | "drain" | "lamp" | "bell" | "fan" | "fire";
/** By the special's key (the engine lane's keys, 12/17). */
export const LANDING_STYLES: Readonly<Record<string, LandingStyle>> = Object.freeze({
  cairnfall: "stone", twinfall: "stone", charge: "rush",
  tide: "surge", lanterntide: "surge", pull: "drag", gate: "drain",
  ticket: "lamp", platform: "lamp", finalcall: "lamp",
  lownote: "bell", highnote: "bell", near: "bell", far: "bell", swing: "fan",
  shelffire: "fire", crossdraft: "fire",
});
/** A key nobody named: the boss's own element. */
const BOSS_STYLE: Readonly<Record<BossKind, LandingStyle>> = Object.freeze({
  cairnking: "stone", undertow: "surge", conductor: "lamp", bellfounder: "bell", corvin: "fire",
});
export function landingStyle(boss: string | undefined, key: string | undefined): LandingStyle {
  return (key && LANDING_STYLES[key]) || (boss && isBossKind(boss) ? BOSS_STYLE[boss] : "stone");
}
/** Each style's colour (and the headlamp's by its phase: amber, hot orange, then white going dark). */
export function landingColour(style: LandingStyle, key?: string): number {
  if (style === "lamp") return key === "platform" ? 0xff7a2e : key === "finalcall" ? 0xfff4d8 : 0xffc65a;
  return ({ stone: 0x9aa0b8, rush: 0xb9a98a, surge: 0x6cc7e0, drag: 0x4fa36b, drain: 0x5a8fc0, bell: 0xf2c94c, fan: 0xf2c94c, fire: 0xff7a2e } as const)[style];
}
/** The boss's own colour for its rise, phase and fall rings. */
export const BOSS_COLOUR: Readonly<Record<BossKind, number>> = Object.freeze({
  cairnking: 0xc9b25a, undertow: 0x4fd1a0, conductor: 0xffc65a, bellfounder: 0xf2a541, corvin: 0xff6a2e,
});

/** Where the bell's notes ring from: the Great Bell, (6,3) col,row (axial 5,3); Near and Far ring from him. */
export const BELL_HEX: Hex = Object.freeze({ q: 5, r: 3 });

// ---------------------------------------------------------------- the log

/** Is this entry one a boss fight added (boss.ts BossLogEntry)? */
export function isBossEntry(e: ArenaLogEntry): boolean {
  return e.t === "boss" || e.t === "phase" || e.t === "mark" || e.t === "land" || e.t === "cancel" || e.t === "harm"
    || e.t === "use" || e.t === "dazed" || e.t === "say";
}

/** What the stage reads of a unit. */
export interface StageUnit { kind: string; q?: number; r?: number }

/** The boss's unit and kind in this arena (the last unit whose kind is a boss's). */
function bossOf(units: readonly StageUnit[]): { unit: number; kind: BossKind } | undefined {
  for (let i = units.length - 1; i >= 0; i--) { const k = units[i]?.kind; if (k && isBossKind(k)) return { unit: i, kind: k }; }
  return undefined;
}

/**
 * The stage events of one boss entry (the board's raise of the risen boss is arena-anim.ts's own `raise`, pushed after
 * the rise's). `units` the arena's units as the view has them; `marks` the marks called so far in this batch and the
 * view's pending ones, by id, for a `land` that needs its mark's direction.
 */
export function bossStageEvents(e: ArenaLogEntry, units: readonly StageUnit[], marks?: ReadonlyMap<number, { dir?: number; stop?: Hex; crash?: true }>): StageEvent[] {
  const b = bossOf(units);
  const kind = b?.kind;
  const base = { kind: "stage" as const, n: e.n };
  switch (e.t) {
    case "boss": {
      // `fall` is the engine lane's third beat (its line as it falls), after the boss's `down` and before `end`.
      const beat = (e as { beat: string }).beat;
      if (beat === "coming") return [{ ...base, unit: -1, beat: "coming", boss: e.boss, at: { ...e.at }, text: e.text }];
      if (beat === "rise") return [{ ...base, unit: e.unit ?? b?.unit ?? -1, beat: "rise", boss: e.boss, at: { ...e.at }, text: e.text }];
      if (beat === "fall") return [{ ...base, unit: e.unit ?? b?.unit ?? -1, beat: "fall", boss: e.boss, at: { ...e.at }, text: e.text, keep: true }];
      return [{ ...base, unit: e.unit ?? -1, beat: "say", boss: e.boss, text: e.text }];
    }
    case "phase": return [{ ...base, unit: e.unit, beat: "phase", boss: e.boss, phase: e.phase, text: e.text }];
    case "mark": return [{ ...base, unit: e.unit, beat: "mark", ...(kind ? { boss: kind } : {}), special: e.mark.kind, hexes: e.mark.hexes.map((h) => ({ ...h })), ...(e.mark.dir !== undefined ? { dir: e.mark.dir } : {}), ...(e.mark.crash ? { crash: true } : {}) }];
    case "land": {
      const m = marks?.get(e.id);
      return [{ ...base, unit: e.unit, beat: "land", ...(kind ? { boss: kind } : {}), special: e.kind, hexes: e.hexes.map((h) => ({ ...h })), hit: [...e.hit], ...(m?.dir !== undefined ? { dir: m.dir } : {}), ...(m?.crash ? { crash: true } : {}) }];
    }
    case "cancel": return [{ ...base, unit: e.unit, beat: "cancel", ...(kind ? { boss: kind } : {}), special: e.kind }];
    case "harm": {
      // A crash or a drowned lantern hurts the boss; a burn or an unrolled special hurts a hero; amount below 0 heals.
      const onBoss = isBossKind(units[e.unit]?.kind ?? "");
      const beat: StageBeat = onBoss && e.cause === "crash" ? "crash" : "harm";
      return [{ ...base, unit: e.by ?? e.unit, beat, ...(kind ? { boss: kind } : {}), special: e.cause, target: e.unit, amount: e.amount, hp: e.hp }];
    }
    case "use": return [{ ...base, unit: e.unit, beat: "use", ...(kind ? { boss: kind } : {}), special: e.prop, at: { ...e.at }, text: e.label }];
    case "dazed": return [{ ...base, unit: e.unit, beat: "dazed", ...(kind ? { boss: kind } : {}) }];
    case "say": return [{ ...base, unit: e.unit ?? -1, beat: "say", ...(kind ? { boss: kind } : {}), text: e.text }];
    default: return [];
  }
}

/**
 * A move the boss fight forces (a shove out of the ring or a lane, the charge, the Conductor stepping off his carriage,
 * the Undertow's drag): a straight line.
 */
export const FORCED_MOVES: ReadonlySet<string> = new Set(["shove", "charge", "carriage", "pull"]);

/** The hexes of a straight line from `a` to `b` (hex lerp, both ends), for a forced move's walk. */
export function hexLine(a: Hex, b: Hex): Hex[] {
  const n = Math.max(Math.abs(a.q - b.q), Math.abs(a.r - b.r), Math.abs(a.q + a.r - b.q - b.r));
  if (n === 0) return [{ ...a }];
  const out: Hex[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const q = a.q + (b.q - a.q) * t + 1e-6, r = a.r + (b.r - a.r) * t + 1e-6, s = -q - r;
    let rq = Math.round(q), rr = Math.round(r);
    const rs = Math.round(s);
    const dq = Math.abs(rq - q), dr = Math.abs(rr - r), ds = Math.abs(rs - s);
    if (dq > dr && dq > ds) rq = -rr - rs; else if (dr > ds) rr = -rq - rs;
    out.push({ q: rq, r: rr });
  }
  return out;
}

/** The camera's lean for a stage event: a hex to look at and how much board to hold (radius in hexes); none for a few. */
export function stageFocus(e: StageEvent, units: readonly { q: number; r: number }[]): { center: Hex; radius: number } | undefined {
  if (e.beat === "say" || e.beat === "mark" || e.beat === "cancel" || e.beat === "harm") return undefined;
  if (e.beat === "land" && e.hexes?.length) {
    // The middle of what it hit, far enough back to hold it all.
    const mid = e.hexes[Math.floor(e.hexes.length / 2)];
    const far = Math.max(...e.hexes.map((h) => Math.max(Math.abs(h.q - mid.q), Math.abs(h.r - mid.r), Math.abs(h.q + h.r - mid.q - mid.r))));
    return { center: mid, radius: Math.max(1.5, Math.min(4, far + 0.5)) };
  }
  const at = e.at ?? (units[e.unit] ? { q: units[e.unit].q, r: units[e.unit].r } : undefined);
  if (!at) return undefined;
  return { center: at, radius: e.beat === "rise" || e.beat === "coming" ? 1.6 : e.beat === "phase" || e.beat === "fall" ? 2 : 1.2 };
}

// ---------------------------------------------------------------- the voxels (3D)

/** Where a stage event's voxels go: the world floor of each named hex, the boss's chest and floor, a hex's size. */
export interface StagePlaces {
  /** The floor (x, y, z) of each of the event's hexes, in order. */
  floors: P3[];
  /** Its centre hex's floor (the anchor, the prop, the bell), and the boss's chest and floor (when it stands). */
  at?: P3;
  chest?: P3;
  bossFloor?: P3;
  /** The harmed unit's chest (a harm, a crash). */
  target?: P3;
  /** Each hit hero's chest (a landing). */
  hits?: P3[];
  /** World units across a hex (2 x the apothem). */
  hex: number;
}

const rnd = (n: number, i: number, salt: number) => {
  let h = Math.imul(n ^ 0x2545f491, 2654435761) ^ Math.imul(i + 1, 40503) ^ Math.imul(salt + 11, 2246822519);
  h ^= h >>> 15; h = Math.imul(h, 2246822507); h ^= h >>> 13; h = Math.imul(h, 3266489909); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};
const easeOut = (k: number) => 1 - (1 - k) ** 3;
const dim = (c: number, k: number) => {
  const q = Math.max(0, Math.min(1, k));
  return (Math.round(((c >> 16) & 255) * q) << 16) | (Math.round(((c >> 8) & 255) * q) << 8) | Math.round((c & 255) * q);
};
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

/** The voxels of a stage event at `t` (0..1). At most a few hundred whatever plays (the board's meshes cap them). */
export function stageVoxels(e: StageEvent, t: number, p: StagePlaces): Voxel[] {
  const out: Voxel[] = [];
  const add = (x: number, y: number, z: number, size: number, colour: number, glow = true) => {
    if (size > 0.05 && colour !== 0) out.push({ x, y, z, size, colour, ...(glow ? { glow: true } : {}) });
  };
  const n = e.n;
  const ring = (at: P3, k: number, count: number, radius: number, colour: number, size: number, lift = 0.6) => {
    if (k <= 0 || k >= 1) return;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      add(at[0] + Math.cos(a) * radius * easeOut(k), at[1] + lift, at[2] + Math.sin(a) * radius * easeOut(k), size * (1 - 0.4 * k), dim(i % 5 === 0 ? 0xffffff : colour, 1 - k * k));
    }
  };
  const dust = (at: P3, k: number, count: number, spread: number, colour: number, salt: number) => {
    if (k <= 0 || k >= 1) return;
    for (let i = 0; i < count; i++) {
      const a = rnd(n, i, salt) * Math.PI * 2;
      const r = spread * easeOut(k) * (0.4 + 0.6 * rnd(n, i, salt + 1));
      add(at[0] + Math.cos(a) * r, at[1] + 1 + k * 6 * rnd(n, i, salt + 2), at[2] + Math.sin(a) * r, 1.8 * (1 - k) + 0.3, colour, false);
    }
  };
  const colourOf = e.boss ? BOSS_COLOUR[e.boss] : 0xd9dcef;

  if (e.beat === "coming" && p.at) {
    // It gathers under its hex: a ring tightening on the anchor, motes drawn down into it.
    ring(p.at, 1 - clamp01(t * 1.1), 36, p.hex * 1.3, 0x9a7dff, 1.1, 0.5);
    for (let i = 0; i < 26; i++) {
      const d = rnd(n, i, 3) * 0.5;
      const k = clamp01((t - d) / 0.5);
      if (k <= 0 || k >= 1) continue;
      const a = rnd(n, i, 4) * Math.PI * 2;
      const r = p.hex * 1.2 * (1 - k);
      add(p.at[0] + Math.cos(a) * r, p.at[1] + 14 * (1 - k) + 1, p.at[2] + Math.sin(a) * r, 0.8, dim(i % 3 ? 0x9a7dff : 0xffffff, 1 - k * 0.5));
    }
  } else if (e.beat === "rise" && p.at) {
    // The floor breaks: a shock ring out past the ring (the shove), stone thrown up and settling.
    ring(p.at, t / 0.8, 54, p.hex * 1.6, colourOf, 1.4);
    ring(p.at, (t - 0.1) / 0.8, 36, p.hex * 1.05, 0xffffff, 0.9);
    // Chunks of floor thrown up and out, heavy, settling past the ring (the shove's reach).
    for (let i = 0; i < 44; i++) {
      const a = rnd(n, i, 7) * Math.PI * 2;
      const sp = 12 + 26 * rnd(n, i, 8);
      const up = 34 + 34 * rnd(n, i, 9);
      const time = t * 1.1;
      let y = p.at[1] + up * time - 70 * time * time;
      const settled = y < p.at[1] + 0.8;
      if (settled) y = p.at[1] + 0.8;
      const size = (i % 4 === 0 ? 2.6 : 1.6) * (t > 0.75 ? (1 - t) / 0.25 : 1);
      add(p.at[0] + Math.cos(a) * sp * Math.min(time, 0.8), y, p.at[2] + Math.sin(a) * sp * Math.min(time, 0.8), size, i % 3 ? 0x6b6f86 : 0x9aa0b8, false);
    }
    // Dust rolling out low over the ring, thinning.
    dust(p.at, t, 26, p.hex * 1.5, 0x8a7f72, 15);
    // A crack of light in the floor under it, gone as it stands.
    if (t < 0.6) for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2 + 0.3; for (let j = 1; j <= 3; j++) add(p.at[0] + Math.cos(a) * j * 2.2, p.at[1] + 0.4, p.at[2] + Math.sin(a) * j * 2.2, 1.1, dim(colourOf, 1 - t / 0.6)); }
  } else if ((e.beat === "phase" || e.beat === "fall") && (p.bossFloor ?? p.at)) {
    const at = (p.bossFloor ?? p.at)!;
    // A phase: a hard shock ring in its colour and a pillar of light; the fall: a slower ring and dust going out.
    const big = e.beat === "fall" ? 2.6 : 2.1;
    ring(at, t / 0.7, 64, p.hex * big, colourOf, 1.5);
    ring(at, (t - 0.15) / 0.7, 44, p.hex * big * 0.65, 0xffffff, 1);
    if (e.beat === "phase") {
      const k = Math.sin(Math.PI * clamp01(t / 0.6));
      for (let j = 0; j < 24; j++) add(at[0], at[1] + j * 1.8, at[2], 3.2 * (1 - j / 30), dim(j % 3 ? colourOf : 0xffffff, k));
    } else dust(at, t, 30, p.hex * 1.5, 0x8a7f72, 30);
  } else if (e.beat === "mark") {
    // Called: each marked hex shimmers up for a beat (the danger tiles themselves are the state's, drawn standing).
    p.floors.forEach((f, i) => {
      const k = clamp01((t - i * 0.03) / 0.6);
      if (k <= 0 || k >= 1) return;
      for (let j = 0; j < 4; j++) add(f[0] + (j - 1.5) * 2.4, f[1] + 1 + k * 7, f[2] + ((j * 7) % 3 - 1) * 2, 0.9, dim(0xff5a36, 1 - k));
    });
  } else if (e.beat === "land") {
    landVoxels(e, t, p, add);
  } else if (e.beat === "cancel") {
    // Damped: a grey puff on each hex, the danger gone out of it.
    p.floors.forEach((f, i) => { if (i % 2 === 0) dust(f, t, 5, p.hex * 0.4, 0xb9bdd6, 40 + i); });
  } else if (e.beat === "crash" && (p.chest ?? p.target)) {
    // He runs into the wall: stone bursts off him, and the dazed stars start round his head.
    const c = (p.target ?? p.chest)!;
    for (let i = 0; i < 26; i++) {
      const a = rnd(n, i, 50) * Math.PI * 2;
      const r = 3 + 10 * easeOut(t) * rnd(n, i, 51);
      add(c[0] + Math.cos(a) * r, c[1] + (rnd(n, i, 52) - 0.3) * 8 * easeOut(t), c[2] + Math.sin(a) * r, 1.4 * (1 - t) + 0.3, i % 2 ? 0x9aa0b8 : 0x6b6f86, false);
    }
    stars(c, t, add, 9, 0xffe27a);
  } else if (e.beat === "dazed" && p.chest) {
    stars(p.chest, t, add, 9, 0xffe27a);
  } else if (e.beat === "use" && p.at) {
    const colour = e.special === "lantern" ? 0x9fe6ff : e.special === "switch" ? 0xffe27a : 0xf2c94c;
    ring(p.at, t, 30, p.hex * 0.8, colour, 1.1);
    if (e.special === "lantern") for (let i = 0; i < 14; i++) add(p.at[0] + (rnd(n, i, 60) - 0.5) * 6, p.at[1] + 2 + t * 18 * rnd(n, i, 61), p.at[2] + (rnd(n, i, 62) - 0.5) * 6, 1.2 * (1 - t) + 0.3, 0xd8e6f0, false); // steam
  } else if (e.beat === "harm" && p.target) {
    const heal = (e.amount ?? 0) < 0;
    const colour = heal ? 0x9dffb0 : e.special === "burning" ? 0xff7a2e : landingColour(landingStyle(e.boss, e.special), e.special);
    for (let i = 0; i < 14; i++) {
      const a = rnd(n, i, 70) * Math.PI * 2;
      add(p.target[0] + Math.cos(a) * 3, p.target[1] - 6 + t * 12 + (i % 4) * 1.5, p.target[2] + Math.sin(a) * 3, 0.9 * (1 - t) + 0.3, dim(i % 3 ? colour : 0xffffff, 1 - t));
    }
  }
  return out;
}

/** Three small stones (stars) circling over a dazed head, at `t` of a beat (a still frame draws them where they are). */
function stars(head: P3, t: number, add: (x: number, y: number, z: number, s: number, c: number, glow?: boolean) => void, radius: number, colour: number) {
  for (let i = 0; i < 3; i++) {
    const a = t * Math.PI * 2 + (i / 3) * Math.PI * 2;
    add(head[0] + Math.cos(a) * radius * 0.5, head[1] + radius + 2, head[2] + Math.sin(a) * radius * 0.5, 1.2, colour);
  }
}

/** A dazed boss's standing look: three pebbles still over its crown (the board draws on demand: nothing orbits idle). */
export function dazedVoxels(head: P3): Voxel[] {
  const out: Voxel[] = [];
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.4;
    out.push({ x: head[0] + Math.cos(a) * 4.5, y: head[1] + 3 + (i % 2) * 1.2, z: head[2] + Math.sin(a) * 4.5, size: 1.3, colour: i === 1 ? 0xe8e2cf : 0x9aa0b8 });
    out.push({ x: head[0] + Math.cos(a) * 4.5, y: head[1] + 3 + (i % 2) * 1.2, z: head[2] + Math.sin(a) * 4.5, size: 0.7, colour: 0x8a7a2e, glow: true });
  }
  return out;
}

/** A mark landing, in its special's look, staggered along its hexes. */
function landVoxels(e: StageEvent, t: number, p: StagePlaces, add: (x: number, y: number, z: number, s: number, c: number, glow?: boolean) => void) {
  const style = landingStyle(e.boss, e.special);
  const colour = landingColour(style, e.special);
  const n = e.n;
  const count = p.floors.length;
  // Each hex begins a little after the one before it (a lane falls from its open end; a bell's rings spread outward).
  const order = style === "bell" && p.at
    ? p.floors.map((f) => Math.hypot(f[0] - p.at![0], f[2] - p.at![2]))
    : p.floors.map((_, i) => i);
  const most = Math.max(1, ...order);
  const spread = style === "lamp" ? 0.55 : style === "bell" ? 0.45 : 0.3;
  /** The lamp's front: the hex its beam is on now (the newest begun and not done). */
  let front: P3 | undefined;
  let frontB = 0;
  p.floors.forEach((f, i) => {
    const t0 = (order[i] / most) * spread * (count > 1 ? 1 : 0);
    const k = clamp01((t - t0) / (1 - spread));
    if (k <= 0 || k >= 1) return;
    if (style === "stone") {
      // Boulders out of the dusk: each a block of field stone (four cubes) falling hard onto the hex, then a burst of
      // dust and grit; the rubble sits a moment and sinks.
      const fall = clamp01(k / 0.4);
      const land = k >= 0.4;
      for (let b = 0; b < 2; b++) {
        const ox = (rnd(n, i * 2 + b, 1) - 0.5) * 7, oz = (rnd(n, i * 2 + b, 2) - 0.5) * 7;
        const y = land ? f[1] + 2.2 - Math.max(0, (k - 0.8) / 0.2) * 3 : f[1] + 2.2 + 70 * (1 - fall * fall);
        const s = land && k > 0.8 ? 2.8 * (1 - (k - 0.8) / 0.2) + 0.4 : 2.8;
        for (const [dx, dy, dz] of [[0, 0, 0], [2.2, 0.4, 0.6], [-0.8, 1.9, 0.4], [0.9, 0.6, -1.9]] as const) {
          add(f[0] + ox + dx, y + dy, f[2] + oz + dz, s, (b + dx > 1 ? 0x9aa0b8 : 0x6b6f86), false);
        }
      }
      if (land) {
        const d = (k - 0.4) / 0.6;
        for (let j = 0; j < 10; j++) {
          const a = rnd(n, i * 10 + j, 3) * Math.PI * 2;
          add(f[0] + Math.cos(a) * 9 * easeOut(d), f[1] + 1.2 + Math.sin(Math.PI * Math.min(1, d * 1.6)) * 4, f[2] + Math.sin(a) * 9 * easeOut(d), 2.4 * (1 - d) + 0.4, j % 3 ? 0x8a7f72 : 0xb3a89a, false);
        }
        if (d < 0.35) for (let j = 0; j < 8; j++) { const a = (j / 8) * Math.PI * 2; add(f[0] + Math.cos(a) * 6 * (d / 0.35), f[1] + 0.6, f[2] + Math.sin(a) * 6 * (d / 0.35), 1.2, dim(0xfff1c2, 1 - d / 0.35)); }
      }
    } else if (style === "rush") {
      // The charge's wake: dust thrown up along his line.
      for (let j = 0; j < 6; j++) {
        const a = rnd(n, i * 6 + j, 5) * Math.PI * 2;
        add(f[0] + Math.cos(a) * 5 * k, f[1] + 1 + k * 7 * rnd(n, j, 6), f[2] + Math.sin(a) * 5 * k, 1.8 * (1 - k) + 0.3, 0xb9a98a, false);
      }
    } else if (style === "surge" || style === "drain") {
      // The tide comes up through the hex (a column of water, spray falling back) or the hall drains (it sinks away).
      const up = style === "surge" ? Math.sin(Math.PI * k) : 1 - k;
      for (let j = 0; j < 7; j++) {
        const a = (j / 7) * Math.PI * 2 + i;
        const r = 3 + 3 * rnd(n, i * 7 + j, 7);
        add(f[0] + Math.cos(a) * r, f[1] + 1 + up * (6 + 10 * rnd(n, j, 8)), f[2] + Math.sin(a) * r, 1.4, dim(j % 3 ? colour : 0xffffff, 0.5 + 0.5 * up));
      }
      for (let j = 0; j < 4; j++) add(f[0] + (rnd(n, i * 4 + j, 9) - 0.5) * 9, f[1] + 0.6, f[2] + (rnd(n, i * 4 + j, 10) - 0.5) * 9, 1.6 * up + 0.2, 0xe8f6ff, false);
    } else if (style === "drag") {
      // Kelp along the lane, drawn toward it.
      for (let j = 0; j < 5; j++) add(f[0] + (j - 2) * 1.6 * (1 - k), f[1] + 1 + Math.sin(k * 6 + j) * 1.5, f[2] + (j % 2) * 2, 1, dim(colour, 1 - k * 0.6));
    } else if (style === "lamp") {
      // The headlamp's pool of light on the hex as it sweeps past, a hot ring at its edge; its beam is drawn after.
      const b = Math.sin(Math.PI * k);
      for (let j = 0; j < 7; j++) add(f[0], f[1] + 1 + j * 1.5, f[2], 4.4 * (1 - j / 9), dim(j < 2 ? 0xffffff : colour, b * (1 - j / 8)));
      for (let j = 0; j < 12; j++) { const a = (j / 12) * Math.PI * 2; add(f[0] + Math.cos(a) * 7, f[1] + 0.6, f[2] + Math.sin(a) * 7, 1.5, dim(j % 3 ? colour : 0xffffff, b)); }
      if (b > frontB) { front = f; frontB = b; }
    } else if (style === "bell" || style === "fan") {
      // A bell's ring passing over the hex: a bright hoop and a shiver of gold off the floor.
      const r = p.hex * 0.42 * easeOut(k);
      for (let j = 0; j < 12; j++) { const a = (j / 12) * Math.PI * 2; add(f[0] + Math.cos(a) * r, f[1] + 0.8 + (j % 2) * 0.6, f[2] + Math.sin(a) * r, 1.1, dim(j % 4 ? colour : 0xffffff, 1 - k)); }
      if (style === "fan") for (let j = 0; j < 4; j++) add(f[0], f[1] + 4 + j * 2, f[2], 1.6, dim(colour, 1 - k));
    } else if (style === "fire") {
      // The shelves catch: tongues of flame standing up out of the hex (a yellow root, orange body, red tip), swelling
      // and dying with the beat, and embers flung up off them.
      const env = Math.sin(Math.PI * k);
      for (let j = 0; j < 12; j++) {
        const a = rnd(n, i * 12 + j, 12) * Math.PI * 2;
        const r = 1 + 5.5 * rnd(n, i * 12 + j, 13);
        const flick = 0.7 + 0.3 * Math.sin(k * 22 + j * 1.7);
        const h = (5 + 9 * rnd(n, i * 12 + j, 14)) * env * flick;
        const x = f[0] + Math.cos(a) * r, z = f[2] + Math.sin(a) * r;
        add(x, f[1] + 1.2, z, 2.8 * env + 0.4, dim(0xffe27a, env));
        add(x, f[1] + 1.2 + h * 0.5, z, 2.1 * env + 0.3, dim(0xff7a2e, env));
        add(x, f[1] + 1.2 + h, z, 1.3 * env + 0.2, dim(0xd8343c, env));
      }
      for (let j = 0; j < 6; j++) {
        const e = clamp01(k * 1.3 - rnd(n, i * 6 + j, 15) * 0.3);
        add(f[0] + (rnd(n, i * 6 + j, 16) - 0.5) * 10, f[1] + 3 + e * 26, f[2] + (rnd(n, i * 6 + j, 17) - 0.5) * 10, 0.8, dim(0xffb347, 1 - e));
      }
    }
  });
  if (style === "lamp" && front && p.chest) {
    // The beam itself: from the lamp on his cap to the hex it is on, widening, brightest at the lamp.
    const lamp: P3 = [p.chest[0], p.chest[1] + 5, p.chest[2]];
    add(lamp[0], lamp[1], lamp[2], 3, dim(0xffffff, frontB));
    for (let j = 1; j <= 26; j++) {
      const x = j / 26;
      add(lamp[0] + (front[0] - lamp[0]) * x, lamp[1] + (front[1] + 2 - lamp[1]) * x, lamp[2] + (front[2] - lamp[2]) * x, 1 + 3.6 * x, dim(j % 5 === 0 ? 0xffffff : colour, frontB * (1 - 0.5 * x)));
    }
  }
  // A crash at a charge's end: grit off the wall it hit.
  if (e.crash && style === "rush" && p.floors.length && t > 0.6) {
    const f = p.floors[p.floors.length - 1];
    for (let j = 0; j < 12; j++) { const a = rnd(n, j, 20) * Math.PI * 2; const k = (t - 0.6) / 0.4; add(f[0] + Math.cos(a) * 8 * k, f[1] + 4 + 6 * k, f[2] + Math.sin(a) * 8 * k, 1.3 * (1 - k) + 0.3, 0x9aa0b8, false); }
  }
}

/** A stage event's flash of light (a point light, as an impact's), or none. */
export function stageLight(e: StageEvent, t: number, p: StagePlaces): EffectLight | undefined {
  const flash = (t0: number, len: number) => (t < t0 ? 0 : Math.max(0, 1 - (t - t0) / len));
  if (e.beat === "land" && p.floors.length) {
    const mid = p.floors[Math.floor(p.floors.length / 2)];
    const style = landingStyle(e.boss, e.special);
    const s = style === "lamp" || style === "fire" ? Math.sin(Math.PI * t) * 0.8 : flash(0.35, 0.5) * 0.7;
    return s > 0 ? { at: [mid[0], mid[1] + 10, mid[2]], colour: landingColour(style, e.special), strength: s } : undefined;
  }
  if ((e.beat === "phase" || e.beat === "rise") && (p.bossFloor ?? p.at)) {
    const at = (p.bossFloor ?? p.at)!;
    const s = flash(0, 0.6) * 0.9;
    return s > 0 ? { at: [at[0], at[1] + 12, at[2]], colour: e.boss ? BOSS_COLOUR[e.boss] : 0xffffff, strength: s } : undefined;
  }
  return undefined;
}

/** The FLAT board's CSS effect for a landing (Boss.css .boss-land-<style>), and how long it stays on. */
export const FLAT_LAND_MS = 1100;
export const flatLanding = (e: StageEvent): { style: LandingStyle; colour: string } => {
  const style = landingStyle(e.boss, e.special);
  return { style, colour: `#${landingColour(style, e.special).toString(16).padStart(6, "0")}` };
};

/** The way a lane runs (HEX_DIRECTIONS), as an angle on the flat map (pointy-top: q to the right, r down-right). */
export function dirAngle(dir: number | undefined): number | undefined {
  const d = dir !== undefined ? HEX_DIRECTIONS[dir] : undefined;
  if (!d) return undefined;
  const x = Math.sqrt(3) * (d.q + d.r / 2), y = 1.5 * d.r;
  return (Math.atan2(y, x) * 180) / Math.PI;
}

/** Has this unit kind a special `action` (an attack that is a mark landing, not its own swing)? */
export function isSpecialAttack(kind: string, action: string | undefined): boolean {
  return isBossKind(kind) && !!action && action !== UNIT_STATS[kind].attackAction;
}

/** The key the FLAT board's effect layer remembers a landing by (one at a time; a newer one replaces it). */
export const landingKey = (e: StageEvent) => `${e.n}:${(e.hexes ?? []).map(hexKey).join(" ")}`;
