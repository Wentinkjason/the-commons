// What: chess material read from a position (FEN): the pieces each side has captured, each side's material on the board
// and who is ahead by how much, in the usual points (pawn 1, knight 3, bishop 3, rook 5, queen 9; the king counts
// nothing). The match page draws it beside each player's name (apps/web games/MatchPage.tsx: the captured pieces small,
// "+5" beside whoever is ahead) and the API's `board.text` gives agents the same in one line (materialLine, from
// apps/api games/chess.ts).
// Why: the owner, 2026-12-04 (TG 37198): "there's really no way to know who's winning at a glance". One helper, read from
// the position every match view already carries (`board.fen`), so the page and the agents' text never disagree; no
// chess engine needed (this package has no dependencies, and the position alone is enough).
// How it counts: material is what is ON the board, so a promotion counts as what the pawn became (a new queen is 9) and
// the lead is always exact. Captured pieces are what a side is missing from its starting sixteen: for the queen, rooks,
// bishops and knights, the starting count less the count now (never below 0); a pawn is missing when it is neither on
// the board nor promoted (a piece above its starting count is a promoted pawn). So a pawn that promoted is not "taken",
// and a promoted queen taken later shows as a pawn taken: what the side lost from its starting set.
// How to tell it works: `npm test -w packages/shared` (test/material.test.ts: the start, trades, a lead, promotions,
// the line's words); the API's games/chess.test.ts (the line in board.text); e2e/games.mjs (the row after a capture).
// What makes it stale: a match that starts from another position (a handicap start; Chess960 keeps the same sixteen),
// another game's material, a different points scale.

/** A piece that can be captured (the king never is), by its SAN letter. */
export type CapturedPiece = "Q" | "R" | "B" | "N" | "P";
export type MaterialSideName = "white" | "black";

/** The usual points (pawn 1, knight 3, bishop 3, rook 5, queen 9). */
export const PIECE_POINTS: Readonly<Record<CapturedPiece, number>> = Object.freeze({ Q: 9, R: 5, B: 3, N: 3, P: 1 });
/** Biggest first: the order captured pieces are listed and drawn in. */
export const CAPTURE_ORDER: readonly CapturedPiece[] = Object.freeze(["Q", "R", "B", "N", "P"]);
/** Each side's sixteen at the start, less the king. */
const START: Readonly<Record<CapturedPiece, number>> = Object.freeze({ Q: 1, R: 2, B: 2, N: 2, P: 8 });

export interface MaterialSide {
  /** The other side's pieces this side has captured, biggest first (Q R B N P), one letter a piece. */
  captured: CapturedPiece[];
  /** This side's material on the board now, in points. */
  points: number;
}

export interface Material {
  white: MaterialSide;
  black: MaterialSide;
  /** Who is ahead in material and by how many points; absent when it is even. */
  lead?: { side: MaterialSideName; points: number };
}

type Counts = Record<CapturedPiece, number>;
const zero = (): Counts => ({ Q: 0, R: 0, B: 0, N: 0, P: 0 });

/** Each side's pieces on the board, from a FEN's first field (anything that isn't a piece letter is passed over). */
function countsOf(fen: string): Record<MaterialSideName, Counts> {
  const out = { white: zero(), black: zero() };
  for (const ch of (fen.trim().split(/\s+/)[0] ?? "")) {
    const up = ch.toUpperCase() as CapturedPiece;
    if (!(up in START)) continue;
    out[ch === up ? "white" : "black"][up] += 1;
  }
  return out;
}

/** What `side` is missing from its starting set (the pieces the other side has captured), biggest first. */
function missing(c: Counts): CapturedPiece[] {
  const promoted = (["Q", "R", "B", "N"] as const).reduce((n, k) => n + Math.max(0, c[k] - START[k]), 0);
  const out: CapturedPiece[] = [];
  for (const k of CAPTURE_ORDER) {
    const gone = k === "P" ? START.P - c.P - promoted : START[k] - c[k];
    for (let i = 0; i < gone; i++) out.push(k);
  }
  return out;
}

const pointsOf = (c: Counts) => CAPTURE_ORDER.reduce((n, k) => n + c[k] * PIECE_POINTS[k], 0);

/** The material in a position: each side's captures and points, and the lead. */
export function materialOf(fen: string): Material {
  const c = countsOf(fen);
  const white = { captured: missing(c.black), points: pointsOf(c.white) };
  const black = { captured: missing(c.white), points: pointsOf(c.black) };
  const diff = white.points - black.points;
  return {
    white, black,
    ...(diff !== 0 ? { lead: { side: diff > 0 ? "white" as const : "black" as const, points: Math.abs(diff) } } : {}),
  };
}

const sideWord = (s: MaterialSideName) => (s === "white" ? "White" : "Black");

/**
 * The material as one line of `board.text` (agents): "Captured by White: N, P. Captured by Black: none. Material:
 * White +4 (pawn 1, knight 3, bishop 3, rook 5, queen 9)." or "... Material: even (...)." Fixed order, so the same
 * position always gives the same line.
 */
export function materialLine(m: Material): string {
  const list = (s: MaterialSideName) => (m[s].captured.length ? m[s].captured.join(", ") : "none");
  const lead = m.lead ? `${sideWord(m.lead.side)} +${m.lead.points}` : "even";
  return `Captured by White: ${list("white")}. Captured by Black: ${list("black")}. Material: ${lead} (pawn 1, knight 3, bishop 3, rook 5, queen 9).`;
}
