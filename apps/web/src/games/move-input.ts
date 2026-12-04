// What: SPACES-SPEC G2, the two ways a person says a move, turned into the SAN the API takes (G1's POST
// /matches/:mid/moves): a typed move (`e4`, `Nf3`, `O-O`, `0-0`, `exd5`, `e8=Q`, or the long form `e2e4`, `e7e8q`), and
// tap-tap (a piece's square, then a square: one move, or four when a pawn promotes and the person picks the piece).
// Typed text is judged with the API's own words (packages/shared MATCH_SENTENCES): off-shape text is `Write a move like
// e4, Nf3 or O-O.` (never echoed), a well-shaped move the position refuses is `That move isn't legal here: <move>.`.
// Why: the typed box is always there (4b.5: the accessible way, and what a notation reader prefers); checking it here
// with chess.js, the referee's own library, says the same thing the server would without a round trip. The server still
// judges every move (4b.1 rule 1): this only decides what to send.
// How to tell it works: games/move-input.test.ts.
// What makes it stale: G1's MOVE_SHAPE (apps/api/src/games/chess.ts) changing: MOVE_SHAPE below mirrors it.
import { Chess, type Move, type Square } from "chess.js";
import { MATCH_SENTENCES } from "@commons/shared";

/** The API's move shape (apps/api/src/games/chess.ts MOVE_SHAPE): SAN or the long form, with optional + # ! ?. */
export const MOVE_SHAPE =
  /^(?:(?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h](?:x[a-h])?[1-8](?:=?[QRBNqrbn])?|[a-h][1-8][-x]?[a-h][1-8](?:=?[QRBNqrbn])?)|(?:O-O(?:-O)?|0-0(?:-0)?))[+#]?[!?]{0,2}$/;
export const MOVE_TEXT_MAX = 12;

export type TypedMove = { ok: true; san: string; from: string; to: string } | { ok: false; error: string };

/** A position from its FEN (chess.js), or undefined for a FEN it refuses. */
export function positionOf(fen: string): Chess | undefined {
  try { return new Chess(fen); } catch { return undefined; }
}

/** Judge a typed move against the position: the SAN to send, or the API's sentence. */
export function readTypedMove(text: string, fen: string): TypedMove {
  const t = text.trim();
  if (!t || t.length > MOVE_TEXT_MAX || !MOVE_SHAPE.test(t)) return { ok: false, error: MATCH_SENTENCES.moveShape };
  const c = positionOf(fen);
  if (!c) return { ok: false, error: MATCH_SENTENCES.illegal(t) };
  try {
    const m = c.move(t.replace(/^0-0-0/, "O-O-O").replace(/^0-0/, "O-O"), { strict: false });
    return { ok: true, san: m.san, from: m.from, to: m.to };
  } catch {
    return { ok: false, error: MATCH_SENTENCES.illegal(t) };
  }
}

/** Every legal move from one square (verbose), for the side to move. */
export function movesFrom(fen: string, from: string): Move[] {
  const c = positionOf(fen);
  if (!c || !/^[a-h][1-8]$/.test(from)) return [];
  return c.moves({ square: from as Square, verbose: true });
}

/** The squares a piece on `from` may move to. */
export function targetsFrom(fen: string, from: string): string[] {
  return [...new Set(movesFrom(fen, from).map((m) => m.to))];
}

/** The legal moves from `from` to `to`: none, one, or four (a promotion: queen, rook, bishop, knight in that order). */
export function movesBetween(fen: string, from: string, to: string): Move[] {
  const order = "qrbn";
  return movesFrom(fen, from).filter((m) => m.to === to).sort((a, b) => order.indexOf(a.promotion ?? "q") - order.indexOf(b.promotion ?? "q"));
}

const NAMES: Record<string, string> = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };

/** The CONFIRM bar's question (4b.5): "Move knight to f3?", "Castle kingside?", "Promote the pawn on e8 to a queen?". */
export function confirmWords(m: Pick<Move, "piece" | "to" | "san" | "promotion" | "captured">): string {
  if (m.san.startsWith("O-O-O")) return "Castle queenside?";
  if (m.san.startsWith("O-O")) return "Castle kingside?";
  if (m.promotion) return `Promote the pawn on ${m.to} to a ${NAMES[m.promotion]}?`;
  const takes = m.captured ? ` and take the ${NAMES[m.captured]}` : "";
  return `Move ${NAMES[m.piece]} to ${m.to}${takes}?`;
}

/** A promotion choice's word (the picker's buttons). */
export function promotionWord(p: string | undefined): string {
  return (NAMES[p ?? "q"] ?? "queen").toUpperCase();
}
