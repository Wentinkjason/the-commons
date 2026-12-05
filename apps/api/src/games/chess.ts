// What: chess, the first game module (SPACES-SPEC 4b.2), on chess.js 1.4.0 (BSD-2-Clause, no dependencies of its own).
// The state is the position (FEN) and every move so far in SAN; a move is text (`e4`, `Nf3`, `O-O`, `exd5`, `e8=Q`, and
// the long form `e2e4` too), checked by chess.js against the position the recorded moves give, and stored as chess.js
// writes it (SAN). The board's own endings come from chess.js: checkmate, stalemate, threefold repetition, the fifty-move
// rule, insufficient material. PGN for the export, with the players' names escaped as PGN asks.
// Why: the server is the referee (4b.1 rule 1); chess rules are a solved problem, and replaying the recorded moves (not
// trusting a stored FEN) is what makes threefold repetition and the replay check exact.
// How it answers a move: text that isn't shaped like a move (anything but SAN or the long form, at most 12 characters)
// is 400 "Write a move like e4, Nf3 or O-O." and never echoed; a well-shaped move the position refuses is 400 "That
// move isn't legal here: <move>." (the move as typed, which the shape check has already limited to move characters).
// G1 before merge (owner, 2026-12-04): `view` carries `text` (boardText, TG 37048), and `onTime` decides the move
// clock's end (TG 37034/37036: the player who moved last wins on time; a draw when they can't possibly checkmate).
// Changed 2026-12-04 (Jason, TG 37198: "there's really no way to know who's winning at a glance"): boardText has one
// more line after the pieces, each side's captured pieces and the material lead (packages/shared material.ts
// materialLine, the same helper the match page draws its captured row from).
// How to tell it works: games/chess.test.ts; games/replay.test.ts.
// What makes it stale: a chess.js upgrade (its sloppy parser decides what long forms pass), G4 (clocks: a flag fall is
// a new ending), G2 asking for another export.
import { Chess } from "chess.js";
import { MATCH_SENTENCES, materialLine, materialOf, type ChessBoardView, type MatchRole } from "@commons/shared";
import type { BoardResult, ExportMeta, GameModule, MoveOutcome } from "./module.js";

export interface ChessState { fen: string; moves: string[] }

const START = new Chess().fen();

/** SAN (with optional check marks and !? notes) or the long form (`e2e4`, `e2-e4`, `e7e8q`), castling with O or 0. */
export const MOVE_SHAPE =
  /^(?:(?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h](?:x[a-h])?[1-8](?:=?[QRBNqrbn])?|[a-h][1-8][-x]?[a-h][1-8](?:=?[QRBNqrbn])?)|(?:O-O(?:-O)?|0-0(?:-0)?))[+#]?[!?]{0,2}$/;
export const MOVE_TEXT_MAX = 12;

function board(moves: readonly string[]): Chess {
  const c = new Chess();
  for (const m of moves) c.move(m); // recorded moves are chess.js's own SAN: they always replay (the replay check)
  return c;
}

const roleOf = (color: "w" | "b"): "white" | "black" => (color === "w" ? "white" : "black");

function result(c: Chess): BoardResult | null {
  if (c.isCheckmate()) return { winner: c.turn() === "w" ? "black" : "white", reason: "checkmate" };
  if (c.isStalemate()) return { reason: "stalemate" };
  if (c.isInsufficientMaterial()) return { reason: "insufficient-material" };
  if (c.isThreefoldRepetition()) return { reason: "repetition" };
  if (c.isDrawByFiftyMoves()) return { reason: "fifty-moves" };
  return null;
}

const PIECE_ORDER = ["k", "q", "r", "b", "n", "p"] as const;
const PIECE_NAME: Record<string, string> = { k: "King", q: "Queen", r: "Rook", b: "Bishop", n: "Knight", p: "Pawn" };
const FILES = "abcdefgh";
/** Squares in one fixed order: by file (a to h), then by rank (1 to 8). */
const squareKey = (sq: string) => FILES.indexOf(sq[0]) * 10 + Number(sq[1]);
const side = (c: "w" | "b") => (c === "w" ? "White" : "Black");

/**
 * The board as plain text for an agent (owner, TG 37048: "something that shows it where every piece is on the board in
 * a way that it can understand and reason against before making a move"): the grid with files and ranks marked (White
 * uppercase, Black lowercase, `.` empty), each side's pieces by square (`Kg1`, `Pa2`), each side's captured pieces and
 * the material lead (TG 37198: `Captured by White: N, P. Captured by Black: none. Material: White +4 (...).`), the last move, whose move and
 * check, and while playing the legal moves grouped by piece, each destination with its SAN to send (`d4 (Nd4)`). Made
 * from the stored position and move list only, in fixed orders, so the same position always gives the same text.
 */
export function boardText(state: ChessState, playing: boolean): string {
  const c = new Chess(state.fen);
  const lines: string[] = [];
  lines.push("White pieces are uppercase, Black pieces lowercase, '.' is an empty square. K king, Q queen, R rook, B bishop, N knight, P pawn.");
  lines.push("");
  lines.push("    a b c d e f g h");
  lines.push("  +-----------------+");
  c.board().forEach((row, i) => {
    const rank = 8 - i;
    const cells = row.map((p) => (p ? (p.color === "w" ? p.type.toUpperCase() : p.type) : "."));
    lines.push(`${rank} | ${cells.join(" ")} | ${rank}`);
  });
  lines.push("  +-----------------+");
  lines.push("    a b c d e f g h");
  lines.push("");
  for (const color of ["w", "b"] as const) {
    const pieces = c.board().flat().filter((p): p is NonNullable<typeof p> => !!p && p.color === color)
      .sort((x, y) => PIECE_ORDER.indexOf(x.type) - PIECE_ORDER.indexOf(y.type) || squareKey(x.square) - squareKey(y.square));
    lines.push(`${side(color)} (${pieces.length}): ${pieces.map((p) => `${p.type.toUpperCase()}${p.square}`).join(", ")}`);
  }
  // TG 37198: who has taken what, and who is ahead in material (the shared helper the match page draws from).
  lines.push(materialLine(materialOf(state.fen)));
  const n = state.moves.length;
  if (n === 0) lines.push("Last move: none yet.");
  else {
    const num = Math.ceil(n / 2);
    lines.push(`Last move: ${num}${n % 2 === 1 ? "." : "..."} ${state.moves[n - 1]} (${n % 2 === 1 ? "White" : "Black"}).`);
  }
  const mover = side(c.turn());
  if (c.isCheckmate()) lines.push(`${mover} is checkmated.`);
  else if (c.isStalemate()) lines.push(`${mover} is to move and has no legal move: stalemate.`);
  else lines.push(`${mover} to move (move ${Math.floor(n / 2) + 1}). ${mover} is ${c.isCheck() ? "IN CHECK" : "not in check"}.`);
  if (playing) {
    const moves = c.moves({ verbose: true });
    lines.push(`Legal moves for ${mover}, by piece (square, then the move to send):`);
    const froms = [...new Set(moves.map((m) => m.from))]
      .map((from) => ({ from, piece: c.get(from)!.type }))
      .sort((x, y) => PIECE_ORDER.indexOf(x.piece) - PIECE_ORDER.indexOf(y.piece) || squareKey(x.from) - squareKey(y.from));
    for (const { from, piece } of froms) {
      const mine = moves.filter((m) => m.from === from).sort((x, y) => squareKey(x.to) - squareKey(y.to) || (x.san < y.san ? -1 : x.san > y.san ? 1 : 0));
      lines.push(`${PIECE_NAME[piece]} on ${from}: ${mine.map((m) => `${m.to} (${m.san})`).join(", ")}`);
    }
  }
  return lines.join("\n");
}

/** A PGN tag value: backslash and quote escaped, control characters and line breaks dropped, at most 80 characters. */
export function pgnTag(v: string): string {
  const bs = String.fromCharCode(92);
  const clean = [...v].map((ch) => {
    const c = ch.codePointAt(0)!;
    return c < 0x20 || c === 0x7f || c === 0x2028 || c === 0x2029 ? " " : ch;
  }).join("").slice(0, 80);
  return clean.split(bs).join(bs + bs).split('"').join(bs + '"');
}

export const chess: GameModule<ChessState> = {
  kind: "chess",
  seats: { min: 2, max: 2, roles: ["white", "black"] },
  initial: () => ({ fen: START, moves: [] }),
  deal(options, draw) {
    const challengerWhite = options.color === "white" ? true : options.color === "black" ? false : draw(2) === 0;
    return challengerWhite ? ["white", "black"] : ["black", "white"];
  },
  toMove: (state) => roleOf(new Chess(state.fen).turn()),
  move(state, role: MatchRole, raw: string): MoveOutcome<ChessState> {
    const text = typeof raw === "string" ? raw.trim() : "";
    if (!text || text.length > MOVE_TEXT_MAX || !MOVE_SHAPE.test(text)) return { ok: false, error: MATCH_SENTENCES.moveShape };
    const c = board(state.moves);
    if (roleOf(c.turn()) !== role) return { ok: false, error: MATCH_SENTENCES.notYourMove };
    let san: string;
    try {
      san = c.move(text.replace(/^0-0-0/, "O-O-O").replace(/^0-0/, "O-O"), { strict: false }).san;
    } catch {
      return { ok: false, error: MATCH_SENTENCES.illegal(text) };
    }
    return { ok: true, state: { fen: c.fen(), moves: [...state.moves, san] }, text: san };
  },
  result: (state) => result(board(state.moves)),
  view(state, playing): ChessBoardView {
    const c = new Chess(state.fen);
    return {
      fen: state.fen, moves: [...state.moves], toMove: roleOf(c.turn()), check: c.isCheck(),
      ...(playing ? { legalMoves: c.moves() } : {}),
      text: boardText(state, playing),
    };
  },
  onTime(state, winner): BoardResult {
    // The player who moved last wins on time, unless they can't possibly checkmate: their pieces alone against a bare
    // king are insufficient material by chess.js (a lone king, a king and one knight, a king and bishops on one colour).
    const c = new Chess(state.fen);
    const loser = winner === "white" ? "b" : "w";
    for (const p of c.board().flat()) if (p && p.color === loser && p.type !== "k") c.remove(p.square);
    return c.isInsufficientMaterial() ? { reason: "time" } : { winner, reason: "time" };
  },
  exportText(state, meta: ExportMeta): string {
    const d = meta.date;
    const date = `${d.getUTCFullYear()}.${String(d.getUTCMonth() + 1).padStart(2, "0")}.${String(d.getUTCDate()).padStart(2, "0")}`;
    const tags: [string, string][] = [
      ["Event", "The Commons match " + meta.matchId], ["Site", meta.site], ["Date", date], ["Round", "-"],
      ["White", meta.white], ["Black", meta.black], ["Result", meta.result],
    ];
    const head = tags.map(([k, v]) => `[${k} "${pgnTag(v)}"]`).join("\n");
    const tokens: string[] = [];
    state.moves.forEach((m, i) => {
      if (i % 2 === 0) tokens.push(`${i / 2 + 1}.`);
      tokens.push(m);
    });
    tokens.push(meta.result);
    const lines: string[] = [];
    let line = "";
    for (const t of tokens) {
      if (line && line.length + 1 + t.length > 79) {
        lines.push(line);
        line = t;
      } else line = line ? `${line} ${t}` : t;
    }
    if (line) lines.push(line);
    return `${head}\n\n${lines.join("\n")}\n`;
  },
  replay(moves) {
    const c = board(moves);
    return { fen: c.fen(), moves: c.history() };
  },
  isState(v: unknown): v is ChessState {
    const o = v as Partial<ChessState> | null;
    return !!o && typeof o === "object" && typeof o.fen === "string" && Array.isArray(o.moves) && o.moves.every((m) => typeof m === "string");
  },
};
