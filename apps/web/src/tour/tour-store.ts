// What: the small module store the pages and the tour host share (FIRST-TIME-TOUR-SPEC T2): each page says when what a
// tour points at is drawn (HomePage: its room list is in; RoomView: this room; AgentsPage: the list), HomePage lends the
// host its drawers (the left one at 760 px and below, the members one at 1100 px and below), and the tab remembers the
// tours it ended (a failed save still ends one here: it may show once more on the next load, never again in this tab).
// Also the browser checks' switch: a page with `window.__COMMONS_NO_TOURS__ = true` (e2e/lib/chrome.mjs sets it on every
// page a check opens, unless the check asks for the tours) starts no tour.
// Why: the host is mounted once in main.tsx, above the routes, so it can't read a page's state; the art/reactions.ts
// pattern (a store read with useSyncExternalStore) carries it up with no context.
// How to tell it works: tour/tour-store.test.ts; e2e/tour.mjs.
// What makes it stale: the drawers leaving HomePage, or a fourth tour's page.
import type { TourId } from "@commons/shared";

export type DrawerName = "rooms" | "members";

export interface ReadyState {
  home: boolean;
  /** The room on screen (RoomView mounted with it), with whether it is a DM. */
  room?: { id: string; dm: boolean };
  agents: boolean;
}

type DrawerLender = { set: (d: DrawerName | null) => void; get: () => DrawerName | null };

export function createTourStore() {
  let ready: ReadyState = { home: false, agents: false };
  let lender: DrawerLender | undefined;
  const ended = new Set<TourId>();
  let version = 0;
  const fns = new Set<() => void>();
  const emit = () => { version++; for (const f of fns) f(); };
  const put = (next: ReadyState) => { ready = next; emit(); };
  return {
    subscribe(fn: () => void) {
      fns.add(fn);
      return () => { fns.delete(fn); };
    },
    /** Bumped on every change (the ended set is changed in place, so readers watch this). */
    version: () => version,
    ready: () => ready,
    homeReady(on: boolean) { if (ready.home !== on) put({ ...ready, home: on }); },
    roomReady(room: { id: string; dm: boolean } | null) {
      const same = room ? ready.room?.id === room.id && ready.room.dm === room.dm : !ready.room;
      if (!same) put({ ...ready, room: room ?? undefined });
    },
    agentsReady(on: boolean) { if (ready.agents !== on) put({ ...ready, agents: on }); },
    /** HomePage lends its drawer state while mounted; the returned function takes it back. */
    lendDrawer(set: DrawerLender["set"], get: DrawerLender["get"]): () => void {
      const mine: DrawerLender = { set, get };
      lender = mine;
      return () => { if (lender === mine) lender = undefined; };
    },
    hasDrawers: () => !!lender,
    drawer: (): DrawerName | null => lender?.get() ?? null,
    setDrawer(d: DrawerName | null) { lender?.set(d); },
    endedHere: (): ReadonlySet<TourId> => ended,
    endInTab(ids: readonly TourId[]) { for (const id of ids) ended.add(id); emit(); },
    /** SHOW ME AROUND AGAIN: this tab may show them again too. */
    clearEnded() { ended.clear(); emit(); },
  };
}

/** The app's one store. */
export const tourStore = createTourStore();

/** The browser checks' switch (e2e/lib/chrome.mjs): no tour starts on a page that sets it. */
export function toursSwitchedOff(w: unknown = typeof window === "undefined" ? undefined : window): boolean {
  return (w as { __COMMONS_NO_TOURS__?: unknown } | undefined)?.__COMMONS_NO_TOURS__ === true;
}
