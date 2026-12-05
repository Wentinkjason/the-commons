// What: the API's request counts for OPERATIONS (ticket d-20261205-082529): a small in-process ring buffer fed by one
// onResponse hook (ops/routes.ts opsHooksPlugin). Two rings of fixed slots on the app clock: 60 one-minute slots (the
// last 15 minutes' times) and 25 one-hour slots (the last 24 hours). Each slot holds counts and a histogram of response
// times on a fixed scale (OPS_TIME_STEPS_MS), 5xx answers, 4xx answers by route family, 429s by rate-limit bucket,
// failed sign-ins, and agents' calls by how the key came in. Nothing per request is kept and nothing per person or agent:
// a slot is numbers keyed by fixed labels (a route family comes from the route's PATTERN, "/api/v1/rooms/:id/...", never
// the URL, so no id lands in it).
// Why: Jason's "everything you would need to operate the website": server load and how the API is answering, failed
// sign-ins, rate-limit hits and refusals. Bounded memory (85 slots, each a 20-bin histogram and a few small maps whose
// keys are route patterns and bucket names: finite) and no log rows.
// How to tell it works: ops/ring.test.ts (windows on an injected clock, percentiles, the family and door rules, slots
// reused after a gap); ops/operations.test.ts through the app.
// What makes it stale: a second API process (each counts its own), a new long-lived route that should be left out of
// the times (UNTIMED), a new door for agents' keys.
import { OPS_TIME_STEPS_MS, type AgentDoor, type DoorCounts, type NamedCount, type ResponseWindow } from "@commons/shared";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const MINUTE_SLOTS = 60;
const HOUR_SLOTS = 25;

/** Routes whose answer time says nothing about load: a long wait, the socket's upgrade, /mcp (wait_for_messages holds it). */
export const UNTIMED = new Set(["/api/v1/messages/wait", "/ws", "/mcp"]);
/** Never counted at all: the container's health checks (every 10 s, they'd drown the rest). */
export const UNCOUNTED = new Set(["/api/v1/health", "/api/v1/ready"]);
/** A refused request that matched no route. */
export const NO_ROUTE = "(no such address)";
export const SIGN_IN_ROUTE = "/api/v1/auth/login";

/** What one answered request leaves behind: no URL, no id, no address. */
export interface RequestOutcome {
  at: number;
  ms: number;
  status: number;
  method: string;
  /** The route's pattern (req.routeOptions.url), undefined when no route matched. */
  route: string | undefined;
  /** How an agent's key came in, when an agent made the request. */
  door?: AgentDoor;
  /** The rate-limit bucket that refused it (core/limits.ts RateLimitError.bucket), for a 429. */
  bucket?: string;
}

/** The family a route belongs to: "/api/v1/rooms/:id/messages" -> "rooms"; "/mcp" -> "mcp"; no route -> NO_ROUTE. */
export function routeFamily(route: string | undefined): string {
  if (!route) return NO_ROUTE;
  const api = /^\/api\/v1\/([a-z][a-z0-9-]*)/.exec(route);
  if (api) return api[1];
  if (route === "/mcp" || route.startsWith("/mcp/")) return "mcp";
  if (route === "/ws") return "ws";
  return "documents"; // robots.txt, llms.txt, sitemap.xml, /.well-known/*
}

/** How an agent's key came in, from the route: the wait, the socket, /mcp, else REST. */
export function doorOf(route: string | undefined): AgentDoor {
  if (route === "/api/v1/messages/wait") return "wait";
  if (route === "/ws") return "socket";
  if (route === "/mcp" || route?.startsWith("/mcp/")) return "mcp";
  return "rest";
}

/** The step on OPS_TIME_STEPS_MS that holds `ms` (the last step holds everything past it). */
export function stepOf(ms: number): number {
  for (let i = 0; i < OPS_TIME_STEPS_MS.length; i++) if (ms <= OPS_TIME_STEPS_MS[i]) return i;
  return OPS_TIME_STEPS_MS.length - 1;
}

interface Slot {
  start: number;
  requests: number;
  timed: number;
  hist: number[];
  errors5xx: number;
  failedSignIns: number;
  refusals: Map<string, number>;
  limited: Map<string, number>;
  doors: DoorCounts;
}

const emptyDoors = (): DoorCounts => ({ rest: 0, mcp: 0, wait: 0, socket: 0 });
const emptySlot = (start: number): Slot => ({
  start, requests: 0, timed: 0, hist: new Array(OPS_TIME_STEPS_MS.length).fill(0), errors5xx: 0, failedSignIns: 0,
  refusals: new Map(), limited: new Map(), doors: emptyDoors(),
});

const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);

/** The percentile `p` (0..1) of a histogram as its step's upper edge; null with nothing in it. */
export function percentile(hist: readonly number[], p: number): number | null {
  const total = hist.reduce((s, n) => s + n, 0);
  if (!total) return null;
  const want = Math.max(1, Math.ceil(total * p));
  let seen = 0;
  for (let i = 0; i < hist.length; i++) {
    seen += hist[i];
    if (seen >= want) return OPS_TIME_STEPS_MS[i];
  }
  return OPS_TIME_STEPS_MS[OPS_TIME_STEPS_MS.length - 1];
}

/** Sorted biggest first, then by name; at most `max` entries, the rest summed into "(the rest)". */
function ranked(m: Map<string, number>, max = 12): NamedCount[] {
  const all = [...m].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  if (all.length <= max) return all;
  const rest = all.slice(max - 1).reduce((s, e) => s + e.count, 0);
  return [...all.slice(0, max - 1), { name: "(the rest)", count: rest }];
}

export interface RequestSummary {
  last15m: ResponseWindow;
  last24h: ResponseWindow;
  /** The 24 hour slots ending with this hour, oldest first (hour = its start, ISO). */
  agentCallsPerHour: (DoorCounts & { hour: string })[];
  agentCallsLast24h: DoorCounts;
  failedSignIns: number;
  rateLimited: NamedCount[];
  rateLimitedTotal: number;
  refusals: NamedCount[];
  refusalsTotal: number;
  serverErrors: number;
}

/** The ring buffer. `now` is the app clock (the same one every row and the answer's asOf read). */
export class RequestStats {
  private readonly minutes: (Slot | undefined)[] = new Array(MINUTE_SLOTS);
  private readonly hours: (Slot | undefined)[] = new Array(HOUR_SLOTS);

  /** Count one answered request (the onResponse hook). Health checks are skipped. */
  record(o: RequestOutcome): void {
    if (o.route && UNCOUNTED.has(o.route)) return;
    for (const slot of [this.slot(this.minutes, MINUTE, o.at), this.slot(this.hours, HOUR, o.at)]) {
      slot.requests++;
      if (!(o.route && UNTIMED.has(o.route))) {
        slot.timed++;
        slot.hist[stepOf(o.ms)]++;
      }
      if (o.status >= 500) slot.errors5xx++;
      else if (o.status === 429) bump(slot.limited, o.bucket ?? `${o.method} ${o.route ?? NO_ROUTE}`);
      else if (o.status >= 400) bump(slot.refusals, routeFamily(o.route));
      if (o.status === 401 && o.method === "POST" && o.route === SIGN_IN_ROUTE) slot.failedSignIns++;
      if (o.door) slot.doors[o.door]++;
    }
  }

  /** Everything the page shows, as of `now`. */
  summary(now: number): RequestSummary {
    const minuteSlots = this.live(this.minutes, MINUTE, now, 15);
    const hourStart = Math.floor(now / HOUR) * HOUR;
    const hourSlots = this.live(this.hours, HOUR, now, 24);
    const refusals = new Map<string, number>();
    const limited = new Map<string, number>();
    const doors = emptyDoors();
    let failedSignIns = 0;
    let serverErrors = 0;
    for (const s of hourSlots) {
      for (const [k, v] of s.refusals) refusals.set(k, (refusals.get(k) ?? 0) + v);
      for (const [k, v] of s.limited) limited.set(k, (limited.get(k) ?? 0) + v);
      for (const d of Object.keys(doors) as AgentDoor[]) doors[d] += s.doors[d];
      failedSignIns += s.failedSignIns;
      serverErrors += s.errors5xx;
    }
    const perHour = Array.from({ length: 24 }, (_, i) => {
      const start = hourStart - (23 - i) * HOUR;
      const s = hourSlots.find((x) => x.start === start);
      return { hour: new Date(start).toISOString(), ...(s ? { ...s.doors } : emptyDoors()) };
    });
    const sum = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
    return {
      last15m: windowOf(minuteSlots),
      last24h: windowOf(hourSlots),
      agentCallsPerHour: perHour,
      agentCallsLast24h: doors,
      failedSignIns,
      rateLimited: ranked(limited),
      rateLimitedTotal: sum(limited),
      refusals: ranked(refusals),
      refusalsTotal: sum(refusals),
      serverErrors,
    };
  }

  /** The slot for `at` in `ring`, cleared when it last held an older period. A clock that went back reuses it as is. */
  private slot(ring: (Slot | undefined)[], size: number, at: number): Slot {
    const start = Math.floor(at / size) * size;
    const i = Math.floor(at / size) % ring.length;
    const s = ring[i];
    if (s && s.start >= start) return s;
    const fresh = emptySlot(start);
    ring[i] = fresh;
    return fresh;
  }

  /** The slots of the last `count` periods ending with now's. */
  private live(ring: (Slot | undefined)[], size: number, now: number, count: number): Slot[] {
    const newest = Math.floor(now / size) * size;
    const oldest = newest - (count - 1) * size;
    return ring.filter((s): s is Slot => !!s && s.start >= oldest && s.start <= newest);
  }
}

function windowOf(slots: Slot[]): ResponseWindow {
  const hist = new Array(OPS_TIME_STEPS_MS.length).fill(0);
  let requests = 0;
  let timed = 0;
  let errors5xx = 0;
  for (const s of slots) {
    requests += s.requests;
    timed += s.timed;
    errors5xx += s.errors5xx;
    for (let i = 0; i < hist.length; i++) hist[i] += s.hist[i];
  }
  return {
    requests, timed, p50Ms: percentile(hist, 0.5), p95Ms: percentile(hist, 0.95), errors5xx,
    errorShare: requests ? Math.round((errors5xx / requests) * 10000) / 10000 : null,
  };
}
