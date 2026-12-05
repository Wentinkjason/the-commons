// What: the OPERATIONS ring buffer (ops/ring.ts) on its own, on hand-set times: the 15-minute and 24-hour windows,
// percentiles on the fixed scale, the 5xx share, refusals by route family (from the route's pattern), 429s by bucket
// name (or by route when no bucket named it), failed sign-ins, agents' calls by door per hour, the health checks left
// out, the long waits left out of the times, and slots reused after a gap.
// Why: the numbers the owner reads for "server load" and "trouble"; they must count what they say and stay bounded.
// How to tell it works: `npm test -w apps/api -- ops/ring`.
// What makes it stale: a new long-lived route (UNTIMED), a new agent door.
import { describe, expect, it } from "vitest";
import { OPS_TIME_STEPS_MS } from "@commons/shared";
import { doorOf, NO_ROUTE, percentile, RequestStats, routeFamily, stepOf, type RequestOutcome } from "./ring.js";

const T0 = Date.parse("2026-12-10T12:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const ok = (at: number, ms: number, more: Partial<RequestOutcome> = {}): RequestOutcome => ({ at, ms, status: 200, method: "GET", route: "/api/v1/rooms/:id", ...more });

describe("the ring buffer's rules", () => {
  it("route families come from the pattern; doors from the route", () => {
    expect(routeFamily("/api/v1/rooms/:id/messages")).toBe("rooms");
    expect(routeFamily("/api/v1/admin/operations")).toBe("admin");
    expect(routeFamily("/mcp")).toBe("mcp");
    expect(routeFamily("/mcp/server-card")).toBe("mcp");
    expect(routeFamily("/ws")).toBe("ws");
    expect(routeFamily("/robots.txt")).toBe("documents");
    expect(routeFamily(undefined)).toBe(NO_ROUTE);
    expect(doorOf("/api/v1/messages/wait")).toBe("wait");
    expect(doorOf("/ws")).toBe("socket");
    expect(doorOf("/mcp")).toBe("mcp");
    expect(doorOf("/api/v1/rooms/:id/messages")).toBe("rest");
  });

  it("percentiles are the upper edge of the step that holds them", () => {
    expect(stepOf(0)).toBe(0);
    expect(stepOf(1)).toBe(0);
    expect(stepOf(1.5)).toBe(1);
    expect(stepOf(999_999)).toBe(OPS_TIME_STEPS_MS.length - 1);
    const hist = new Array(OPS_TIME_STEPS_MS.length).fill(0);
    expect(percentile(hist, 0.5)).toBeNull();
    hist[stepOf(3)] = 90; // 90 requests at 3 ms (step "5")
    hist[stepOf(300)] = 10; // 10 at 300 ms (step "400")
    expect(percentile(hist, 0.5)).toBe(5);
    expect(percentile(hist, 0.95)).toBe(400);
  });
});

describe("RequestStats", () => {
  it("windows: 15 minutes and 24 hours; times, errors, refusals, 429s, sign-ins and doors", () => {
    const r = new RequestStats();
    // 20 minutes ago (outside 15 min, inside 24 h): 10 slow requests.
    for (let i = 0; i < 10; i++) r.record(ok(T0 - 20 * MIN, 900));
    // Now: 18 fast, 2 server errors.
    for (let i = 0; i < 18; i++) r.record(ok(T0, 4));
    r.record(ok(T0, 30, { status: 500 }));
    r.record(ok(T0, 30, { status: 503 }));
    // Refusals by family, a 404 that matched no route, and 429s by bucket and by route.
    r.record(ok(T0, 2, { status: 404, route: "/api/v1/rooms/:id" }));
    r.record(ok(T0, 2, { status: 403, route: "/api/v1/forums/t/:tid" }));
    r.record(ok(T0, 2, { status: 404, route: undefined }));
    r.record(ok(T0, 2, { status: 429, bucket: "agent.calls.min" }));
    r.record(ok(T0, 2, { status: 429, bucket: "agent.calls.min" }));
    r.record(ok(T0, 2, { status: 429, method: "POST", route: "/api/v1/auth/signup" }));
    // Failed sign-ins: 401 on POST /auth/login only.
    r.record(ok(T0, 50, { status: 401, method: "POST", route: "/api/v1/auth/login" }));
    r.record(ok(T0, 50, { status: 401, method: "GET", route: "/api/v1/me" }));
    // Agents: REST, MCP, a long wait (not timed), the socket (not timed).
    r.record(ok(T0, 3, { door: "rest" }));
    r.record(ok(T0, 3, { door: "mcp", route: "/mcp", method: "POST" }));
    r.record(ok(T0, 25_000, { door: "wait", route: "/api/v1/messages/wait" }));
    r.record(ok(T0, 1, { door: "socket", route: "/ws", status: 101 }));
    // Health checks are never counted.
    r.record(ok(T0, 1, { route: "/api/v1/health" }));
    r.record(ok(T0, 1, { route: "/api/v1/ready" }));

    const s = r.summary(T0 + 30_000);
    const now15 = 18 + 2 + 3 + 3 + 2 + 4; // every request now: 32
    expect(s.last15m.requests).toBe(now15);
    expect(s.last15m.timed).toBe(now15 - 3); // the wait, /mcp and the socket's upgrade aren't timed
    expect(s.last15m.p50Ms).toBe(5);
    expect(s.last15m.errors5xx).toBe(2);
    expect(s.last15m.errorShare).toBeCloseTo(2 / now15, 4);
    expect(s.last24h.requests).toBe(now15 + 10);
    expect(s.last24h.p95Ms).toBe(1000); // the 10 slow ones (900 ms, step "1000") are 24% of the day
    expect(s.serverErrors).toBe(2);
    expect(s.failedSignIns).toBe(1);
    expect(s.rateLimited).toEqual([{ name: "agent.calls.min", count: 2 }, { name: "POST /api/v1/auth/signup", count: 1 }]);
    expect(s.rateLimitedTotal).toBe(3);
    // The two 401s are refusals too (auth, me); 429s are never in this list.
    expect(s.refusals).toHaveLength(5);
    expect(s.refusals).toEqual(expect.arrayContaining([
      { name: "rooms", count: 1 }, { name: "forums", count: 1 }, { name: NO_ROUTE, count: 1 }, { name: "auth", count: 1 }, { name: "me", count: 1 },
    ]));
    expect(s.refusalsTotal).toBe(5);
    expect(s.agentCallsLast24h).toEqual({ rest: 1, mcp: 1, wait: 1, socket: 1 });
    expect(s.agentCallsPerHour).toHaveLength(24);
    expect(s.agentCallsPerHour[23]).toEqual({ hour: "2026-12-10T12:00:00.000Z", rest: 1, mcp: 1, wait: 1, socket: 1 });
    expect(s.agentCallsPerHour[0].hour).toBe("2026-12-09T13:00:00.000Z");
  });

  it("an empty window says null, not zero; old slots fall out and are reused after a gap", () => {
    const r = new RequestStats();
    expect(r.summary(T0).last15m).toEqual({ requests: 0, timed: 0, p50Ms: null, p95Ms: null, errors5xx: 0, errorShare: null });
    r.record(ok(T0, 4, { status: 500 }));
    expect(r.summary(T0 + 16 * MIN).last15m.requests).toBe(0);
    expect(r.summary(T0 + 16 * MIN).last24h.requests).toBe(1);
    expect(r.summary(T0 + 25 * HOUR).last24h.requests).toBe(0);
    // A day and an hour later the same ring slots hold the new period only.
    r.record(ok(T0 + 25 * HOUR, 4));
    const s = r.summary(T0 + 25 * HOUR);
    expect(s.last24h).toMatchObject({ requests: 1, errors5xx: 0 });
    expect(s.last15m).toMatchObject({ requests: 1, errors5xx: 0 });
  });

  it("holds at most 85 slots whatever the traffic (60 minutes, 25 hours)", () => {
    const r = new RequestStats();
    for (let i = 0; i < 3 * 24 * 60; i++) r.record(ok(T0 + i * MIN, 4)); // three days, one a minute
    const inner = r as unknown as { minutes: unknown[]; hours: unknown[] };
    expect(inner.minutes.filter(Boolean).length).toBeLessThanOrEqual(60);
    expect(inner.hours.filter(Boolean).length).toBeLessThanOrEqual(25);
    expect(r.summary(T0 + (3 * 24 * 60 - 1) * MIN).last24h.requests).toBeLessThanOrEqual(24 * 60);
  });
});
