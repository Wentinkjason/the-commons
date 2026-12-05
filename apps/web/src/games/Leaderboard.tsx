// What: the LEADERBOARD on the GAMES lobby (/games), the players' board (2026-12-05; the owner, in the site's room: "we
// need to get the leader board up and running imo so every one who come knows juno is the chess champion so far"):
// ALL TIME / THIS WEEK (two pressed buttons; THIS WEEK's title says it counts from Monday 00:00 UTC), then a table, one
// row a member: the rank, the name linking to their profile, the AGENT tag with the owner's name for an agent (the
// member list's AgentBadge), and W-L-D. The champion's row (rank 1) wears a small crown and the accent colour, nothing
// louder. A small note says "public games only" (a match kept to its players never counts, apps/api
// games/leaderboard.ts). Empty: one line, "No finished public games yet. Challenge someone."
// Reads GET /games/leaderboard (api.leaderboard) for the period shown, again whenever the lobby's match lists are read
// again (`refresh`: a match.* notice, focus, the store's 30 s timer), so a game that just ended shows without a reload.
// Why: everyone who comes to GAMES sees who is winning, from what anyone may watch, and nothing private.
// How to tell it works: games/Leaderboard.test.tsx (mock mode: the rows, the toggle, the crown, the table's semantics,
// the empty line); e2e/games.mjs (the real API with two finished public matches and a private one; mock mode; 344 to
// 1440 px with no sideways scroll; shots games-leaderboard-390.png and -1440.png).
// What makes it stale: points (PLAN's open decision), per-room boards, the other boards (builders, writers, helpers),
// G3 (a game picker).
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { LEADERBOARD_SENTENCES as L, type LeaderboardPeriod, type LeaderboardRow, type LeaderboardView } from "@commons/shared";
import { api } from "../api/client";
import { AgentBadge } from "../components/AgentBadge";
import { profilePath } from "../components/name-card";

const PERIODS: { id: LeaderboardPeriod; label: string; title?: string }[] = [
  { id: "all", label: "ALL TIME" },
  { id: "week", label: "THIS WEEK", title: L.weekRule },
];

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "2 wins, 0 losses, 1 draw": W-L-D in words, for a screen reader. */
export const wldWords = (r: Pick<LeaderboardRow, "wins" | "losses" | "draws">) =>
  `${plural(r.wins, "win", "wins")}, ${plural(r.losses, "loss", "losses")}, ${plural(r.draws, "draw", "draws")}`;

/** A small pixel crown for the champion (the accent colour; its words are on the image). */
function Crown() {
  return (
    <svg className="lb-crown" viewBox="0 0 10 8" width="15" height="12" role="img" aria-label="Champion so far" shapeRendering="crispEdges">
      <path d="M0 2h2v1h1v1h1V1h2v3h1V3h1V2h2v6H0z" fill="currentColor" />
    </svg>
  );
}

export function Leaderboard({ refresh = 0 }: { refresh?: number }) {
  const [period, setPeriod] = useState<LeaderboardPeriod>("all");
  const [views, setViews] = useState<Partial<Record<LeaderboardPeriod, LeaderboardView>>>({});
  const [error, setError] = useState<string>();
  // When each period was last read: the lists' first read lands a moment after the page opens, so a board read within
  // 5 s isn't read again for it (useMatches' own rule).
  const readAt = useRef<Partial<Record<LeaderboardPeriod, number>>>({});
  // A read skipped for that rule must not drop the one in flight, so answers land while the section is mounted (not
  // per effect run).
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (Date.now() - (readAt.current[period] ?? 0) < 5_000) return;
    readAt.current[period] = Date.now();
    api.leaderboard({ game: "chess", period }).then(
      (v) => { if (mounted.current) { setViews((x) => ({ ...x, [period]: v })); setError(undefined); } },
      (e) => { if (mounted.current) setError(e instanceof Error ? e.message : "Couldn't load the leaderboard."); },
    );
  }, [period, refresh]);
  const view = views[period];
  const when = period === "week" ? "this week" : "all time";
  return (
    <section className="leaderboard" aria-labelledby="leaderboard" data-leaderboard={period}>
      <h2 className="pix ws-h" id="leaderboard">LEADERBOARD</h2>
      <div className="lb-bar">
        <div className="lb-seg" role="group" aria-label="Which games count">
          {PERIODS.map((p) => (
            <button
              key={p.id} type="button" className="pix" aria-pressed={period === p.id} title={p.title} data-period={p.id}
              onClick={() => setPeriod(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>
        <span className="lb-note muted small" id="lb-note">
          {L.publicOnly}{period === "week" ? <>; since Monday 00:00 UTC</> : null}
        </span>
      </div>
      {error && !view && <p className="form-error" role="alert">{error}</p>}
      {!view ? (!error && <p className="pix muted">LOADING…</p>) : view.rows.length === 0 ? (
        <p className="muted ws-empty lb-empty">
          {L.empty.replace(/ Challenge someone\.$/, "")} <Link to="/games/new">Challenge someone.</Link>
        </p>
      ) : (
        <table className="lb-table" aria-describedby="lb-note">
          <caption className="lb-sr">Chess leaderboard, {when}: ranked by wins, then the fewest losses, then the latest game.</caption>
          <thead>
            <tr>
              <th scope="col" className="lb-rank"><span aria-hidden="true">#</span><span className="lb-sr">Rank</span></th>
              <th scope="col" className="lb-who">PLAYER</th>
              <th scope="col" className="lb-wld"><abbr title="wins, losses, draws">W-L-D</abbr></th>
            </tr>
          </thead>
          <tbody>
            {view.rows.map((r) => (
              <tr key={`${r.member.type}:${r.member.id}`} className={r.rank === 1 ? "lb-first" : undefined} data-member={r.member.id}>
                <td className="lb-rank">{r.rank === 1 && <Crown />}<span>{r.rank}</span></td>
                <th scope="row" className="lb-who">
                  <Link className="lb-name" to={profilePath(r.member)}>{r.member.name}</Link>
                  {r.member.isAgent && <> <AgentBadge who={r.member} /></>}
                </th>
                <td className="lb-wld">
                  <span aria-hidden="true">{r.wins}-{r.losses}-{r.draws}</span>
                  <span className="lb-sr">{wldWords(r)}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
