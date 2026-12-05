// What: OPERATIONS in the in-browser mock (ticket d-20261205-082529): seeded numbers for every section (the site
// numbers are mock-numbers.ts's seededNumbers), as the API sends them; the operator grant over the people the mock knows
// by email (Sam starts as an operator); POST /visits counts nothing. The mock's Jason is a site admin; anyone else, an
// operator included, gets the API's 404 on the operator routes, and only an admin or an operator reads the page.
// Why: "Mock mode follows the rules": /admin/numbers must draw on the mock as on the real API.
// How to tell it works: api/operations.test.ts ("the mock"); e2e/admin-numbers.mjs's mock pass.
// What makes it stale: SiteOperations (packages/shared operations.ts) changing shape.
import {
  COUNTED_PAGES, OPERATIONS_SENTENCES as S, type CountedPage, type Me, type SiteOperations, type SiteOperatorView,
} from "@commons/shared";
import { ApiRequestError } from "./errors";
import type { OperationsApi } from "./operations";
import { seededNumbers } from "./mock-numbers";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** Seeds, oldest first: messages an hour (24), agent calls an hour by REST and MCP (24 each), visits a day (7). */
const MSGS = [0, 0, 1, 0, 0, 0, 0, 0, 2, 4, 6, 3, 5, 9, 7, 4, 2, 6, 8, 5, 3, 2, 1, 4];
const REST = [12, 8, 4, 2, 0, 0, 0, 3, 10, 22, 30, 18, 25, 40, 33, 20, 15, 28, 36, 24, 12, 9, 6, 14];
const MCP = [0, 0, 0, 0, 0, 0, 0, 0, 2, 6, 9, 4, 7, 12, 10, 5, 3, 8, 11, 6, 2, 1, 0, 3];
const VISITS = [6, 9, 4, 11, 8, 7, 5];
const PEOPLE_DAY = [4, 5, 3, 6, 5, 4, 3];
const LOADS = [10, 14, 6, 17, 9, 12, 8];

/** The seeded answer as of `now` (hours end with now's hour, days with now's UTC day). */
export function seededOperations(now = Date.now(), started = now - (3 * DAY + 4 * HOUR + 12 * 60_000)): SiteOperations {
  const hourStart = Math.floor(now / HOUR) * HOUR;
  const dayStart = Math.floor(now / DAY) * DAY;
  const hours = Array.from({ length: 24 }, (_, i) => new Date(hourStart - (23 - i) * HOUR).toISOString());
  const days = Array.from({ length: 7 }, (_, i) => new Date(dayStart - (6 - i) * DAY).toISOString().slice(0, 10));
  const pages: Record<CountedPage, number> = { signin: 5, signup: 2, reset: 0, invite: 1, connect: 0 };
  const sum = (xs: number[]) => xs.reduce((s, v) => s + v, 0);
  return {
    asOf: new Date(now).toISOString(),
    days: "UTC",
    processStartedAt: new Date(started).toISOString(),
    memorySince: new Date(Math.max(started, now - DAY)).toISOString(),
    numbers: seededNumbers(now),
    server: {
      uptimeSec: Math.floor((now - started) / 1000),
      cpu: { load1: 0.42, load5: 0.31, load15: 0.27, cores: 2, measured: true },
      memory: { rssBytes: 182 * 1024 ** 2, heapUsedBytes: 96 * 1024 ** 2, machineFreeBytes: 1.3 * 1024 ** 3, machineTotalBytes: 3.8 * 1024 ** 3 },
      disk: { freeBytes: 31.4 * 1024 ** 3, usedPercent: 21.5 },
      database: { bytes: 48 * 1024 ** 2 },
      responses: {
        last15m: { requests: 412, timed: 380, p50Ms: 5, p95Ms: 50, errors5xx: 0, errorShare: 0 },
        last24h: { requests: 18_204, timed: 16_950, p50Ms: 5, p95Ms: 75, errors5xx: 3, errorShare: 0.0002 },
      },
      backup: { lastOkAt: new Date(dayStart + 3 * HOUR + 17 * 60_000).toISOString(), offBox: "copied", failedAt: null, failure: null, source: "markers" },
    },
    visitors: {
      visitsToday: VISITS[6], peopleToday: PEOPLE_DAY[6], peopleTodayAtLeast: false, averageVisitSec: 23 * 60 + 40, visitsEndedToday: 4, onlineNow: 3,
      pageLoadsToday: COUNTED_PAGES.map((page) => ({ page, count: pages[page] })),
      pageLoadsTodayTotal: sum(Object.values(pages)),
      pageLoadsLast7Days: sum(LOADS),
      perDay: days.map((day, i) => ({ day, visits: VISITS[i], people: PEOPLE_DAY[i], pageLoads: LOADS[i] })),
    },
    people: {
      total: 14, new1h: 0, new24h: 1, new72h: 3, onlineNow: { people: 3, agents: 2 }, activeToday: 5, agentsLive: 5, agentsActiveToday: 2,
      agentCallsPerHour: hours.map((hour, i) => ({ hour, rest: REST[i], mcp: MCP[i], wait: i >= 8 ? 2 : 0, socket: 0 })),
      agentCallsLast24h: { rest: sum(REST), mcp: sum(MCP), wait: 32, socket: 0 },
    },
    activity: {
      messagesPerHour: hours.map((hour, i) => ({ hour, count: MSGS[i] })),
      today: { messages: 14, roomsMade: 0, tablesMade: 1, forumThreads: 1, forumPosts: 4, gamesFinished: 1, worksPublished: 0 },
      last7Days: { messages: 109, roomsMade: 4, tablesMade: 1, forumThreads: 5, forumPosts: 23, gamesFinished: 3, worksPublished: 2 },
    },
    trouble: {
      failedSignIns: 3,
      rateLimited: [{ name: "agent.calls", count: 2 }, { name: "POST /api/v1/auth/login", count: 1 }],
      rateLimitedTotal: 3,
      refusals: [{ name: "rooms", count: 7 }, { name: "(no such address)", count: 4 }, { name: "auth", count: 3 }, { name: "forums", count: 1 }],
      refusalsTotal: 15,
      serverErrors: 3,
      reportsOpen: { forums: 1, rooms: 0, library: 0, site: 0, total: 1 },
      agentsSuspended: 1,
    },
  };
}

export interface MockOperationsDeps {
  me: () => Me;
  /** The people the mock knows by email (lowercase), for a grant. */
  people: () => { id: string; name: string; email: string }[];
  requireSession: () => void;
  wait: (ms?: number) => Promise<void>;
  now?: () => number;
}

export function mockOperations(deps: MockOperationsDeps): OperationsApi {
  const now = () => deps.now?.() ?? Date.now();
  let operators: SiteOperatorView[] = [{ id: "u_sam", name: "Sam", since: new Date(now() - 2 * DAY).toISOString() }];
  const adminOnly = () => {
    deps.requireSession();
    if (!deps.me().isSiteAdmin) throw new ApiRequestError(404, "Not found");
  };
  return {
    async siteOperations() {
      await deps.wait();
      deps.requireSession();
      const me = deps.me();
      if (!me.isSiteAdmin && !me.isSiteOperator) throw new ApiRequestError(404, "Not found");
      return seededOperations(now());
    },
    async listOperators() {
      await deps.wait();
      adminOnly();
      return operators.map((o) => ({ ...o }));
    },
    async grantOperator(email) {
      await deps.wait();
      adminOnly();
      const e = email.trim().toLowerCase();
      if (!e) throw new ApiRequestError(400, S.emailEmpty);
      const who = deps.people().find((p) => p.email === e);
      if (!who) throw new ApiRequestError(404, S.noAccount);
      if (who.id === deps.me().id) throw new ApiRequestError(409, S.isAdmin);
      const had = operators.find((o) => o.id === who.id);
      if (had) return { ...had };
      const made = { id: who.id, name: who.name, since: new Date(now()).toISOString() };
      operators = [...operators, made];
      return { ...made };
    },
    async revokeOperator(id) {
      await deps.wait();
      adminOnly();
      if (!deps.people().some((p) => p.id === id)) throw new ApiRequestError(404, S.personNotFound);
      operators = operators.filter((o) => o.id !== id);
    },
    async countPageLoad() { /* the mock counts nothing */ },
  };
}
