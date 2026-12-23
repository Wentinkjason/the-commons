// What: HEX-ARENA-SPEC on the web, the arena's map: one SVG of pointy-top hexes in flat 16-bit tiles (floor, door, water,
// pit, wall), the units as tokens drawn from their 16x16 sprites (packages/shared arena-sprites.ts) with an HP bar, the
// unit whose turn it is ringed and named NOW, and on my turn the hexes I can reach lit (each a button: tap or Enter to
// move there) and the units in reach ringed (each a button: tap or Enter to attack, or to heal for a cleric).
// Why: the owner's word, "a tabletop RPG with hexagonal squares" (TG 37180): the board people play on. Hexes stay at
// least 45 px across (HEX_MIN) so a thumb can hit one; on a phone the map pans inside its box instead of shrinking.
// Every lit hex and target is in the tab order with words for screen readers ("Move to q 2, r 3, 1 step").
// How to tell it works: e2e/arena.mjs (taps a lit hex, taps a target, the tokens move live; 344 to 1440 px).
// Changed 2026-12-05 (the board in 3D, arena/ArenaBoard.tsx): this map is FLAT, unchanged, and also the 3D board's
// visually hidden twin for the keyboard and screen readers; there it reports the hex the keyboard is on (onFocusHex) so
// the 3D board can ring it. Without that prop nothing here differs from before.
// 2026-12-23 (the owner: "everything in the arena teleports to the new position"): FLAT plays a round too. Given
// `drawn` (arena-anim.ts drawnState of the shared queue, arena-pace.ts), each token stands where the round has got to,
// a walker slides hex to hex, a swing lunges at its target, a shot or a spell flies to it, the blow's number (or MISS,
// BLOCKED, +heal) rises off the target, a falling unit fades, and the unit acting wears the NOW ring. Not given (the
// 3D board's hidden twin, a still board), exactly as before.
// What makes it stale: a second map (the map comes from the view), fog of war, sprites a player draws.
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  ARENA_COLOURS, ARENA_MAPS, ARENA_SPRITES, PALETTE, SPRITE_SIZE, UNIT_STATS, hexKey, isActive, mapHexes, maxHpOf,
  type ArenaLegal, type ArenaView,
} from "@commons/shared";
import { IMPACT, lunge, statusLooks, type AnimNow, type DrawnState } from "./arena-anim";
import { HEX_MIN, TILE_FILL, hexCenter, hexCorners, hexSizeFor, mapBox, unitLabel, type PlayerName } from "./arena-model";
import { BossArt, isBossUnit } from "./BossArt"; // 2026-12-17 (card #8): a boss drawn big, under the units, taking no tap
import type { HexMapBoss } from "./BossLayer"; // 2026-12-17 (card #8): the boss's marks, ground and props (its only hook here)

/** A sprite's rows as rects (horizontal runs merged), inside a 16x16 box. */
function SpriteRects({ rows }: { rows: readonly string[] }) {
  const out: JSX.Element[] = [];
  rows.forEach((row, y) => {
    let x = 0;
    while (x < SPRITE_SIZE) {
      const ch = row[x];
      const col = ch && ch !== "." ? PALETTE[ch] : undefined;
      if (!col) { x++; continue; }
      let end = x + 1;
      while (end < SPRITE_SIZE && row[end] === ch) end++;
      out.push(<rect key={`${x},${y}`} x={x} y={y} width={end - x} height={1} fill={col.hex} />);
      x = end;
    }
  });
  return <>{out}</>;
}

export interface HexMapProps {
  arena: ArenaView;
  /** My options while it is my turn (lit hexes, targets), else undefined. */
  legal?: ArenaLegal;
  player?: PlayerName;
  busy?: boolean;
  onMove?: (q: number, r: number) => void;
  /** A target tapped: attack it (or heal it, when `healing`). */
  onTarget?: (unit: number) => void;
  /** HEAL picked: the ringed units are the ones I can heal. */
  healing?: boolean;
  /**
   * The keyboard's hex (a lit hex or a target focused), or undefined when focus leaves the map: the 3D board, whose
   * visually hidden twin this map is (arena/ArenaBoard.tsx), rings it. Nothing else changes on the flat map.
   */
  onFocusHex?: (key: string | undefined) => void;
  /**
   * The unit card (2026-12-06, arena/ArenaBoard.tsx): a mouse over a unit ("hover", undefined when it leaves), a tap on a
   * unit or anywhere else on the map ("tap", undefined off every unit). A target's tap still attacks as before.
   */
  onInspect?: (unit: number | undefined, x: number, y: number, how: "hover" | "tap") => void;
  /** A unit just hit: its token flashes once (FLAT only, never under reduced motion). */
  flash?: number;
  /** 2026-12-09: a unit just raised (a Necromancer's skeleton): a red ring flashes on its hex and its token fades in. */
  raising?: number;
  /** Under REDUCE MOTION: no fade, the ring drawn still for its one beat. */
  raiseStill?: boolean;
  /** 2026-12-10: the raise is a Warden's Resurrection (the fallen hero itself): the ring is gold, not red. */
  raiseGold?: boolean;
  /**
   * 2026-12-09 (the owner: the board "scaled for a phone" on a computer): the height FLAT may fill (arena/ArenaBoard.tsx:
   * most of the window, as the 3D board's box, or the screen less the tools in FULL SCREEN). Given, the hexes grow with
   * the box past HEX_MAX to fit both ways (arena-model.ts hexSizeFor); not given (the 3D board's hidden twin), as before.
   */
  fitHeight?: number;
  /** 2026-12-17: the boss's layers (arena/BossLayer.tsx bossFlat): under the lit moves, over the units, each lit move's look. */
  boss?: HexMapBoss;
  /** 2026-12-23: while a round plays: where each unit is drawn (drawnState), the event playing, and the unit acting. */
  drawn?: DrawnState["units"];
  playing?: AnimNow;
  acting?: number;
}

const hexColour = (c: number) => `#${(c & 0xffffff).toString(16).padStart(6, "0")}`;

export function HexMap({ arena, legal, player, busy, onMove, onTarget, healing, onFocusHex, onInspect, flash, raising, raiseStill, raiseGold, fitHeight, boss, drawn, playing, acting }: HexMapProps) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const set = () => setWidth(el.clientWidth);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const touch = typeof matchMedia === "function" && (matchMedia("(pointer: coarse)").matches || matchMedia("(max-width: 760px)").matches);
  const size = width ? hexSizeFor(arena.map, width, touch, fitHeight) : HEX_MIN;
  const { width: w, height: h, x0, y0 } = mapBox(arena.map, size);
  const map = ARENA_MAPS[arena.map];
  const tiles = useMemo(() => mapHexes(map), [map]);
  const lit = new Map((legal?.moves ?? []).map((m) => [hexKey(m), m]));
  const targets = new Set(healing ? legal?.heal ?? [] : legal?.attack ?? []);
  const now = drawn && acting !== undefined ? acting : arena.turn?.unit;
  // 2026-12-23: a unit's drawn place while a round plays (between two hexes on a walk), else its hex.
  const ev = playing?.event;
  const t = playing?.t ?? 0;
  const placeOf = (i: number): { x: number; y: number } => {
    const u = arena.units[i];
    const d = drawn?.[i];
    if (!d) return at(u.q, u.r);
    if (d.walk) {
      const a = at(d.walk.from.q, d.walk.from.r), b = at(d.walk.to.q, d.walk.to.r);
      return { x: a.x + (b.x - a.x) * d.walk.k, y: a.y + (b.y - a.y) * d.walk.k };
    }
    return at(d.q, d.r);
  };
  const looks = arena.units.map((u) => statusLooks(u));
  /** 2026-12-10: the fallen heroes the Warden whose turn it is could resurrect now (legal's targets). */
  const rez = (legal?.abilities.find((a) => a.key === "resurrect")?.targets ?? []).filter((i) => arena.units[i] && !isActive(arena.units[i]));
  const at = (q: number, r: number) => { const c = hexCenter({ q, r }, size); return { x: c.x + x0, y: c.y + y0 }; };
  const key = (fn: () => void) => (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fn(); }
  };
  const focusOf = (k: string) => (onFocusHex ? { onFocus: () => onFocusHex(k), onBlur: () => onFocusHex(undefined) } : {});

  // Keep the unit whose turn it is in view when the map pans (a phone).
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || now === undefined || el.scrollWidth <= el.clientWidth) return;
    const u = arena.units[now];
    const c = at(u.q, u.r);
    el.scrollLeft = Math.max(0, c.x - el.clientWidth / 2);
  }, [now, arena.turn?.number, size]);

  return (
    <div className="hexmap-box" ref={box} data-hex-size={size}>
      <svg className="hexmap" width={Math.ceil(w)} height={Math.ceil(h)} viewBox={`0 0 ${w.toFixed(1)} ${h.toFixed(1)}`}
        role="group" aria-label={`${arena.mapName}: the arena's map`}
        {...(onInspect ? {
          onClick: (e: React.MouseEvent<SVGSVGElement>) => {
            const t = (e.target as Element).closest?.("[data-unit]");
            onInspect(t ? Number((t as HTMLElement).dataset.unit) : undefined, e.clientX, e.clientY, "tap");
          },
        } : {})}>
        <g aria-hidden="true">
          {tiles.map(({ hex, tile }) => {
            const c = at(hex.q, hex.r);
            return (
              <g key={hexKey(hex)} className={`tile tile-${tile}`}>
                <polygon points={hexCorners(c.x, c.y, size - 0.5)} fill={TILE_FILL[tile]} />
                {tile === "water" && <path d={`M${c.x - size * 0.45},${c.y + 2} q${size * 0.22},-5 ${size * 0.45},0 t${size * 0.45},0`} className="wave" />}
                {tile === "pit" && <polygon points={hexCorners(c.x, c.y, size * 0.55)} className="pit-core" />}
                {tile === "wall" && <polygon points={hexCorners(c.x, c.y, size * 0.7)} className="wall-top" />}
                {tile === "door" && <rect x={c.x - size * 0.3} y={c.y - size * 0.45} width={size * 0.6} height={size * 0.9} className="door-boards" />}
              </g>
            );
          })}
        </g>
        {boss?.under(at, size)}
        {/* My reachable hexes: each a button. */}
        {[...lit.values()].map((m) => {
          const c = at(m.q, m.r);
          const bl = boss?.lit(hexKey(m));
          const label = `Move to q ${m.q}, r ${m.r}, ${m.cost} ${m.cost === 1 ? "step" : "steps"}${m.targets.length ? `, then in reach: ${m.targets.map((t) => unitLabel(arena, t, player, false)).join(", ")}` : ""}${bl?.words ?? ""}`;
          return (
            <polygon
              key={`lit-${hexKey(m)}`} className={`lit${m.targets.length ? " lit-reach" : ""}${bl ? ` ${bl.cls}` : ""}`} points={hexCorners(c.x, c.y, size - 0.5)}
              role="button" tabIndex={0} aria-label={label} aria-disabled={busy || undefined}
              data-hex={hexKey(m)} onClick={() => !busy && onMove?.(m.q, m.r)} onKeyDown={key(() => !busy && onMove?.(m.q, m.r))}
              {...focusOf(hexKey(m))}
            />
          );
        })}
        <BossArt arena={arena} size={size} at={at} flash={flash} lit={[...lit.values()]} />
        {/*
          2026-12-10, the Warden's Resurrection: a fallen hero it could bring back this turn lies on its hex, dimmed, in a gold
          ring (FLAT draws no fallen unit otherwise); the RESURRECTION button names it.
        */}
        {rez.map((i) => {
          const u = arena.units[i];
          const c = at(u.q, u.r);
          const s = size * 1.25;
          return (
            <g key={`rez${i}`} className="rez-target" data-rez-target={i} role="img" aria-label={`${unitLabel(arena, i, player)} lies fallen here: Resurrection can bring it back`}>
              <circle cx={c.x} cy={c.y} r={size * 0.7} className="rez-ring" />
              <svg x={c.x - s / 2} y={c.y - s / 2 - size * 0.08} width={s} height={s} viewBox="0 0 16 16" shapeRendering="crispEdges" opacity={0.45}>
                <SpriteRects rows={ARENA_SPRITES[u.kind]} />
              </svg>
            </g>
          );
        })}
        {/* The units. */}
        {arena.units.map((u0, i) => {
          const d = drawn?.[i];
          const falling = !!ev && ev.kind === "down" && ev.unit === i;
          const crumbling = falling && ev.kind === "down" && !!ev.crumble;
          if (d ? d.out || (d.down && !falling) : !isActive(u0)) return null;
          const u = d ? { ...u0, hp: d.hp } : u0;
          let c = placeOf(i);
          if (crumbling) c = { x: c.x, y: c.y + size * 0.35 * t }; // round 2: a crumble sinks; a kill only fades
          // A swing: the attacker lunges a third of a hex at its target and back.
          if (ev && ev.kind === "melee" && ev.unit === i && ev.target !== i && arena.units[ev.target]) {
            const to = placeOf(ev.target);
            const k = 0.35 * lunge(t);
            c = { x: c.x + (to.x - c.x) * k, y: c.y + (to.y - c.y) * k };
          }
          const s = size * 1.25;
          const max = maxHpOf(u) ?? u.hp; // 2026-12-11: a party-scaled monster's own max (maxHp)
          const isTarget = targets.has(i);
          const label = `${unitLabel(arena, i, player)}, ${UNIT_STATS[u.kind].name.toLowerCase()}, ${u.hp} of ${max} HP${i === now ? ", whose turn it is" : ""}`;
          const act = () => !busy && onTarget?.(i);
          return (
            <g
              key={`u${i}`} className={`token side-${u.side}${i === now ? " now" : ""}${isTarget ? " target" : ""}${flash === i ? " flash" : ""}${raising === i && !raiseStill ? " raising" : ""}`}
              data-unit={i} data-hex={d ? hexKey(d) : hexKey(u)} {...(falling ? { opacity: Math.max(0.15, 1 - t), "data-falling": "" } : {})}
              {...(onInspect ? {
                onPointerEnter: (e: React.PointerEvent) => { if (e.pointerType === "mouse") onInspect(i, e.clientX, e.clientY, "hover"); },
                onPointerLeave: (e: React.PointerEvent) => { if (e.pointerType === "mouse") onInspect(undefined, e.clientX, e.clientY, "hover"); },
              } : {})}
              {...(isTarget ? {
                role: "button", tabIndex: 0, "aria-label": `${healing ? "Heal" : "Attack"} ${label}`, onClick: act, onKeyDown: key(act),
                ...focusOf(hexKey(u)),
              } : { role: "img", "aria-label": label })}
            >
              {/* The whole hex is the tap target (45 px across at the smallest size), the ring drawn inside it. */}
              {isTarget && <polygon points={hexCorners(c.x, c.y, size - 0.5)} className="token-hit" />}
              {raising === i && <circle cx={c.x} cy={c.y} r={size * 0.7} className={`raise-ring${raiseStill ? " still" : ""}${raiseGold ? " gold" : ""}`} />}
              <polygon points={hexCorners(c.x, c.y, size - 4)} className="token-ring" stroke={PALETTE[ARENA_COLOURS[u.kind]].hex} />
              {looks[i].lifetap && <ellipse cx={c.x} cy={c.y + size * 0.5} rx={size * 0.42} ry={size * 0.12} className="lifetap-glow" data-lifetap />}
              {isBossUnit(u) ? <polygon points={hexCorners(c.x, c.y, size - 0.5)} className="boss-hit" /> /* its art: BossArt, under the units */ : (
                <svg x={c.x - s / 2} y={c.y - s / 2 - size * 0.08} width={s} height={s} viewBox="0 0 16 16" shapeRendering="crispEdges">
                  <SpriteRects rows={ARENA_SPRITES[u.kind]} />
                </svg>
              )}
              {/* 2026-12-10, the Warden's: a Bubble (a pale sky dome over the token) and a Guard (a small silver shield at its side). */}
              {looks[i].bubble && <circle cx={c.x} cy={c.y - size * 0.06} r={size * 0.66} className="bubble-dome" data-bubble />}
              {looks[i].guarded && (
                <path d={`M${c.x - size * 0.78},${c.y - size * 0.3} h${size * 0.3} v${size * 0.26} l${-size * 0.15},${size * 0.2} l${-size * 0.15},${-size * 0.2} z`} className="guard-mark" data-guarded />
              )}
              <rect x={c.x - size * 0.55} y={c.y + size * 0.55} width={size * 1.1} height={4} className="hp-back" />
              <rect x={c.x - size * 0.55} y={c.y + size * 0.55} width={(size * 1.1 * u.hp) / max} height={4} className={`hp-bar${u.hp * 3 <= max ? " low" : ""}`} />
            </g>
          );
        })}
        {boss?.over(at, size)}
        {/* 2026-12-23: the blow playing (FLAT): a shot's missile on its way, then the number rising off the target. */}
        {drawn && ev && (ev.kind === "melee" || ev.kind === "shot" || ev.kind === "heal") && arena.units[ev.target] && (() => {
          const from = placeOf(ev.unit), to = placeOf(ev.target);
          const impact = ev.kind === "heal" ? 0.35 : IMPACT[ev.kind];
          const colour = hexColour(ev.look.colour);
          const words = ev.kind === "heal" ? `+${ev.amount}` : ev.blocked ? "BLOCKED" : ev.outcome === "miss" ? "MISS" : `-${ev.amount}${ev.outcome === "crit" ? "!" : ""}`;
          const k = Math.min(1, t / impact);
          const rise = t >= impact ? (t - impact) / (1 - impact) : 0;
          return (
            <g aria-hidden="true" className="flat-fx" data-fx={ev.kind}>
              {ev.kind === "shot" && t < impact && ev.unit !== ev.target && (
                <circle cx={from.x + (to.x - from.x) * k} cy={from.y + (to.y - from.y) * k - Math.sin(Math.PI * k) * size * 0.4} r={size * 0.16} fill={colour} className="fx-missile" />
              )}
              {ev.kind === "heal" && ev.unit !== ev.target && t < impact && (
                <line x1={from.x} y1={from.y} x2={from.x + (to.x - from.x) * k} y2={from.y + (to.y - from.y) * k} stroke={colour} strokeWidth={3} className="fx-beam" />
              )}
              {t >= impact && (
                <text x={to.x} y={to.y - size * (0.7 + 0.5 * rise)} textAnchor="middle" className={`fx-num ${ev.kind === "heal" ? "heal" : ev.outcome === "miss" || ev.blocked ? "miss" : ev.outcome}`}
                  opacity={1 - Math.max(0, rise - 0.6) / 0.4} data-fx-num={words}>{words}</text>
              )}
            </g>
          );
        })()}
        {/* Round 2: a pet's end in words where it stood: a crumble on schedule never reads as a kill. */}
        {drawn && ev && ev.kind === "down" && arena.units[ev.unit]?.summon && (() => {
          const c = placeOf(ev.unit);
          const words = ev.crumble ? "CRUMBLES" : "DESTROYED";
          return <text aria-hidden="true" x={c.x} y={c.y - size * (0.7 + 0.4 * t)} textAnchor="middle" className={`fx-num ${ev.crumble ? "crumble" : "kill"}`} data-fx-num={words}>{words}</text>;
        })()}
        {drawn && ev && ev.kind === "area" && (() => {
          const c = at(ev.center.q, ev.center.r);
          return <circle aria-hidden="true" cx={c.x} cy={c.y} r={size * 1.75 * ev.radius * Math.min(1, t * 1.6) + size * 0.3} className="fx-area" stroke={hexColour(ev.look.colour)} opacity={1 - t} data-fx="area" />;
        })()}
      </svg>
    </div>
  );
}
