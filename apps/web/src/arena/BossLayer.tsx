// What: the arena boss on the FLAT map and over both boards. (1) Under the lit moves: a pending mark's hexes as DANGER
// (a vermilion fill, hazard stripes and a dashed rim, a chevron on each hex of a lane pointing the way it runs, a "!"),
// the entrance ring in violet with the anchor's up arrow, a lane's stop as a cream bar on its cairn, a crash wall as a
// yellow starburst with a "!", the ground (burning, ash, flooded, drained) and the props (plate, switch, lantern). (2)
// Over the units: a red "!" on my own hero while it stands in a mark, a green check on each lit move that leaves it,
// three stars over a dazed boss, and a landing's effect in its special's look (falling stone, a surge, the headlamp's
// sweep, a bell's rings, fire). (3) The mark card (hover or tap a boss hex: its name, its damage, how to dodge), and
// the stage over the board: the entrance's dim and its line, a phase's banner and flash, the fall's line, a boss's
// own words and a USE in a smaller line.
// Why: the owner (2026-12-11): "I want the boss fights to feel like boss fights", and (12/6) "We really got to focus on
// the animations". A mark is fair only if it reads at a glance and never by colour alone (stripes, rims, chevrons,
// glyphs, words), and every animation is a log entry the server wrote (boss-anim.ts), never guessed.
// How to tell it works: e2e/arena-boss.mjs (every fixture's picture at 390 and 1440, FLAT and 3D; a mark's card;
// the stage frozen mid-landing); boss-model.test.ts; BossLayer.test.tsx (the lit moves' classes and words, reduced
// motion draws no effect).
// What makes it stale: HexMap.tsx's own layers changing (the boss prop is its only hook), a new mark role, ground or
// prop kind (boss-model.ts), a new stage beat (boss-anim.ts).
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { hexKey, isActive, type ArenaBoss, type ArenaLegal, type ArenaView } from "@commons/shared";
import { hexCorners } from "./arena-model";
import { bossName, groundCells, hexInfo, markCells, moveSafety, myDanger, propCells, specialWords, type HexInfo } from "./boss-model";
import { FLAT_LAND_MS, dirAngle, flatLanding, type StageEvent } from "./boss-anim";
import { BOSS_FLAT_FOOT, BOSS_FLAT_TALL } from "./BossArt"; // the art lane's own measure of a boss on FLAT
import "./Boss.css";

type At = (q: number, r: number) => { x: number; y: number };

/** What HexMap draws for the boss (its `boss` prop): a layer under the lit moves, one over the units, each lit move's look. */
export interface HexMapBoss {
  under(at: At, size: number): ReactNode;
  over(at: At, size: number): ReactNode;
  /** A lit move's extra class ("lit-safe", "lit-danger") and the words its button adds. */
  lit(key: string): { cls: string; words: string } | undefined;
}

export interface BossFlatInput {
  view: Pick<ArenaView, "boss" | "units">;
  legal?: Pick<ArenaLegal, "moves" | "unit">;
  /** My hero (the "!" and the safe moves are mine only). */
  me?: number;
  reduced: boolean;
  /** The landing playing now (FLAT's effect), and the rise or phase shock at the boss. */
  landing?: StageEvent;
  shock?: StageEvent;
  /** A mouse over a boss hex, or a tap on one (undefined: off every one): the mark card. */
  onHex?: (info: HexInfo | undefined, x: number, y: number, how: "hover" | "tap") => void;
}

/** The FLAT board's boss layers for HexMap, or undefined (no boss: HexMap draws as before). */
export function bossFlat(i: BossFlatInput): HexMapBoss | undefined {
  const boss = i.view.boss;
  if (!boss) return undefined;
  const cue = myDanger(i.view, i.me, i.legal);
  const safety = moveSafety(i.legal, boss);
  const name = (m: { kind: string }) => specialWords(boss.kind, m.kind).name;
  const cells = markCells(boss);
  return {
    under: (at, size) => <BossUnder boss={boss} at={at} size={size} />,
    over: (at, size) => <BossOver input={i} at={at} size={size} alarm={cue ? cue.unit : undefined} safe={cue ? [...safety].filter(([, v]) => v === "safe").map(([k]) => k) : []} />,
    lit: (key) => {
      const s = safety.get(key);
      if (!s) return undefined;
      // The engine's word that the way there crosses burning ground (legal's `burns`, 2 damage once a round).
      const burns = i.legal?.moves.find((m) => hexKey(m) === key)?.burns ? ", through fire: 2 damage" : "";
      if (s === "danger") {
        const over = cells.find((c) => c.key === key)?.marks ?? [];
        return { cls: "lit-danger", words: `, inside ${over.map(name).join(" and ") || "a mark"}: it lands on its next turn${burns}` };
      }
      return cue ? { cls: "lit-safe", words: `, out of the danger${burns}` } : burns ? { cls: "lit-burns", words: burns } : undefined;
    },
  };
}

const DANGER = "#ff5a36";
const RISE = "#a98bff";

function chevron(c: { x: number; y: number }, size: number, angle: number | undefined): string | undefined {
  if (angle === undefined) return undefined;
  const a = (angle * Math.PI) / 180;
  const ux = Math.cos(a), uy = Math.sin(a), px = -uy, py = ux;
  const L = size * 0.32, W = size * 0.26;
  const tip = { x: c.x + ux * L, y: c.y + uy * L };
  const b1 = { x: c.x - ux * L * 0.2 + px * W, y: c.y - uy * L * 0.2 + py * W };
  const b2 = { x: c.x - ux * L * 0.2 - px * W, y: c.y - uy * L * 0.2 - py * W };
  return `M${b1.x.toFixed(1)},${b1.y.toFixed(1)} L${tip.x.toFixed(1)},${tip.y.toFixed(1)} L${b2.x.toFixed(1)},${b2.y.toFixed(1)}`;
}

/** A small warning triangle with a "!" (the mark's glyph, so it never reads by colour alone). */
function Warn({ x, y, s, fill = DANGER }: { x: number; y: number; s: number; fill?: string }) {
  return (
    <g className="boss-warn">
      <polygon points={`${x},${y - s} ${x + s * 0.95},${y + s * 0.7} ${x - s * 0.95},${y + s * 0.7}`} fill={fill} stroke="#14183a" strokeWidth={1.2} />
      <rect x={x - s * 0.12} y={y - s * 0.45} width={s * 0.24} height={s * 0.68} fill="#14183a" />
      <rect x={x - s * 0.12} y={y + s * 0.34} width={s * 0.24} height={s * 0.22} fill="#14183a" />
    </g>
  );
}

function BossUnder({ boss, at, size }: { boss: ArenaBoss; at: At; size: number }) {
  const id = useId().replace(/:/g, "");
  const hz = `bh${id}`, rz = `br${id}`;
  const cells = markCells(boss);
  return (
    <g className="boss-under" aria-hidden="true" data-boss-layer="under">
      <defs>
        <pattern id={hz} width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="4.5" height="9" fill={DANGER} opacity=".85" />
        </pattern>
        <pattern id={rz} width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
          <rect width="2" height="7" fill={RISE} opacity=".9" />
        </pattern>
      </defs>
      {groundCells(boss).map((g) => {
        const c = at(g.hex.q, g.hex.r);
        return (
          <g key={`g${g.key}`} className={`boss-ground ground-${g.kind}`} data-ground={g.kind} data-hex={g.key}>
            <polygon points={hexCorners(c.x, c.y, size - 1)} />
            {g.kind === "burning" && [-0.3, 0.05, 0.35].map((dx, k) => (
              <path key={k} className="flame" d={`M${c.x + dx * size - size * 0.12},${c.y + size * 0.3} q${size * 0.12},${-size * 0.55} ${size * 0.24},0 z`} />
            ))}
            {g.kind === "ash" && [[-0.3, 0.2], [0.25, -0.15], [0.1, 0.35], [-0.1, -0.3]].map(([dx, dy], k) => <rect key={k} className="fleck" x={c.x + dx * size} y={c.y + dy * size} width={3} height={3} />)}
            {g.kind === "flooded" && <path className="wave" d={`M${c.x - size * 0.45},${c.y + 4} q${size * 0.22},-5 ${size * 0.45},0 t${size * 0.45},0`} />}
            {g.kind === "drained" && <path className="crack" d={`M${c.x - size * 0.4},${c.y - size * 0.1} l${size * 0.25},${size * 0.15} l${size * 0.2},${-size * 0.2} l${size * 0.3},${size * 0.18}`} />}
          </g>
        );
      })}
      {cells.map((cell) => {
        const c = at(cell.hex.q, cell.hex.r);
        if (cell.role === "hit") {
          const ch = chevron(c, size, dirAngle(cell.dir));
          return (
            <g key={`m${cell.key}`} className="boss-mark mark-hit" data-mark={cell.marks.map((m) => m.kind).join(" ")} data-hex={cell.key}>
              <polygon points={hexCorners(c.x, c.y, size - 1)} className="mark-fill" />
              <polygon points={hexCorners(c.x, c.y, size - 1)} fill={`url(#${hz})`} className="mark-stripes" />
              {ch && <path d={ch} className="mark-chevron" />}
              {/* Its rim and its "!" are drawn again over every figure (BossOver), so danger reads first even under a
                  boss's 32x32 art. */}
            </g>
          );
        }
        if (cell.role === "rise" || cell.role === "anchor") {
          return (
            <g key={`m${cell.key}`} className={`boss-mark mark-${cell.role}`} data-mark="entrance" data-hex={cell.key}>
              <polygon points={hexCorners(c.x, c.y, size - 1)} fill={`url(#${rz})`} className="mark-stripes" />
              {cell.role === "anchor" && <path className="mark-anchor" d={`M${c.x},${c.y + size * 0.4} V${c.y - size * 0.35} M${c.x - size * 0.25},${c.y - size * 0.1} L${c.x},${c.y - size * 0.38} L${c.x + size * 0.25},${c.y - size * 0.1}`} />}
            </g>
          );
        }
        // A lane's stop and a crash wall: drawn over the figures (BossOver), so a boss beside his cairn never hides them.
        return null;
      })}
      {propCells(boss).map((p) => {
        const c = at(p.hex.q, p.hex.r);
        return (
          <g key={`p${p.key}`} className={`boss-prop prop-${p.prop}${p.spent ? " spent" : ""}`} data-prop={p.prop} data-hex={p.key}>
            {p.prop === "plate" && <><circle cx={c.x} cy={c.y + size * 0.18} r={size * 0.42} className="plate-rim" /><circle cx={c.x} cy={c.y + size * 0.18} r={size * 0.22} className="plate-boss" /></>}
            {p.prop === "switch" && <><rect x={c.x - size * 0.22} y={c.y + size * 0.2} width={size * 0.44} height={size * 0.18} className="switch-base" />
              <path d={`M${c.x},${c.y + size * 0.22} L${c.x + size * 0.28},${c.y - size * 0.3}`} className="switch-stick" />
              <circle cx={c.x + size * 0.28} cy={c.y - size * 0.3} r={size * 0.1} className="switch-knob" /></>}
            {p.prop === "lantern" && <><circle cx={c.x} cy={c.y} r={size * 0.5} className="lantern-glow" />
              <rect x={c.x - size * 0.16} y={c.y - size * 0.2} width={size * 0.32} height={size * 0.4} className="lantern-body" />
              <rect x={c.x - size * 0.2} y={c.y - size * 0.28} width={size * 0.4} height={size * 0.08} className="lantern-cap" /></>}
            {!["plate", "switch", "lantern"].includes(p.prop) && <circle cx={c.x} cy={c.y} r={size * 0.3} className="plate-rim" />}
          </g>
        );
      })}
    </g>
  );
}

function octagon(cx: number, cy: number, r: number): string {
  return Array.from({ length: 8 }, (_, i) => { const a = (Math.PI / 8) * (2 * i + 1); return `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`; }).join(" ");
}
function star(cx: number, cy: number, r: number, r2: number, n: number): string {
  return Array.from({ length: n * 2 }, (_, i) => { const a = (Math.PI / n) * i - Math.PI / 2; const rr = i % 2 ? r2 : r; return `${(cx + rr * Math.cos(a)).toFixed(1)},${(cy + rr * Math.sin(a)).toFixed(1)}`; }).join(" ");
}

function BossOver({ input, at, size, alarm, safe }: { input: BossFlatInput; at: At; size: number; alarm?: number; safe: string[] }) {
  const { view, reduced, landing, shock, onHex } = input;
  const boss = view.boss!;
  const ref = useRef<SVGGElement>(null);
  // The mark card: the hex under a mouse (hover) or a tap, found from the map's own coordinates.
  const onHexRef = useRef(onHex);
  onHexRef.current = onHex;
  const geo = useRef({ at, size, boss });
  geo.current = { at, size, boss };
  useEffect(() => {
    const svg = ref.current?.ownerSVGElement;
    if (!svg || !onHexRef.current) return;
    const find = (e: PointerEvent | MouseEvent): HexInfo | undefined => {
      const m = svg.getScreenCTM();
      if (!m) return undefined;
      const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
      const { at: g, size: s, boss: b } = geo.current;
      const keys = new Set<string>([...markCells(b).map((c) => c.key), ...groundCells(b).map((c) => c.key), ...propCells(b).map((c) => c.key)]);
      for (const k of keys) {
        const [q, r] = k.split(",").map(Number);
        const c = g(q, r);
        if (Math.hypot(pt.x - c.x, pt.y - c.y) < s * 0.86) return hexInfo(b, { q, r });
      }
      return undefined;
    };
    let shown = false;
    const move = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const info = find(e);
      if (info || shown) onHexRef.current?.(info, e.clientX, e.clientY, "hover");
      shown = !!info;
    };
    const leave = (e: PointerEvent) => { if (e.pointerType === "mouse" && shown) { shown = false; onHexRef.current?.(undefined, 0, 0, "hover"); } };
    const click = (e: MouseEvent) => onHexRef.current?.(find(e), e.clientX, e.clientY, "tap");
    svg.addEventListener("pointermove", move);
    svg.addEventListener("pointerleave", leave);
    svg.addEventListener("click", click);
    return () => { svg.removeEventListener("pointermove", move); svg.removeEventListener("pointerleave", leave); svg.removeEventListener("click", click); };
  }, []);
  const bossUnit = boss.unit !== undefined ? view.units[boss.unit] : undefined;
  const dazed = bossUnit && isActive(bossUnit) && (bossUnit.effects ?? []).some((e) => e.kind === "dazed");
  const me = alarm !== undefined ? view.units[alarm] : undefined;
  return (
    <g ref={ref} className={`boss-over${reduced ? " still" : ""}`} aria-hidden="true" data-boss-layer="over">
      {/* Danger first: each marked hex's rim and its "!" over every figure (a boss's big art, a hero's token), full
          strength; its stripes stay under, so the art's pixels still show through them. */}
      {markCells(boss).filter((c) => c.role === "hit" || c.role === "rise" || c.role === "anchor").map((cell) => {
        const c = at(cell.hex.q, cell.hex.r);
        const hit = cell.role === "hit";
        return (
          <g key={`t${cell.key}`} className={`boss-mark-top ${hit ? "top-hit" : "top-rise"}`} data-mark-top={cell.key}>
            <polygon points={hexCorners(c.x, c.y, size - 2)} className="mark-rim" />
            {hit && <Warn x={c.x - size * 0.56} y={c.y - size * 0.22} s={size * 0.17} />}
          </g>
        );
      })}
      {/* A lane's stop (a cream stop octagon with its bar, on the cairn) and a crash wall (a yellow star with its "!"),
          over the figures too: a boss stands beside his own cairns. */}
      {markCells(boss).filter((c) => c.role === "stop" || c.role === "crash").map((cell) => {
        const c = at(cell.hex.q, cell.hex.r);
        return cell.role === "stop" ? (
          <g key={`m${cell.key}`} className="boss-mark mark-stop" data-mark="stop" data-hex={cell.key}>
            <polygon points={octagon(c.x, c.y, size * 0.42)} className="stop-oct" />
            <rect x={c.x - size * 0.26} y={c.y - size * 0.07} width={size * 0.52} height={size * 0.14} className="stop-bar" />
          </g>
        ) : (
          <g key={`m${cell.key}`} className="boss-mark mark-crash" data-mark="crash" data-hex={cell.key}>
            <polygon points={star(c.x, c.y, size * 0.55, size * 0.28, 8)} className="crash-star" />
            <rect x={c.x - size * 0.06} y={c.y - size * 0.3} width={size * 0.12} height={size * 0.36} fill="#14183a" />
            <rect x={c.x - size * 0.06} y={c.y + size * 0.12} width={size * 0.12} height={size * 0.12} fill="#14183a" />
          </g>
        );
      })}
      {safe.map((k) => {
        const [q, r] = k.split(",").map(Number);
        const c = at(q, r);
        return (
          <g key={`s${k}`} className="boss-safe" data-safe={k}>
            {/* Low in the hex, so a prop's glyph in its middle still shows. */}
            <path d={`M${c.x - size * 0.14},${c.y + size * 0.42} l${size * 0.09},${size * 0.1} l${size * 0.2},${-size * 0.22}`} className="safe-check" />
          </g>
        );
      })}
      {/* A prop someone stands on: its badge on the hex's corner (the token covers the prop itself). */}
      {propCells(boss).filter((p) => view.units.some((u) => isActive(u) && u.q === p.hex.q && u.r === p.hex.r)).map((p) => {
        const c = at(p.hex.q, p.hex.r);
        const x = c.x - size * 0.6, y = c.y - size * 0.52;
        return (
          <g key={`pb${p.key}`} className={`boss-prop-badge prop-${p.prop}${p.spent ? " spent" : ""}`} data-prop-badge={p.prop}>
            <circle cx={x} cy={y} r={size * 0.24} className="badge-back" />
            {p.prop === "lantern" ? <rect x={x - size * 0.08} y={y - size * 0.12} width={size * 0.16} height={size * 0.22} className="lantern-body" />
              : p.prop === "switch" ? <><path d={`M${x - size * 0.06},${y + size * 0.12} L${x + size * 0.08},${y - size * 0.1}`} className="switch-stick" /><circle cx={x + size * 0.08} cy={y - size * 0.1} r={size * 0.06} className="switch-knob" /></>
                : <circle cx={x} cy={y} r={size * 0.13} className="plate-boss" />}
          </g>
        );
      })}
      {me && (() => {
        const c = at(me.q, me.r);
        return (
          <g className="boss-alarm" data-alarm={alarm}>
            {/* A red rim round my hex and a "!" badge on the token's shoulder: MOVE. */}
            <polygon points={hexCorners(c.x, c.y, size - 2)} className="alarm-rim" />
            <circle cx={c.x + size * 0.5} cy={c.y - size * 0.55} r={size * 0.38} className="alarm-dot" />
            <rect x={c.x + size * 0.5 - size * 0.075} y={c.y - size * 0.78} width={size * 0.15} height={size * 0.3} fill="#fff" />
            <rect x={c.x + size * 0.5 - size * 0.075} y={c.y - size * 0.42} width={size * 0.15} height={size * 0.13} fill="#fff" />
          </g>
        );
      })()}
      {dazed && bossUnit && (() => {
        const c = at(bossUnit.q, bossUnit.r);
        // Round the crown of its 32x32 art (BossArt: feet BOSS_FLAT_FOOT below the hex's middle, BOSS_FLAT_TALL high).
        const crown = c.y + size * (BOSS_FLAT_FOOT - BOSS_FLAT_TALL) + size * 0.15;
        return (
          <g className="boss-dazed" data-dazed transform={`translate(${c.x.toFixed(1)},${crown.toFixed(1)})`}>
            <g className="dazed-spin">
              {[0, 1, 2].map((k) => { const a = (k / 3) * Math.PI * 2; return <polygon key={k} points={star(Math.cos(a) * size * 0.6, Math.sin(a) * size * 0.2, size * 0.18, size * 0.08, 5)} className="dazed-star" />; })}
            </g>
          </g>
        );
      })()}
      {!reduced && landing && <Landing key={landing.n} e={landing} at={at} size={size} />}
      {!reduced && shock && bossUnit && (() => {
        const c = at(shock.at?.q ?? bossUnit.q, shock.at?.r ?? bossUnit.r);
        return <circle key={shock.n} cx={c.x} cy={c.y} r={size * 1.6} className={`boss-shock shock-${shock.beat}`} data-shock={shock.beat} />;
      })()}
    </g>
  );
}

/** A landing on FLAT: each hex gets its special's effect, staggered along the mark (CSS: Boss.css .land-*). */
function Landing({ e, at, size }: { e: StageEvent; at: At; size: number }) {
  const { style, colour } = flatLanding(e);
  const hexes = e.hexes ?? [];
  return (
    <g className={`boss-land land-${style}`} data-landing={style} style={{ ["--land" as string]: colour }}>
      {hexes.map((h, i) => {
        const c = at(h.q, h.r);
        const delay = `${Math.round((i / Math.max(1, hexes.length)) * (style === "lamp" ? 520 : 360))}ms`;
        return (
          <g key={hexKey(h)} style={{ animationDelay: delay }} className="land-hex">
            <polygon points={hexCorners(c.x, c.y, size - 1)} className="land-flash" style={{ animationDelay: delay }} />
            {style === "stone" && [-0.25, 0.2].map((dx, k) => <rect key={k} className="land-stone" style={{ animationDelay: delay }} x={c.x + dx * size - size * 0.14} y={c.y - size * 0.14} width={size * 0.28} height={size * 0.26} />)}
            {(style === "fire") && [-0.25, 0, 0.25].map((dx, k) => <path key={k} className="land-flame" style={{ animationDelay: delay }} d={`M${c.x + dx * size - size * 0.12},${c.y + size * 0.3} q${size * 0.12},${-size * 0.75} ${size * 0.24},0 z`} />)}
            {(style === "bell" || style === "fan") && <circle cx={c.x} cy={c.y} r={size * 0.7} className="land-ring" style={{ animationDelay: delay }} />}
            {(style === "surge" || style === "drain") && <circle cx={c.x} cy={c.y} r={size * 0.75} className="land-ripple" style={{ animationDelay: delay }} />}
            {style === "lamp" && <rect x={c.x - size * 0.9} y={c.y - size * 0.18} width={size * 1.8} height={size * 0.36} className="land-beam" style={{ animationDelay: delay }} />}
          </g>
        );
      })}
    </g>
  );
}

// ---------------------------------------------------------------- the mark card

/**
 * The card over the board for a boss hex (as the unit card: kept inside the board, never taking a click). `aside`: a
 * unit card shows too (a hero standing in a mark): this one opens above and to the left of the pointer instead (the
 * unit card's side is below and right), so the two never cover each other.
 */
export function MarkCard({ info, x, y, host, aside }: { info: HexInfo; x: number; y: number; host: RefObject<HTMLElement>; aside?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>();
  useLayoutEffect(() => {
    const h = host.current?.getBoundingClientRect();
    const c = ref.current?.getBoundingClientRect();
    if (!h || !c) return;
    const gap = 14;
    const right = x - h.left + gap, leftSide = x - h.left - gap - c.width;
    const below = y - h.top + gap, above = y - h.top - gap - c.height;
    let left = aside ? leftSide : right;
    let top = aside ? above : below;
    if (aside && left < 0) left = right;
    if (aside && top < 0) top = Math.max(0, below);
    if (!aside && left + c.width > h.width) left = Math.max(0, leftSide);
    if (!aside && top + c.height > h.height) top = Math.max(0, above);
    setPos({ left: Math.max(0, Math.min(left, h.width - c.width)), top });
  }, [x, y, info.key, host, aside]);
  return (
    <div ref={ref} className={`mark-card tone-${info.tone}`} role="note" aria-label={`${info.title}. ${info.lines.join(" ")}`} data-mark-card={info.key}
      style={pos ? { left: pos.left, top: pos.top } : { left: 0, top: 0, visibility: "hidden" }}>
      <b className="mark-card-title pix">{info.title.toUpperCase()}</b>
      {info.lines.map((l) => <p key={l}>{l}</p>)}
    </div>
  );
}

// ---------------------------------------------------------------- the stage over the board

/** A beat's words on the clock: from (when the 3D board reaches it in its queue) until. */
export interface StageShow { e: StageEvent; from: number; until: number }

/**
 * The beats a person reads over the board: the entrance (the board dims, its line), the rise's line, a phase (its banner
 * and a flash), the fall's line; and a smaller line for the boss's own words, a USE, a daze or a crash. Under reduced
 * motion the words still show (they are the fight), nothing flashes or slides.
 */
export function BossStage({ shows, reduced, coming, top }: { shows: StageShow[]; reduced: boolean; coming: boolean; top: number }) {
  // The banner that started last (they queue one after another, ArenaBoard), and the newest of the smaller lines.
  const banner = shows.filter((s) => ["coming", "rise", "phase", "fall"].includes(s.e.beat)).sort((a, b) => b.from - a.from)[0];
  const toast = [...shows].reverse().find((s) => !["coming", "rise", "phase", "fall", "land", "mark", "cancel", "harm"].includes(s.e.beat) && (s.e.text || s.e.beat === "dazed" || s.e.beat === "crash"));
  const dim = banner?.e.beat === "coming";
  const flash = !reduced && banner?.e.beat === "phase";
  const words = (e: StageEvent) => e.beat === "dazed" ? "Dazed: it loses this turn." : e.beat === "crash" ? "CRASH! Dazed: it loses its next turn." : e.text ?? "";
  return (
    <div className={`boss-stage${reduced ? " still" : ""}${coming ? " is-coming" : ""}`} style={{ top }} aria-hidden={!banner && !toast ? true : undefined} data-boss-stage>
      {dim && <div className="stage-dim" key={`d${banner!.e.n}`} />}
      {flash && <div className="stage-flash" key={`f${banner!.e.n}`} data-flash />}
      {banner && (
        <div className={`stage-banner beat-${banner.e.beat}`} key={`b${banner.e.n}`} role="status" data-banner={banner.e.beat}>
          {banner.e.beat === "phase" && <b className="pix stage-kicker">PHASE {banner.e.phase}</b>}
          {banner.e.beat === "coming" && <b className="pix stage-kicker">A BOSS COMES</b>}
          {banner.e.beat === "rise" && banner.e.boss && <b className="pix stage-kicker">{bossName(banner.e.boss).toUpperCase()}</b>}
          {banner.e.beat === "fall" && <b className="pix stage-kicker">IT FALLS</b>}
          <span className="stage-line">{banner.e.text}</span>
        </div>
      )}
      {toast && <div className={`stage-toast beat-${toast.e.beat}`} key={`t${toast.e.n}`} role="status" data-toast={toast.e.beat}>{words(toast.e)}</div>}
    </div>
  );
}

/** How long each beat's words stay over the board (ms). */
export const STAGE_SHOW_MS: Readonly<Record<string, number>> = Object.freeze({ coming: 4200, rise: 3000, phase: 3400, fall: 3800, say: 2800, use: 2400, dazed: 2400, crash: 2600 });

export { FLAT_LAND_MS };
