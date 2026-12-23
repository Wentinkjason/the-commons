// What: the arena's board on a table's page: "3D | FLAT" one tap apart (as the chess board's), remembered per device
// (games/view-pref.ts ARENA_VIEW_KEY), 3D when this browser starts WebGL 2 and flat otherwise (the switch says why). FLAT
// is the flat map exactly as it was (arena/HexMap.tsx). 3D is arena/arena3d.ts, loaded by import() only here: the same
// hexes, lit moves and targets, tapped through the canvas (a tap is turned into a hex or a target by arena3d-math.ts
// pickArena; a lit hex stays tappable under a figure), with the flat map kept in the page as its visually hidden twin
// for the keyboard and screen readers (its lit hexes and targets are buttons in the tab order, as on FLAT; the hex the
// keyboard is on is ringed in cream in 3D). On a coarse pointer a tap in 3D waits for CONFIRM ("Move Mara here, 2
// steps? CONFIRM · UNDO"), as the chess board's does: a hex far off on a phone's 3D board can be under the house's 44
// px, and an arena move can't be taken back. FROM ABOVE looks straight down, north up, like FLAT.
// Why: the owner, 2026-12-05 16:00 and 16:25: "get the tabletop game to be three-dimensional like the chessboard...
// keep flat as an option, just like it is in chess... 3D with three-dimensional pixel art", "if we could do the whole
// thing in 3D... probably my first choice". The room's rule: one board, never a second combat system, so this is only a
// view: the page's legal moves (the shared engine) decide what is lit, and a tap sends what FLAT's would.
// How to tell it works: e2e/arena.mjs (3D is the first view; a tap through the canvas on a lit hex and on a target; a lit
// hex behind a figure; 3D and FLAT tap the same hex for the same target; rotating and switching keep units and lit
// hexes; FLAT sticks across a reload; the ☰ drawer at 390 under a 6x CPU throttle; no frames while nothing moves; the
// pictures of every map); games/view-pref.test.ts; arena/arena3d-math.test.ts.
// Review card #14 (2026-12-05): WebGL that won't start and the context lost mid-turn both give FLAT (never a dead
// canvas; 3D tries a fresh board), and a tap waiting for CONFIRM is then dropped, never sent; CONFIRM covers attacks and
// heals as well as moves; the twin is the .sr-only clip and carries a live line saying each move (ArenaBoard3d.test.tsx).
// What makes it stale: phase 2 (spell effects and the fight camera, a later builder: they draw through arena3d.ts and
// leave this switch alone), a per-account preference.
// FULL SCREEN and EXPAND (2026-12-09, the owner: on a computer the board is small, "scaled for a phone"; he wanted it to
// pop out or expand). The board always grew with its pane (the 3D box is the pane's width at 16:10, at most 72% of the
// window's height; FLAT's hexes stopped at HEX_MAX): the pane was small, 556 px at 1440 between the room list, the
// STORY's 360 and the member panel. FULL SCREEN is the chess board's (games/fullscreen.ts, the same look in the tool row,
// not drawn on a phone's width or where the browser can't): the element put full screen is `fullHost` (the playing
// arena's pane, so the turn strip and the action buttons come along; ArenaPanel.tsx) or the board; Escape or the button
// again leaves; the 3D board re-measures. EXPAND (from 1280, arena/arena-wide.ts, remembered per browser) puts the
// STORY column away while the arena plays. FLAT now fits a height too (`fitHeight`: 72% of the window as the 3D box,
// the screen less the tools in FULL SCREEN), so its hexes grow past HEX_MAX with the pane. A phone's board is unchanged.
// How to tell: e2e/arena-fullscreen.mjs; arena/arena-wide.test.ts; arena-model.test.ts (hexSizeFor with a height).
// Phase 2 (2026-12-06, the owner: "We really got to focus on the animations... spell graphics... hover over or click on
// an enemy monster and see what its health is"): the log entries each new view adds are handed to the 3D board to play
// (arena/arena-anim.ts eventsFromLog: walks, swings, bolts, heals, falls; the board plays them in order and the final
// state wins); REDUCE MOTION beside 3D | FLAT (remembered per device, the browser's setting until pressed: near-instant
// animations, no fight camera); FLAT flashes a unit that's hit (not under reduced motion); and the UNIT CARD: hover a
// unit (a mouse) or tap it (3D and FLAT) for its name, kind, HP with a bar, defence, attack, damage, reach and what is on
// it; a tap elsewhere hides it, and it never takes a click (pointer-events: none), so moving and acting are as before.
// The arena bosses (2026-12-17, card #8; the owner: "I want the boss fights to feel like boss fights"): the boss's marks,
// ground and props on both boards (arena/BossLayer.tsx bossFlat for FLAT and the twin, boss3d.ts through the scene's
// `boss`), the stage over the board (BossStage: the entrance's dim and line, a phase's banner and flash, the fall), each
// beat from its log entry and shown when the 3D board reaches it, and the mark card (hover or tap a boss hex, 3D and
// FLAT: its name, damage and how to dodge).
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { bossLook, hexKey, isBossKind } from "@commons/shared";
import { BossCardArt, bossCardLook } from "./BossArt";
import { BossStage, MarkCard, STAGE_SHOW_MS, bossFlat, type StageShow } from "./BossLayer";
import { groundCells, hexInfo, markCells, moveSafety, myDanger, propCells, type HexInfo } from "./boss-model";
import { FLAT_LAND_MS, type StageEvent } from "./boss-anim";
import { webgl2Available } from "../model/rules";
import { ARENA_VIEW_KEY, browserStore, readBoardMode, writeBoardMode, type BoardMode } from "../games/view-pref";
import type { Arena3D, Arena3DScene, Arena3DStats } from "./arena3d";
import type { ArenaPick } from "./arena3d-math";
import { HexMap, type HexMapProps } from "./HexMap";
import { crumbledUnits, flatFitHeight, unitCard, unitLabel, type UnitCardData } from "./arena-model";
import { IMPACT, drawnState, facingOf, statusLooks, type AnimEvent, type AnimNow } from "./arena-anim";
// 2026-12-23 (the owner: "We need to get that pacing in there"): one queue for both boards and the panel (arena-pace.ts).
import { useArenaMotion, useArenaPace, type ArenaMotion, type ArenaPace } from "./arena-pace";
import { enterFullscreen, exitFullscreen, fullscreenAvailable, fullscreenElement, onFullscreenChange } from "../games/fullscreen";
import { useArenaWide } from "./arena-wide";

type View3D = "off" | "starting" | "ready" | "none" | "lost";
/** 2026-12-17: a boss banner stays this long before the next one takes its place. */
const BANNER_READ_MS = 2600;
const isBanner = (e: StageEvent) => e.beat === "coming" || e.beat === "rise" || e.beat === "phase" || e.beat === "fall";
/** The boss's fall: its words are up at least this long before the finished arena's summary. */
const FALL_READ_MS = 2400;
type Act = Exclude<ArenaPick, { kind: "none" }>;

/** What the board tells the browser check (and nothing in the app reads). */
export interface ArenaBoardHook {
  mode: BoardMode;
  view3d: View3D;
  stats(): Arena3DStats | undefined;
  screenPoint(q: number, r: number): { x: number; y: number } | undefined;
  hexPoints(q: number, r: number): { x: number; y: number }[];
  pickAt(x: number, y: number): ArenaPick | undefined;
  coveredPoint(q: number, r: number): { x: number; y: number; unit: number } | undefined;
  figureAt(x: number, y: number): number | undefined;
  placed(): ReturnType<Arena3D["placed"]>;
  /** FROM ABOVE or the player's seat, as the button does (and the camera back where it starts). */
  view(name: "player" | "top"): void;
  marks(): ReturnType<Arena3D["marks"]> | undefined;
  /** Freeze the next `kind` animation at `t` (for pictures), and let it go. */
  pauseAt(kind: AnimEvent["kind"], t: number): void;
  resume(): void;
  /** REDUCE MOTION as the board has it now. */
  reduced: boolean;
  /** The unit card's unit, if one shows. */
  card?: number;
  /** 2026-12-23: the pace (arena-pace.ts): my turn held, the unit acting, what is still to play and was dropped. */
  pace(): { holding: boolean; acting?: number; pending: number; skipped: number; backlog: number; speed: string; kinds: string[] };
  /** 2026-12-23: SKIP, as the button does. */
  skip(): void;
}
declare global { interface Window { __commonsArena?: ArenaBoardHook } }

const nowMs = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

function useMedia(query: string): boolean {
  const q = typeof window !== "undefined" && window.matchMedia ? window.matchMedia(query) : undefined;
  const [v, setV] = useState(() => !!q?.matches);
  useEffect(() => {
    if (!q) return;
    const on = () => setV(q.matches);
    q.addEventListener?.("change", on);
    return () => q.removeEventListener?.("change", on);
  }, [q]);
  return v;
}

export interface ArenaBoardProps extends HexMapProps {
  /**
   * Card #23 (4): the arena just ended live and its last blow should play before the summary: the board calls onSettled
   * when everything handed to it has played (3D), or after FLAT's flash; at once under reduced motion.
   */
  finale?: boolean;
  onSettled?: () => void;
  /**
   * FULL SCREEN's element (2026-12-09): the playing arena's pane, so the turn strip and the action buttons are full
   * screen with the board (Arena.css .arena-pane-body:fullscreen). Not given: the board alone.
   */
  fullHost?: RefObject<HTMLElement>;
  /** 2026-12-17: my own hero's unit, on any turn (the boss's MOVE cue: a "!" on it while it stands in a mark). */
  me?: number;
  /**
   * 2026-12-23: the pace and REDUCE MOTION, the panel's (arena-pace.ts: it holds my turn while a round plays); not
   * given (a board on its own), the board keeps its own.
   */
  pace?: ArenaPace;
  motion?: ArenaMotion;
  /** Round 2: bumped by the panel when my turn opens: bring my hero and its lit hexes into the uncovered board. */
  reveal?: number;
}

export function ArenaBoard(allProps: ArenaBoardProps) {
  const { finale, onSettled, fullHost, me: mine, pace: givenPace, motion: givenMotion, reveal, ...props } = allProps;
  const { arena, legal, player, busy, onMove, onTarget, healing } = props;
  const webgl = useMemo(() => (typeof document === "undefined" ? false : webgl2Available()), []);
  const [mode, setMode] = useState<BoardMode>(() => readBoardMode(browserStore(), webgl, ARENA_VIEW_KEY));
  // REDUCE MOTION: the switch's word on this device once pressed, else the browser's setting (the panel's, arena-pace.ts).
  const ownMotion = useArenaMotion();
  const motion = givenMotion ?? ownMotion;
  const reduced = motion.reduced;
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;
  const toggleMotion = motion.toggle;
  // 2026-12-23: the pace (the panel's; a board on its own keeps its own, fed nothing when the panel's is given).
  const ownPace = useArenaPace(givenPace ? undefined : arena, reduced, mine ?? legal?.unit);
  const pace = givenPace ?? ownPace;
  const paceBusy = pace.queue.busy();
  const coarse = useMedia("(pointer: coarse)");
  // The unit card: which unit, where (client px), pinned by a tap or shown by a hover.
  const [card, setCard] = useState<{ unit: number; x: number; y: number; pinned: boolean }>();
  const inspect = (unit: number | undefined, x: number, y: number, how: "hover" | "tap") => {
    if (how === "tap") { setCard(unit === undefined ? undefined : { unit, x, y, pinned: true }); return; }
    setCard((c) => (c?.pinned ? c : unit === undefined ? undefined : { unit, x, y, pinned: false }));
  };
  const inspectRef = useRef(inspect);
  inspectRef.current = inspect;
  // 2026-12-17, the boss: the stage's words (each from its log entry), FLAT's landing and shock, the mark card's hex.
  const [shows, setShows] = useState<StageShow[]>([]);
  const [stageClock, setStageClock] = useState(0);
  const [landing, setLanding] = useState<StageEvent>();
  const [shock, setShock] = useState<StageEvent>();
  const [markAt, setMarkAt] = useState<{ q: number; r: number; x: number; y: number; pinned: boolean }>();
  const onBossHex = (info: HexInfo | undefined, x: number, y: number, how: "hover" | "tap") => {
    const h = info ? { q: Number(info.key.split(",")[0]), r: Number(info.key.split(",")[1]) } : undefined;
    if (how === "tap") { setMarkAt(h ? { ...h, x, y, pinned: true } : undefined); return; }
    setMarkAt((c) => (c?.pinned ? c : h ? { ...h, x, y, pinned: false } : undefined));
  };
  const onBossHexRef = useRef(onBossHex);
  onBossHexRef.current = onBossHex;
  const [view3d, setView3d] = useState<View3D>("off");
  const [viewKey, setViewKey] = useState(0);
  const [top, setTop] = useState(false);
  const [cursor, setCursor] = useState<string>();
  const [pending, setPending] = useState<Act>();
  // 3D, unless WebGL wouldn't start ("none") or the browser took the context back mid-game ("lost"): then FLAT, never a
  // dead canvas (review card #14); pressing 3D again tries a fresh one.
  const show3d = mode === "3d" && webgl && view3d !== "none" && view3d !== "lost";
  const targets = healing ? legal?.heal ?? [] : legal?.attack ?? [];

  // A new turn, a move made, HEAL toggled or the board switched: a tap waiting for CONFIRM is dropped.
  useEffect(() => { setPending(undefined); }, [arena.turn?.number, arena.turn?.moved, healing, show3d]);

  function choose(m: BoardMode) {
    if (m === "3d" && !webgl) return;
    if (m === "3d" && (view3d === "lost" || view3d === "none")) { setView3d("off"); setViewKey((k) => k + 1); }
    setMode(m);
    writeBoardMode(browserStore(), m, ARENA_VIEW_KEY);
  }

  const send = (p: Act) => {
    setPending(undefined);
    if (!show3d) return; // a CONFIRM left from a 3D board that has gone (FLAT now) is dropped, never sent
    if (p.kind === "move") onMove?.(p.q, p.r);
    else onTarget?.(p.unit);
  };
  /** A tap through the 3D board: only what FLAT would take (a lit hex, a target); on a coarse pointer, CONFIRM first. */
  const tap = (p: Act) => {
    if (busy) return;
    if (p.kind === "move" && !legal?.moves.some((m) => m.q === p.q && m.r === p.r)) return;
    if (p.kind === "target" && !targets.includes(p.unit)) return;
    if (coarse) { setPending(p); return; }
    send(p);
  };
  const tapRef = useRef(tap);
  tapRef.current = tap;

  // ---------------------------------------------------------------- the 3D board
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const board = useRef<Arena3D>();
  useEffect(() => {
    if (!show3d) { setView3d((v) => (v === "none" || v === "lost" ? v : "off")); return; }
    const canvas = canvasRef.current;
    if (!canvas) return;
    let gone = false;
    setView3d("starting");
    import("./arena3d").then(({ createArena3D }) => {
      if (gone) return;
      try {
        board.current = createArena3D(canvas, {
          reducedMotion: reducedRef.current,
          onPick: (p) => tapRef.current(p),
          onContextLost: () => setView3d("lost"),
          onHover: (u, x, y) => inspectRef.current(u, x, y, "hover"),
          onInspect: (u, x, y) => inspectRef.current(u, x, y, "tap"),
          onIdle: () => settledRef.current?.(),
          queue: pace.queue, // 2026-12-23: the panel's queue (arena-pace.ts): 3D draws what FLAT and the panel read
        });
        setTop(false);
        setView3d("ready");
      } catch {
        setView3d("none"); // WebGL wouldn't start after all: the flat map, this page only
      }
    }, () => { if (!gone) setView3d("none"); });
    return () => {
      gone = true;
      board.current?.dispose();
      board.current = undefined;
    };
  }, [show3d, viewKey]);
  useEffect(() => { board.current?.setMotion?.(reduced); }, [reduced, view3d]);

  // Arena v2's backstab: on a rogue's turn, the hex behind each monster it could strike this turn (where it faces is the
  // view's, shared backHex).
  const behind = legal && arena.units[legal.unit]?.kind === "rogue"
    ? [...new Set([...legal.attack, ...legal.moves.flatMap((m) => m.targets)])].flatMap((t) => {
      const u = arena.units[t];
      const f = u && u.side === "monster" ? facingOf(u) : undefined;
      return f ? [hexKey(f.behind)] : [];
    })
    : [];
  const pendingKey = pending ? (pending.kind === "move" ? hexKey(pending) : arena.units[pending.unit] ? hexKey(arena.units[pending.unit]) : undefined) : undefined;
  // 2026-12-17: the boss, for the 3D board (boss3d.ts): its marks, ground and props, my "!" and safe moves, a daze.
  const boss = arena.boss;
  const meUnit = mine ?? legal?.unit;
  const cue = boss && arena.status === "playing" ? myDanger(arena, meUnit, legal) : undefined;
  const bossUnit = boss?.unit !== undefined ? arena.units[boss.unit] : undefined;
  const bossScene: Arena3DScene["boss"] = boss ? {
    cells: markCells(boss).map((c) => ({ key: c.key, role: c.role, ...(c.dir !== undefined ? { dir: c.dir } : {}) })),
    ground: groundCells(boss).map((g) => ({ key: g.key, kind: g.kind })),
    props: propCells(boss).map((p) => ({ key: p.key, prop: p.prop, spent: p.spent })),
    ...(cue ? { alarm: cue.unit, safe: [...moveSafety(legal, boss)].filter(([, v]) => v === "safe").map(([k]) => k) } : {}),
    ...(bossUnit && !bossUnit.down && (bossUnit.effects ?? []).some((x) => x.kind === "dazed") ? { dazed: boss.unit } : {}),
  } : undefined;
  // The scene as data, and a key of it: the board is shown again (one frame) only when something in it changed.
  const crumbled = crumbledUnits(arena); // round 2: a crumbled summon is gone, never a body lying there like a kill
  const scene: Arena3DScene = {
    map: arena.map,
    units: arena.units.map((u, i) => {
      // Arena v2's standing effects (by kind: arena-anim.ts statusLooks) and a monster's facing (facingOf, shared backHex).
      const st = statusLooks(u);
      const face = u.side === "monster" ? facingOf(u) : undefined;
      return {
        kind: u.kind, side: u.side, q: u.q, r: u.r, hp: u.hp, ...(u.maxHp !== undefined ? { maxHp: u.maxHp } : {}), ...(u.down ? { down: true } : {}), ...(u.out || crumbled.has(i) ? { out: true } : {}),
        ...(isBossKind(u.kind) ? { look: bossLook(arena, i) } : {}), // 2026-12-17 (card #8): the look its 3D figure is built from
        ...(st.vanished ? { vanished: true } : {}), ...(st.shielded ? { shielded: true } : {}), ...(st.pinned ? { pinned: true } : {}),
        ...(st.chilled ? { chilled: true } : {}), ...(st.marked ? { marked: true } : {}), ...(st.elixir ? { elixir: true } : {}), ...(st.lifetap ? { lifetap: true } : {}), ...(face ? { facing: face.dir } : {}),
        ...(st.bubble ? { bubble: true } : {}), ...(st.guarded ? { guarded: true } : {}), // 2026-12-10, the Warden's
        ...(isBossKind(u.kind) && (u.effects ?? []).some((x) => x.kind === "dazed") ? { dazed: true } : {}), // 2026-12-17
      };
    }),
    ...(bossScene ? { boss: bossScene } : {}),
    // 2026-12-23: while a round plays, the ring and the diamond are on the unit acting, then on whose turn it is.
    ...(arena.status === "playing" && paceBusy && pace.acting !== undefined ? { now: pace.acting } : arena.status === "playing" && arena.turn ? { now: arena.turn.unit } : {}),
    moves: (legal?.moves ?? []).map((m) => ({ q: m.q, r: m.r, reach: m.targets.length > 0 })),
    targets,
    ...(behind.length ? { behind } : {}),
    ...(cursor ? { cursor } : {}),
    ...(pendingKey ? { pending: pendingKey } : {}),
  };
  const sceneKey = JSON.stringify(scene);
  const sceneRef = useRef(scene);
  sceneRef.current = scene;
  const arenaRef = useRef(arena);
  arenaRef.current = arena;
  /**
   * The batch handed to this board (by arena and log `n`): a new board (3D started, FLAT to 3D) is handed nothing old.
   * 2026-12-23: the events are the pace's (arena-pace.ts: the panel pushed them into the shared queue as the view
   * rendered); 3D draws that queue, so show() only says the scene changed and what the batch was.
   */
  const handed = useRef<string>();
  const lastN = arena.log.length ? arena.log[arena.log.length - 1].n : 0;
  const batchKey = `${pace.batch.id}:${pace.batch.n}`;
  useEffect(() => {
    const fresh = handed.current !== undefined && handed.current !== batchKey;
    if (handed.current === undefined || fresh) handed.current = batchKey;
    const events = fresh ? pace.batch.events : [];
    board.current?.show(sceneRef.current, events);
    // 2026-12-17, the boss's beats: their words over the board when the queue reaches them (2026-12-23: in 3D and FLAT
    // alike, each at its own start in the shared queue).
    const stages = events.filter((e): e is StageEvent => e.kind === "stage");
    if (stages.length) {
      const now = Date.now();
      const at = nowMs();
      const offs = new Map<AnimEvent, number>();
      for (const e of stages) offs.set(e, pace.queue.startsIn(e, at) ?? 0);
      // The banners follow each other in the log's order, each up long enough to read, across writes too (the entrance
      // and the rise come in one write when the last regular falls on the round's last hero turn; a phase can come in
      // the very next one): a banner starts no sooner than BANNER_READ_MS after the one before it started.
      // The fall waits for nothing: its words come with its blow (the banners still queued are dropped), and the finished
      // arena's board holds until they have been up FALL_READ_MS (the summary then; the panel's cap still stands).
      const fall = stages.find((e) => e.beat === "fall");
      if (fall) fallHold.current = now + (offs.get(fall) ?? 0) + FALL_READ_MS;
      setShows((prev) => {
        const live = prev.filter((s) => s.until > now && !(fall && isBanner(s.e) && s.from > now));
        let next = fall ? 0 : Math.max(0, ...live.filter((s) => isBanner(s.e)).map((s) => s.from + BANNER_READ_MS));
        const shown: StageShow[] = [];
        for (const e of stages) {
          const ms = STAGE_SHOW_MS[e.beat];
          if (!ms) continue;
          let from = now + (offs.get(e) ?? 0);
          if (isBanner(e) && e.beat !== "fall") { from = Math.max(from, next); next = from + BANNER_READ_MS; }
          shown.push({ e, from, until: from + ms });
        }
        return shown.length || fall ? [...live, ...shown] : prev;
      });
    }
  }, [view3d, sceneKey, batchKey, pace.version]);
  // 2026-12-23: SKIP: the banners still to come show now (the fall's at once), none left waiting on a queue that's gone.
  const skips = useRef(pace.version);
  useEffect(() => {
    if (skips.current === pace.version) return;
    skips.current = pace.version;
    if (paceBusy) return;
    const now = Date.now();
    setShows((prev) => prev.filter((s) => s.from <= now || s.e.beat === "fall").map((s) => (s.from > now ? { ...s, from: now, until: now + (s.until - s.from) } : s)));
    if (fallHold.current > now + FALL_READ_MS) fallHold.current = now + FALL_READ_MS;
  }, [pace.version, paceBusy]);

  // ---------------------------------------------------------------- FLAT plays the round too (2026-12-23)
  // While the queue plays and FLAT is shown: a frame each animation frame (the tokens walk hex to hex, a blow lands,
  // a unit falls); nothing at all otherwise. The boss's landing and its shock ring when the queue reaches them.
  const [, setFrame] = useState(0);
  // Round 2 (arena-boss.mjs caught it): never under REDUCE MOTION. There my turn opens at once, and a FLAT board still
  // stepping through the round at 90 ms an event drew the units where they had been beside the final state's lit hexes.
  const flatPlays = !show3d && paceBusy && !reduced;
  useEffect(() => {
    if (!flatPlays) return;
    let id = 0;
    const tick = () => { setFrame((f) => f + 1); if (pace.queue.busy()) id = requestAnimationFrame(tick); else setFrame((f) => f + 1); };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [flatPlays, batchKey, pace.version]);
  const flatNow: AnimNow | undefined = flatPlays ? pace.queue.step(nowMs()) : undefined;
  const flatDrawn = flatPlays ? drawnState(arena.units, flatNow, flatNow ? pace.queue.waiting() : pace.queue.pending()).units : undefined;
  const flatEv = flatNow?.event;
  const flash = flatEv && (flatEv.kind === "melee" || flatEv.kind === "shot") && flatEv.outcome !== "miss" && !flatEv.blocked && flatNow!.t >= IMPACT[flatEv.kind] && !reduced ? flatEv.target : undefined;
  const raising = flatEv && flatEv.kind === "raise" ? { unit: flatEv.unit, ...(flatEv.rise ? { gold: true } : {}) } : undefined;
  const stageSeen = useRef<number>();
  useEffect(() => {
    if (!flatEv || flatEv.kind !== "stage" || stageSeen.current === flatEv.n) return;
    stageSeen.current = flatEv.n;
    if (flatEv.beat === "land") setLanding(flatEv);
    if (flatEv.beat === "rise" || flatEv.beat === "phase" || flatEv.beat === "fall") setShock(flatEv);
  });
  // 2026-12-17: the stage's words come and go on the clock (a timer to the next one's start or end, nothing idle).
  useEffect(() => {
    if (!shows.length) return;
    const now = Date.now();
    const next = Math.min(...shows.flatMap((s) => [s.from, s.until]).filter((t) => t > now));
    if (!Number.isFinite(next)) { setShows([]); return; }
    const t = setTimeout(() => setStageClock(Date.now()), next - now + 10);
    return () => clearTimeout(t);
  }, [shows, stageClock]);
  useEffect(() => {
    if (!landing) return;
    const t = setTimeout(() => setLanding(undefined), FLAT_LAND_MS + 600);
    return () => clearTimeout(t);
  }, [landing]);
  useEffect(() => {
    if (!shock) return;
    const t = setTimeout(() => setShock(undefined), 1000);
    return () => clearTimeout(t);
  }, [shock]);
  // Card #23 (4): the finale. Settled when the queue has played what it was handed (2026-12-23: the shared queue, 3D and
  // FLAT alike; 3D's onIdle says the same); reduced motion: at once. (The panel also gives up after its cap, and on any
  // key or press.)
  const settledRef = useRef<(() => void) | undefined>();
  // 2026-12-17: a boss's fall holds the board until its words have been read (fallHold), then the summary.
  const fallHold = useRef(0);
  settledRef.current = finale && onSettled ? () => {
    const wait = fallHold.current - Date.now();
    if (wait > 0) setTimeout(() => onSettled(), wait); else onSettled();
  } : undefined;
  useEffect(() => {
    if (!finale) return;
    if (reduced) { onSettled?.(); return; }
    if (paceBusy) return;
    const t = setTimeout(() => settledRef.current?.(), 250);
    return () => clearTimeout(t);
  }, [finale, reduced, paceBusy, lastN]);
  // 2026-12-23: SKIP's key, S (never while typing, never with a modifier), while another unit's turn plays.
  useEffect(() => {
    if (!pace.holding) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "s" && e.key !== "S") return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest?.("input, textarea, select, [contenteditable]"))) return;
      e.preventDefault();
      pace.skip();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [pace.holding, pace]);
  // A pinned card goes when the press lands anywhere off the board (on the board, the board's own tap decides).
  const boardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!card?.pinned) return;
    const off = (e: PointerEvent) => { if (!boardRef.current?.contains(e.target as Node)) setCard(undefined); };
    document.addEventListener("pointerdown", off);
    return () => document.removeEventListener("pointerdown", off);
  }, [card?.pinned]);
  // The board switched: the card's place was the old board's.
  useEffect(() => { setCard(undefined); setMarkAt(undefined); }, [show3d]);
  // 2026-12-17, the boss's mark card in 3D: the hex under a mouse, or under a tap that didn't drag (the board's own tap,
  // a move or an attack, still happens: the card never takes a click). A pinned one goes on a press off the board.
  const box3d = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box3d.current;
    if (!el || !show3d || view3d !== "ready") return;
    const infoAt = (x: number, y: number) => { const h = board.current?.hexAt(x, y); return h ? hexInfo(arenaRef.current.boss, h) : undefined; };
    let down: { x: number; y: number } | undefined;
    let shown = false;
    const move = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || e.buttons) return;
      const i = infoAt(e.clientX, e.clientY);
      if (i || shown) onBossHexRef.current(i, e.clientX, e.clientY, "hover");
      shown = !!i;
    };
    const press = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY }; };
    const lift = (e: PointerEvent) => {
      const d = down;
      down = undefined;
      if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8) return;
      onBossHexRef.current(infoAt(e.clientX, e.clientY), e.clientX, e.clientY, "tap");
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerdown", press);
    el.addEventListener("pointerup", lift);
    return () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerdown", press); el.removeEventListener("pointerup", lift); };
  }, [show3d, view3d]);
  useEffect(() => {
    if (!markAt?.pinned) return;
    const off = (e: PointerEvent) => { if (!boardRef.current?.contains(e.target as Node)) setMarkAt(undefined); };
    document.addEventListener("pointerdown", off);
    return () => document.removeEventListener("pointerdown", off);
  }, [markAt?.pinned]);

  // ---------------------------------------------------------------- FULL SCREEN and EXPAND (2026-12-09)
  const canFull = useMemo(() => fullscreenAvailable(), []);
  const [full, setFull] = useState(false);
  const fullEl = () => fullHost?.current ?? boardRef.current;
  const fullElRef = useRef(fullEl);
  fullElRef.current = fullEl;
  useEffect(() => onFullscreenChange(document, () => {
    const el = fullElRef.current();
    setFull(!!el && fullscreenElement() === el);
    board.current?.resize(); // its ResizeObserver will too; this one doesn't wait for it
  }), []);
  // (A full-screen element taken out of the page leaves by itself, but the playing pane is NOT taken out when the summary
  // replaces it: React keeps the same div.arena-pane-body. ArenaPanel leaves the full screen itself once the fight is
  // over, end-fullscreen.ts; corrected 2026-12-11 after the owner's photo of a summary squeezed into the side column.)
  function toggleFull() {
    if (full) { void exitFullscreen(); return; }
    const el = fullEl();
    if (el) void enterFullscreen(el);
  }
  const [wide, setWide] = useArenaWide();
  // The height FLAT may fill: as the 3D box (72% of the window), or in FULL SCREEN the board's column less its tools.
  const toolsRef = useRef<HTMLDivElement>(null);
  const [fitH, setFitH] = useState(0);
  useEffect(() => {
    const measure = () => {
      const b = boardRef.current;
      const cs = b && full ? getComputedStyle(b) : undefined;
      const inner = b ? b.clientHeight - (cs ? parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) : 0) : 0;
      setFitH(flatFitHeight(full, window.innerHeight, inner, toolsRef.current?.offsetHeight ?? 0));
    };
    measure();
    window.addEventListener("resize", measure);
    const ro = full && boardRef.current && typeof ResizeObserver === "function" ? new ResizeObserver(measure) : undefined;
    if (ro && boardRef.current) ro.observe(boardRef.current);
    return () => { window.removeEventListener("resize", measure); ro?.disconnect(); };
  }, [full]);

  useEffect(() => {
    window.__commonsArena = {
      mode: show3d ? "3d" : "flat",
      view3d,
      stats: () => board.current?.stats(),
      screenPoint: (q, r) => board.current?.screenPoint(q, r),
      hexPoints: (q, r) => board.current?.hexPoints(q, r) ?? [],
      pickAt: (x, y) => board.current?.pickAt(x, y),
      coveredPoint: (q, r) => board.current?.coveredPoint(q, r),
      figureAt: (x, y) => board.current?.figureAt(x, y),
      view: (name) => board.current?.view(name),
      placed: () => board.current?.placed() ?? [],
      marks: () => board.current?.marks(),
      pauseAt: (kind, t) => board.current?.pauseAt(kind, t),
      resume: () => board.current?.resume(),
      reduced,
      ...(card ? { card: card.unit } : {}),
      pace: () => {
        const q = paceRef.current.queue;
        const now = nowMs();
        q.step(now);
        const kinds = q.pending().map((e) => (e.kind === "down" && e.crumble ? "crumble" : e.kind === "down" && arenaRef.current.units[e.unit]?.summon ? "destroyed" : e.kind));
        return { holding: paceRef.current.holding, ...(paceRef.current.acting !== undefined ? { acting: paceRef.current.acting } : {}), pending: q.pending().length, skipped: q.skipped(), backlog: q.backlog(now), speed: paceRef.current.speed, kinds };
      },
      skip: () => paceRef.current.skip(),
    };
    return () => { delete window.__commonsArena; };
  }, [show3d, view3d, reduced, card]);

  // The hidden map's live line (3D only): each move in words as it lands, the hex as the flat map's buttons name it.
  // 2026-12-23: quiet while a round plays (never the final state read ahead of what is drawn); then the last move.
  const lastMove = [...arena.log].reverse().find((e) => e.t === "move");
  const said = pace.holding ? "" : lastMove && lastMove.t === "move" ? `${unitLabel(arena, lastMove.unit, player, false)} moved to q ${lastMove.to.q}, r ${lastMove.to.r}.` : "";
  const paceRef = useRef(pace);
  paceRef.current = pace;
  const actingName = pace.holding && pace.acting !== undefined && arena.units[pace.acting] ? unitLabel(arena, pace.acting, player, false) : undefined;

  // Round 2 (the lead: "on 390 it must not cover the acting unit when that unit is in the bottom-left corner"): the bar
  // sits bottom-left, else bottom-right, else at the top, whichever covers neither where the unit acting stands now nor
  // where it ends the round.
  // Round 3 (the lead, 2026-12-23: "SKIP and FAST must not move under a finger"): the side is chosen once, when the round
  // starts holding, and kept until it ends. It used to follow each new unit acting, so a tap could land where SKIP had
  // just been. The bar may then cover a later unit; pressing SKIP matters more.
  const barRef = useRef<HTMLDivElement>(null);
  const [barSide, setBarSide] = useState<"left" | "right">("left");
  // Round 3 (the lead, 2026-12-23; reproduced in arena-pace.mjs: a tap meant for SKIP landed on the sticky tools row,
  // SKIP's top at 193 px under it): the bar is fixed to the window's bottom edge while a round plays, aligned with the
  // board (left or right), placed once when the round starts. It never scrolls under the tools or off screen, and never
  // moves under a finger. An open floating chat drawer (z-index 24) still covers it: that is the person's choice.
  const [barAt, setBarAt] = useState<{ left?: number; right?: number; maxWidth: number }>();
  const actingAt = (): { x: number; y: number }[] => {
    const i = pace.acting;
    if (i === undefined || !arena.units[i]) return [];
    if (!show3d) {
      const el = boardRef.current?.querySelector(`.hexmap [data-unit="${i}"]`);
      const r = el?.getBoundingClientRect();
      return r && r.width ? [{ x: r.left + r.width / 2, y: r.top + r.height / 2 }] : [];
    }
    const before = drawnState(arena.units, undefined, pace.queue.pending()).units[i];
    const pts = [before, arena.units[i]].flatMap((h) => { const pt = h ? board.current?.screenPoint(h.q, h.r) : undefined; return pt ? [pt] : []; });
    return pts;
  };
  const sideChosen = useRef(false);
  useLayoutEffect(() => {
    if (!pace.holding) { sideChosen.current = false; if (barSide !== "left") setBarSide("left"); if (barAt) setBarAt(undefined); return; }
    if (sideChosen.current) return;
    const bar = barRef.current?.getBoundingClientRect();
    const host = boardRef.current?.getBoundingClientRect();
    if (!bar || !host) return;
    const pts = actingAt();
    const pad = 28;
    const hits = (l: number, t: number) => pts.some((p) => p.x > l - pad && p.x < l + bar.width + pad && p.y > t - pad && p.y < t + bar.height + pad);
    const vw = window.innerWidth || host.right, vh = window.innerHeight || host.bottom;
    const t = vh - 12 - bar.height;
    const left = Math.max(8, host.left + 8);
    const right = Math.max(8, vw - host.right + 8);
    const side = !hits(left, t) ? "left" : !hits(vw - right - bar.width, t) ? "right" : "left";
    sideChosen.current = true;
    setBarAt({ ...(side === "left" ? { left } : { right }), maxWidth: Math.max(160, Math.min(host.width, vw) - 16) });
    if (side !== barSide) setBarSide(side);
  });

  // Round 2 (the lead: "when my turn opens, my hero and its lit hexes must be inside the uncovered part of the board ...
  // Don't yank the page if the person has scrolled on purpose"): on `reveal` (the panel's, when my turn opens), the pane
  // scrolls the least that brings my hero and its lit hexes below the sticky tools row and above the pane's bottom; my
  // hero first when they can't all fit. Nothing when they are already in view.
  useEffect(() => {
    if (!reveal) return;
    const id = requestAnimationFrame(() => {
      const host = boardRef.current;
      const pane = host?.closest<HTMLElement>(".arena-pane") ?? (full ? fullHost?.current ?? null : null);
      if (!host || !pane || meUnit === undefined || !arena.units[meUnit]) return;
      const hexes = [arena.units[meUnit], ...(legal?.moves ?? [])];
      const pts: { x: number; y: number }[] = [];
      if (show3d) for (const h of hexes) { const pt = board.current?.screenPoint(h.q, h.r); if (pt) pts.push(pt); }
      else {
        const me = host.querySelector(`.hexmap [data-unit="${meUnit}"]`)?.getBoundingClientRect();
        if (me) pts.push({ x: me.left + me.width / 2, y: me.top + me.height / 2 });
        for (const m of legal?.moves ?? []) {
          const r = host.querySelector(`.hexmap polygon.lit[data-hex="${hexKey(m)}"]`)?.getBoundingClientRect();
          if (r) pts.push({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
        }
      }
      if (!pts.length) return;
      const p = pane.getBoundingClientRect();
      const tools = toolsRef.current?.getBoundingClientRect();
      const top = Math.max(p.top, 0, tools ? tools.bottom : 0) + 24;
      const bottom = Math.min(p.bottom, window.innerHeight || p.bottom) - 24;
      const ys = pts.map((q) => q.y);
      let lo = Math.min(...ys), hi = Math.max(...ys);
      if (hi - lo > bottom - top) { lo = pts[0].y - (bottom - top) / 2; hi = pts[0].y + (bottom - top) / 2; } // my hero first
      const delta = lo < top ? lo - top : hi > bottom ? hi - bottom : 0;
      if (Math.abs(delta) > 2) pane.scrollBy({ top: delta, behavior: reducedRef.current ? "auto" : "smooth" });
    });
    return () => cancelAnimationFrame(id);
  }, [reveal]);

  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (pending) confirmRef.current?.focus({ preventScroll: true }); }, [pending]);

  const me = legal ? unitLabel(arena, legal.unit, player, false) : "";
  let ask = "";
  if (pending?.kind === "move") {
    const m = legal?.moves.find((x) => x.q === pending.q && x.r === pending.r);
    const reach = m?.targets.length ? `, then in reach: ${m.targets.map((t) => unitLabel(arena, t, player, false)).join(", ")}` : "";
    ask = `Move ${me} here, ${m?.cost ?? "?"} ${m?.cost === 1 ? "step" : "steps"}${reach}?`;
  } else if (pending?.kind === "target") {
    ask = `${healing ? "Heal" : "Attack"} ${unitLabel(arena, pending.unit, player, false)}?`;
  }

  return (
    <div className={`arena-board${show3d ? " is-3d" : " is-flat"}${full ? " is-full" : ""}`} data-mode={show3d ? "3d" : "flat"} ref={boardRef}>
      <div className="arena-tools" role="group" aria-label="Map view" ref={toolsRef}>
        <span className="seg">
          <button type="button" className="pix" aria-pressed={show3d} disabled={!webgl} onClick={() => choose("3d")} data-view3d="3d"
            title={webgl ? "The map in 3D: drag to turn it, pinch or scroll to zoom" : "This device can't draw 3D here"}>3D</button>
          <button type="button" className="pix" aria-pressed={!show3d} onClick={() => choose("flat")} data-view3d="flat" title="The flat map">FLAT</button>
        </span>
        {show3d && view3d === "ready" && (
          <button type="button" className="pix tool" aria-pressed={top} onClick={() => { const t = !top; setTop(t); board.current?.view(t ? "top" : "player"); }}>FROM ABOVE</button>
        )}
        <button type="button" className="pix tool" aria-pressed={reduced} onClick={toggleMotion} data-motion={reduced ? "reduce" : "full"}
          title={reduced ? "Animations are near instant and the camera stays put. Press for full motion." : "Press to make animations near instant and keep the camera still."}>REDUCE MOTION</button>
        {/* EXPAND: drawn from 1280 px beside the STORY only, never in FULL SCREEN (Arena.css). */}
        <button type="button" className="pix tool wide-btn" aria-pressed={wide} onClick={() => setWide(!wide)} data-wide={wide ? "on" : "off"}
          title={wide ? "Bring the story back beside the board" : "The board takes the story's column too (press again for the story)"}>EXPAND</button>
        {canFull && (
          <button type="button" className="pix tool fs-btn" aria-pressed={full} onClick={toggleFull}
            title={full ? "Leave full screen (Esc)" : "The board fills the screen (Esc leaves)"}>FULL SCREEN</button>
        )}
      </div>
      {!webgl && <p className="muted small arena-note">This device can't draw 3D here, so the map is flat.</p>}
      {mode === "3d" && webgl && view3d === "none" && <p className="muted small arena-note">The 3D map wouldn't start here, so it's flat for now.</p>}
      {mode === "3d" && webgl && view3d === "lost" && <p className="muted small arena-note">The 3D map stopped (the device took its graphics back), so it's flat for now. Tap 3D to try again.</p>}
      {show3d ? (
        <div className="arena3d" ref={box3d}>
          <canvas ref={canvasRef} className="arena3d-canvas" aria-hidden="true" key={viewKey} />
          {view3d === "starting" && <p className="arena3d-wait pix">SETTING UP THE MAP…</p>}
          {/* The flat map, visually hidden (the .sr-only clip, never display:none or aria-hidden): the keyboard's and a
              screen reader's way in, its focused hex ringed in 3D, and a live line saying each move. */}
          <div className="arena-sr" data-twin="flat">
            <HexMap {...props} onFocusHex={setCursor} boss={bossFlat({ view: arena, legal, me: meUnit, reduced: true })} />
            <p className="arena-said" aria-live="polite" data-said>{said}</p>
          </div>
        </div>
      ) : <HexMap {...props} {...(flash !== undefined ? { flash } : {})} {...(raising ? { raising: raising.unit, raiseStill: reduced, ...(raising.gold ? { raiseGold: true } : {}) } : {})} fitHeight={fitH} onInspect={(u, x, y, how) => inspect(u, x, y, how)}
        {...(flatDrawn ? { drawn: flatDrawn, ...(flatNow ? { playing: flatNow } : {}), ...(pace.acting !== undefined ? { acting: pace.acting } : {}) } : {})}
        boss={bossFlat({ view: arena, legal, me: meUnit, reduced, ...(landing ? { landing } : {}), ...(shock ? { shock } : {}), onHex: (i, x, y, how) => onBossHexRef.current(i, x, y, how) })} />}
      {/* 2026-12-23: whose turn is playing, over the board (3D and FLAT, FULL SCREEN too), and SKIP (or S). The words for
          a screen reader are the panel's strip, said once; this line is for the eye. */}
      {/* Round 2 (the lead, 2026-12-23): FAST lives here, beside SKIP, not in the tools row (it pushed that row onto a second
          line at 1440, over the board's top). The bar moves off the unit acting (barSide). */}
      {pace.holding && (
        <div className="arena-acting" data-acting={pace.acting ?? ""} data-side={barSide} ref={barRef}
          style={barAt ? { ...(barAt.left !== undefined ? { left: barAt.left } : { left: "auto", right: barAt.right }), maxWidth: barAt.maxWidth } : { visibility: "hidden" }}>
          <span className="arena-acting-name pix" aria-hidden="true">{actingName ? `${actingName.toUpperCase()}'S TURN` : "THE ROUND PLAYS"}</span>
          <button type="button" className="btn btn-ghost pix arena-fast" aria-pressed={pace.speed === "fast"} onClick={() => pace.setSpeed(pace.speed === "fast" ? "normal" : "fast")} data-pace={pace.speed}
            title={pace.speed === "fast" ? "The other units' turns play at twice the speed (remembered). Press for the normal pace." : "Play the other units' turns at twice the speed (remembered on this device)."}>FAST</button>
          <button type="button" className="btn btn-ghost pix arena-skip" onClick={() => pace.skip()} data-act="skip" aria-keyshortcuts="S"
            title="Jump to the end of the round (S)">SKIP</button>
        </div>
      )}
      {card && <UnitCard data={unitCard(arena, card.unit, player)} art={bossCardLook(arena, card.unit)} x={card.x} y={card.y} host={boardRef} />}
      {markAt && (() => { const info = hexInfo(arena.boss, markAt); return info ? <MarkCard info={info} x={markAt.x} y={markAt.y} host={boardRef} aside={!!card} /> : null; })()}
      {boss && (() => {
        const t = Date.now();
        return <BossStage shows={shows.filter((s) => s.from <= t && s.until > t)} reduced={reduced} coming={boss.status === "coming"} top={(toolsRef.current?.offsetHeight ?? 52) + 8} />;
      })()}
      {pending && show3d && (
        <div className="arena-confirm" role="group" aria-label="Confirm">
          <span className="arena-confirm-q">{ask}</span>
          <button ref={confirmRef} type="button" className="btn pix" disabled={busy} onClick={() => send(pending)} data-confirm="yes">CONFIRM</button>
          <button type="button" className="btn btn-ghost pix" onClick={() => setPending(undefined)} data-confirm="undo">UNDO</button>
        </div>
      )}
    </div>
  );
}

/**
 * The unit card: over the board at the pointer (kept inside the board), never taking a click (pointer-events: none, so a
 * lit hex or a target under it is still tapped). Its words are the unit's own numbers (arena-model.ts unitCard).
 */
function UnitCard({ data, art, x, y, host }: { data: UnitCardData | undefined; art?: readonly string[]; x: number; y: number; host: RefObject<HTMLDivElement> }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number }>();
  useLayoutEffect(() => {
    const h = host.current?.getBoundingClientRect();
    const c = ref.current?.getBoundingClientRect();
    if (!h || !c) return;
    const gap = 14;
    // Right of and below the pointer; flipped to the left or above where the board's edge would cut it.
    let left = x - h.left + gap;
    let top = y - h.top + gap;
    if (left + c.width > h.width) left = Math.max(0, x - h.left - gap - c.width);
    if (top + c.height > h.height) top = Math.max(0, y - h.top - gap - c.height);
    setAt({ left, top });
  }, [x, y, data?.unit, host]);
  if (!data) return null;
  return (
    <div ref={ref} className={`unit-card side-${data.side}`} role="note" aria-label={`${data.name}: ${data.hp} of ${data.max} HP`}
      data-unit-card={data.unit} style={at ? { left: at.left, top: at.top } : { left: 0, top: 0, visibility: "hidden" }}>
      {art && <BossCardArt rows={art} />}
      <div className="unit-card-head">
        <b className="unit-card-name">{data.name}</b>
        <span className="unit-card-kind pix">{data.kind.toUpperCase()}</span>
      </div>
      <div className="unit-card-hp">
        <span className="unit-card-bar" aria-hidden="true"><span className={data.low ? "low" : ""} style={{ width: `${data.frac * 100}%` }} /></span>
        <span className="unit-card-hpnum">{data.hp}/{data.max} HP</span>
      </div>
      <dl className="unit-card-stats">
        <div><dt>DEF</dt><dd>{data.defense}</dd></div>
        <div><dt>ATK</dt><dd>{data.attack}</dd></div>
        <div><dt>DMG</dt><dd>{data.damage}</dd></div>
        <div><dt>MOVE</dt><dd>{data.speed}</dd></div>
      </dl>
      <p className="unit-card-reach">Reach: {data.reach}</p>
      {data.effects.length > 0 && <ul className="unit-card-effects">{data.effects.map((e) => <li key={e}>{e}</li>)}</ul>}
    </div>
  );
}
