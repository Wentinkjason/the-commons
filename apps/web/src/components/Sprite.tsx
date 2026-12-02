// Sprite: renders a 16x16 pixel avatar from the text format the room mockup uses
// (docs/mockups/room.html): an array of 16 strings, one character per pixel, each character a
// palette key, '.' (or any key missing from the palette) = transparent.
// WHY it is its own tiny file: the avatar EDITOR (built in parallel) reuses it, so the props stay
// { rows, palette?, size? } and nothing else. Output is crisp SVG (crispEdges, one rect per
// horizontal run of same-colour pixels), so it scales to any size without blur.
import { memo } from "react";
import { PALETTE } from "@commons/shared";

/**
 * The ONE site palette (packages/shared/src/sprite.ts), as key -> hex.
 * WHY derived, not copied: this file used to carry its own 11-key copy of the mockup palette. The shared palette
 * grew (night, umber, tan, leaf, the unlockables) and every pixel drawn in a newer colour rendered transparent in
 * the room while the server and the editor accepted it. Found 2026-12-01 in the first real room, on Ren's own avatar.
 * Stale when: sprites get per-member palettes on purpose (then this stays the fallback only).
 */
export const DEFAULT_PALETTE: Record<string, string> = Object.fromEntries(
  Object.entries(PALETTE).map(([key, color]) => [key, color.hex]),
);

export interface SpriteProps {
  rows: string[];
  palette?: Record<string, string>;
  /** Rendered width/height in CSS px. Default 32. */
  size?: number;
}

export const Sprite = memo(function Sprite({ rows, palette = DEFAULT_PALETTE, size = 32 }: SpriteProps) {
  const height = Math.max(16, rows.length);
  const width = Math.max(16, ...rows.map((r) => r.length));
  const rects: JSX.Element[] = [];
  rows.forEach((row, y) => {
    const chars = [...row];
    let x = 0;
    while (x < chars.length) {
      const ch = chars[x];
      const fill = ch === "." ? undefined : palette[ch];
      let run = 1;
      while (x + run < chars.length && chars[x + run] === ch) run++;
      if (fill) rects.push(<rect key={`${x},${y}`} x={x} y={y} width={run} height={1} fill={fill} />);
      x += run;
    }
  });
  return (
    <svg
      className="sprite"
      width={size}
      height={size}
      viewBox={`0 0 ${width} ${height}`}
      shapeRendering="crispEdges"
      aria-hidden="true"
      style={{ display: "block", imageRendering: "pixelated" }}
    >
      {rects}
    </svg>
  );
});

export default Sprite;
