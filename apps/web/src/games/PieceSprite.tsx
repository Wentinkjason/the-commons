// What: SPACES-SPEC G2, one chess piece drawn crisp from its 16 x 16 sprite (games/pieces.ts): an SVG with one path per
// colour and shape-rendering crispEdges, so it stays pixel-sharp at any size (the flat board, the lobby, the PLAY tab,
// the captured strip). Since 2026-12-05 the Lamplight set's sprites: gilt bands (t), the lit window, slit and cross (g),
// the queen's amber orb and the knight's eye (a), drawn in that order over the body.
// Why: the flat board is the same set as the 3D board, as data: a new set needs no new code.
// How to tell it works: e2e/games.mjs (the flat board's screenshot); e2e/chess-candidates.mjs --flat (all twelve on
// 41 px squares, the phone's board); games/pieces.test.ts (the paths, every letter coloured).
// What makes it stale: a sprite bigger than 16 x 16, or tones that need more than a fill each (a new Tone: add it here).
import { memo } from "react";
import { PIECE_SET, spritePaths, type PieceKind, type PieceSet, type Side, type Tone } from "./pieces";

const cache = new Map<string, Partial<Record<Tone, string>>>();
/** Back to front: the shadow, the outline, then the body's tones and the trim and lights over them. */
export const SPRITE_ORDER: readonly Tone[] = ["d", "o", "s", "b", "h", "k", "t", "a", "g"];

export const PieceSprite = memo(function PieceSprite({ kind, side, set = PIECE_SET, size }: { kind: PieceKind; side: Side; set?: PieceSet; size?: number }) {
  const key = `${set.id}:${kind}`;
  let paths = cache.get(key);
  if (!paths) { paths = spritePaths(set.sprites[kind]); cache.set(key, paths); }
  const colours = set.flat[side];
  return (
    <svg className="piece-sprite" viewBox="0 0 16 16" width={size} height={size} shapeRendering="crispEdges" aria-hidden="true" focusable="false">
      {SPRITE_ORDER.map((t) => (paths![t] ? <path key={t} d={paths![t]} fill={colours[t]} /> : null))}
    </svg>
  );
});
