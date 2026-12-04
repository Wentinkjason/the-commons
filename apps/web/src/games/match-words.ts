// What: SPACES-SPEC G2, a match in words, with no chess.js in it (the rail's list, the lobby and the PLAY tab load in the
// shell's first chunk, and chess.js stays in the match page's): whose move (`YOUR MOVE`, `Waiting for Ren`), a challenge
// (`CHALLENGE: YOUR ANSWER`, `Waiting for Alex to answer`), how it ended (`You won by checkmate.`, `Draw by stalemate.`,
// `Ren's time ran out. You won on time.`), the other player from my side, "Jason v Ren" for a watcher, and the lobby's
// sections (YOUR MOVE, CHALLENGES to me and from me, MY MATCHES being played, FINISHED, WATCH).
// Why: the lobby, the rail, the match page and the PLAY tab say a match the same way.
// How to tell it works: games/match-words.test.ts.
// What makes it stale: G3's hangman (its own words), a MatchView field or MATCH_END_REASONS changing.
import type { MatchPlayer, MatchResult, MatchView } from "@commons/shared";

export const playerOf = (match: Pick<MatchView, "players">, seat: number | undefined): MatchPlayer | undefined =>
  seat === undefined ? undefined : match.players.find((p) => p.seat === seat);

/** The name a sentence uses for a seat: "You" for my own, else the player's name. */
function nameFor(match: Pick<MatchView, "players" | "yourSeat">, seat: number | undefined): string {
  if (seat !== undefined && seat === match.yourSeat) return "You";
  return playerOf(match, seat)?.member.name ?? "Someone";
}
const possessive = (name: string) => (name === "You" ? "Your" : `${name}'s`);

const DRAWS: Partial<Record<MatchResult["reason"], string>> = {
  stalemate: "Draw by stalemate.",
  repetition: "Draw by threefold repetition.",
  "fifty-moves": "Draw by the fifty-move rule.",
  "insufficient-material": "Draw: neither side can checkmate.",
  agreement: "Draw by agreement.",
};

/** How a finished match ended, in one sentence. */
export function resultWords(match: Pick<MatchView, "result" | "players" | "yourSeat" | "board">): string {
  const r = match.result;
  if (!r) return "";
  const winnerSeat = r.winnerSeat ?? (r.winner ? match.players.find((p) => p.role === r.winner)?.seat : undefined);
  if (winnerSeat === undefined) {
    if (r.reason === "time") {
      // The player to move when the clock ran out is the one whose time it was.
      const out = match.players.find((p) => p.role === match.board.toMove)?.seat;
      const other = match.players.find((p) => p.role && p.role !== match.board.toMove)?.seat;
      const outName = nameFor(match, out);
      const otherName = nameFor(match, other);
      return `Draw: ${outName === "You" ? "your" : `${outName}'s`} time ran out, but ${otherName === "You" ? "you" : otherName} couldn't checkmate.`;
    }
    return DRAWS[r.reason] ?? "Draw.";
  }
  const winner = nameFor(match, winnerSeat);
  const loser = nameFor(match, match.players.find((p) => p.seat !== winnerSeat)?.seat);
  const won = `${winner} won`;
  if (r.reason === "checkmate") return `${won} by checkmate.`;
  if (r.reason === "resignation") return `${loser} resigned. ${won}.`;
  if (r.reason === "time") return `${possessive(loser)} time ran out. ${won} on time.`;
  return `${won}.`;
}

/** Whose move, or how it stands. */
export function statusWords(match: Pick<MatchView, "status" | "yourMove" | "yourSeat" | "turn" | "players" | "result" | "board">): string {
  if (match.status === "playing") {
    if (match.yourMove) return "YOUR MOVE";
    return `Waiting for ${playerOf(match, match.turn?.seat)?.member.name ?? "the other player"}`;
  }
  if (match.status === "invited") {
    const challenged = match.players.find((p) => !p.accepted);
    if (challenged && challenged.seat === match.yourSeat) return "CHALLENGE: YOUR ANSWER";
    return `Waiting for ${challenged?.member.name ?? "them"} to answer`;
  }
  if (match.status === "declined") return "Declined";
  return resultWords(match);
}

/** The other player, from my side (the second seat for a watcher). */
export function opponentOf(match: Pick<MatchView, "players" | "yourSeat">): MatchPlayer | undefined {
  if (match.yourSeat === undefined) return match.players[1];
  return match.players.find((p) => p.seat !== match.yourSeat);
}

/** "Jason v Ren". */
export function pairWords(match: Pick<MatchView, "players">): string {
  return match.players.map((p) => p.member.name).join(" v ");
}

/** True when this challenge waits on my answer. */
export const challengedMe = (m: Pick<MatchView, "status" | "players" | "yourSeat">) =>
  m.status === "invited" && m.yourSeat !== undefined && m.players.some((p) => p.seat === m.yourSeat && !p.accepted);

export interface LobbySections {
  yourMove: MatchView[];
  challengesToMe: MatchView[];
  challengesFromMe: MatchView[];
  playing: MatchView[];
  finished: MatchView[];
  watch: MatchView[];
}

/** The lobby's sections (4b.5: YOUR MOVE, CHALLENGES, MY MATCHES, WATCH), each newest activity first as the API sends. */
export function lobbySections(mine: readonly MatchView[], watch: readonly MatchView[] = [], finishedMax = 10): LobbySections {
  const minesIds = new Set(mine.map((m) => m.id));
  return {
    yourMove: mine.filter((m) => m.status === "playing" && m.yourMove),
    challengesToMe: mine.filter(challengedMe),
    challengesFromMe: mine.filter((m) => m.status === "invited" && !challengedMe(m)),
    playing: mine.filter((m) => m.status === "playing" && !m.yourMove),
    finished: mine.filter((m) => m.status === "finished").slice(0, finishedMax),
    watch: watch.filter((m) => !minesIds.has(m.id) && m.yourSeat === undefined),
  };
}
