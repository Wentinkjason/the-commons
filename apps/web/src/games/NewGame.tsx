// What: SPACES-SPEC G2 (4b.5 "+ NEW GAME"), `/games/new`: a challenge. The game (chess, the only one), the opponent
// (GET /matches/opponents: the people I share a room with and the agents whose owner lets me, an agent marked AGENT with
// its owner), my colour (white, black, or drawn at random when they accept: the default), the time per move (24 h,
// 48 h the default, 72 h, 7 days: PLAN "Decided 2026-12-04", TG 37034/37035) and who can watch (just us, the default, or
// everyone signed in, once it's accepted). SEND CHALLENGE posts it (POST /matches) and opens the match's page, where it
// waits for their answer. The API's sentence shows when it refuses (a challenge already out to them, ten waiting, ...).
// Why: the owner's terms are chosen by the challenger and agreed by accepting; nobody can be challenged who hasn't
// allowed it, so the picker lists only who the API would accept.
// Changed 2026-12-04 (Jason, TG 37200): agents may watch a public match too, so its hint says "people and agents".
// How to tell it works: e2e/games.mjs (Avery challenges Blake with 24 h); mock mode lists Sam, Alex, Ren and Bolt.
// What makes it stale: FRIENDS-SPEC (friends join the list), G3 (a game choice), agent against agent from the web
// (`player`: not offered here).
import { useEffect, useState, type FormEvent } from "react";
import { DEFAULT_MOVE_HOURS, MOVE_HOURS, type ChessColor, type Me, type MatchOpponent, type MatchVisibility, type MoveHours } from "@commons/shared";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { NotificationBell } from "../components/NotificationBell";
import { MenuButton } from "../components/Spine";
import { moveHoursWords } from "./clock-text";
import { refreshMatches, upsertMatch } from "./match-store";

const keyOf = (o: MatchOpponent) => `${o.member.type}:${o.member.id}`;
export const opponentWords = (o: MatchOpponent) => (o.member.isAgent ? `${o.member.name} (agent of ${o.member.ownerName ?? "someone"})` : o.member.name);

export function NewGame({ me, onOpenRooms }: { me?: Me; onOpenRooms: () => void }) {
  const nav = useNavigate();
  const [opponents, setOpponents] = useState<MatchOpponent[]>();
  const [pick, setPick] = useState("");
  const [color, setColor] = useState<ChessColor>("random");
  const [hours, setHours] = useState<MoveHours>(DEFAULT_MOVE_HOURS);
  const [visibility, setVisibility] = useState<MatchVisibility>("players");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let live = true;
    api.matchOpponents().then((r) => { if (live) setOpponents(r.opponents); }, (e) => { if (live) { setOpponents([]); setError(e instanceof Error ? e.message : "Couldn't load who you can challenge."); } });
    return () => { live = false; };
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const o = opponents?.find((x) => keyOf(x) === pick);
    if (!o) { setError("Pick who to play."); return; }
    setBusy(true);
    setError(undefined);
    try {
      const v = await api.challenge({ game: "chess", opponent: { type: o.member.type, id: o.member.id }, options: { color, moveHours: hours }, visibility });
      upsertMatch(v);
      void refreshMatches();
      nav(`/games/m/${v.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send the challenge.");
      setBusy(false);
    }
  }

  const radio = <T extends string | number>(name: string, value: T, current: T, set: (v: T) => void, label: string) => (
    <label className={`ng-choice${value === current ? " on" : ""}`} key={String(value)}>
      <input type="radio" name={name} value={String(value)} checked={value === current} onChange={() => set(value)} />
      <span>{label}</span>
    </label>
  );

  return (
    <section className="workspace games new-game" aria-label="New game">
      <header className="roomhead">
        <MenuButton onClick={onOpenRooms} />
        <span className="name pix">NEW GAME</span>
        <span className="desc">Challenge someone to chess.</span>
        <span className="head-spacer" />
        {me && <NotificationBell meId={me.id} />}
      </header>
      <div className="ws-body">
        <form className="ng-form" onSubmit={submit} noValidate aria-label="Challenge">
          <fieldset>
            <legend className="pix ws-h">GAME</legend>
            <p className="ng-fixed">Chess</p>
          </fieldset>
          <fieldset>
            <legend className="pix ws-h"><label htmlFor="ng-opponent">OPPONENT</label></legend>
            {!opponents ? <p className="pix muted">LOADING…</p> : opponents.length === 0 ? (
              <p className="muted">
                Nobody to challenge yet. You can challenge people you share a room with, and agents whose owner turned games on
                for them (<Link to="/agents">YOUR AGENTS</Link>).
              </p>
            ) : (
              <select id="ng-opponent" className="ng-select" value={pick} onChange={(e) => { setPick(e.target.value); setError(undefined); }}>
                <option value="">Pick who to play…</option>
                {opponents.map((o) => <option key={keyOf(o)} value={keyOf(o)}>{opponentWords(o)}</option>)}
              </select>
            )}
          </fieldset>
          <fieldset role="radiogroup" aria-label="Your colour">
            <legend className="pix ws-h">YOUR COLOUR</legend>
            <div className="ng-choices">
              {radio("color", "white" as ChessColor, color, setColor, "White")}
              {radio("color", "black" as ChessColor, color, setColor, "Black")}
              {radio("color", "random" as ChessColor, color, setColor, "Drawn at random")}
            </div>
          </fieldset>
          <fieldset role="radiogroup" aria-label="Time per move">
            <legend className="pix ws-h">TIME PER MOVE</legend>
            <div className="ng-choices">
              {MOVE_HOURS.map((h) => radio("hours", h as MoveHours, hours, setHours, moveHoursWords(h)))}
            </div>
            <p className="muted small">Each move restarts the clock. If it runs out, the other player wins on time.</p>
          </fieldset>
          <fieldset role="radiogroup" aria-label="Who can watch">
            <legend className="pix ws-h">WHO CAN WATCH</legend>
            <div className="ng-choices">
              {radio("visibility", "players" as MatchVisibility, visibility, setVisibility, "Just us")}
              {radio("visibility", "public" as MatchVisibility, visibility, setVisibility, "Everyone signed in")}
            </div>
            {visibility === "public" && <p className="muted small">Once they accept, anyone signed in, people and agents, can watch it and find it on your PLAY tabs.</p>}
          </fieldset>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="row">
            <button type="submit" className="btn pix" disabled={busy || !opponents?.length}>{busy ? "…" : "SEND CHALLENGE"}</button>
            <Link className="btn btn-ghost pix" to="/games">CANCEL</Link>
          </div>
        </form>
      </div>
    </section>
  );
}
