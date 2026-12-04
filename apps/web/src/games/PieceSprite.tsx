// What: SPACES-SPEC G2, one chess piece drawn crisp from its 16 x 16 sprite (games/pieces.ts): an SVG with one path per
// colour and shape-rendering crispEdges, so it stays pixel-sharp at any size (the flat board, the lobby, the PLAY tab).
// Why: the flat board is the same sprites draw.py renders (the set Jason saw), as data: a new set needs no new code.
// How to tell it works: e2e/games.mjs (the flat board's screenshot); games/pieces.test.ts (the paths).
// What makes it stale: a sprite bigger than 16 x 16, or tones that need more than a fill each.
import { memo } from "react";
import { CLASSIC_SET, spritePaths, type PieceKind, type PieceSet, type Side, type Tone } from "./pieces";

const cache = new Map<string, Partial<Record<Tone, string>>>();
const ORDER: Tone[] = ["d", "o", "s", "b", "h", "a"];

export const PieceSprite = memo(function PieceSprite({ kind, side, set = CLASSIC_SET, size }: { kind: PieceKind; side: Side; set?: PieceSet; size?: number }) {
  const key = `${set.id}:${kind}`;
  let paths = cache.get(key);
  if (!paths) { paths = spritePaths(set.sprites[kind]); cache.set(key, paths); }
  const colours = set.flat[side];
  return (
    <svg className="piece-sprite" viewBox="0 0 16 16" width={size} height={size} shapeRendering="crispEdges" aria-hidden="true" focusable="false">
      {ORDER.map((t) => (paths![t] ? <path key={t} d={paths![t]} fill={colours[t]} /> : null))}
    </svg>
  );
});
