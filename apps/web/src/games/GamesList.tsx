// What: SPACES-SPEC G2 (4b.5 "the rail's list"), GAMES' list in the rail (and in the phone's ☰ drawer beside the spine):
// the GAMES heading (to `/games`), YOUR MOVE, CHALLENGES (to me and from me), MY MATCHES (being played, waiting on the
// other player), + NEW GAME, WATCH (the lobby's public matches), HOME, and "Something wrong?" at the foot as in the other
// spaces' lists. Each row is a match (MatchRow compact); the open match is marked.
// Why: a space's list in the rail is how a person moves around inside it (spec 1.2); at 1440 the match page sits beside
// it ("spine | lobby list | the board").
// How to tell it works: e2e/games.mjs (a challenge shows here on the other person's screen; the drawer at 390).
// What makes it stale: G3 (hangman's matches join the same sections), FRIENDS-SPEC, the lobby for one game
// (`/games/chess`).
import type { Me } from "@commons/shared";
import { Link, useLocation } from "react-router-dom";
import { USE_MOCK } from "../api/client";
import { HomeLink } from "../home/HomeLink";
import { ReportProblem } from "../components/ReportProblem";
import { lobbySections } from "./match-words";
import { useMatches } from "./match-store";
import { MatchRow } from "./MatchRow";
import "./Games.css";

export function GamesList({ me, onNavigate }: { me?: Me; onNavigate?: () => void }) {
  const { pathname } = useLocation();
  const { mine, error } = useMatches(me?.id);
  const open = /^\/games\/m\/([^/]+)/i.exec(pathname)?.[1]?.toUpperCase();
  const s = lobbySections(mine ?? []);
  const atLobby = pathname === "/games";
  const section = (title: string, list: typeof s.yourMove, key: string) => list.length > 0 && (
    <>
      <h4 className="pix">{title}</h4>
      <div className="roomgroup" data-list={key}>
        {list.map((m) => <MatchRow key={m.id} m={m} compact active={m.id === open} onNavigate={onNavigate} />)}
      </div>
    </>
  );
  return (
    <nav className="roomlist games-list" aria-label="Games">
      <Link to="/games" className={`rail-head pix${atLobby ? " on" : ""}`} aria-current={atLobby ? "page" : undefined} aria-label="Games: the lobby" onClick={onNavigate}>GAMES</Link>
      {USE_MOCK && (
        <span className="mock-tag pix" title="Running against the in-browser mock API (build with VITE_MOCK=0 for the real one)">MOCK API</span>
      )}
      {!mine && !error && <span className="muted small gl-none">Loading…</span>}
      {error && !mine && <span className="muted small gl-none">{error}</span>}
      {section("YOUR MOVE", s.yourMove, "rail-your-move")}
      {section("CHALLENGES", [...s.challengesToMe, ...s.challengesFromMe], "rail-challenges")}
      {section("MY MATCHES", s.playing, "rail-my-matches")}
      {mine && !s.yourMove.length && !s.challengesToMe.length && !s.challengesFromMe.length && !s.playing.length && (
        <span className="muted small gl-none">No matches going. Start one.</span>
      )}
      <Link to="/games/new" className="newroom-btn pix gl-new" onClick={onNavigate}>+ NEW GAME</Link>
      <Link to="/games#watch" className="browse-link" onClick={onNavigate}>
        <span aria-hidden="true">⌕</span>
        <span className="pix">WATCH</span>
      </Link>
      <HomeLink onNavigate={onNavigate} />
      {me && <div className="rail-foot"><ReportProblem /></div>}
    </nav>
  );
}
