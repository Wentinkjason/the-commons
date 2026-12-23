// What: HEX-ARENA-SPEC on the web, the ARENA on a table's page: before an arena, the four hero cards (pick one as you
// sit, or change yours), who sits with which hero, and START THE ARENA; while it plays, the turn strip, the hex map
// (arena/HexMap.tsx), on my turn the lit hexes and the action buttons (ATTACK <name>, HEAL <name>, WAIT), the GM's WAIT
// for a player who walked away, the units with their HP, the last rolls, and END THE ARENA (asked first); after it, the
// summary (victory or defeat, each hero's tally) and PLAY AGAIN. Every refusal shows the API's sentence.
// Why: the hex arenas (a family member's idea) (PLAN, TG 37180): one arena played start to finish at a table, the server checking every
// move and rolling every die; everyone at the table sees each move live (arena/use-table.ts, `game.state`).
// Maps (2026-12-05, the arena contest in Ren's Place): before an arena, PICK A MAP above PICK A HERO (arena/MapPicker
// .tsx: the five maps as cards, the Flooded Hall's with the owner's ogre fight as its cover from 1024 px); the card
// picked is what START sends (the last arena's map until I pick another); while it plays, the map's name heads the board.
// 3D (2026-12-05, the owner: "three-dimensional like the chessboard... keep flat as an option"): the board is
// arena/ArenaBoard.tsx, 3D | FLAT, the flat map (arena/HexMap.tsx) unchanged as FLAT and as the 3D board's hidden twin.
// How to tell it works: e2e/arena.mjs (real API and mock, 344 to 1440 px, 44 px controls on a phone, keyboard alone;
// the Cairn Field picked at START and its name on the board at 1440 and 390); e2e/art.mjs (the cover at 1440, none at
// 390).
// Arena v2 (2026-12-06, the owner: "every class have some special abilities... at least two more classes up ASAP"):
// six hero cards (the Alchemist and the Ranger joined), each card naming its abilities; on my turn one button an ability
// and target (as ATTACK's), the BONUS actions in their own row (a bonus doesn't end the turn), what is cooling down
// greyed with its turns left; the unit list shows each unit's effects. The rules and the lists are the shared engine's
// (legalFor's `abilities`, unitKit); this page only draws them.
// FULL SCREEN (2026-12-09, the owner: the board "scaled for a phone" on a computer): the board's FULL SCREEN puts this
// playing pane full screen (ArenaBoard `fullHost`), the board on the left as tall as the screen and the strip, the
// action buttons, the units and the last moves in a column on its right (Arena.css .arena-pane-body:fullscreen).
// NPC HEROES (2026-12-10, the owner: "At the very least you should be able to choose a party of NPCs to play with you"):
// before START, who may start picks an NPC class for each empty hero seat (up to ARENA_LIMITS.heroesMax with the seated
// heroes; the class list is HERO_CARDS, so a class added to the engine is offered with no change), or FILL (a balanced
// party, packages/shared npcParty), or CLEAR; START sends them as `npcs`. The picks start from the last arena's NPCs. Others
// see the NPC seats on AT THE TABLE, tagged NPC, with TAKE THIS SEAT (picks that class for them to sit as). While it plays,
// an NPC is "NPC Cleric" on the strip, the units, the buttons, the unit card and the summary (arena-model.ts unitLabel);
// the server plays its turns (tabletop/arena.ts driveOn), so its moves arrive with the next `game.state`.
// THE BOSSES (2026-12-17, card #8; the owner: "I want the boss fights to feel like boss fights"): before START, a BOSS
// switch beside the map picker (on by default, naming the map's boss; START sends it as `boss`); while it plays, the boss
// bar under the turn strip (arena/BossBar.tsx: HP and its phase pips, its effects in words, its marks, the round of the
// clock it brought, my MOVE cue), and a USE button first in the action bar when my hero stands on a prop it may use now
// (legal.use: the engine's label).
// THE PACE (2026-12-23, the owner: "as soon as I end my turn it's my turn again and everything in the arena teleports
// to the new position. We need to get that pacing in there"): the other units' turns a write brings (the NPC heroes and
// the monsters the server played) play out on the board first, one unit at a time, the one acting named over the board
// with SKIP (or S); my turn (the lit hexes, the action buttons, YOUR TURN) opens when they have played. The view is
// the server's at once: only the drawing and my buttons wait (arena/arena-pace.ts). Never under REDUCE MOTION.
// What makes it stale: an editor or a level shelf, campaigns, T2b's table panel (seats and the GM seat), T5.
import { useEffect, useRef, useState } from "react";
import {
  ARENA_ABILITIES, ARENA_COLOURS, ARENA_EFFECTS, ARENA_LIMITS, ARENA_MAPS, ARENA_SPRITES, BOSS_RULES, HERO_CLASSES, PALETTE, UNIT_STATS, isActive,
  isArenaMapKey, maxHpOf, unitKit, type ArenaAbilityOption, type ArenaLegal, type ArenaMapKey, type ArenaView, type HeroKind, type Room,
  type RoomMember, type SeatMember, type TableView,
} from "@commons/shared";
import { BossBar } from "./BossBar"; // 2026-12-17 (card #8): the boss bar and the MOVE cue
import { MAP_BOSS, bossName } from "./boss-model";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { NameCardButton } from "../components/NameCard";
import { ArenaBoard } from "./ArenaBoard"; // 3D | FLAT (2026-12-05: the owner's "three-dimensional like the chessboard")
import { MapPicker } from "./MapPicker"; // the five maps (2026-12-05, the arena contest)
import {
  HERO_CARDS, canEnd, canStart, fillNpcSeats, lastWords, myOptions, myUnit, npcSeats, npcsToSend, pickedMap, seatedHeroes, summaryOf, turnStrip,
  unitLabel, type NpcSeatPick, type PlayerName,
} from "./arena-model";
import { drawnState, finaleFor } from "./arena-anim";
import { useArenaMotion, useArenaPace } from "./arena-pace"; // 2026-12-23: the round plays before my turn opens
import { exitFullscreen, fullscreenElement } from "../games/fullscreen";
import { leaveEndedFullscreen } from "./end-fullscreen";
import "./Arena.css";

/**
 * The longest the finished arena's board waits for its last blow before the summary (card #23 (4)), counted from when
 * what was still to play has played (2026-12-23: the last round plays first, at its pace, SKIP to cut it short).
 */
export const FINALE_MAX_MS = 4000;

/** A sprite as a small inline SVG (the cards, the unit list). */
export function SpriteIcon({ rows, size = 32, label }: { rows: readonly string[]; size?: number; label?: string }) {
  const rects: JSX.Element[] = [];
  rows.forEach((row, y) => {
    for (let x = 0; x < 16;) {
      const ch = row[x];
      const col = ch && ch !== "." ? PALETTE[ch] : undefined;
      if (!col) { x++; continue; }
      let end = x + 1;
      while (end < 16 && row[end] === ch) end++;
      rects.push(<rect key={`${x},${y}`} x={x} y={y} width={end - x} height={1} fill={col.hex} />);
      x = end;
    }
  });
  return (
    <svg className="sprite-icon" width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges"
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}>{rects}</svg>
  );
}

export function playerNames(members: readonly RoomMember[]): PlayerName {
  return (m: SeatMember) => members.find((x) => x.type === m.type && x.id === m.id)?.name;
}

const said = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");

export interface ArenaPanelProps {
  room: Room;
  table: TableView | undefined;
  /** A write's answer (the whole TableView). */
  take: (v: TableView) => void;
  reload: () => Promise<void>;
  meId: string;
  members: RoomMember[];
  /** GET /tables/:tid failed: its sentence (with TRY AGAIN). */
  loadError?: string;
  /**
   * 2026-12-17: my options from somewhere other than the page's own engine (myOptions): the boss fixtures' picture page
   * (arena/boss-lab.tsx) hands its hand-made legal (a USE the merged engine will give). Never set in the app.
   */
  options?: (a: ArenaView, meId: string) => ArenaLegal | undefined;
}

export function ArenaPanel({ room, table, take, reload, meId, members, loadError, options }: ArenaPanelProps) {
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const [name, setName] = useState("");
  const [pick, setPick] = useState<HeroKind>();
  const [healing, setHealing] = useState(false);
  // Card #24 (Ziggy's review): an area ability is AIMED: pick its centre (on the map or from the list), see who it would
  // catch, then CONFIRM. Kept with the turn number it was started on, so a new turn drops it.
  const [aim, setAim] = useState<{ key: string; turn: number; centre?: number }>();
  const [askEnd, setAskEnd] = useState(false);
  const [mapPick, setMapPick] = useState<ArenaMapKey>();
  // 2026-12-17: START's BOSS switch, on by default (the API's default too: left out, a boss comes).
  const [bossOn, setBossOn] = useState(true);
  // 2026-12-10: my NPC seats for START (undefined: the last arena's NPCs, as the API keeps them).
  const [npcDraft, setNpcDraft] = useState<NpcSeatPick[]>();
  const player = playerNames(members);
  // Card #23 (4): an arena that ends LIVE keeps its board up for the last blow (the same ArenaBoard, still mounted), then
  // the summary; a reconnect into a finished arena, the same view again, or reduced motion: the summary at once.
  const view = table?.arena;
  const [seen, setSeen] = useState<{ id: string; status: string }>();
  const [finale, setFinale] = useState<string>();
  const paneRef = useRef<HTMLDivElement>(null);
  // 2026-12-23: REDUCE MOTION (handed to the board) and the pace: each view's events go into the queue as it renders,
  // so my turn is held from the first frame the view shows.
  const motion = useArenaMotion();
  const pace = useArenaPace(view, motion.reduced, view ? myUnit(view, meId) : undefined);
  // Round 2 (the lead, 2026-12-23): when my turn opens, the board brings my hero and its lit hexes into view (ArenaBoard
  // `reveal`), unless the person has scrolled the pane themselves since their last action (a wheel, a swipe, a scroll
  // key): never yank a page someone moved on purpose.
  const [reveal, setReveal] = useState(0);
  const openKey = useRef("");
  const lastOpen = useRef("");
  const scrolled = useRef(false);
  useEffect(() => {
    const k = openKey.current;
    if (!k || k === lastOpen.current) return;
    lastOpen.current = k;
    if (!scrolled.current) setReveal((r) => r + 1);
  });
  useEffect(() => {
    const pane = paneRef.current?.closest<HTMLElement>(".arena-pane");
    if (!pane) return;
    const mark = () => { scrolled.current = true; };
    const keys = (e: KeyboardEvent) => { if (["PageUp", "PageDown", "ArrowUp", "ArrowDown", "Home", "End", " "].includes(e.key) && !(e.target as HTMLElement)?.closest?.("button, input, select, textarea, [role=button]")) mark(); };
    pane.addEventListener("wheel", mark, { passive: true });
    pane.addEventListener("touchmove", mark, { passive: true });
    pane.addEventListener("keydown", keys);
    return () => { pane.removeEventListener("wheel", mark); pane.removeEventListener("touchmove", mark); pane.removeEventListener("keydown", keys); };
  });
  if (view && (seen?.id !== view.id || seen?.status !== view.status)) {
    const reduce = motion.reduced;
    if (finaleFor(seen, view, reduce)) setFinale(view.id);
    else if (view.status === "playing" || seen?.id !== view.id) setFinale(undefined);
    setSeen({ id: view.id, status: view.status });
  }
  const holding = !!view && finale === view.id && view.status !== "playing";
  useEffect(() => {
    if (!holding) return;
    const end = () => setFinale(undefined);
    const t = setTimeout(end, FINALE_MAX_MS + pace.queue.backlog(typeof performance !== "undefined" ? performance.now() : Date.now()));
    // Any key or press skips to the summary.
    const skip = () => end();
    document.addEventListener("keydown", skip);
    document.addEventListener("pointerdown", skip);
    return () => { clearTimeout(t); document.removeEventListener("keydown", skip); document.removeEventListener("pointerdown", skip); };
  }, [holding]);
  // 2026-12-11 (the owner's photo): the summary reuses the playing pane's node, so a FULL SCREEN taken during the fight
  // outlived it; leave it once the fight is over and the finale is done (end-fullscreen.ts).
  const live = view?.status === "playing" || holding;
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (leaveEndedFullscreen(live, fullscreenElement())) void exitFullscreen();
  }, [live]);

  /**
   * After an action pressed from the menu (2026-12-06, arena-anim-areaheal-390.png): on a phone the menu sits under the
   * board, so the pane is scrolled to the button and the board mostly above the pane's top, and the action plays out of
   * sight. When less than 60% of the board is inside the pane, bring it back, centred (at once under reduced motion).
   */
  function boardIntoView() {
    const pane = paneRef.current?.closest<HTMLElement>(".arena-pane") ?? paneRef.current?.parentElement;
    const board = paneRef.current?.querySelector<HTMLElement>(".arena3d, .hexmap-box");
    if (!pane || !board) return;
    const p = pane.getBoundingClientRect();
    const b = board.getBoundingClientRect();
    const top = Math.max(p.top, 0), bottom = Math.min(p.bottom, window.innerHeight || p.bottom);
    const inView = Math.max(0, Math.min(b.bottom, bottom) - Math.max(b.top, top));
    if (b.height <= 0 || inView / Math.min(b.height, Math.max(1, bottom - top)) >= 0.6) return;
    // Round 3 (2026-12-23): at once, never smoothly. A smooth scroll ran on for a few hundred ms after the action, just as
    // the round began, and slid SKIP away under a finger (arena-pace.mjs ARENA_PACE_ONLY=skip: SKIP's top went 600, 652,
    // 665 px across one tap, and the click landed on the canvas).
    board.scrollIntoView({ block: "center", behavior: "auto" });
  }

  if (!table) {
    return (
      <div className="arena-pane-body">
        {loadError ? <><p className="form-error" role="alert">{loadError}</p><button type="button" className="btn btn-ghost pix" onClick={() => void reload()}>TRY AGAIN</button></> : <p className="pix muted">LOADING THE ARENA…</p>}
      </div>
    );
  }
  const tid = table.id;
  const arena = table.arena;
  const playing = arena?.status === "playing";
  const mySeat = table.seats.find((s) => s.member.type === "user" && s.member.id === meId);

  async function run(what: string, call: () => Promise<TableView>) {
    if (busy) return;
    setBusy(what);
    setError(undefined);
    scrolled.current = false; // my action: from here, a scroll of mine is on purpose again
    try {
      take(await call());
      setHealing(false);
      setAim(undefined);
    } catch (e) {
      setError(said(e));
      if (e instanceof ApiRequestError && (e.status === 409 || e.status === 403)) void reload();
    } finally {
      setBusy(undefined);
    }
  }

  // ---------------------------------------------------------------- playing
  if (arena && (playing || holding)) {
    // 2026-12-23: while another unit's turn still plays, my turn waits (the server's view is already the truth).
    const waitRound = playing && pace.holding;
    const legal = playing && !waitRound ? (options ?? myOptions)(arena, meId) : undefined;
    openKey.current = legal ? `${arena.id}:${arena.turn?.number ?? 0}` : "";
    // 2026-12-23: the unit list and LAST MOVES follow what the board has played (never the round's end read ahead of it):
    // each unit's HP, fall and rise as of the event playing, the log up to it, NOW on the unit acting.
    const pend = waitRound ? pace.queue.pending() : [];
    const sofar = pend.length ? (() => {
      const d = drawnState(arena.units, undefined, pend).units;
      const upTo = Math.ceil(pend[0].n);
      return {
        ...table, arena: {
          ...arena, log: arena.log.filter((e) => e.n < upTo),
          units: arena.units.map((u, i) => ({ ...u, hp: d[i].hp, ...(d[i].down ? { down: true as const } : { down: undefined }), ...(d[i].out ? { out: true as const } : { out: undefined }) })),
          ...(arena.turn && pace.acting !== undefined ? { turn: { ...arena.turn, unit: pace.acting } } : {}),
        },
      } as TableView;
    })() : table;
    const mine = myUnit(arena, meId);
    const turn = arena.turn ?? { unit: -1, number: 0, moved: false };
    const holder = arena.units[turn.unit];
    const runsTurns = !legal && !waitRound && holder?.side === "hero" && (table.gm ? table.gm.type === "user" && table.gm.id === meId : room.myRole === "owner" || room.myRole === "mod");
    const act = async (action: string, target?: number) => {
      await run(action, () => api.arenaAct(tid, { action, ...(target !== undefined ? { target } : {}), expectTurn: turn.number }));
      boardIntoView();
    };
    const cleric = mine !== undefined && !!UNIT_STATS[arena.units[mine].kind].heal;
    // 2026-12-09: a kind with its own words for the basics (a Necromancer's risen skeleton: JUMP, CLAW); heroes keep ATTACK.
    const kindStats = mine !== undefined ? UNIT_STATS[arena.units[mine].kind] : undefined;
    const attackWord = kindStats?.attackName?.toUpperCase() ?? "ATTACK";
    const author = isArenaMapKey(arena.map) ? ARENA_MAPS[arena.map].author : undefined;
    /** The area ability being aimed now (this turn's), and its option. */
    const aiming = aim && legal && aim.turn === turn.number ? legal.abilities.find((a) => a.key === aim.key && a.preview) : undefined;
    /** One button an ability and target (as ATTACK's); one for an ability that takes none; one AIM button for an area. */
    const abilityButtons = (a: ArenaAbilityOption, bonus: boolean) => {
      const title = ARENA_ABILITIES[a.key]?.words;
      const cls = `btn${bonus ? " btn-ghost" : ""} pix arena-act ability${bonus ? " bonus" : ""}`;
      if (a.preview) {
        return [
          <button key={a.key} type="button" className={`${cls}${aiming?.key === a.key ? " on" : ""}`} title={title} disabled={!!busy}
            aria-pressed={aiming?.key === a.key} onClick={() => setAim(aiming?.key === a.key ? undefined : { key: a.key, turn: turn.number })}
            data-act={a.key} data-kind={a.kind} data-aim>
            {a.name.toUpperCase()}…
          </button>,
        ];
      }
      if (!a.targets.length) {
        return [<button key={a.key} type="button" className={cls} title={title} disabled={!!busy} onClick={() => void act(a.key)} data-act={a.key} data-kind={a.kind}>{a.name.toUpperCase()}</button>];
      }
      return a.targets.map((t) => (
        <button key={`${a.key}${t}`} type="button" className={cls} title={title} disabled={!!busy} onClick={() => void act(a.key, t)} data-act={a.key} data-kind={a.kind} data-target={t}>
          {a.name.toUpperCase()} {t === mine ? "YOURSELF" : unitLabel(arena, t, player, false).toUpperCase()}
        </button>
      ));
    };
    return (
      <div className="arena-pane-body" data-arena={holding ? "finale" : "playing"} ref={paneRef} {...(waitRound ? { "data-round": "playing" } : {})}>
        <h3 className="pix arena-h arena-map-name" data-map={arena.map}>
          {arena.mapName.toUpperCase()}{author && <span className="map-by small"> by {author}</span>}
        </h3>
        <p className={`arena-strip pix${legal ? " mine" : ""}`} aria-live="polite" data-strip="arena" {...(waitRound ? { "data-round": "playing" } : {})}>
          {waitRound ? (
            // Said once while the round plays (never each unit: a screen reader would be read a list), then the turn.
            <span>THE ROUND PLAYS. SKIP (S) JUMPS TO THE END.</span>
          ) : <>
            <span className="strip-wide">{turnStrip(arena, player)}</span>
            <span className="strip-narrow" aria-hidden="true">{turnStrip(arena, player, true)}</span>
          </>}
          {legal && <b className="your-turn">YOUR TURN</b>}
        </p>
        <BossBar view={arena} {...(mine !== undefined ? { me: mine } : {})} {...(legal ? { legal } : {})} />
        <ArenaBoard
          {...(mine !== undefined ? { me: mine } : {})}
          arena={arena} legal={aiming && legal ? { ...legal, moves: [], attack: aiming.targets, heal: [] } : legal} player={player} busy={!!busy}
          healing={!aiming && healing}
          onMove={(q, r) => run("move", () => api.arenaMove(tid, { to: { q, r }, expectTurn: turn.number }))}
          onTarget={(u) => (aiming ? setAim({ key: aiming.key, turn: turn.number, centre: u }) : act(healing ? "heal" : "attack", u))}
          finale={holding} onSettled={() => setFinale(undefined)} pace={pace} motion={motion} reveal={reveal}
          fullHost={paneRef /* FULL SCREEN takes this pane: the strip and the action buttons come with the board */}
        />
        {error && <p className="form-error arena-error" role="alert">{error}</p>}
        {!holding && legal && aiming && (
          <AimPanel arena={arena} option={aiming} centre={aim?.centre} mine={mine} player={player} busy={!!busy}
            onCentre={(c) => setAim({ key: aiming.key, turn: turn.number, centre: c })}
            onConfirm={(c) => void act(aiming.key, c)} onCancel={() => setAim(undefined)} />
        )}
        {holding ? (
          <div className="arena-actions" role="group" aria-label="The last blow" data-finale>
            <p className="muted small arena-hint">{arena.status === "won" ? "The last blow lands..." : arena.status === "lost" ? "The last hero falls..." : "The arena ends..."}</p>
            <button type="button" className="btn pix arena-act" onClick={() => setFinale(undefined)} data-act="summary">SEE THE RESULT</button>
          </div>
        ) : legal && !aiming ? (
          <div className="arena-actions" role="group" aria-label="Your action">
            <p className="muted small arena-hint">
              {legal.moveKind === "dash" ? "Dash: tap a lit hex for your extra move." : legal.moveKind === "blink" ? "Blink: tap a lit hex to jump there."
                : kindStats?.moveName ? (turn.moved || !legal.moves.length ? `Now ${attackWord} or WAIT. That ends your turn.` : `${kindStats.moveName.toUpperCase()}: tap a lit hex (or skip it), then ${attackWord} or WAIT.`)
                : turn.moved || !legal.moves.length ? "Now act: attack, an ability, heal or wait. That ends your turn." : "Move: tap a lit hex (or skip it), then act. The action ends your turn."}
            </p>
            {/* 2026-12-17: the prop under my hero's feet, usable now (the engine's label): first, it's why you came. */}
            {legal.use && (
              <button type="button" className="btn pix arena-act boss-use" disabled={!!busy} onClick={() => void act("use")} data-act="use" data-prop={legal.use.key}>
                USE: {legal.use.label.toUpperCase()}
              </button>
            )}
            {legal.attack.map((t) => (
              <button key={`a${t}`} type="button" className="btn pix arena-act" disabled={!!busy} onClick={() => void act("attack", t)} data-act="attack" data-target={t}>
                {attackWord} {unitLabel(arena, t, player, false).toUpperCase()}
              </button>
            ))}
            {cleric && legal.heal.map((t) => (
              <button key={`h${t}`} type="button" className="btn pix arena-act heal" disabled={!!busy} onClick={() => void act("heal", t)} data-act="heal" data-target={t}>
                HEAL {t === mine ? "YOURSELF" : unitLabel(arena, t, player, false).toUpperCase()}
              </button>
            ))}
            {cleric && legal.heal.length > 0 && (
              <button type="button" className={`btn btn-ghost pix arena-act${healing ? " on" : ""}`} aria-pressed={healing} onClick={() => setHealing((x) => !x)}>
                {healing ? "TAP A HERO TO HEAL" : "HEAL ON THE MAP"}
              </button>
            )}
            {legal.abilities.filter((a) => a.kind === "action").flatMap((a) => abilityButtons(a, false))}
            <button type="button" className="btn btn-ghost pix arena-act" disabled={!!busy} onClick={() => void act("wait")} data-act="wait">WAIT</button>
            {legal.abilities.some((a) => a.kind === "bonus") && (
              <div className="arena-bonus" role="group" aria-label="Bonus action (doesn't end your turn)">
                <span className="pix arena-bonus-tag">BONUS</span>
                {legal.abilities.filter((a) => a.kind === "bonus").flatMap((a) => abilityButtons(a, true))}
              </div>
            )}
            <Cooling arena={arena} unit={legal.unit} bonusUsed={!legal.bonus} />
          </div>
        ) : waitRound ? (
          <div className="arena-actions" role="group" aria-label="The round" data-round-plays>
            <p className="muted small arena-hint">
              {pace.acting !== undefined && arena.units[pace.acting] ? `${unitLabel(arena, pace.acting, player)}'s turn.` : "The round plays."}
              {mine !== undefined && isActive(arena.units[mine]) && arena.turn && arena.turn.unit === mine ? " Yours comes when it ends." : ""}
            </p>
          </div>
        ) : legal ? null : (
          <div className="arena-actions" role="group" aria-label="The turn">
            <p className="muted small arena-hint">
              {mine === undefined ? "You're watching: your hero isn't in this arena." : !isActive(arena.units[mine]) ? "Your hero is out of this arena." : `Waiting for ${unitLabel(arena, turn.unit, player)}.`}
            </p>
            {runsTurns && (
              <button type="button" className="btn btn-ghost pix arena-act" disabled={!!busy} onClick={() => void act("wait")} data-act="gm-wait">
                WAIT FOR {unitLabel(arena, turn.unit, player, false).toUpperCase()}
              </button>
            )}
          </div>
        )}
        <UnitList table={sofar} player={player} />
        <LastRolls table={sofar} />
        {canEnd(table, meId, room.myRole) && (
          <div className="arena-end">
            {askEnd ? (
              <div role="group" aria-label="End the arena?" className="arena-end-ask">
                <span className="small">End the arena now? Nobody wins; the story keeps every roll.</span>
                <button type="button" className="btn pix" disabled={!!busy} onClick={() => { setAskEnd(false); void run("end", () => api.endArena(tid)); }}>YES, END IT</button>
                <button type="button" className="btn btn-ghost pix" onClick={() => setAskEnd(false)}>KEEP PLAYING</button>
              </div>
            ) : (
              <button type="button" className="btn btn-ghost pix" onClick={() => setAskEnd(true)}>END THE ARENA</button>
            )}
          </div>
        )}
      </div>
    );
  }

  // ---------------------------------------------------------------- before (or after) an arena
  const heroes = table.seats.filter((s) => s.hero);
  const startable = canStart(table, meId, room.myRole);
  const chosen = mySeat?.hero ?? pick;
  async function choose(k: HeroKind) {
    if (!mySeat) { setPick(k); return; }
    if (mySeat.hero === k) return;
    await run("hero", () => api.updateMySeat(tid, { hero: k }));
  }
  const summary = arena ? summaryOf(arena, player) : undefined;
  const map = pickedMap(mapPick, arena);
  // 2026-12-10, NPC heroes: the empty hero seats (up to ARENA_LIMITS.heroesMax), each an NPC's class or empty. Who may
  // start picks them (or FILL); everyone sees them on the table's seats, labelled NPC, with TAKE THIS SEAT for a person
  // not seated yet (the NPC gives a seated newcomer its seat at the next START).
  const npcs = npcSeats(table, startable ? npcDraft : undefined);
  const seatedCount = seatedHeroes(table).length;
  const setNpc = (i: number, v: NpcSeatPick) => setNpcDraft(npcs.map((p, j) => (j === i ? v : p)));
  const takeNpcSeat = (k: HeroKind) => {
    setPick(k);
    document.getElementById("arena-name")?.focus();
  };
  return (
    <div className="arena-pane-body" data-arena={arena ? arena.status : "none"}>
      {summary && (
        <section className={`arena-summary ${arena!.status}`} aria-label="The last arena" data-summary={arena!.status}>
          <h3 className="pix">{summary.title}</h3>
          <p>{summary.why} Monsters felled: {summary.felled} of {summary.monsters}.</p>
          <ul>
            {summary.heroes.map((x) => (
              <li key={x.i}>
                <SpriteIcon rows={ARENA_SPRITES[x.kind]} size={24} />
                <span><b>{x.label}</b> {x.stood ? "stood" : x.out ? "left" : "fell"}: dealt {x.dealt}, felled {x.felled}{x.healed ? `, healed ${x.healed}` : ""}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="arena-intro">
        <h3 className="pix arena-h">THE ARENA</h3>
        <p className="small muted arena-blurb">1 to {ARENA_LIMITS.heroesMax} heroes against monsters the server plays, on the map you pick. A turn: move, a bonus action, then attack, use an ability, heal or wait. Every class has its own abilities. The server rolls every die. About twenty minutes.</p>
      </div>
      <h4 className="pix arena-h4">PICK A MAP</h4>
      {startable && (
        <div className="boss-switch" role="group" aria-label="The map's boss">
          <button type="button" className="btn btn-ghost pix" aria-pressed={bossOn} disabled={!!busy} onClick={() => setBossOn((b) => !b)} data-boss-switch={bossOn ? "on" : "off"}>
            BOSS: {bossOn ? "ON" : "OFF"}
          </button>
          <span className="small boss-switch-words">
            {MAP_BOSS[map] ? (bossOn ? `${bossName(MAP_BOSS[map])} comes when the last monster falls. Drawn by ${BOSS_RULES[MAP_BOSS[map]].author}.` : `No boss: the fight ends when the last monster falls.`) : ""}
          </span>
        </div>
      )}
      <MapPicker value={map} onPick={setMapPick} disabled={!!busy} />
      <h4 className="pix arena-h4">{mySeat ? "YOUR HERO" : "PICK A HERO"}</h4>
      <div className="hero-cards" role="group" aria-label="Heroes">
        {HERO_CARDS.map((c) => (
          <button
            key={c.kind} type="button" className={`hero-card${chosen === c.kind ? " on" : ""}`} aria-pressed={chosen === c.kind}
            style={{ borderColor: chosen === c.kind ? PALETTE[ARENA_COLOURS[c.kind]].hex : undefined }}
            disabled={!!busy} onClick={() => void choose(c.kind)} data-hero={c.kind}
          >
            <SpriteIcon rows={ARENA_SPRITES[c.kind]} size={40} />
            <span className="hero-name pix">{c.name.toUpperCase()}</span>
            <span className="hero-role small">{c.role}</span>
            <span className="hero-nums small muted">HP {c.hp} · move {c.speed} · reach {c.reach}</span>
            <span className="hero-kit small" data-kit={c.kind}>{HERO_CLASSES[c.kind].abilities.map((a) => `${a.name}${a.kind === "bonus" ? " (bonus)" : ""}`).join(" · ")}</span>
          </button>
        ))}
      </div>
      {!mySeat && (
        <form className="arena-seat" onSubmit={(e) => {
          e.preventDefault();
          void run("seat", () => api.takeSeat(tid, { characterName: name, ...(pick ? { hero: pick } : {}) }));
        }}>
          <label className="small" htmlFor="arena-name">Your character's name</label>
          <div className="row">
            <input id="arena-name" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder="Mara" autoComplete="off" />
            <button type="submit" className="btn pix" disabled={!!busy || !name.trim()}>TAKE A SEAT</button>
          </div>
        </form>
      )}
      {error && <p className="form-error arena-error" role="alert">{error}</p>}
      <h4 className="pix arena-h4">AT THE TABLE</h4>
      {table.seats.length === 0 ? <p className="small muted">Nobody has a seat yet.</p> : (
        <ul className="arena-seats" data-seats>
          {table.seats.map((s) => {
            const account = members.find((m) => m.type === s.member.type && m.id === s.member.id);
            return <li key={`${s.member.type}:${s.member.id}`}>
              {s.hero ? <SpriteIcon rows={ARENA_SPRITES[s.hero]} size={24} /> : <span className="no-hero" aria-hidden="true" />}
              <span>
                {account?.name === s.characterName
                  ? <NameCardButton who={account} className="arena-seat-profile"><b>{s.characterName}</b></NameCardButton>
                  : <><b>{s.characterName}</b>{account && <> (<NameCardButton who={account} className="arena-seat-profile">{account.name}</NameCardButton>)</>}</>}
                : {s.hero ? UNIT_STATS[s.hero].name : "no hero yet"}
              </span>
            </li>;
          })}
          {!startable && npcs.map((k, i) => (k ? (
            <li key={`npc${i}`} className="arena-npc-seat" data-npc-seat={k}>
              <SpriteIcon rows={ARENA_SPRITES[k]} size={24} />
              <span><span className="npc-tag pix">NPC</span> <b>{UNIT_STATS[k].name}</b>: the server plays it</span>
              {!mySeat && (
                <button type="button" className="btn btn-ghost pix" onClick={() => takeNpcSeat(k)} data-take-npc={k}>TAKE THIS SEAT</button>
              )}
            </li>
          ) : null))}
        </ul>
      )}
      {startable && (
        <section className="arena-npcs" aria-label="NPC heroes" data-npcs>
          <h4 className="pix arena-h4">NPC HEROES</h4>
          {npcs.length === 0 ? <p className="small muted">Every hero seat is taken: no room for NPCs.</p> : <>
            <p className="small muted arena-npc-hint">Empty hero seats can be NPCs: the server plays each one on its turn, with its class's own tactics. Pick a class a seat, or FILL for a balanced party.</p>
            <ul className="arena-seats arena-npc-picks">
              {npcs.map((k, i) => (
                <li key={i} className="arena-npc-seat" data-npc-pick={i}>
                  {k ? <SpriteIcon rows={ARENA_SPRITES[k]} size={24} /> : <span className="no-hero" aria-hidden="true" />}
                  <label className="small" htmlFor={`npc-seat-${i}`}>Seat {seatedCount + i + 1} <span className="npc-tag pix">NPC</span></label>
                  <select id={`npc-seat-${i}`} value={k} disabled={!!busy} onChange={(e) => setNpc(i, e.target.value as NpcSeatPick)}>
                    <option value="">Empty</option>
                    {HERO_CARDS.map((c) => <option key={c.kind} value={c.kind}>{c.name}</option>)}
                  </select>
                </li>
              ))}
            </ul>
            <div className="arena-npc-tools">
              <button type="button" className="btn btn-ghost pix" disabled={!!busy || npcs.every(Boolean)} data-npc-fill
                onClick={() => setNpcDraft(fillNpcSeats(table, npcs, (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n))}>
                FILL
              </button>
              <button type="button" className="btn btn-ghost pix" disabled={!!busy || !npcs.some(Boolean)} data-npc-clear onClick={() => setNpcDraft(npcs.map(() => ""))}>
                CLEAR
              </button>
            </div>
          </>}
        </section>
      )}
      {startable && (
        <div className="arena-start">
          <button type="button" className="btn pix" disabled={!!busy || !heroes.length} onClick={() => void run("start", () => api.startArena(tid, { map, npcs: npcsToSend(npcs), boss: bossOn }))} data-start data-map={map} data-boss={bossOn ? "on" : "off"}>
            {arena ? "PLAY AGAIN" : "START THE ARENA"}
          </button>
          <span className="small muted arena-start-map">on {ARENA_MAPS[map].name}{npcsToSend(npcs).length > 0 && <span data-npc-count> with {npcsToSend(npcs).length} NPC{npcsToSend(npcs).length > 1 ? "s" : ""}</span>}{bossOn && MAP_BOSS[map] ? <span data-boss-word>, its boss after</span> : null}</span>
          {!heroes.length && <span className="small muted">Someone seated needs a hero first.</span>}
          {heroes.length > ARENA_LIMITS.heroesMax && <span className="small muted">The first {ARENA_LIMITS.heroesMax} seats with a hero play.</span>}
        </div>
      )}
    </div>
  );
}

function UnitList({ table, player }: { table: TableView; player: PlayerName }) {
  const a = table.arena!;
  return (
    <ul className="arena-units" aria-label="Units">
      {/* 2026-12-09: then a caster-driven summon (Borrow Bones' skeleton), which has no slot in the order, while it stands. */}
      {[...a.order, ...a.units.flatMap((u, i) => (u.summon && !a.order.includes(i) && isActive(u) ? [i] : []))].map((i) => {
        const u = a.units[i];
        const max = maxHpOf(u) ?? u.hp; // 2026-12-11: a party-scaled monster's own max (maxHp)
        return (
          <li key={i} className={`${u.side}${isActive(u) ? "" : " gone"}${a.turn?.unit === i ? " now" : ""}`}>
            <SpriteIcon rows={ARENA_SPRITES[u.kind]} size={20} />
            <span className="unit-name">{unitLabel(a, i, player)}</span>
            <span className="unit-hp small">{u.down ? "down" : u.out ? "left" : `${u.hp}/${max} HP`}</span>
            {isActive(u) && (u.effects ?? []).map((e) => (
              <span key={`${e.kind}${e.by}`} className="unit-fx small" data-effect={e.kind} title={ARENA_EFFECTS[e.kind]?.name}>
                {(ARENA_EFFECTS[e.kind]?.name ?? e.kind).split(" (")[0]}
              </span>
            ))}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Card #24: aiming an area ability. Pick its centre (a lit target on the map, or one of these), see every unit it would
 * catch (heroes marked apart: Fire Flask hits them too), then CONFIRM, or CANCEL back to the menu.
 */
function AimPanel({ arena, option, centre, mine, player, busy, onCentre, onConfirm, onCancel }: {
  arena: NonNullable<TableView["arena"]>; option: ArenaAbilityOption; centre?: number; mine?: number; player: PlayerName; busy: boolean;
  onCentre: (c: number) => void; onConfirm: (c: number) => void; onCancel: () => void;
}) {
  const hit = centre !== undefined ? option.preview?.[centre] ?? [] : undefined;
  const name = (i: number) => (i === mine ? "you" : unitLabel(arena, i, player, false));
  const foes = hit?.filter((i) => arena.units[i].side === "monster") ?? [];
  const friends = hit?.filter((i) => arena.units[i].side === "hero") ?? [];
  const healing = option.key === "circle";
  return (
    <div className="arena-actions arena-aim" role="group" aria-label={`Aim ${option.name}`} data-aiming={option.key}>
      <p className="muted small arena-hint">
        {option.name}: pick its centre on the map or below (radius {option.radius}), then CONFIRM.
      </p>
      {option.targets.map((t) => (
        <button key={t} type="button" className={`btn btn-ghost pix arena-act${centre === t ? " on" : ""}`} aria-pressed={centre === t}
          disabled={busy} onClick={() => onCentre(t)} data-centre={t}>
          {t === mine ? "ON YOU" : `ON ${unitLabel(arena, t, player, false).toUpperCase()}`}
        </button>
      ))}
      {hit && (
        <p className="arena-preview small" data-preview aria-live="polite">
          {hit.length === 0 ? "It would catch nobody." : healing ? <>It would heal: <b>{friends.map(name).join(", ")}</b>.</> : <>
            It would hit: {foes.length ? <b className="preview-foes">{foes.map(name).join(", ")}</b> : "no monster"}
            {friends.length > 0 && <> and <b className="preview-friends" data-friends>{friends.map(name).join(", ")} (your side!)</b></>}.
          </>}
        </p>
      )}
      <button type="button" className="btn pix arena-act" disabled={busy || centre === undefined} onClick={() => centre !== undefined && onConfirm(centre)} data-confirm-area>
        CONFIRM {option.name.toUpperCase()}
      </button>
      <button type="button" className="btn btn-ghost pix arena-act" onClick={onCancel} data-cancel-area>CANCEL</button>
    </div>
  );
}

/** My abilities that can't be used now: cooling down (turns left), used up, or a bonus already spent this turn. */
function Cooling({ arena, unit, bonusUsed }: { arena: NonNullable<TableView["arena"]>; unit: number; bonusUsed: boolean }) {
  const waits = unitKit(arena.units[unit]).flatMap((k) => {
    if (k.usesLeft === 0) return [`${k.name}: used up`];
    if (k.cooldown) return [`${k.name}: ready in ${k.cooldown} ${k.cooldown === 1 ? "turn" : "turns"}`];
    if (k.kind === "bonus" && bonusUsed) return [`${k.name}: bonus used this turn`];
    return [];
  });
  if (!waits.length) return null;
  return <p className="muted small arena-cooling" data-cooling>{waits.join(" · ")}</p>;
}

function LastRolls({ table }: { table: TableView }) {
  const words = lastWords(table.arena!, 5);
  if (!words.length) return null;
  return (
    <section className="arena-last" aria-label="Last moves and rolls">
      <h4 className="pix arena-h4">LAST MOVES</h4>
      <ol>{words.map((w) => <li key={w.key} className={`log-${w.t} small`}>{w.text}</li>)}</ol>
    </section>
  );
}
