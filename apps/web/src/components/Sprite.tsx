// Sprite: renders a 16x16 pixel avatar from the text format the room mockup uses
// (docs/mockups/room.html): an array of 16 strings, one character per pixel, each character a
// palette key, '.' (or any key missing from the palette) = transparent.
// WHY it is its own tiny file: the avatar EDITOR (built in parallel) reuses it, so the props stay
// { rows, palette?, size? } and nothing else. Output is crisp SVG (crispEdges, one rect per
// horizontal run of same-colour pixels), so it scales to any size without blur.
import { memo } from "react";

/** The mockup's palette. Keys are single characters used in sprite rows. */
export const DEFAULT_PALETTE: Record<string, string> = {
  k: "#14183a", // navy (outline / dark)
  h: "#3a2a24", // hair brown
  s: "#f0c8a0", // skin
  g: "#c9d3e0", // glass / light grey
  w: "#f3e9d2", // cream
  b: "#6c8fd0", // blue
  r: "#ef6f8c", // pink-red
  y: "#f2a541", // accent orange
  c: "#6cc7e0", // cyan
  m: "#8a8fb5", // muted lilac grey
  e: "#14183a", // eyes
};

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
