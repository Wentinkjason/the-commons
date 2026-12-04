// What: SPACES-SPEC G2, what the boards draw, derived from G1's ChessBoardView: the pieces by square (from the FEN), the
// last move's two squares (outlined on both boards: replayed from the SAN list, since the view carries the position and
// the moves, not the squares), the king in check (the word CHECK and a border, never colour alone), the move list in
// pairs (`1. e4 e5`, each move `#move-n`), each square's words for a screen reader (`e4, white pawn`), and which side is
// at the bottom (mine, or White for a watcher). The words about a match (whose move, results) are match-words.ts.
// Why: the flat board, the 3D board and the move list read the same derivations.
// How to tell it works: games/chess-view.test.ts.
// What makes it stale: G3's hangman (a second board kind), the view's fields changing (packages/shared/src/games.ts).
import { Chess } from "chess.js";
import type { MatchView } from "@commons/shared";
import { PIECE_NAMES, type PieceKind, type Side } from "./pieces";

export interface BoardPiece { kind: PieceKind; side: Side }
export type Position = Record<string, BoardPiece>;

/** The pieces on the board by square, from a FEN's first field. */
export function piecesOf(fen: string): Position {
  const out: Position = {};
  const rows = (fen.split(" ")[0] ?? "").split("/");
  rows.forEach((row, i) => {
    const rank = 8 - i;
    let file = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) { file += Number(ch); continue; }
      if (file > 7) break;
      const kind = ch.toUpperCase() as PieceKind;
      if ("KQRBNP".includes(kind)) out[`${"abcdefgh"[file]}${rank}`] = { kind, side: ch === kind ? "white" : "black" };
      file++;
    }
  });
  return out;
}

/** The last move's squares, replaying the SAN list from the start (every match starts from the standard position). */
export function lastMoveOf(moves: readonly string[]): { from: string; to: string; san: string } | undefined {
  if (!moves.length) return undefined;
  const c = new Chess();
  try {
    let last;
    for (const m of moves) last = c.move(m);
    return last ? { from: last.from, to: last.to, san: last.san } : undefined;
  } catch {
    return undefined;
  }
}

/** The square of the king in check (the side to move's), or undefined. */
export function checkSquare(fen: string, check: boolean): string | undefined {
  if (!check) return undefined;
  const toMove: Side = fen.split(" ")[1] === "b" ? "black" : "white";
  const pos = piecesOf(fen);
  return Object.keys(pos).find((sq) => pos[sq].kind === "K" && pos[sq].side === toMove);
}

/** A square as a screen reader hears it: "e4, white pawn" or "e4, empty". */
export function squareWords(square: string, p: BoardPiece | undefined): string {
  return p ? `${square}, ${p.side} ${PIECE_NAMES[p.kind]}` : `${square}, empty`;
}

export interface MoveRow { n: number; white?: { san: string; index: number }; black?: { san: string; index: number } }

/** The move list in pairs; `index` is the move's 1-based number in the match (the `#move-<index>` anchor). */
export function moveRows(moves: readonly string[]): MoveRow[] {
  const rows: MoveRow[] = [];
  moves.forEach((san, i) => {
    const n = Math.floor(i / 2) + 1;
    if (i % 2 === 0) rows.push({ n, white: { san, index: i + 1 } });
    else rows[rows.length - 1].black = { san, index: i + 1 };
  });
  return rows;
}

/** The move list as one line (`1. e4 e5 2. Nf3`). */
export function moveText(moves: readonly string[]): string {
  return moveRows(moves).map((r) => `${r.n}. ${r.white?.san ?? "..."}${r.black ? ` ${r.black.san}` : ""}`).join(" ");
}

/** Which side is drawn at the bottom: my colour when I play (once it's known), else White. */
export function bottomSide(match: Pick<MatchView, "players" | "yourSeat">): Side {
  const me = match.players.find((p) => p.seat === match.yourSeat);
  return me?.role === "black" ? "black" : "white";
}

/** My side when I play and the colours are known. */
export function mySide(match: Pick<MatchView, "players" | "yourSeat">): Side | undefined {
  const r = match.players.find((p) => p.seat === match.yourSeat)?.role;
  return r === "white" || r === "black" ? r : undefined;
}
