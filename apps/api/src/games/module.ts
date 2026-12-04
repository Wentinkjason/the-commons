// What: the game module interface (SPACES-SPEC 4b.3: "apps/api/src/games/<game>.ts, one file per game, registered in
// GAME_KINDS") and GAME_MODULES, the registry the matches service asks: a module's seats, its first state, whose turn it
// is, a move (text in, a new state or the game's own refusal out), the result, what a viewer sees, the export (PGN for
// chess) and the replay of a match's recorded moves.
// Why: the server is the referee (4b.1 rule 1) and a new game must be one module, its tests, a board on the web and a
// line here; nothing in the matches service names a game's rules.
// How to tell it works: games/chess.test.ts (the module), games/replay.test.ts (every finished match replays to its
// stored state and result).
// What makes it stale: G3 (hangman: a setter seat, guessers in turn, `view` hiding the word, so `view` gains the
// viewer's seat and the board view becomes a union by game), G4 (clocks).
import type { ChessBoardView, ChessColor, GameKind, MatchEndReason, MatchRole } from "@commons/shared";
import { chess } from "./chess.js";

/** A move the module took: the new state and the move as the game writes it (chess: SAN). */
export type MoveOutcome<S> = { ok: true; state: S; text: string } | { ok: false; error: string };

/** The board's own end of a game, or the clock's (onTime); a player's resignation and an agreed draw are the service's. */
export interface BoardResult { winner?: MatchRole; reason: MatchEndReason }

export interface GameModule<S> {
  kind: GameKind;
  /** Seat count and the roles it deals. */
  seats: { min: number; max: number; roles: readonly MatchRole[] };
  /** The state before any move (a challenge shows it too). */
  initial(): S;
  /** Roles by seat index at accept: seat 0 is the challenger. `draw(n)` is the shared core's server randomness. */
  deal(options: { color: ChessColor }, draw: (n: number) => number): MatchRole[];
  /** The role that moves now. */
  toMove(state: S): MatchRole;
  /** One move by `role` (whose turn it is: the service checked), as text; the game's sentence when refused. */
  move(state: S, role: MatchRole, text: string): MoveOutcome<S>;
  /** The board's verdict, or null while play goes on. */
  result(state: S): BoardResult | null;
  /**
   * The move clock ran out on the player to move (owner, TG 37034): `winner` (the one who moved last) wins on time, or
   * it is a draw when the game's rules say they couldn't have won (chess: insufficient material). Reason `time`.
   */
  onTime(state: S, winner: MatchRole): BoardResult;
  /** What anyone who may see the match sees (chess hides nothing); `playing` adds the legal moves. */
  view(state: S, playing: boolean): ChessBoardView;
  /** The match as a text file (chess: PGN). */
  exportText(state: S, meta: ExportMeta): string;
  /** The state a list of recorded moves gives from the start (the replay check: it must equal the stored state). */
  replay(moves: readonly string[]): S;
  /** Is `v` a state of this game (read from the database: refuse anything else loudly). */
  isState(v: unknown): v is S;
}

export interface ExportMeta {
  white: string;
  black: string;
  date: Date;
  /** "1-0", "0-1", "1/2-1/2" or "*". */
  result: string;
  site: string;
  matchId: string;
}

export const GAME_MODULES: { readonly [K in GameKind]: GameModule<unknown> } = {
  chess: chess as GameModule<unknown>,
};

export const moduleOf = (game: string): GameModule<unknown> => {
  const m = (GAME_MODULES as Record<string, GameModule<unknown> | undefined>)[game];
  if (!m) throw new Error(`no game module for "${game}"`);
  return m;
};
