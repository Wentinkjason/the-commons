// What: SPACES-SPEC G2, the GAMES space's one copy of my matches and the public ones to watch, shared by the rail's list
// (GamesList), the lobby (/games) and the match page (which puts its fresh view in after every move or answer). It reads
// GET /matches?mine=true and GET /matches?public=true, again when a match.* notification reaches my socket (a
// challenge, my move, an ending), when the socket comes back, on focus, and every 30 s while a GAMES page is visible
// (a challenge I sent being accepted by Black sends me nothing until they move). One read at a time; a burst asks once
// more at the end.
// Why: G1 has no live match event (4b.4: the page re-reads); the rail and the lobby are on screen together at 1440 and
// must agree without each polling.
// Since TG 37158 (2026-12-04) also when a `match.visibility` event arrives (a match made public or private).
// How to tell it works: games/match-store.test.ts; e2e/games.mjs (the challenge shows on the other person's lobby live;
// a match made public joins a watcher's WATCH live, and leaves it when made private).
// What makes it stale: G4's per-match subscription (match.state), FRIENDS-SPEC, a page size past 50.
import { useEffect, useState } from "react";
import type { MatchView, NotificationView } from "@commons/shared";
import { api } from "../api/client";

export interface MatchesState { mine?: MatchView[]; watch?: MatchView[]; error?: string; at: number; owner?: string }

let state: MatchesState = { at: 0 };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
let busy = false;
let again = false;

/** Read both lists (once at a time). */
export async function refreshMatches(): Promise<void> {
  if (busy) { again = true; return; }
  busy = true;
  try {
    const [mine, watch] = await Promise.all([api.listMatches({ mine: true, limit: 50 }), api.listMatches({ public: true, limit: 30 })]);
    state = { mine: mine.matches, watch: watch.matches, at: Date.now(), owner: state.owner };
  } catch (e) {
    state = { ...state, error: e instanceof Error ? e.message : "Couldn't load your matches.", at: Date.now() };
  } finally {
    busy = false;
    emit();
  }
  if (again) { again = false; await refreshMatches(); }
}

/** A match's fresh view (after a move, an answer, a read): it replaces its row, or joins my list when it's mine. */
export function upsertMatch(v: MatchView): void {
  const swap = (list?: MatchView[]) => (list?.some((m) => m.id === v.id) ? list.map((m) => (m.id === v.id ? v : m)) : list);
  let mine = swap(state.mine);
  if (mine === state.mine && v.yourSeat !== undefined && state.mine) mine = [v, ...state.mine];
  state = { ...state, mine, watch: swap(state.watch) };
  emit();
}

/** Forget everything (sign-out; tests). */
export function resetMatches(): void {
  state = { at: 0 };
  emit();
}

export function matchesNow(): MatchesState {
  return state;
}

/** A notification is a GAMES one (its kind's prefix), so the lists may have changed. */
export const isMatchNotice = (data: unknown): boolean => {
  const n = data as Partial<NotificationView> | undefined;
  return typeof n?.kind === "string" && n.kind.startsWith("match.");
};

/**
 * A live event after which the lists are read again: a GAMES notice, or (TG 37158) `match.visibility`, a match switched
 * between public and private, so WATCH gains or loses it live on every person's screen while it can be watched.
 */
export const changesLists = (ev: { event: string; data?: unknown }): boolean =>
  (ev.event === "notification.created" && isMatchNotice(ev.data)) || ev.event === "match.visibility";

// One set of listeners however many components read the lists (the rail and the lobby are on screen together).
let users = 0;
let stop: (() => void) | undefined;
function start(): () => void {
  const offEvents = api.subscribe([], (ev) => { if (changesLists(ev)) void refreshMatches(); });
  const offReconnect = api.onReconnect(() => void refreshMatches());
  const onFocus = () => { if (document.visibilityState === "visible") void refreshMatches(); };
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onFocus);
  const timer = setInterval(() => { if (document.visibilityState === "visible") void refreshMatches(); }, 30_000);
  return () => {
    offEvents();
    offReconnect();
    window.removeEventListener("focus", onFocus);
    document.removeEventListener("visibilitychange", onFocus);
    clearInterval(timer);
  };
}

/**
 * My matches and the WATCH list, kept fresh while a component that uses them is on screen. `meId`: whose lists these
 * are; another account signing in on this tab starts from nothing, never from the last one's matches.
 */
export function useMatches(meId?: string): MatchesState {
  const [, tick] = useState(0);
  if (meId && state.owner !== meId) state = { at: 0, owner: meId };
  useEffect(() => {
    const on = () => tick((t) => t + 1);
    listeners.add(on);
    if (users++ === 0) stop = start();
    if (!state.at || Date.now() - state.at > 5_000) void refreshMatches();
    return () => {
      listeners.delete(on);
      if (--users === 0) { stop?.(); stop = undefined; }
    };
  }, []);
  return state;
}
