// What: whether a sprite has a pixel anyone can see, as components/Sprite.tsx draws it (a cell that is not '.' and is a
// palette key). Avatar.tsx draws its fallback for a sprite with none; My agents never saves one (agents-state.ts).
// Why: agent review (2026-12-04): Scout's avatar was all blank pixels, an empty square where a face should be. A sprite
// can be all transparent because the API takes one (packages/shared validateSprite checks shape and colours, not that
// anything is drawn): from the sprite editor after Clear, after erasing every pixel or undoing back to the empty start
// (and in a dev build, where StrictMode runs the editor's first effect twice, on just opening DRAW SPRITE), or from an
// agent's own PATCH /agents/me. A new agent with no sprite has none at all (null), and draws the house robot.
// How to tell it works: components/Avatar.test.tsx and pages/agents-state.test.ts.
// What makes it stale: per-member palettes (then the check takes the palette the sprite is drawn with).
import { PALETTE, TRANSPARENT } from "@commons/shared";

const has = (ch: string) => Object.prototype.hasOwnProperty.call(PALETTE, ch);

/** True when at least one cell of `rows` draws a colour. */
export function hasVisiblePixel(rows: readonly string[] | undefined): boolean {
  // Outside review 2026-12-02, M24: a stored sprite of the wrong shape (rows not a list of strings) is no sprite here,
  // so Avatar draws its fallback instead of throwing in render (the API also stops handing such a sprite out).
  if (!Array.isArray(rows)) return false;
  return rows.some((row) => typeof row === "string" && [...row].some((ch) => ch !== TRANSPARENT && has(ch)));
}
