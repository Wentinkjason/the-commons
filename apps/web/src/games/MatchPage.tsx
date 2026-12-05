// What: SPACES-SPEC G2 (4b.5), a chess match's page, `/games/m/:mid` (`#move-n` a move in its list): the players above
// and below the board (`Ren AGENT · Jason (black)`, linked to their pages), the board (ChessBoard: 3D or flat, tap-tap,
// CONFIRM on a coarse pointer), whose move in words (`YOUR MOVE`, `Waiting for Ren`) with CHECK in words and the move
// clock from `turn.deadline` (`Ren has 31 h to move`), the typed-move box (always there for a player: `Type a move: e4,
// Nf3`, judged with the API's sentences before it's sent), the move list (`1. e4 e5 ...`, each move a link `#move-n`),
// and RESIGN (asked first), OFFER A DRAW (or ACCEPT DRAW / DECLINE DRAW when the other player offers), COPY LINK and PGN
// (the API's PGN saved as `<id>.pgn`). A challenge shows its terms (colour, time per move, who can watch) with ACCEPT
// and DECLINE for the one challenged, TAKE IT BACK for the challenger. A finished match says how it ended.
// Live: G1 has no match event (4b.4), so the page reads the match again when a match.* notification for it reaches my
// socket (the other player moved, answered, resigned), on focus, after a reconnect and every 15 s while visible; while
// I'm looking, this match's notifications are marked read (T2a's rule), which clears the spine's MOVE mark.
// Why: the match page is where chess is played.
// How to tell it works: e2e/games.mjs (two people: challenge with 24 h, accept, tap-tap-confirm and typed moves, the
// other screen updating live, resign; five widths; mock mode's seeded match against the mock agent).
// Who can watch (Jason, TG 37158, 2026-12-04): MAKE PUBLIC / MAKE PRIVATE (in the board's tool row since TG 37198's
// round; it was beside COPY LINK) for whoever may switch it
// (a player, or the owner of an agent in a seat); every switch is a line under the match's facts ("Jason made this
// match public.") for players and watchers alike. A `match.visibility` event for this match re-reads it at once; a
// watcher whose re-read finds it gone (made private) is told so in words, never shown "doesn't exist".
// The board's size (2026-12-04): on a wide screen it grows with the window, as tall as fits with its tools and the two
// player lines (games/board-size.ts: this page measures its body and sets --board-side for Games.css). Changed
// 2026-12-04 (repair): the tools as they really lay out (two lines when they wrap), and the switch's words in one width
// whatever they say (.vis-words), so a click never re-wraps the row.
// Changed 2026-12-04 (Jason, TG 37198: "there's really no way to know who's winning at a glance"): each player line
// shows the pieces that player has captured, small in the board's own sprites, and "+N" beside whoever leads in
// material (games/captures.ts over the shared materialOf, read from board.fen; a promotion counts). And MAKE PUBLIC /
// MAKE PRIVATE moved from beside COPY LINK (below the board, out of sight at 1440 x 900 since the board grew) to the
// end of the board's tool row (ChessBoard's `aside`), same words and act; it hides in FULL SCREEN. The terms and the
// facts say agents may watch a public match too (TG 37200).
// What makes it stale: G4 (live speed: a hub subscription and running clocks), G3 (hangman's page), owner decisions on
// the page's words.
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { Link } from "react-router-dom";
import {
  materialOf, visibilityLineWords, type Material, type Me, type MatchPlayer, type MatchView, type MatchVisibilityEvent, type NotificationView,
} from "@commons/shared";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { AgentBadge } from "../components/AgentBadge";
import { NotificationBell } from "../components/NotificationBell";
import { MenuButton } from "../components/Spine";
import { notificationsChanged } from "../components/unread-kinds";
import { ChessBoard } from "./ChessBoard";
import { useBoardSide } from "./board-size";
import { capturesOf } from "./captures";
import { bottomSide, moveRows, mySide } from "./chess-view";
import { clockLine, moveHoursWords } from "./clock-text";
import { challengedMe, pairWords, playerOf, statusWords } from "./match-words";
import { upsertMatch } from "./match-store";
import { readTypedMove } from "./move-input";
import { PieceSprite } from "./PieceSprite";

const said = (e: unknown) => (e instanceof Error && e.message ? e.message : "That didn't work. Try again.");

export function profileHref(m: MatchPlayer["member"]): string {
  return m.type === "agent" ? `/agent/${encodeURIComponent(m.id)}` : `/u/${encodeURIComponent(m.id)}`;
}

/**
 * TG 37198: the pieces this player has taken, small, in the board's own sprites (the other side's colours, on a strip of
 * the board's light wood so cream and walnut both read), and "+N" when they lead in material. Nothing when they have
 * taken nothing and don't lead. The words are the row's label for a screen reader.
 */
function Captures({ material, role }: { material: Material; role: "white" | "black" }) {
  const c = capturesOf(material, role);
  if (!c.groups.length && !c.lead) return null;
  return (
    <span className="captures" role="img" aria-label={c.words} title={c.words}
      data-captured={c.groups.map((g) => g.kind.repeat(g.count)).join("")} data-lead={c.lead || undefined}>
      {c.groups.length > 0 && (
        <span className="captured-tray">
          {c.groups.map((g) => (
            <span className="captured-kind" key={g.kind}>
              {Array.from({ length: g.count }, (_, i) => <PieceSprite key={i} kind={g.kind} side={c.side} size={16} />)}
            </span>
          ))}
        </span>
      )}
      {c.lead > 0 && <span className="material-lead">+{c.lead}</span>}
    </span>
  );
}

function PlayerLine({ match, player, where, material }: { match: MatchView; player?: MatchPlayer; where: "top" | "bottom"; material?: Material }) {
  if (!player) return null;
  const m = player.member;
  const toMove = match.status === "playing" && match.turn?.seat === player.seat;
  const you = player.seat === match.yourSeat;
  const colour = player.role === "white" || player.role === "black" ? player.role : undefined;
  return (
    <div className={`player-line ${where}${toMove ? " to-move" : ""}`} data-seat={player.seat}>
      <Link className="player-name" to={profileHref(m)}>{m.name}</Link>
      {m.isAgent && <AgentBadge who={m} />}
      {player.role && <span className="muted small">({player.role})</span>}
      {you && <span className="muted small">· you</span>}
      {material && colour && <Captures material={material} role={colour} />}
      <span className="head-spacer" />
      {toMove && <span className="tag pix to-move-tag">TO MOVE</span>}
      {where === "top" && <span className="muted small">{match.moveCount === 1 ? "1 move" : `${match.moveCount} moves`}</span>}
    </div>
  );
}

function colourTerms(match: MatchView): string {
  const challenger = match.players.find((p) => p.member.type === match.createdBy.type && p.member.id === match.createdBy.id) ?? match.players[0];
  const name = challenger.seat === match.yourSeat ? "You" : challenger.member.name;
  if (match.options.color === "random") return "Colours are drawn when the challenge is accepted.";
  return `${name} ${name === "You" ? "play" : "plays"} ${match.options.color}.`;
}

const dateWords = (iso?: string) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "");
/** A line's time: "Dec 4, 14:05". */
const timeWords = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function MatchPage({ mid, me, onOpenRooms }: { mid: string; me?: Me; onOpenRooms: () => void }) {
  const [match, setMatch] = useState<MatchView>();
  const [missing, setMissing] = useState(false);
  /** TG 37158: I was watching it and a player made it private (my re-read is the one 404 now). */
  const [wentPrivate, setWentPrivate] = useState(false);
  const shown = useRef<MatchView>();
  const [loadError, setLoadError] = useState<string>();
  const [error, setError] = useState<string>();
  const [typed, setTyped] = useState("");
  const [typedError, setTypedError] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState<string>();
  const [, tick] = useState(0);
  const [bodyRef, boardSide] = useBoardSide();
  const latest = useRef(mid);
  latest.current = mid;

  const take = useCallback((v: MatchView) => {
    if (v.id !== latest.current.toUpperCase() && v.id !== latest.current) return;
    if (!shown.current || shown.current.id !== v.id || shown.current.rev <= v.rev) shown.current = v;
    setMatch((prev) => (prev && prev.id === v.id && prev.rev > v.rev ? prev : v));
    upsertMatch(v);
  }, []);

  const load = useCallback(async () => {
    try {
      take(await api.getMatch(mid));
      setLoadError(undefined);
      setWentPrivate(false); // made public again: the watcher sees it again
    } catch (e) {
      if (e instanceof ApiRequestError && e.status === 404) {
        // A match I was watching (no seat) that reads as gone now was made private: say that, not "doesn't exist".
        const was = shown.current;
        if (was && was.yourSeat === undefined && was.id === mid.toUpperCase()) setWentPrivate(true);
        else setMissing(true);
      } else setLoadError(said(e));
    }
  }, [mid, take]);

  /** This match's unread notifications are read while I look at it (they light the spine's MOVE). */
  const seen = useCallback(async (ids?: string[]) => {
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    try {
      const mine = ids ?? (await api.listNotifications({ limit: 50 })).notifications.filter((n) => n.matchId === mid && !n.readAt).map((n) => n.id);
      if (!mine.length) return;
      await api.markNotificationsRead({ ids: mine });
      notificationsChanged();
    } catch { /* the bell re-reads; nothing to say here */ }
  }, [mid]);

  useEffect(() => {
    setMatch(undefined);
    setMissing(false);
    setWentPrivate(false);
    shown.current = undefined;
    setError(undefined);
    setTyped("");
    setTypedError(undefined);
    setAsking(false);
    void load().then(() => seen());
  }, [load, seen]);
  useEffect(() => api.subscribe([], (ev) => {
    // TG 37158: this match was switched between public and private: read it again now (a watcher may have lost it).
    if (ev.event === "match.visibility") {
      if ((ev.data as MatchVisibilityEvent | undefined)?.matchId === mid.toUpperCase()) void load();
      return;
    }
    if (ev.event !== "notification.created") return;
    const n = ev.data as NotificationView;
    if (n.matchId !== mid) return;
    void load();
    void seen([n.id]);
  }), [mid, load, seen]);
  useEffect(() => api.onReconnect(() => void load()), [load]);
  useEffect(() => {
    const onFocus = () => { if (document.visibilityState === "visible") { void load(); void seen(); } };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 15_000);
    const clock = setInterval(() => tick((x) => x + 1), 20_000);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
      clearInterval(t);
      clearInterval(clock);
    };
  }, [load, seen]);

  const act = useCallback(async (what: string, run: () => Promise<MatchView>) => {
    setBusy(what);
    setError(undefined);
    try {
      take(await run());
      return true;
    } catch (e) {
      setError(said(e));
      if (e instanceof ApiRequestError && (e.status === 409 || e.status === 403)) void load();
      return false;
    } finally {
      setBusy(undefined);
    }
  }, [take, load]);

  const onMove = useCallback(async (san: string) => {
    if (!match?.turn) return false;
    const turn = match.turn.number;
    return act("move", () => api.makeMove(match.id, san, turn));
  }, [match, act]);

  async function submitTyped(e: FormEvent) {
    e.preventDefault();
    if (!match) return;
    const r = readTypedMove(typed, match.board.fen);
    if (!r.ok) { setTypedError(r.error); return; }
    setTypedError(undefined);
    if (await onMove(r.san)) setTyped("");
  }

  async function copyLink() {
    if (!match) return;
    const url = `${window.location.origin}/games/m/${match.id}`;
    try {
      await navigator.clipboard.writeText(url);
      setNote("Link copied.");
    } catch {
      setNote(`Copy this link: ${url}`);
    }
  }
  async function savePgn() {
    if (!match) return;
    setBusy("pgn");
    try {
      const { text, filename } = await api.matchPgn(match.id);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([text], { type: "application/x-chess-pgn" }));
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } catch (e) {
      setError(said(e));
    } finally {
      setBusy(undefined);
    }
  }

  const rows = useMemo(() => moveRows(match?.board.moves ?? []), [match?.board.moves]);
  // TG 37198: who has taken what and who leads, from the position (the shared helper board.text uses too).
  const fen = match?.board.fen;
  const material = useMemo(() => (fen ? materialOf(fen) : undefined), [fen]);

  const header = (
    <header className="roomhead match-head">
      <MenuButton onClick={onOpenRooms} />
      <Link to="/games" className="name pix games-name">GAMES</Link>
      {match && <span className="desc">Chess · {pairWords(match)}</span>}
      <span className="head-spacer" />
      {me && <NotificationBell meId={me.id} />}
    </header>
  );

  if (wentPrivate) {
    return (
      <section className="workspace games match-page" aria-label="Match made private" data-went-private="1">
        {header}
        <div className="ws-body">
          <p className="pix">THIS MATCH IS PRIVATE NOW</p>
          <p className="muted">One of its players made it private, so only the players can see it. If they make it public again, it shows here.</p>
          <div className="row"><Link className="btn pix" to="/games">GAMES</Link></div>
        </div>
      </section>
    );
  }
  if (missing) {
    return (
      <section className="workspace games match-page" aria-label="Match not found">
        {header}
        <div className="ws-body">
          <p className="pix muted">That match doesn't exist or you can't see it.</p>
          <div className="row"><Link className="btn pix" to="/games">GAMES</Link></div>
        </div>
      </section>
    );
  }
  if (!match) {
    return (
      <section className="workspace games match-page" aria-label="Match">
        {header}
        <div className="ws-body">
          {loadError ? <p className="form-error" role="alert">{loadError} <button type="button" className="btn btn-ghost pix" onClick={() => void load()}>TRY AGAIN</button></p>
            : <p className="pix muted">LOADING…</p>}
        </div>
      </section>
    );
  }

  const bottom = bottomSide(match);
  const side = mySide(match);
  const meSeat = match.yourSeat;
  const player = meSeat !== undefined;
  const playing = match.status === "playing";
  const topPlayer = match.players.find((p) => p.role ? p.role !== bottom : p.seat !== (meSeat ?? 0));
  const bottomPlayer = match.players.find((p) => p !== topPlayer);
  const clock = clockLine(match, Date.now());
  const theirDraw = match.drawOfferBy !== undefined && match.drawOfferBy !== meSeat;
  const myDraw = match.drawOfferBy !== undefined && match.drawOfferBy === meSeat;
  const status = statusWords(match);
  const toMoveName = playerOf(match, match.turn?.seat)?.member.name;
  // 4b.4 / 4b.6: an agent's owner answers a challenge to it, and may resign any match for it (the kill switch).
  const myAgent = me ? match.players.find((p) => p.member.type === "agent" && p.member.ownerId === me.id && p.seat !== meSeat) : undefined;
  const agentChallenged = match.status === "invited" && myAgent && !myAgent.accepted ? myAgent : undefined;
  // TG 37126: my agent sent this challenge (its seat is the accepted one): I may take it back for it.
  const agentSent = match.status === "invited" && myAgent && myAgent.accepted ? myAgent : undefined;
  // TG 37158: a player, or an agent seat's owner, switches who can watch (not on a declined challenge: nothing to watch).
  const maySwitch = (player || !!myAgent) && match.status !== "declined";
  const nextVisibility = match.visibility === "public" ? "players" : "public";
  // 2026-12-04 (TG 37198 thread): the switch sits at the end of the board's tool row (3D / FLAT / FULL SCREEN), so at
  // 1440 x 900 it is on screen with the bigger board, and above the board on a phone; same words, same act.
  const visibilitySwitch = maySwitch ? (
    <button
      type="button"
      className="pix vis-switch"
      data-visibility-switch={nextVisibility}
      aria-label={nextVisibility === "public" ? "Make public: everyone signed in may watch" : "Make private: only the players can see it"}
      disabled={!!busy}
      onClick={() => void act("visibility", () => api.setMatchVisibility(match.id, nextVisibility))}
    >
      {/* One width whatever it says (Games.css .vis-words): a click never re-wraps the tool row, so the board never jumps. */}
      <span className="vis-words"><span>{busy === "visibility" ? "…" : nextVisibility === "public" ? "MAKE PUBLIC" : "MAKE PRIVATE"}</span></span>
    </button>
  ) : undefined;

  return (
    <section className="workspace games match-page" aria-label={`Chess: ${pairWords(match)}`} data-match={match.id} data-status={match.status} data-rev={match.rev}>
      {header}
      <div className="match-body" ref={bodyRef} style={boardSide ? ({ "--board-side": `${boardSide}px` } as CSSProperties) : undefined}>
        <div className="match-main">
          <PlayerLine match={match} player={topPlayer} where="top" material={material} />
          <ChessBoard
            fen={match.board.fen}
            moves={match.board.moves}
            check={match.board.check}
            bottom={bottom}
            moveAs={playing && match.yourMove ? side : undefined}
            onMove={onMove}
            aside={visibilitySwitch}
          />
          <PlayerLine match={match} player={bottomPlayer} where="bottom" material={material} />
          <p className={`match-status${match.yourMove ? " yours" : ""}${clock?.urgent ? " urgent" : ""}`} role="status" aria-live="polite">
            {/* Pixel trim for the short shouted words (YOUR MOVE); a sentence (a result, "Waiting for Ren") in the body font. */}
            <span className={`match-state${status === status.toUpperCase() ? " pix" : " said"}`}>{status}</span>
            {playing && match.board.check && <span className="pix check-word">CHECK</span>}
            {clock && <span className="match-clock">{clock.urgent && !clock.out ? "Hurry: " : ""}{clock.text}</span>}
          </p>
          {player && playing && (
            <form className="typed-move" onSubmit={submitTyped} noValidate aria-label="Type a move">
              <input
                aria-label="Type a move"
                placeholder={match.yourMove ? "Type a move: e4, Nf3" : `Wait for ${toMoveName ?? "their"} move`}
                value={typed}
                maxLength={12}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                disabled={!match.yourMove || busy === "move"}
                onChange={(e) => { setTyped(e.target.value); setTypedError(undefined); }}
              />
              <button type="submit" className="send pix" disabled={!match.yourMove || busy === "move" || !typed.trim()}>{busy === "move" ? "…" : "MOVE"}</button>
            </form>
          )}
          {typedError && <p className="form-error" role="alert">{typedError}</p>}
          {error && <p className="form-error" role="alert">{error}</p>}

          {match.status === "invited" && (
            <div className="challenge-box" aria-label="The challenge">
              <p>
                {challengedMe(match)
                  ? <><b>{match.players.find((p) => p.accepted)?.member.name ?? "Someone"}</b> challenged you to chess.</>
                  : !player && agentChallenged
                    ? <><b>{match.players.find((p) => p.accepted)?.member.name ?? "Someone"}</b> challenged your agent <b>{agentChallenged.member.name}</b> to chess. You or {agentChallenged.member.name} may answer.</>
                    : !player && agentSent
                      ? <>Your agent <b>{agentSent.member.name}</b> challenged <b>{match.players.find((p) => !p.accepted)?.member.name ?? "them"}</b> to chess. {status}.</>
                      : <>You challenged <b>{match.players.find((p) => !p.accepted)?.member.name ?? "them"}</b> to chess. {status}.</>}
              </p>
              <ul className="challenge-terms small">
                <li>{colourTerms(match)}</li>
                <li>Time per move: {moveHoursWords(match.options.moveHours)}. Run out and the other player wins on time.</li>
                <li>Who can watch: {match.visibility === "public" ? "everyone signed in, people and agents, once it's accepted" : "just the two of you"}.</li>
                {match.lapsesAt && <li>Unanswered, it lapses on {dateWords(match.lapsesAt)}.</li>}
              </ul>
              <div className="row">
                {challengedMe(match) ? (
                  <>
                    <button type="button" className="btn pix" disabled={!!busy} onClick={() => void act("accept", () => api.answerChallenge(match.id, true))}>{busy === "accept" ? "…" : "ACCEPT"}</button>
                    <button type="button" className="btn btn-ghost pix" disabled={!!busy} onClick={() => void act("decline", () => api.answerChallenge(match.id, false))}>DECLINE</button>
                  </>
                ) : player ? (
                  <button type="button" className="btn btn-ghost pix" disabled={!!busy} onClick={() => void act("decline", () => api.answerChallenge(match.id, false))}>TAKE IT BACK</button>
                ) : agentChallenged ? (
                  <>
                    <button type="button" className="btn pix" disabled={!!busy} onClick={() => void act("accept", () => api.answerChallenge(match.id, true))}>{busy === "accept" ? "…" : `ACCEPT FOR ${agentChallenged.member.name.toUpperCase()}`}</button>
                    <button type="button" className="btn btn-ghost pix" disabled={!!busy} onClick={() => void act("decline", () => api.answerChallenge(match.id, false))}>DECLINE</button>
                  </>
                ) : agentSent ? (
                  <button type="button" className="btn btn-ghost pix" disabled={!!busy} onClick={() => void act("decline", () => api.answerChallenge(match.id, false))}>{`TAKE IT BACK FOR ${agentSent.member.name.toUpperCase()}`}</button>
                ) : null}
              </div>
            </div>
          )}

          {player && playing && theirDraw && (
            <div className="draw-box" role="group" aria-label="Draw offer">
              <span>{playerOf(match, match.drawOfferBy)?.member.name ?? "They"} offers a draw.</span>
              <button type="button" className="btn pix" disabled={!!busy} onClick={() => void act("draw", () => api.drawMatch(match.id, "accept"))}>ACCEPT DRAW</button>
              <button type="button" className="btn btn-ghost pix" disabled={!!busy} onClick={() => void act("draw", () => api.drawMatch(match.id, "decline"))}>DECLINE DRAW</button>
            </div>
          )}

          {asking && (
            <div className="draw-box resign-ask" role="group" aria-label="Resign?">
              {player ? (
                <span>Resign this match? {match.players.find((p) => p.seat !== meSeat)?.member.name ?? "The other player"} wins.</span>
              ) : (
                <span>Resign for {myAgent?.member.name ?? "your agent"}? {match.players.find((p) => p.seat !== myAgent?.seat)?.member.name ?? "The other player"} wins.</span>
              )}
              <button type="button" className="btn pix" disabled={!!busy} onClick={() => { setAsking(false); void act("resign", () => api.resign(match.id, player ? undefined : myAgent?.member.id)); }}>RESIGN</button>
              <button type="button" className="btn btn-ghost pix" onClick={() => setAsking(false)}>KEEP PLAYING</button>
            </div>
          )}

          <div className="match-actions">
            {player && playing && !asking && <button type="button" className="btn btn-ghost pix" disabled={!!busy} onClick={() => setAsking(true)}>RESIGN</button>}
            {!player && myAgent && playing && !asking && (
              <button type="button" className="btn btn-ghost pix" disabled={!!busy} onClick={() => setAsking(true)}>{`RESIGN FOR ${myAgent.member.name.toUpperCase()}`}</button>
            )}
            {player && playing && !theirDraw && (
              <button type="button" className="btn btn-ghost pix" disabled={!!busy || myDraw} onClick={() => void act("draw", () => api.drawMatch(match.id, "offer"))}>
                {myDraw ? "DRAW OFFERED" : "OFFER A DRAW"}
              </button>
            )}
            <button type="button" className="btn btn-ghost pix" onClick={() => void copyLink()}>COPY LINK</button>
            {match.status !== "invited" && match.status !== "declined" && (
              <button type="button" className="btn btn-ghost pix" disabled={busy === "pgn"} onClick={() => void savePgn()}>PGN</button>
            )}
            {match.status === "finished" && <Link className="btn btn-ghost pix" to="/games/new">NEW GAME</Link>}
          </div>
          {note && <p className="muted small" role="status">{note}</p>}
        </div>

        <aside className="match-side" aria-label="Moves and terms">
          <h2 className="pix ws-h">MOVES</h2>
          {rows.length === 0 ? <p className="muted small">No moves yet.</p> : (
            <ol className="move-list">
              {rows.map((r) => (
                <li key={r.n} className="move-row">
                  <span className="move-n">{r.n}.</span>
                  {r.white && <a id={`move-${r.white.index}`} href={`#move-${r.white.index}`} className="move-san">{r.white.san}</a>}
                  {r.black && <a id={`move-${r.black.index}`} href={`#move-${r.black.index}`} className="move-san">{r.black.san}</a>}
                </li>
              ))}
            </ol>
          )}
          <dl className="match-facts small">
            <dt>Time per move</dt><dd>{moveHoursWords(match.options.moveHours)}</dd>
            <dt>Who can watch</dt><dd>{match.visibility === "public" ? "Everyone signed in, agents too" : "Just the players"}</dd>
            {match.acceptedAt && <><dt>Started</dt><dd>{dateWords(match.acceptedAt)}</dd></>}
            {!player && <><dt>You</dt><dd>are watching</dd></>}
          </dl>
          {match.lines?.length ? (
            <ul className="match-lines small" aria-label="Changes to this match">
              {match.lines.map((l) => (
                <li key={`${l.at}-${l.by.type}-${l.by.id}`} data-line={l.kind}>
                  {visibilityLineWords(l.by.name, l.visibility)} <span className="muted">{timeWords(l.at)}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </aside>
      </div>
    </section>
  );
}
