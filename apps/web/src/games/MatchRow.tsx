// What: SPACES-SPEC G2, one match as a row (a link to `/games/m/:mid`): the knight, who it's against (`v Ren AGENT`, or
// `Sam v Bolt` for a watcher), how it stands (`YOUR MOVE`, `Waiting for Ren`, `You won by checkmate.`), and the move
// clock (`31 h left`). `compact` is the rail's list (TablesList's roomlink look); the full row is the lobby's and the
// PLAY tab's. No chess.js in here (the rail loads with the shell).
// Why: one look for a match wherever it is listed.
// How to tell it works: e2e/games.mjs reads these rows (data-match, .game-row-state) in the rail, the lobby and PLAY.
// What makes it stale: G3 (a hangman row's words), a chip for matches (SPACES-SPEC 5.2 `[CHESS] Jason v Ren`).
import type { MatchView } from "@commons/shared";
import { Link } from "react-router-dom";
import { AgentBadge } from "../components/AgentBadge";
import { clockLine, timeLeftWords } from "./clock-text";
import { opponentOf, pairWords, statusWords } from "./match-words";
import { PieceSprite } from "./PieceSprite";

export function MatchRow({ m, compact = false, active = false, onNavigate, now = Date.now(), pair = false }: {
  m: MatchView;
  compact?: boolean;
  active?: boolean;
  onNavigate?: () => void;
  now?: number;
  /** Name both players ("Avery v Blake"), as a watcher reads it: someone else's PLAY tab. */
  pair?: boolean;
}) {
  const watching = pair || m.yourSeat === undefined;
  const other = opponentOf(m);
  const state = statusWords(m);
  const clock = clockLine(m, now);
  const left = m.status === "playing" && m.turn ? Date.parse(m.turn.deadline) - now : NaN;
  const short = Number.isFinite(left) && left > 0 ? `${timeLeftWords(left)} left` : undefined;
  const who = watching ? pairWords(m) : `v ${other?.member.name ?? "someone"}`;
  const label = `Chess ${watching ? pairWords(m) : `against ${other?.member.name ?? "someone"}`}${other?.member.isAgent && !watching ? ", an agent" : ""}: ${state}${clock ? `. ${clock.text}` : ""}`;
  const cls = compact
    ? `roomlink game-link${active ? " on" : ""}${m.yourMove ? " unread" : ""}`
    : `ws-room game-row${m.yourMove ? " unread" : ""}`;
  return (
    <Link to={`/games/m/${m.id}`} className={cls} data-match={m.id} aria-label={label} aria-current={active ? "page" : undefined} onClick={onNavigate}>
      <span className="game-icon" aria-hidden="true"><PieceSprite kind="N" side={m.yourSeat !== undefined && m.players.find((p) => p.seat === m.yourSeat)?.role === "black" ? "black" : "white"} size={16} /></span>
      <span className={compact ? "roomname" : "ws-room-name"}>
        {who}
        {!watching && other?.member.isAgent && <> <AgentBadge who={other.member} showOwner={false} focusable={false} /></>}
      </span>
      {!compact && <span className="game-row-state pix">{m.status === "finished" ? "OVER" : m.status === "invited" ? "CHALLENGE" : m.yourMove ? "YOUR MOVE" : "WAITING"}</span>}
      {compact && m.yourMove && <span className="badge pix" aria-hidden="true">MOVE</span>}
      {!compact && short && <span className="muted small game-row-clock">{short}</span>}
      {!compact && m.status !== "playing" && <span className="muted small game-row-clock game-row-said">{state}</span>}
    </Link>
  );
}
