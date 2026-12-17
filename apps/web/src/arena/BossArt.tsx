// What: a boss drawn big (card #8), FLAT and on the unit card: its 32x32 look (packages/shared arena-boss-sprites.ts,
// the one bossLook picks: its phase, dazed) about one and a half hexes tall (BOSS_FLAT_TALL), its feet on its own hex
// and the rest rising over the hexes behind it. HexMap draws the art in a layer of its own between the lit hexes and the
// units: it takes no tap (pointer-events none), so a lit hex under it is still the lit hex a tap meets, and every lit
// hex it overlaps has its outline drawn again over it (.lit-over: the lit hexes' own fill under the art washed the boss
// out, 12/17's first pictures), at full strength off the boss and at 30% across its own pixels (the coordinator, 12/17:
// at full strength the lines crossed the bosses' faces); every other token is drawn over it and takes its own tap. The boss's own hex keeps its
// token (its ring's line, its bar, a clear hit polygon: hover, tap, attack) in the units layer as any unit's. The unit
// card shows the same look, bigger.
// Why: the owner, 2026-12-11: "I want the boss fights to feel like boss fights". A regular's 16x16 token is 1.25 hex
// sizes across; a boss drawn as one would be a regular.
// How to tell it works: BossArt.test.tsx (the box anchored on the hex, the art taking no tap, the lit outlines over it,
// the look swapping with the phase, the card's art); e2e/arena-boss-art.mjs (pictures on the real board, and the
// element at each lit hex's middle under the art is that lit hex).
// What makes it stale: hexes drawn another way (HexMap's sizes), a boss with frames, a second boss on a map.
import { BOSS_LOOK_SIZE, PALETTE, bossLook, bossLookRows, hexKey, isActive, isBossKind, type ArenaUnit, type ArenaView } from "@commons/shared";
import { hexCorners } from "./arena-model";
import { useId } from "react";
import "./BossArt.css";

/** The art's height in hex sizes (centre to corner): 2.9 is 1.45 hexes corner to corner. */
export const BOSS_FLAT_TALL = 2.9;
/** Where its feet stand, below the hex's centre, in hex sizes: just above the HP bar (HexMap draws it at 0.55). */
export const BOSS_FLAT_FOOT = 0.5;

/** A unit that is drawn as a boss. */
export const isBossUnit = (u: Pick<ArenaUnit, "kind">) => isBossKind(u.kind);

/** A look's lowest opaque row and the middle of its two lowest rows' columns (its feet), in pixels. */
export function lookAnchor(rows: readonly string[]): { foot: number; mid: number } {
  let foot = -1;
  rows.forEach((r, y) => { if (/[^.]/.test(r)) foot = y; });
  if (foot < 0) return { foot: rows.length - 1, mid: rows.length / 2 };
  let lo = Infinity;
  let hi = -Infinity;
  for (const y of [foot - 1, foot]) {
    const r = rows[y] ?? "";
    for (let x = 0; x < r.length; x++) if (r[x] !== ".") { lo = Math.min(lo, x); hi = Math.max(hi, x); }
  }
  return { foot, mid: (lo + hi + 1) / 2 };
}

/** The look's box on the map for a boss on the hex centred at (cx, cy), hexes of `size`: its feet on the hex. */
export function bossArtBox(rows: readonly string[], cx: number, cy: number, size: number) {
  const h = size * BOSS_FLAT_TALL;
  const px = h / BOSS_LOOK_SIZE;
  const { foot, mid } = lookAnchor(rows);
  return { x: cx - mid * px, y: cy + size * BOSS_FLAT_FOOT - (foot + 1) * px, w: px * BOSS_LOOK_SIZE, h };
}

/** A grid of palette letters of any width as rects (horizontal runs merged). */
export function PixelRects({ rows }: { rows: readonly string[] }) {
  const out: JSX.Element[] = [];
  rows.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const ch = row[x];
      const col = ch && ch !== "." ? PALETTE[ch] : undefined;
      if (!col) { x++; continue; }
      let end = x + 1;
      while (end < row.length && row[end] === ch) end++;
      out.push(<rect key={`${x},${y}`} x={x} y={y} width={end - x} height={1} fill={col.hex} />);
      x = end;
    }
  });
  return <>{out}</>;
}

/** A look's opaque pixels as runs on the map (whatever their colour), for the outlines' mask and clip. */
export function opaqueRuns(rows: readonly string[], box: { x: number; y: number; w: number }) {
  const px = box.w / BOSS_LOOK_SIZE;
  const out: { x: number; y: number; w: number; h: number }[] = [];
  rows.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (row[x] === ".") { x++; continue; }
      let end = x + 1;
      while (end < row.length && row[end] !== ".") end++;
      out.push({ x: box.x + x * px, y: box.y + y * px, w: (end - x) * px, h: px });
      x = end;
    }
  });
  return out;
}

/** How strong a lit hex's outline is where it crosses a boss's own pixels (it stands in front of the hex behind it). */
export const LIT_OVER_BOSS = 0.3;

/**
 * FLAT: every boss standing, its look big, in one layer (HexMap puts it over the lit hexes and under the units). `at`
 * is HexMap's hex centre; `flash`, a unit just hit (its art flashes as a token does); `lit`, my lit hexes: each one the
 * art overlaps has its outline drawn again over the art (never a tap: the lit hex under it takes the tap), at full
 * strength off the boss and at LIT_OVER_BOSS across its own pixels, so the figure reads solid, standing in front.
 */
export function BossArt({ arena, size, at, flash, lit = [] }: {
  arena: Pick<ArenaView, "units" | "boss">; size: number; at: (q: number, r: number) => { x: number; y: number }; flash?: number;
  lit?: readonly { q: number; r: number }[];
}) {
  // Two FLAT maps can share a page (3D's hidden twin): the mask's and clip's ids are this one's own.
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const bosses = arena.units.flatMap((u, i) => {
    const kind = u.kind;
    if (!isBossKind(kind) || !isActive(u)) return [];
    const look = bossLook(arena, i);
    const rows = bossLookRows(kind, look);
    const c = at(u.q, u.r);
    return [{ i, look, rows, box: bossArtBox(rows, c.x, c.y, size) }];
  });
  if (!bosses.length) return null;
  // A lit hex the art overlaps: its corners' box meets an art's box.
  const over = lit.filter((m) => {
    const c = at(m.q, m.r);
    return bosses.some(({ box: b }) => c.x + size > b.x && c.x - size < b.x + b.w && c.y + size > b.y && c.y - size < b.y + b.h);
  });
  const runs = bosses.flatMap(({ rows, box }) => opaqueRuns(rows, box));
  const outlines = (tag: string) => over.map((m) => {
    const c = at(m.q, m.r);
    return <polygon key={`${tag}-${hexKey(m)}`} className="lit-over" points={hexCorners(c.x, c.y, size - 0.5)} {...(tag === "off" ? { "data-lit-over": hexKey(m) } : {})} />;
  });
  return (
    <g className="boss-art" aria-hidden="true">
      {bosses.map(({ i, look, rows, box: b }) => (
        <svg key={`boss${i}`} className={`boss-look${flash === i ? " flash" : ""}`} data-boss-art={i} data-look={look}
          x={b.x} y={b.y} width={b.w} height={b.h} viewBox={`0 0 ${BOSS_LOOK_SIZE} ${BOSS_LOOK_SIZE}`} shapeRendering="crispEdges">
          <PixelRects rows={rows} />
        </svg>
      ))}
      {over.length > 0 && (
        <>
          <defs>
            <mask id={`${id}-off`} maskUnits="userSpaceOnUse" x={-1e4} y={-1e4} width={2e4} height={2e4}>
              <rect x={-1e4} y={-1e4} width={2e4} height={2e4} fill="white" />
              {runs.map((r, k) => <rect key={k} x={r.x} y={r.y} width={r.w} height={r.h} fill="black" shapeRendering="crispEdges" />)}
            </mask>
            <clipPath id={`${id}-on`}>
              {runs.map((r, k) => <rect key={k} x={r.x} y={r.y} width={r.w} height={r.h} />)}
            </clipPath>
          </defs>
          <g mask={`url(#${id}-off)`} data-lit-over-off="">{outlines("off")}</g>
          <g clipPath={`url(#${id}-on)`} opacity={LIT_OVER_BOSS} data-lit-over-on="">{outlines("on")}</g>
        </>
      )}
    </g>
  );
}

/** The unit card's picture of a boss: its look now, or undefined for anyone else. */
export function bossCardLook(arena: Pick<ArenaView, "units" | "boss">, unit: number): readonly string[] | undefined {
  const u = arena.units[unit];
  return u && isBossKind(u.kind) ? bossLookRows(u.kind, bossLook(arena, unit)) : undefined;
}

export function BossCardArt({ rows }: { rows: readonly string[] }) {
  return (
    <svg className="unit-card-art" viewBox={`0 0 ${BOSS_LOOK_SIZE} ${BOSS_LOOK_SIZE}`} width={64} height={64} shapeRendering="crispEdges" aria-hidden="true" data-card-art>
      <PixelRects rows={rows} />
    </svg>
  );
}
