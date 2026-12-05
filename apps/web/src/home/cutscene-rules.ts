// What: when a cutscene shows and when it leaves (PLAN.md "Added 2026-12-04 (Jason, TG 37039): a cutscene between
// spaces"). A cutscene is the load screen's look (home/Cutscene.tsx draws it with the load screen's own parts) showing
// the space's picture (src/art/registry.ts, the place "cut-<space>") when someone ENTERS a space from another one.
// The rule (cutsceneFor), in order:
//   1. Never on the first page of a page load: the load screen has that one (cold load, refresh).
//   2. Never while the load screen is up (showing or fading): sign-in to home is the load screen's.
//   3. Only for a link followed (a PUSH). Back and forward (POP) never: they are expected to be instant, and a picture
//      on every press of a quick run back through history would be jarring. Nor an address the app replaced itself (a
//      REPLACE: a table room's /r/<id> sent on to /tabletop/<tid>, a deleted room left for the next one).
//   4. Only into a live space (packages/shared SPACES, `live`): Home, profiles, admin pages and an unbuilt space's
//      address are no space and show none.
//   5. Only from somewhere that is not that space. Home counts as WORK (its rail shows WORK's list and YOUR ROOMS), so
//      Home to a room shows none, Home to the LIBRARY shows the Library's. Moving within a space never shows one, with
//      one exception the owner asked for by name ("If you click on chess it shows the people playing chess"): a ROOM of
//      a space (the registry's CUT_ROOMS: GAMES' chess room) shows its own picture when entered from anywhere outside
//      it, its own space's lobby included; going back out of it to the space's main part shows none.
// Leaving (the load gate's machinery, home/load-gate.ts, with its own times): it stays at least CUT_MIN_MS, then
// leaves with the load screen's 450 ms fade as soon as the page under it has nothing loading (usePageLoading below);
// so with the page ready it is up 1.95 s in all (0.95 s until 2026-12-05, Jason TG 37308). It holds only while the page is still loading, and CUT_CAP_MS at
// most. Under prefers-reduced-motion it shows the picture's still and holds CUT_MIN_MS too (a still that holds a beat
// and then cuts, no fade, instead of one that flashes for a frame), with the same cap.
// Why: the owner (TG 37039): "when you transition from different pages ... there should be a transitionary load screen
// that shows one of our graphics. If you click on chess it shows the people playing chess and then it transitions into
// the chess game page." Then: "Yeah same exact thing as the load screen, which is beautiful and exactly what I want."
// How to tell it works: home/cutscene-rules.test.ts (the rule, the gate's times, the loading count), cutscene-view.test.tsx
// (the component in a router: WORK to LIBRARY shows it, within a space none), e2e/cutscene.mjs in a browser.
// What makes it stale: a space going live (it gets a cutscene with no change here; its pages must call usePageLoading
// for the hold, or it leaves at CUT_MIN_MS), a page that loads in a way the shell can't see, the router's navigation
// types, or the owner asking for back/forward to show it.
import { useLayoutEffect } from "react";
import { SPACES, spaceOfPath, type Space, type SpaceId } from "@commons/shared";
import { CUT_ROOMS, cutPlace, type CutRoom, type Place } from "../art/registry";
import { createLoadGate, type GateTimer } from "./load-gate";

/** The shortest stay: long enough to see the picture (Jason TG 37306/37308, 2026-12-05, "all the transitions page to page as well"); with the 450 ms fade, under two seconds when the page is ready. */
export const CUT_MIN_MS = 1500;
/** The longest it holds for a page still loading; then the page's own LOADING… shows. */
export const CUT_CAP_MS = 3000;

export type NavKind = "PUSH" | "REPLACE" | "POP";

export interface CutsceneAsk {
  /** The address before this move; undefined on the first page of this page load. */
  from?: string;
  /** The address now. */
  to: string;
  /** How the router got here (react-router's navigation type). */
  nav: NavKind;
  /** The load screen is showing or fading. */
  loadScreenUp: boolean;
}

/** The space an address counts as for a cutscene: its own; Home ("/") as WORK; anything else none. */
export function cutSpaceOf(pathname: string, spaces: readonly Space[] = SPACES): SpaceId | undefined {
  return spaceOfPath(pathname, spaces) ?? (pathname === "/" ? "work" : undefined);
}

/** The room of its space an address is in (the registry's CUT_ROOMS), if any. */
export function cutRoomOf(pathname: string, space: SpaceId | undefined, rooms: readonly CutRoom[] = CUT_ROOMS): CutRoom | undefined {
  const at = (p: string) => (p.endsWith("/") ? pathname.startsWith(p) : pathname === p || pathname.startsWith(`${p}/`));
  return space ? rooms.find((r) => r.space === space && r.paths.some(at)) : undefined;
}

/** What a move's cutscene shows: the space, and the room of it when it enters one; `place` is its art registry place. */
export interface CutTarget { space: SpaceId; room?: CutRoom; place: Place }

/** The cutscene this move shows, or undefined for none (the rule in the header). */
export function cutsceneFor(ask: CutsceneAsk, spaces: readonly Space[] = SPACES, rooms: readonly CutRoom[] = CUT_ROOMS): CutTarget | undefined {
  if (ask.from === undefined || ask.loadScreenUp || ask.nav !== "PUSH") return undefined;
  const to = spaceOfPath(ask.to, spaces); // Home is never entered by a cutscene: it is no space
  if (!to || !spaces.some((s) => s.id === to && s.live)) return undefined;
  const room = cutRoomOf(ask.to, to, rooms);
  const from = cutSpaceOf(ask.from, spaces);
  if (from === to && (!room || cutRoomOf(ask.from, from, rooms) === room)) return undefined; // within the space, or the room
  return { space: to, ...(room ? { room } : {}), place: room ? room.place : cutPlace(to) };
}

/**
 * The pages still loading under the cutscene. A page says so with usePageLoading(true) while its first data is out;
 * when the count falls to nothing, `settled` runs (the gate leaves, after its shortest stay). The check waits one
 * microtask, so a page that stops loading and starts again in the same step (React's StrictMode runs every effect
 * twice in development) never ends the cutscene early.
 */
export function createLoadingCount(settled: () => void, later: (fn: () => void) => void = queueMicrotask) {
  let n = 0;
  const check = () => later(() => { if (n === 0) settled(); });
  return {
    pending: () => n,
    /** One page loading; the function it gives back says it stopped (once, however often it is called). */
    add(): () => void {
      n++;
      let done = false;
      return () => {
        if (done) return;
        done = true;
        n--;
        check();
      };
    },
    /** Settle now if nothing is loading (the cutscene calls it as it starts). */
    check,
  };
}

/** The app's cutscene gate: the load screen's machinery with the cutscene's times. */
export function createCutGate(opts: { setTimer?: GateTimer; reducedMotion?: () => boolean } = {}) {
  return createLoadGate({ ...opts, minMs: CUT_MIN_MS, capMs: CUT_CAP_MS, holdReduced: true });
}
export const cutGate = createCutGate();
export const pageLoads = createLoadingCount(() => cutGate.dataReady());

/**
 * A page's part of the hold: true while its first data is out. Registered in a layout effect, so a page that mounts
 * with the move counts before the cutscene (drawn after the routes) starts; nothing happens when no cutscene is up.
 */
export function usePageLoading(loading: boolean): void {
  useLayoutEffect(() => (loading ? pageLoads.add() : undefined), [loading]);
}
