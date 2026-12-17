// What: the arena boss on the web, as plain functions (no React, no three): each special's words (name, damage, how to
// dodge), which hexes a pending mark makes dangerous (and which are a lane's stop or a crash wall, drawn apart), which of
// my lit moves leave the danger, the "MOVE" cue when my own hero stands in a mark, the ground and the props in words, and
// the boss bar's numbers (HP, the phase pips at 66% and 33%, its effects in words, the round of view.roundLimit).
// Why: the owner (2026-12-11): "I want the boss fights to feel like boss fights". A mark is only fair if a player reads
// it at a glance and knows where to step; these are the rules a player meets, tested once here (boss-model.test.ts).
// Everything reads the view the server sent (ArenaView.boss, roundLimit, the units) and ArenaLegal: nothing is decided
// here that the engine decides (which marks, what lands, what USE does).
// How to tell it works: boss-model.test.ts; the fixtures' pictures (e2e/arena-boss.mjs).
// The words are the engine's (BOSS_RULES' specials, ARENA_EFFECTS, bossOfMap) since the engine merged (12/17); only the
// entrance's names are kept here (the registry has no "entrance" special).
// What makes it stale: a boss with two bodies or adds, a new ground or prop kind (each has a fallback word, but name it
// here).
import {
  ARENA_EFFECTS, BOSS_RULES, UNIT_STATS, hexKey, isActive, isBossKind, maxHpOf,
  type ArenaBoss, type ArenaGroundKind, type ArenaLegal, type ArenaMark, type ArenaView, type BossKind, type BossPhase, type BossSpecial,
  type Hex,
} from "@commons/shared";

// ---------------------------------------------------------------- the words

/**
 * The entrance, as each design names it: the one "special" the engine's registry (BOSS_RULES' specials) doesn't hold,
 * since the entrance ring is the engine's own mark, not a rule's. Every other special's words are the registry's.
 */
export const BOSS_ENTRANCE_WORDS: Readonly<Record<BossKind, BossSpecial>> = Object.freeze({
  cairnking: { key: "entrance", name: "Cairnrise", dodge: "Step out of the ring: he stands up here when the round turns and shoves you one hex" },
  undertow: { key: "entrance", name: "The Undertow surfaces", dodge: "Step out of the ring: it rises here when the round turns and shoves you one hex" },
  conductor: { key: "entrance", name: "Last Chance", dodge: "Step out of the ring: he steps down here when the round turns and shoves you one hex" },
  bellfounder: { key: "entrance", name: "First Peal", dodge: "Step out of the ring: he walks out here when the round turns and shoves you one hex" },
  corvin: { key: "entrance", name: "The east stacks flare", dodge: "Step out of the ring: he walks out here when the round turns and shoves you one hex" },
});

/** A boss kind's specials: the engine's registry (BossRule.specials), and its entrance. */
export function bossSpecialsOf(kind: BossKind): Readonly<Record<string, BossSpecial>> {
  return { entrance: BOSS_ENTRANCE_WORDS[kind], ...BOSS_RULES[kind].specials };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * One special's words: `registry` (a prop: the engine's specials) first, then the designs', then a plain fallback
 * (a key nobody named yet still says something true: it is marked and lands on its next turn).
 */
export function specialWords(kind: string, key: string, registry?: Readonly<Record<string, BossSpecial>>): BossSpecial {
  const from = registry?.[key] ?? (isBossKind(kind) ? bossSpecialsOf(kind)[key] : undefined);
  return from ?? { key, name: cap(key.replace(/[-_]/g, " ")), dodge: "Step off the marked hexes before its next turn" };
}

/** The boss's effects (ARENA_EFFECTS, the engine's): a chip's word and its line ("rattled (defence 2 lower)"). */
export const BOSS_EFFECTS: readonly string[] = Object.freeze(["dazed", "rattled", "cracked", "ringing", "exposed"]);
export function effectWords(kind: string): { word: string; long: string } | undefined {
  const name = ARENA_EFFECTS[kind]?.name;
  if (!name) return undefined;
  const why = name.match(/\(([^)]*)\)/)?.[1];
  return { word: kind.toUpperCase(), long: why ? `${cap(kind)}: ${why}` : cap(name) };
}

export const GROUND_WORDS: Readonly<Record<ArenaGroundKind, string>> = Object.freeze({
  burning: "Burning: 2 damage to step in or end your turn here",
  ash: "Ash: costs 2 to enter",
  flooded: "Flooded: costs 2 to enter",
  drained: "Drained: dry floor, costs 1",
});

export const PROP_WORDS: Readonly<Record<string, { name: string; words: string }>> = Object.freeze({
  plate: { name: "Damper plate", words: "Stand on it and USE it to damp the pending toll (once a fight)" },
  switch: { name: "Bridge switch", words: "Stand on it and USE it: the Conductor loses 2 defence" },
  lantern: { name: "The Drowned Lantern", words: "Stand on it and USE it to drown the light: the tide drops, the healing stops, it takes 4" },
});

/** The boss's name ("The Cairn-King"). */
export const bossName = (kind: BossKind): string => UNIT_STATS[kind].name;
/** "the Cairn-King" in the middle of a sentence. */
const bossInLine = (kind: BossKind): string => bossName(kind).replace(/^The /, "the ");

// ---------------------------------------------------------------- the marks on the board

/**
 * What a hex shows: `hit` a pending mark lands here; `rise` the entrance ring (a shove, no damage) and `anchor` where it
 * stands up; `stop` the cairn, wall or pit that ends a lane (never itself hit: drawn apart); `crash` a wall a charge runs
 * into (he crashes and is dazed).
 */
export type MarkRole = "hit" | "rise" | "anchor" | "stop" | "crash";
export interface MarkCell {
  key: string;
  hex: Hex;
  role: MarkRole;
  /** The marks over it (two lanes crossing: both). */
  marks: ArenaMark[];
  /** A lane's or a charge's way (HEX_DIRECTIONS index), for its arrows. */
  dir?: number;
  /** Its place along its mark (0 first), for a lane's arrows and the landing's stagger. */
  index: number;
}

/** Every marked hex of the boss's pending marks, a lane's stop and a crash wall apart from the hexes it hits. */
export function markCells(boss: ArenaBoss | undefined): MarkCell[] {
  const out = new Map<string, MarkCell>();
  const rank: Record<MarkRole, number> = { stop: 0, crash: 1, rise: 2, anchor: 3, hit: 4 };
  const add = (hex: Hex, role: MarkRole, m: ArenaMark, index: number) => {
    const key = hexKey(hex);
    const had = out.get(key);
    if (!had) { out.set(key, { key, hex: { q: hex.q, r: hex.r }, role, marks: [m], index, ...(m.dir !== undefined ? { dir: m.dir } : {}) }); return; }
    if (!had.marks.includes(m)) had.marks.push(m);
    if (rank[role] > rank[had.role]) had.role = role;
  };
  for (const m of boss?.marks ?? []) {
    const entrance = m.kind === "entrance";
    m.hexes.forEach((h, i) => add(h, entrance ? (i === 0 ? "anchor" : "rise") : "hit", m, i));
    if (m.stop) add(m.stop, m.crash ? "crash" : "stop", m, m.hexes.length);
  }
  return [...out.values()];
}

/** The hexes a hero should not end on now: every pending mark's own hexes (never a stop or a crash wall). */
export function dangerKeys(boss: ArenaBoss | undefined): Set<string> {
  return new Set((boss?.marks ?? []).flatMap((m) => m.hexes.map(hexKey)));
}

/** The pending marks over a hex (its own hexes, not its stop). */
export function marksAt(boss: ArenaBoss | undefined, h: Hex): ArenaMark[] {
  const k = hexKey(h);
  return (boss?.marks ?? []).filter((m) => m.hexes.some((x) => hexKey(x) === k));
}

/** Each lit move: `danger` it ends in a pending mark, `safe` it ends outside every one. */
export function moveSafety(legal: Pick<ArenaLegal, "moves"> | undefined, boss: ArenaBoss | undefined): Map<string, "safe" | "danger"> {
  const danger = dangerKeys(boss);
  return new Map((legal?.moves ?? []).map((m) => [hexKey(m), danger.has(hexKey(m)) ? "danger" : "safe"]));
}

/** What a mark does, in one line for a card or a cue ("Cairnfall: 4 damage, +6 to hit. Lands at the start of ..."). */
export function markLine(kind: BossKind, m: ArenaMark): { name: string; hurt: string; when: string; dodge: string } {
  const sp = specialWords(kind, m.kind);
  const hurt = m.kind === "entrance" ? "a shove one hex, no damage"
    : sp.damage !== undefined ? `${sp.damage} damage${sp.toHit !== undefined ? ` (+${sp.toHit} to hit)` : ""}` : "no damage";
  const when = m.kind === "entrance" ? "when the round turns" : `at the start of ${bossInLine(kind)}'s next turn`;
  return { name: sp.name, hurt, when, dodge: sp.dodge };
}

/** The "MOVE" cue: my own hero stands in a pending mark. */
export interface DangerCue {
  unit: number;
  marks: ArenaMark[];
  head: string;
  /** One line a mark: what lands, when, how hard; then how to dodge. */
  lines: string[];
  /** How many of my lit moves leave the danger (undefined: not my turn). */
  safe?: number;
}

export function myDanger(view: Pick<ArenaView, "boss" | "units">, me: number | undefined, legal?: Pick<ArenaLegal, "moves">): DangerCue | undefined {
  const boss = view.boss;
  const u = me !== undefined ? view.units[me] : undefined;
  if (!boss || !u || !isActive(u)) return undefined;
  const marks = marksAt(boss, u);
  if (!marks.length) return undefined;
  // The head already says when it lands: each line is what it is, how hard, and how to get out.
  const lines = marks.map((m) => {
    const w = markLine(boss.kind, m);
    return m.kind === "entrance" ? `${w.name}: ${w.dodge}.` : `${w.name}: ${w.hurt}. ${w.dodge}.`;
  });
  const safety = legal ? [...moveSafety(legal, boss).values()].filter((x) => x === "safe").length : undefined;
  const head = marks.every((m) => m.kind === "entrance") ? "MOVE: it rises here when the round turns" : "MOVE: this lands on its next turn";
  return { unit: me!, marks, head, lines, ...(safety !== undefined ? { safe: safety } : {}) };
}

// ---------------------------------------------------------------- the ground and the props

export interface GroundCell { key: string; hex: Hex; kind: ArenaGroundKind; left: number; words: string }
export function groundCells(boss: ArenaBoss | undefined): GroundCell[] {
  return (boss?.ground ?? []).map((g) => ({ key: hexKey(g.hex), hex: { ...g.hex }, kind: g.kind, left: g.left, words: GROUND_WORDS[g.kind] ?? cap(g.kind) }));
}
export interface PropCell { key: string; hex: Hex; prop: string; spent: boolean; name: string; words: string }
export function propCells(boss: ArenaBoss | undefined): PropCell[] {
  return (boss?.props ?? []).map((p) => {
    const w = PROP_WORDS[p.key] ?? { name: cap(p.key), words: "Stand on it and USE it" };
    return { key: hexKey(p.hex), hex: { ...p.hex }, prop: p.key, spent: !!p.spent, name: w.name, words: p.spent ? `${w.name}: used up` : w.words };
  });
}

// ---------------------------------------------------------------- the boss bar

export interface BossBarEffect { kind: string; word: string; long: string; turns?: number }
export interface BossBarMark { id: number; kind: string; name: string; hurt: string; when: string; dodge: string; hexes: number }
export interface BossBarData {
  kind: BossKind;
  name: string;
  status: ArenaBoss["status"];
  /** Its unit, once it stands. */
  unit?: number;
  hp?: number;
  max?: number;
  /** 0..1 for the bar; `low` at a third or less. */
  frac?: number;
  low?: boolean;
  phase: BossPhase;
  /** The phase pips: where on the bar (0..1 of max) phase 2 and 3 begin, the HP that starts each, and passed yet. */
  pips: { phase: 2 | 3; hp: number; frac: number; passed: boolean }[];
  effects: BossBarEffect[];
  round: number;
  roundLimit: number;
  /** Two rounds or fewer left on the clock. */
  late: boolean;
  /** Its pending marks, in words (the entrance's too, while it is coming). */
  marks: BossBarMark[];
  /** Where it is in the fight, in a few words. */
  line: string;
}

/** HP at or below which phase 2 and 3 begin: the floor of BOSS_PHASE_AT's shares (20 HP: 13 and 6). */
export function phaseStarts(max: number): [number, number] {
  return [Math.floor(max * 0.66), Math.floor(max * 0.33)];
}

export function bossBar(view: Pick<ArenaView, "boss" | "units" | "round" | "roundLimit" | "status">): BossBarData | undefined {
  const boss = view.boss;
  if (!boss) return undefined;
  const u = boss.unit !== undefined ? view.units[boss.unit] : undefined;
  const max = u ? maxHpOf(u) ?? u.hp : undefined;
  const hp = u ? Math.max(0, u.hp) : undefined;
  const [p2, p3] = max !== undefined ? phaseStarts(max) : [0, 0];
  const pips = max ? ([[2, p2], [3, p3]] as const).map(([phase, at]) => ({ phase, hp: at, frac: at / max, passed: boss.phase >= phase })) : [];
  const effects = (u?.effects ?? []).flatMap((e) => {
    const w = effectWords(e.kind);
    if (!w) return [];
    return [{ kind: e.kind, word: w.word, long: w.long, ...(e.turns !== undefined ? { turns: e.turns } : {}) }];
  });
  const marks = boss.marks.map((m) => ({ id: m.id, kind: m.kind, ...markLine(boss.kind, m), hexes: m.hexes.length }));
  const name = bossName(boss.kind);
  const line = boss.status === "waiting" ? "Comes when the last monster falls"
    : boss.status === "coming" ? "Rises when the round turns"
      : boss.status === "down" ? "Beaten"
        : `Phase ${boss.phase} of 3${boss.next ? `: phase ${boss.next} begins on its next turn` : ""}`;
  return {
    kind: boss.kind, name, status: boss.status, ...(boss.unit !== undefined ? { unit: boss.unit } : {}),
    ...(max !== undefined && hp !== undefined ? { hp, max, frac: Math.max(0, Math.min(1, hp / max)), low: hp * 3 <= max } : {}),
    phase: boss.phase, pips, effects, round: view.round, roundLimit: view.roundLimit,
    late: view.status === "playing" && view.roundLimit - view.round <= 2, marks, line,
  };
}

/** Is this unit a boss (its kind is one of the five)? */
export const isBossUnit = (u: { kind: string } | undefined): boolean => !!u && isBossKind(u.kind);

// ---------------------------------------------------------------- a hex's card, and START's switch

/** What a tap or a hover on a boss hex says (a mark, a lane's stop, a crash wall, the ground, a prop), or nothing. */
export interface HexInfo { key: string; tone: "danger" | "rise" | "stop" | "crash" | "ground" | "prop"; title: string; lines: string[] }
export function hexInfo(boss: ArenaBoss | undefined, h: Hex): HexInfo | undefined {
  if (!boss) return undefined;
  const key = hexKey(h);
  const cell = markCells(boss).find((c) => c.key === key);
  const ground = groundCells(boss).find((g) => g.key === key);
  const prop = propCells(boss).find((p) => p.key === key);
  const lines: string[] = [];
  let title = "";
  let tone: HexInfo["tone"] | undefined;
  if (cell && (cell.role === "stop" || cell.role === "crash")) {
    const m = cell.marks[0];
    const name = specialWords(boss.kind, m.kind).name;
    tone = cell.role;
    title = cell.role === "crash" ? `${name}: CRASH WALL` : `${name}: IT STOPS HERE`;
    lines.push(cell.role === "crash"
      ? `A charge that runs into this wall crashes: ${bossInLine(boss.kind)} takes 2 and is dazed (loses his next turn).`
      : "The lane ends at this hex and never hits it: past it is safe.");
  } else if (cell) {
    tone = cell.role === "hit" ? "danger" : "rise";
    const ws = cell.marks.map((m) => markLine(boss.kind, m));
    title = ws.map((w) => w.name).join(" + ");
    for (const w of ws) lines.push(`${cap(w.hurt)}, ${w.when}.`, `Dodge: ${w.dodge}.`);
    if (cell.marks.length > 1 && cell.marks.every((m) => m.kind === "twinfall" || m.kind === "cairnfall")) lines.push("In both lanes: one roll, for 6.");
  }
  if (ground) { tone ??= "ground"; title ||= cap(ground.kind); lines.push(`${ground.words} (${ground.left} more of its turns).`); }
  if (prop) { tone ??= "prop"; title ||= prop.name; lines.push(prop.words); }
  return tone ? { key, tone, title, lines } : undefined;
}

/** Each map's boss (BossRule.map): START's switch names it. */
export const MAP_BOSS: Readonly<Record<string, BossKind>> = Object.freeze(Object.fromEntries(Object.values(BOSS_RULES).map((r) => [r.map, r.kind])));
