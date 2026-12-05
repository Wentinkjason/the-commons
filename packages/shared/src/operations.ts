// What: the OPERATIONS contract (ticket d-20261205-082529, docs/PHASE1-SPEC.md "Operations (2026-12-05)"): GET
// /api/v1/admin/operations, the page the owner runs the site from, in five sections (server, visitors, people and agents,
// activity, trouble) plus the site numbers (numbers.ts) it grew from; the read-only "operator" grant a site admin gives
// (GET / POST / DELETE /api/v1/admin/operators); and the signed-out page-load count (POST /api/v1/visits).
// AGGREGATE ONLY: the operations answer carries numbers, UTC days and hours, fixed labels (route families, rate-limit
// bucket names, public page names) and fixed sentences; never a name, email, id, IP, room name or message text. The
// operators list (site admins only) is the one place a name appears, and it is a separate route.
// Why: Jason (2026-12-05): "a page that's just for me or that's just for a certain level of moderator so that I can see
// the metrics for the page: everything from server load to how many people visited today, how long they stayed, how
// many total people are registered, new registrations in the last so many hours, everything that you would need to
// really be able to operate the website."
// How to tell it works: apps/api/src/ops/*.test.ts (the counts, the privacy scan, the gate, the ring buffer, the visit
// counter), apps/web/src/admin/operations-state.test.ts, apps/web/e2e/admin-numbers.mjs.
// What makes it stale: a second API process (the request times, visits online and rate-limit counts are this process's
// memory), a new public page (COUNTED_PAGES), a new section on the page.
import type { SiteNumbers } from "./numbers.js";

/** The API answers from memory for this long after it last counted (as SITE_NUMBERS_CACHE_MS). */
export const OPERATIONS_CACHE_MS = 30_000;

/** The signed-out pages whose loads are counted (POST /api/v1/visits {page}). */
export const COUNTED_PAGES = ["signin", "signup", "reset", "invite", "connect"] as const;
export type CountedPage = (typeof COUNTED_PAGES)[number];
/** How the page names them. */
export const COUNTED_PAGE_LABELS: Readonly<Record<CountedPage, string>> = Object.freeze({
  signin: "Sign in", signup: "Make an account", reset: "Reset a password", invite: "A room invite", connect: "Connect an agent",
});
/** Page loads counted per address an hour (held in memory only, like every limiter); past it the beacon is not counted. */
export const PAGE_LOADS_PER_ADDRESS_PER_HOUR = 60;
/** POST /api/v1/visits {page}. 204 always (an unknown page is 400). */
export interface PageLoadRequest { page: CountedPage }

/** How an agent's key came in, for its call counts: REST with a bearer, /mcp, the long wait, the socket's upgrade. */
export const AGENT_DOORS = ["rest", "mcp", "wait", "socket"] as const;
export type AgentDoor = (typeof AGENT_DOORS)[number];
export type DoorCounts = Record<AgentDoor, number>;

/** Response times and errors over one window, from the API's in-memory ring buffer. */
export interface ResponseWindow {
  /** Requests answered (health checks left out). */
  requests: number;
  /** How many of them were timed (long waits, the socket's upgrade and /mcp are left out of the times). */
  timed: number;
  /** The upper edge of the step on OPS_TIME_STEPS_MS that holds the 50th / 95th percentile; null with nothing timed. */
  p50Ms: number | null;
  p95Ms: number | null;
  /** Answers 500 and up, and their share of `requests` (0..1; null with no requests). */
  errors5xx: number;
  errorShare: number | null;
}
/** The fixed scale the times are counted on (milliseconds; each a step's upper edge). */
export const OPS_TIME_STEPS_MS = [1, 2, 5, 10, 20, 35, 50, 75, 100, 150, 250, 400, 600, 1000, 1500, 2500, 5000, 10000, 30000, 60000] as const;

export interface BackupStatus {
  /** When the last good run finished (LAST-OK's time), or null when no good run is visible. */
  lastOkAt: string | null;
  /** From LAST-OK's line: "copied" (an off-box snapshot), "not copied" (no repository), "unknown" (no line to read). */
  offBox: "copied" | "not copied" | "unknown";
  /** BACKUP-FAILED's time and reason when the last run failed (the marker is removed by the next good run). */
  failedAt: string | null;
  failure: string | null;
  /** Where it was read: the two marker files, or (no LAST-OK) the newest dump's file time. */
  source: "markers" | "newest dump";
}

export interface ActivityCounts {
  messages: number;
  roomsMade: number;
  tablesMade: number;
  forumThreads: number;
  forumPosts: number;
  gamesFinished: number;
  worksPublished: number;
}

export interface HourCount { hour: string; count: number }
export interface HourDoors extends DoorCounts { hour: string }
export interface NamedCount { name: string; count: number }

export interface SiteOperations {
  /** When the API counted (ISO); the answer may be up to OPERATIONS_CACHE_MS old. */
  asOf: string;
  days: "UTC";
  /** When this API process started: every count kept in memory (times, visits online, 429s, refusals) starts here. */
  processStartedAt: string;
  /** What the in-memory windows cover: from max(24 hours ago, the process start). */
  memorySince: string;
  /** The site numbers (GET /admin/numbers' answer, counted with this one). */
  numbers: SiteNumbers;
  server: {
    uptimeSec: number;
    /** os.loadavg() and the cores; `measured` false where the system has no load average (Windows says 0). */
    cpu: { load1: number; load5: number; load15: number; cores: number; measured: boolean };
    memory: { rssBytes: number; heapUsedBytes: number; machineFreeBytes: number; machineTotalBytes: number };
    disk: { freeBytes: number; usedPercent: number } | null;
    diskNote?: string;
    database: { bytes: number } | null;
    databaseNote?: string;
    responses: { last15m: ResponseWindow; last24h: ResponseWindow };
    backup: BackupStatus | null;
    backupNote?: string;
  };
  visitors: {
    /** People's visits begun today: a person going from no live connection to one (a reload within the grace is not new). */
    visitsToday: number;
    /** Distinct people with a visit today; `peopleTodayAtLeast` when the API restarted today (then it is a lower bound). */
    peopleToday: number;
    peopleTodayAtLeast: boolean;
    /** The average length of the visits that ended today, in seconds; null when none ended. */
    averageVisitSec: number | null;
    visitsEndedToday: number;
    /** People with a live connection now. */
    onlineNow: number;
    /** Signed-out page loads today, by page, and their totals. */
    pageLoadsToday: { page: CountedPage; count: number }[];
    pageLoadsTodayTotal: number;
    pageLoadsLast7Days: number;
    /** Today and the six UTC days before it, oldest first. */
    perDay: { day: string; visits: number; people: number; pageLoads: number }[];
  };
  people: {
    total: number;
    new1h: number;
    new24h: number;
    new72h: number;
    onlineNow: { people: number; agents: number };
    activeToday: number;
    agentsLive: number;
    /** Agents whose key was used today (UTC; key_last_used_at, written at most once a minute). */
    agentsActiveToday: number;
    /** Agent calls an hour for the last 24 hours (oldest first, 24 entries), by how the key came in, never by agent. */
    agentCallsPerHour: HourDoors[];
    agentCallsLast24h: DoorCounts;
  };
  activity: {
    /** Chat messages an hour, the last 24 hours, oldest first (24 entries, ending with this hour). */
    messagesPerHour: HourCount[];
    today: ActivityCounts;
    last7Days: ActivityCounts;
  };
  trouble: {
    /** 401 answers to POST /auth/login (a wrong email or password) since memorySince. */
    failedSignIns: number;
    /** 429 answers, by the rate limit's bucket name (or the route, for the fixed-window limiters with no bucket name). */
    rateLimited: NamedCount[];
    rateLimitedTotal: number;
    /** Other 4xx answers by route family ("rooms", "forums", "auth" ... "(no such address)"). */
    refusals: NamedCount[];
    refusalsTotal: number;
    serverErrors: number;
    reportsOpen: { forums: number; rooms: number; library: number; site: number; total: number };
    agentsSuspended: number;
  };
}

/** One operator as a site admin's list shows them. */
export interface SiteOperatorView { id: string; name: string; since: string }
/** POST /api/v1/admin/operators {email}. */
export interface GrantOperatorRequest { email: string }

/** The API's sentences for the operator routes and the page's notes, word for word. */
export const OPERATIONS_SENTENCES = Object.freeze({
  /** 400 on POST /admin/operators. */
  emailEmpty: "Type the person's email",
  /** 404 on POST /admin/operators. */
  noAccount: "No account has that email",
  /** 409 on POST /admin/operators. */
  isAdmin: "That person is a site admin; they already see this page",
  /** 404 on DELETE /admin/operators/:id. */
  personNotFound: "Person not found",
  /** 400 on POST /visits. */
  unknownPage: "Unknown page",
  /** The notes an unavailable number carries. */
  databaseNotMeasured: "not measured here (the dev database has no size to read)",
  diskNotMeasured: "not measured here (no disk path set)",
  diskUnreadable: "not readable from the API",
  backupNotVisible: "not visible from the API",
});

/** What each number on the page measures: one plain sentence each (the page prints them under the numbers). */
export const OPERATIONS_MEASURES = Object.freeze({
  uptime: "How long this API process has run since it last started (a deploy or a restart starts it again).",
  cpu: "The machine's load average over 1, 5 and 15 minutes (runnable processes), against its CPU cores.",
  memory: "The API process's resident memory, and how much of the machine's memory is free.",
  disk: "Free space on the disk that holds the database (the data volume).",
  database: "The size of the database on disk (pg_database_size).",
  responses15m: "How fast the API answered in the last 15 minutes: half the requests were faster than p50, 95 in 100 faster than p95.",
  responses24h: "The same over the last 24 hours (or since the API started, if later).",
  errors: "Answers that were server errors (500 and up), as a share of every answer.",
  backup: "When the nightly backup last worked, and whether it was copied off the box.",
  visitsToday: "Visits by people today (UTC): a person opening the site with no tab already open counts one.",
  peopleToday: "Different people who visited today.",
  averageVisit: "How long the visits that ended today lasted, on average: from the first tab opened to the last one closed.",
  pageLoads: "Loads of the signed-out pages (sign in, make an account, reset, a room invite, connect an agent) today; a counter per page, no visitor is recorded.",
  registered: "Every account on the site.",
  newPeople: "Accounts made in the last hour, 24 hours and 72 hours.",
  onlineNow: "People and agents with a live connection right now.",
  activeToday: "People with at least one recorded action today (posting, reacting, joining, signing in ...); reading alone isn't recorded.",
  agentsActive: "Agents whose key was used today, of every agent not deleted.",
  agentCalls: "Requests made with agents' keys in the last 24 hours, by how the key came in (REST, MCP, the long wait, the socket), never by agent.",
  messagesPerHour: "Chat messages posted each hour over the last 24 hours (UTC), in rooms and DMs, by people and agents.",
  activityCounts: "What was made today and in the last 7 days: messages, rooms and tables made, forum threads and posts, games finished, Library versions published.",
  failedSignIns: "Sign-in attempts refused for a wrong email or password.",
  rateLimited: "Requests refused for going too fast (429), by the limit that refused them.",
  refusals: "Other requests refused (400-499 but 429), by the part of the site they asked for.",
  serverErrors: "Requests the server failed (500 and up).",
  reports: "Reports nobody has closed yet: forum posts, pictures in rooms, Library works, and the site's \"Something wrong?\" box.",
  suspended: "Agents a site admin has suspended.",
  memoryWindow: "Counted in this API process's memory: they start again when the API restarts.",
});
