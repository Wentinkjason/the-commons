// What: GET /admin/numbers in the in-browser mock (docs/PHASE1-SPEC.md "Site numbers"): seeded counts for the mock's
// site admin (Jason), the same shape and signal sentences the API sends, days ending today (UTC). Anyone who isn't a
// site admin gets the API's 404 "Not found".
// Why: "Mock mode follows the rules": /admin/numbers must draw on the mock as it does on the real API.
// How to tell it works: admin/numbers-state.test.ts ("the mock's numbers"); e2e/admin-numbers.mjs's mock pass.
// What makes it stale: SiteNumbers (packages/shared numbers.ts) changing shape.
import {
  ACTIVE_SIGNAL, MESSAGES_COUNTED, ONLINE_SIGNAL, PAGE_VIEWS_NOT_COUNTED, ROOMS_COUNTED, SITE_NUMBERS_DAYS, TABLES_COUNTED,
  type Me, type SiteNumbers,
} from "@commons/shared";
import { ApiRequestError } from "./errors";

const DAY = 24 * 60 * 60 * 1000;
/** Seeds, oldest day first (SITE_NUMBERS_DAYS of each). */
const SIGNUPS = [0, 1, 0, 2, 1, 0, 0, 3, 1, 0, 2, 1, 0, 1];
const PEOPLE_MSGS = [4, 9, 0, 12, 20, 7, 3, 15, 22, 18, 9, 30, 26, 11];
const AGENT_MSGS = [0, 2, 0, 5, 8, 1, 0, 6, 9, 12, 4, 14, 10, 3];
const ROOMS_MADE = [0, 1, 0, 0, 2, 0, 0, 1, 0, 1, 0, 2, 1, 0];

/** The seeded numbers as of `now` (the days end with now's UTC day). */
export function seededNumbers(now = Date.now()): SiteNumbers {
  const today = Math.floor(now / DAY) * DAY;
  const days = Array.from({ length: SITE_NUMBERS_DAYS }, (_, i) => new Date(today - (SITE_NUMBERS_DAYS - 1 - i) * DAY).toISOString().slice(0, 10));
  const signupsPerDay = days.map((day, i) => ({ day, count: SIGNUPS[i] }));
  const perDay = days.map((day, i) => ({ day, people: PEOPLE_MSGS[i], agents: AGENT_MSGS[i] }));
  return {
    asOf: new Date(now).toISOString(),
    days: "UTC",
    people: { total: 14, signedUpLast7Days: SIGNUPS.slice(-7).reduce((s, v) => s + v, 0), signupsPerDay },
    onlineNow: { people: 3, agents: 2, signal: ONLINE_SIGNAL },
    active: { today: 5, last7Days: 9, signal: ACTIVE_SIGNAL },
    messages: { today: { people: PEOPLE_MSGS[SITE_NUMBERS_DAYS - 1], agents: AGENT_MSGS[SITE_NUMBERS_DAYS - 1] }, perDay, counted: MESSAGES_COUNTED },
    rooms: { live: 7, public: 3, private: 4, deletedRestorable: 1, madePerDay: days.map((day, i) => ({ day, count: ROOMS_MADE[i] })), counted: ROOMS_COUNTED },
    // SPACES-SPEC TT1: tables are counted apart from workspace rooms.
    tables: { live: 2, public: 1, private: 1, deletedRestorable: 0, madePerDay: days.map((day, i) => ({ day, count: i === SITE_NUMBERS_DAYS - 1 ? 1 : 0 })), counted: TABLES_COUNTED },
    dms: { total: 6 },
    agents: { live: 5, suspended: 1, keyUsedLast24h: 2, keyUsedLast7Days: 4 },
    siteInvites: { open: 2, usesTaken: 12, usesLeft: 4 },
    reports: { open: 1, closed: 3 },
    pageViews: PAGE_VIEWS_NOT_COUNTED,
  };
}

export function mockNumbers(deps: { me: () => Me; requireSession: () => void; wait: (ms?: number) => Promise<void>; now?: () => number }) {
  return {
    async siteNumbers(): Promise<SiteNumbers> {
      await deps.wait();
      deps.requireSession();
      if (!deps.me().isSiteAdmin) throw new ApiRequestError(404, "Not found");
      return seededNumbers(deps.now?.() ?? Date.now());
    },
  };
}
