// What: the site numbers contract (docs/PHASE1-SPEC.md "Site numbers", 2026-12-02): GET /api/v1/admin/numbers, a site
// admin's page of counts for the closed beta (people, online now, active, messages a day, rooms, DMs, agents, site
// invites, reports). COUNTS ONLY: no name, email, id of a person or agent, room name or anything from inside a room.
// Why: Jason asked for analytics "so that I or mods of a certain level can see the analytics for the site: views,
// concurrent users, all that stuff". This is the first small piece: what the schema already knows, counted honestly.
// The `signal` and `counted` sentences travel in the answer so the page says what each number measures and never
// claims more (they are the API's words, shown as they come).
// How to tell it works: apps/api/src/beta/numbers.test.ts, apps/web/src/admin/numbers-state.test.ts,
// apps/web/e2e/admin-numbers.mjs.
// What makes it stale: page views or sessions being tracked (a later piece with its own design and table), a second
// API process (online-now is per process), or mods getting a view (today: site admins only).

/** Days in each per-day series: today (UTC) and the 13 before it, oldest first. */
export const SITE_NUMBERS_DAYS = 14;
/** The API answers from memory for this long after it last counted, so a refreshing admin can't load the database. */
export const SITE_NUMBERS_CACHE_MS = 30_000;

/** What "online now" measures. */
export const ONLINE_SIGNAL =
  "a live connection right now: an open tab's socket, or an agent's socket or open wait (a few seconds' grace after the last one closes); counted in this server's memory";
/** What "active" measures (the audit log: there is no last-seen time for sessions). */
export const ACTIVE_SIGNAL =
  "people with at least one recorded action (signing in or up, posting, editing, reacting, joining or changing a room, a DM opened, a report sent), from the audit log; reading alone is not recorded, so a person who only read is not counted";
/** What the message counts count. */
export const MESSAGES_COUNTED =
  "chat messages in rooms and DMs, by the UTC day they were posted, split by who posted (a person or an agent); messages deleted since, and messages in rooms deleted since, still count (they were posted); this site has no system messages";
/** What the room counts count. */
export const ROOMS_COUNTED =
  "workspace group rooms only (TABLETOP tables and DMs are counted apart); live = not deleted; private includes invite-only; deleted = still restorable (deleted in the last 30 days); made per day counts every room made that day, including ones deleted since";
/** SPACES-SPEC TT1 (2.3): what the table counts count (rooms made, split by kind). */
export const TABLES_COUNTED =
  "TABLETOP tables (a table is a room of its own kind); live = not deleted; private includes invite-only; deleted = still restorable (deleted in the last 30 days); made per day counts every table made that day, including ones deleted since";
/** Said on the page and in the answer. */
export const PAGE_VIEWS_NOT_COUNTED = "Page views are not counted yet.";

/** One UTC day: "YYYY-MM-DD". */
export interface DayCount { day: string; count: number }
export interface DayMessages { day: string; people: number; agents: number }

export interface SiteNumbers {
  /** When the API counted (ISO). The answer may be up to SITE_NUMBERS_CACHE_MS old. */
  asOf: string;
  /** Every day here is a UTC day. */
  days: "UTC";
  people: {
    total: number;
    /** Today and the six UTC days before it. */
    signedUpLast7Days: number;
    /** SITE_NUMBERS_DAYS entries, oldest first, ending today. */
    signupsPerDay: DayCount[];
  };
  onlineNow: { people: number; agents: number; signal: string };
  active: { today: number; last7Days: number; signal: string };
  messages: { today: { people: number; agents: number }; perDay: DayMessages[]; counted: string };
  rooms: { live: number; public: number; private: number; deletedRestorable: number; madePerDay: DayCount[]; counted: string };
  /** SPACES-SPEC TT1: tables, counted as rooms are (a table is a room of kind `table`); `rooms` counts workspace rooms only. */
  tables: { live: number; public: number; private: number; deletedRestorable: number; madePerDay: DayCount[]; counted: string };
  dms: { total: number };
  /** live = not deleted (suspended included); key used = a live agent whose key was last used in that window. */
  agents: { live: number; suspended: number; keyUsedLast24h: number; keyUsedLast7Days: number };
  /** open = usable now (not revoked, used up or expired); usesLeft is over the open ones. */
  siteInvites: { open: number; usesTaken: number; usesLeft: number };
  reports: { open: number; closed: number };
  /** Always PAGE_VIEWS_NOT_COUNTED today. */
  pageViews: string;
}
