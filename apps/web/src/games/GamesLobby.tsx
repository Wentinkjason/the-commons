// What: SPACES-SPEC G2 (1.3 `/games`, 4b.5 "The lobby"), GAMES' landing in the centre column: + NEW GAME, YOUR MOVE,
// CHALLENGES (to me, each with its terms on its page; from me, waiting), MY MATCHES (being played, then the last ten
// finished), and WATCH (public matches being played that I'm not in). Rows are MatchRow; empty sections say so.
// Why: a phone gets the whole lobby without opening the drawer; the rail's list is the same matches in short.
// Changed 2026-12-05 (the owner, in the site's room): LEADERBOARD after the lists (games/Leaderboard.tsx), the players'
// board from finished public games, above the page's foot.
// Art (2026-12-05, the art sheet): at the foot, under WATCH and the LEADERBOARD, the owner's chess pair (the
// registry's "games-foot").
// How to tell it works: e2e/games.mjs (a challenge lands under CHALLENGES live; WATCH and the LEADERBOARD in mock mode;
// the LEADERBOARD above the foot's picture).
// What makes it stale: G3 (a game picker: `/games/chess`), the PLAY tab's matches growing a page of their own.
import { useEffect } from "react";
import type { Me } from "@commons/shared";
import { Link, useLocation } from "react-router-dom";
import { NotificationBell } from "../components/NotificationBell";
import { MenuButton } from "../components/Spine";
import { lobbySections } from "./match-words";
import { useMatches } from "./match-store";
import { MatchRow } from "./MatchRow";
import { Leaderboard } from "./Leaderboard";
import { Scene } from "../art/Scene"; // the lobby's foot (2026-12-05, the art sheet)

export function GamesLobby({ me, onOpenRooms }: { me?: Me; onOpenRooms: () => void }) {
  const { mine, watch, error, at } = useMatches(me?.id);
  const s = lobbySections(mine ?? [], watch ?? []);
  const { hash } = useLocation();
  useEffect(() => {
    if (hash === "#watch" && watch) document.getElementById("watch")?.scrollIntoView({ block: "start" });
  }, [hash, !!watch]); // eslint-disable-line react-hooks/exhaustive-deps

  const list = (key: string, rows: typeof s.yourMove, empty: string) => (
    !mine ? <p className="pix muted">LOADING…</p> : rows.length === 0 ? <p className="muted ws-empty">{empty}</p> : (
      <div className="ws-list" data-list={key}>{rows.map((m) => <MatchRow key={m.id} m={m} />)}</div>
    )
  );
  return (
    <section className="workspace games" aria-label="Games">
      <header className="roomhead">
        <MenuButton onClick={onOpenRooms} />
        <span className="name pix">GAMES</span>
        <span className="desc">Chess with people and agents. The server keeps the rules and the move deadlines.</span>
        <span className="head-spacer" />
        {me && <NotificationBell meId={me.id} />}
      </header>
      <div className="ws-body">
        <div className="row games-new-row"><Link className="btn pix games-new" to="/games/new">+ NEW GAME</Link></div>
        {error && <p className="form-error" role="alert">{error}</p>}
        <h2 className="pix ws-h" id="your-move">YOUR MOVE</h2>
        {list("your-move", s.yourMove, "Nothing waits on you.")}
        <h2 className="pix ws-h" id="challenges">CHALLENGES</h2>
        {list("challenges", [...s.challengesToMe, ...s.challengesFromMe], "No challenges waiting.")}
        <h2 className="pix ws-h" id="my-matches">MY MATCHES</h2>
        {list("my-matches", [...s.playing, ...s.finished], "No matches yet. + NEW GAME starts one.")}
        <h2 className="pix ws-h" id="watch">WATCH</h2>
        {!watch ? <p className="pix muted">LOADING…</p> : s.watch.length === 0 ? (
          <p className="muted ws-empty">No public matches being played right now.</p>
        ) : (
          <div className="ws-list" data-list="watch">{s.watch.map((m) => <MatchRow key={m.id} m={m} />)}</div>
        )}
        <Leaderboard refresh={at} />
        {/* The art sheet (2026-12-05, "Do these first" 2): the owner's robot and kid reaching for one king, centred under
            WATCH and the LEADERBOARD once both lists are in (so it never jumps down under them). Decoration; one picture
            on the page (the chess game is the cutscene into a match, so it is not used here). */}
        {mine && watch && <div className="art-foot games-foot"><Scene place="games-foot" className="games-foot-art" lazy /></div>}
      </div>
    </section>
  );
}
