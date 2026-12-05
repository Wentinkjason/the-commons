// What: the mock API's half of the first-time tour (apps/api accounts/tours.ts), with the API's rules and sentences
// (packages/shared checkToursPatch, TOUR_SENTENCES): the first ending of a tour is kept, a reset forgets them all, 60
// writes an hour then 429. The mock's "server" is this browser: the endings are kept in localStorage (as the mock's
// signed-out flag is), so a reload doesn't replay a tour; a fresh browser profile starts with none.
// Why: every page works in mock mode (the house rule); the tour runs on the mock's fresh session (e2e/tour.mjs mock half).
// How to tell it works: api/tours.test.ts ("mockTours").
// What makes it stale: a rule or sentence of the API's changing.
import { TOUR_IDS, TOUR_SENTENCES, TOUR_WRITES_PER_HOUR, checkToursPatch, newTourEnds, readTours, type ToursSeen } from "@commons/shared";
import { ApiRequestError } from "./errors";
import type { ToursApi } from "./tours";

export const MOCK_TOURS_KEY = "commons.mock.tours";
const HOUR = 60 * 60 * 1000;

export interface MockToursDeps {
  requireSession: () => void;
  wait: (ms?: number) => Promise<void>;
  /** Where the endings live (default: localStorage when there is one). */
  store?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  now?: () => number;
}

export function mockTours(deps: MockToursDeps): ToursApi & { seen: () => ToursSeen } {
  const now = deps.now ?? Date.now;
  const store = deps.store ?? (() => { try { return typeof localStorage === "undefined" ? undefined : localStorage; } catch { return undefined; } })();
  // This load's copy, read once from the store; every write goes to both.
  let memory: ToursSeen = (() => { try { return readTours(JSON.parse(store?.getItem(MOCK_TOURS_KEY) ?? "{}")); } catch { return {}; } })();
  const read = (): ToursSeen => ({ ...memory });
  const write = (t: ToursSeen) => {
    memory = t;
    try { if (Object.keys(t).length) store?.setItem(MOCK_TOURS_KEY, JSON.stringify(t)); else store?.removeItem(MOCK_TOURS_KEY); } catch { /* storage blocked: this load only */ }
  };
  const writes: number[] = [];
  const take = () => {
    while (writes.length && writes[0] <= now() - HOUR) writes.shift();
    if (writes.length >= TOUR_WRITES_PER_HOUR) throw new ApiRequestError(429, TOUR_SENTENCES.tooFast);
    writes.push(now());
  };
  return {
    seen: read,
    async markTours(patch) {
      await deps.wait(); deps.requireSession();
      const checked = checkToursPatch(patch);
      if (!checked.ok) throw new ApiRequestError(400, checked.error);
      take();
      const seen = read();
      const fresh = newTourEnds(seen, checked.value);
      const at = new Date(now()).toISOString();
      const next: ToursSeen = { ...seen };
      for (const id of TOUR_IDS) if (fresh[id]) next[id] = { how: fresh[id]!, at };
      write(readTours(next));
      return read();
    },
    async resetTours() {
      await deps.wait(); deps.requireSession();
      take();
      write({});
      return {};
    },
  };
}
