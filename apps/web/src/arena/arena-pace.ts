// What: the arena's pace on the web. A view that lands with other units' turns in it (the NPC heroes and the monsters
// the server played inside the same write, packages/shared npc.ts driveNpcs) is played out in order, each unit's move
// then its action, with a short TURN pause (arena-anim.ts `turn`) before each new unit's turn, the acting unit marked
// and named; my own turn (the lit hexes, the action buttons, YOUR TURN) opens only when that has played. SKIP (or the
// S key) jumps to the end at once; NORMAL / FAST is remembered per device. One AnimQueue for both boards: 3D draws it
// (arena3d.ts, handed the queue), FLAT draws it (HexMap's `drawn`), and the panel reads it (whether my turn is held).
// Why: the owner, 2026-12-23 08:31 (BETA Testers): "When playing in the arena by myself using NPC partners, the turns
// happen instantly. We don't even get to see the animations or anything moving... as soon as I end my turn it's my turn
// again and everything in the arena teleports to the new position. We need to get that pacing in there so that you can
// actually see the other players making turns and moving." Measured that morning on the classes' own bots (a solo
// player with NPC partners, every map, 4 seeds): the 4 s backlog rule (MAX_BACKLOG_MS) dropped 53% of a 3-hero write's
// events and 69% of a 5-hero write's, and FLAT drew no movement at all. The server stays the only truth: nothing here
// changes a rule, a roll, a turn or what an agent sees; it only holds the drawing and my buttons back while it plays.
// The rules:
//   - A live round (the page visible, its entries following the last played with none lost from the log's window, at
//     most one round mark in it) may run to ROUND_BACKLOG_MS; anything else (a hidden tab, a reconnect, the whole rest
//     of a game played after my hero fell) keeps the old MAX_BACKLOG_MS rule and lands near the final state. A tab shown
//     again cuts what is left to MAX_BACKLOG_MS.
//   - My turn is held only while another unit's event is still to play (holdsTurn): my own move's walk never holds my
//     action buttons (a person's own turn feels as before, in a game of several people too).
//   - REDUCE MOTION (or the browser's prefers-reduced-motion) holds nothing: near instant, as before.
// How to tell it works: arena-pace.test.ts (real NPC rounds: nothing dropped, the pauses, the allowance rules),
// ArenaPanel.pace.test.tsx (the turn held then opened, SKIP and S, FLAT drawing the walk, reduced motion);
// e2e/arena-pace.mjs (a solo game with NPC partners in a real browser, 3D and FLAT, 1440 and 390: frame sequences in
// docs/mockups/arena-pace-*).
// What makes it stale: a server that sends one round in several writes (the queue would just keep playing), a turn
// clock for people (a held turn would then eat its time: check before adding one), a log entry kind whose actor isn't
// its `unit` (add it to actorOf).
import { useEffect, useRef, useState } from "react";
import type { ArenaLogEntry, ArenaView } from "@commons/shared";
import { ARENA_MOTION_KEY, MAX_BACKLOG_MS, createAnimQueue, eventsFromLog, writeReducedMotion, type AnimEvent, type AnimNow, type AnimQueue } from "./arena-anim";
import { browserStore } from "../games/view-pref";

/** The most a live round may take to play before its oldest events are dropped (5 heroes at NORMAL: median 16 s, longest seen 24 s). */
export const ROUND_BACKLOG_MS = 45_000;
/** Where this device remembers NORMAL or FAST. */
export const ARENA_PACE_KEY = "commons.arena.pace";
export type PaceSpeed = "normal" | "fast";
export const PACE_SPEED: Readonly<Record<PaceSpeed, number>> = Object.freeze({ normal: 1, fast: 0.5 });

/** The unit whose turn an event is part of: its own unit (a raise's caster); none for a fall or an exit. */
export function actorOf(e: AnimEvent): number | undefined {
  if (e.kind === "down") return undefined;
  if (e.kind === "raise") return e.by;
  if (e.kind === "stage") return e.unit >= 0 ? e.unit : undefined;
  return e.unit;
}

/**
 * The events with a TURN pause before each new unit's turn (never before the first: the write's own unit, often mine,
 * plays at once as before). A pause's `n` sits just before its event's, so the queue keeps the order and never takes it
 * twice.
 */
export function withTurnBeats(events: readonly AnimEvent[]): AnimEvent[] {
  const out: AnimEvent[] = [];
  let last: number | undefined;
  for (const e of events) {
    const who = actorOf(e);
    if (who !== undefined && last !== undefined && who !== last && e.kind !== "turn") out.push({ kind: "turn", n: e.n - 0.5, unit: who });
    if (who !== undefined) last = who;
    out.push(e);
  }
  return out;
}

/**
 * How much of a batch may wait to play: ROUND_BACKLOG_MS for a live round, else MAX_BACKLOG_MS. Live: the page is
 * visible, the batch's first entry follows `after` (nothing lost from the log's window), and it holds at most one round
 * mark (a write that ends on my next turn crosses at most one; a reconnect or the game played on after my fall, more).
 */
export function allowanceFor(log: readonly ArenaLogEntry[], after: number, hidden: boolean): number {
  if (hidden) return MAX_BACKLOG_MS;
  const batch = log.filter((e) => e.n > after);
  if (!batch.length) return MAX_BACKLOG_MS;
  if (batch[0].n !== after + 1) return MAX_BACKLOG_MS;
  if (batch.filter((e) => e.t === "round").length > 1) return MAX_BACKLOG_MS;
  return ROUND_BACKLOG_MS;
}

/** My turn waits while any unit other than mine still has an event to play (a pause counts as its unit's). */
export function holdsTurn(pending: readonly AnimEvent[], me: number | undefined): boolean {
  return pending.some((e) => { const who = actorOf(e); return who !== undefined && who !== me; });
}

/** The unit acting now: the event playing's, else the last one with an actor still to play's. */
export function actingNow(now: AnimNow | undefined, pending: readonly AnimEvent[]): number | undefined {
  const a = now ? actorOf(now.event) : undefined;
  if (a !== undefined) return a;
  for (const e of pending) { const w = actorOf(e); if (w !== undefined) return w; }
  return undefined;
}

type Store = Pick<Storage, "getItem" | "setItem">;
export function readPace(store: Store | undefined): PaceSpeed {
  try { return store?.getItem(ARENA_PACE_KEY) === "fast" ? "fast" : "normal"; } catch { return "normal"; }
}
export function writePace(store: Store | undefined, v: PaceSpeed): void {
  try { store?.setItem(ARENA_PACE_KEY, v); } catch { /* storage blocked: this page only */ }
}
const store = (): Store | undefined => browserStore();
const clock = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
const isHidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";

/** What the panel and the board share. */
export interface ArenaPace {
  queue: AnimQueue;
  /** The newest batch handed to the queue (its log `n`, its events), for the board's banners and its 3D show. */
  batch: { id: string; n: number; events: readonly AnimEvent[] };
  /** My turn is held: another unit's turn is still playing (never under reduced motion). */
  holding: boolean;
  /** The unit acting now while it plays. */
  acting: number | undefined;
  /** Jump to the end (SKIP, the S key). */
  skip(): void;
  speed: PaceSpeed;
  setSpeed(v: PaceSpeed): void;
  /** Bumped by a skip, a speed change, a tab shown again: whatever reads the queue looks again. */
  version: number;
}

/**
 * The pace of `arena` for the unit `me` (mine, if I have one). Hands each new view's events to the queue as it renders
 * (never twice: by the log's `n`), and re-renders at each new unit's turn and at the end.
 */
export function useArenaPace(arena: ArenaView | undefined, reduced: boolean, me: number | undefined): ArenaPace {
  const queueRef = useRef<AnimQueue>();
  if (!queueRef.current) queueRef.current = createAnimQueue({ reduced });
  const queue = queueRef.current;
  queue.setReduced(reduced);
  const [speed, setSpeedState] = useState<PaceSpeed>(() => readPace(store()));
  queue.setSpeed(PACE_SPEED[speed]);
  const [version, setVersion] = useState(0);
  const [, setTick] = useState(0);
  const played = useRef<{ id: string; n: number; events: readonly AnimEvent[] }>();

  // Hand the new view's entries to the queue now, in the render that shows the view (so my turn is never shown open
  // for a frame first). The first view of an arena plays nothing (a reload or a reconnect lands on the final state).
  if (arena) {
    const lastN = arena.log.length ? arena.log[arena.log.length - 1].n : 0;
    const held = played.current;
    if (!held || held.id !== arena.id) {
      queue.clear();
      played.current = { id: arena.id, n: lastN, events: [] };
    } else if (lastN > held.n) {
      const raw = eventsFromLog(arena.log, held.n, arena.units, arena.map);
      const valid = raw.filter((e) => e.kind === "stage" || (!!arena.units[e.unit] && (!("target" in e) || !!arena.units[e.target])));
      const events = withTurnBeats(valid);
      queue.push(events, clock(), reduced ? MAX_BACKLOG_MS : allowanceFor(arena.log, held.n, isHidden()));
      played.current = { id: arena.id, n: lastN, events };
    }
  }
  const now = clock();
  const playing = queue.step(now);
  const pending = queue.pending();
  const holding = !reduced && !!arena && arena.status === "playing" && holdsTurn(pending, me);
  const acting = queue.busy() ? actingNow(playing, pending) : undefined;

  // Look again when the next unit's turn starts (its name, its ring) and when the queue empties (my turn opens).
  const nextAt = (() => {
    if (!queue.busy()) return undefined;
    for (const e of pending) {
      if (e.kind === "turn" || actorOf(e) !== acting) { const t = queue.startsIn(e, now); if (t !== undefined && t > 0) return t; }
    }
    return queue.backlog(now);
  })();
  useEffect(() => {
    if (nextAt === undefined) return;
    const t = setTimeout(() => setTick((k) => k + 1), Math.max(16, nextAt + 5));
    return () => clearTimeout(t);
  });

  // A tab shown again lands near the final state: what's left is cut to the old rule's backlog.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const on = () => { if (!isHidden() && queue.busy()) { queue.trimTo(clock(), MAX_BACKLOG_MS); setVersion((v) => v + 1); } };
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, [queue]);

  return {
    queue,
    batch: played.current ? { ...played.current } : { id: "", n: 0, events: [] },
    holding,
    acting,
    skip() { if (queue.busy()) { queue.clear(); setVersion((v) => v + 1); } },
    speed,
    setSpeed(v) { writePace(store(), v); setSpeedState(v); queue.setSpeed(PACE_SPEED[v]); setVersion((x) => x + 1); },
    version,
  };
}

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

/**
 * REDUCE MOTION as this device has it (the switch's word once pressed, else the browser's prefers-reduced-motion), and
 * the switch. 2026-12-23: the panel owns it (it holds my turn while a round plays, never under reduced motion) and hands
 * it to the board; a board on its own (the tests) keeps its own.
 */
export interface ArenaMotion { reduced: boolean; toggle(): void }
export function useArenaMotion(): ArenaMotion {
  const prefers = useMedia("(prefers-reduced-motion: reduce)");
  const [saved, setSaved] = useState<string | null>(() => { try { return browserStore()?.getItem(ARENA_MOTION_KEY) ?? null; } catch { return null; } });
  const reduced = saved === "reduce" ? true : saved === "full" ? false : prefers;
  return { reduced, toggle: () => { writeReducedMotion(browserStore(), !reduced); setSaved(!reduced ? "reduce" : "full"); } };
}
