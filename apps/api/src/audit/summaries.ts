// What: ten-minute audit summary rows for agents (PHASE2-SPEC A5b): `agent.read` (agent, room, IP), `agent.denied`
// (agent, room, status), `agent.auth.failed` (a wrong secret on a real key prefix, IP) and `agent.rate_limited` (agent,
// room, 429; the data model lists it and A5a left it here). Counted in memory per ten-minute window, written as one
// audit_log row per distinct key with `count` when the window has ended (a timer every minute, and on app close).
// Plus the onResponse hook (summaryHook) that does the counting for every agent request, wherever it was answered.
// Why: a row per read or per refusal would let one looping agent fill the audit log; a count per ten minutes still
// shows an owner or a room's mods that an agent is reading, being refused, or that someone is guessing its key.
// How to tell it works: audit/summaries.test.ts (the class against an injected clock; the hook through the app).
// Repair (2026-12-02): per-agent budgets per window (SUMMARY_KEYS_PER_AGENT, SUMMARY_IPS_PER_AGENT) so one agent can't
// fill the shared cap or flood a room's audit with one row per address; the chunks of a flush in one transaction; a
// correct key from outside allowed_cidrs counted as agent.auth.failed; a suspended key's 429 as agent.rate_limited.
// What makes it stale: a second API process (each process writes its own rows for the same window: still correct
// counts, split across rows), A6 (one POST /mcp is one request here, so a tool's 404 inside a 200 is not seen: A6's
// tool() wrapper must call record() itself), A4a (decided 2026-12-02: an upgrade is one request, refused ones counted here, one that opens recorded by live/hub.ts; frames are not counted),
// many more agents than SUMMARY_MAX_KEYS / SUMMARY_KEYS_PER_AGENT (400) active in one window.
import type { FastifyInstance, FastifyRequest } from "fastify";
import fp from "fastify-plugin";
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { auditLog, roomAgentState, roomMembers } from "../db/schema.js";
import { canonId, isUuid } from "../core/common.js";
import { authRefusals } from "../agents/auth.js";

export const SUMMARY_WINDOW_MS = 10 * 60_000;
/** Distinct keys held at once, across windows; past it new keys are dropped (and counted in `dropped`). */
export const SUMMARY_MAX_KEYS = 20_000;
/**
 * Repair (2026-12-02): distinct keys one agent may hold in one window. Past it, a new key folds into that agent's row
 * with no room and no address for the same action and status, so one agent probing random room ids (a suspended key, or
 * a live one collecting 404s and 429s) can't fill SUMMARY_MAX_KEYS and blind the summaries of every other agent.
 */
export const SUMMARY_KEYS_PER_AGENT = 50;
/**
 * Repair (2026-12-02): distinct addresses kept per agent per window. Later addresses are counted with no IP, so an agent
 * behind a NAT pool or a rotating IPv6 range writes at most this many + 1 rows per room, action and window, not one per
 * address (a room's audit hides the IP, so those rows would look like repeats).
 */
export const SUMMARY_IPS_PER_AGENT = 8;
/** How often the app's timer looks for ended windows. */
export const SUMMARY_FLUSH_EVERY_MS = 60_000;

export type SummaryAction = "agent.read" | "agent.denied" | "agent.auth.failed" | "agent.rate_limited";

/**
 * Test crew run 3 (UX 32): answers that are an instruction to try again, not a refusal, and so no summary row: the wait's
 * 403 "your rooms or permissions changed; wait again" (it counted as a denial, so an owner's own unmute read as the agent
 * being denied) and its 429 "a newer wait replaced this one". Marked by chat/wait.ts.
 */
export const notCounted = new WeakSet<object>();

interface Counted {
  action: SummaryAction;
  agentId: string;
  roomId: string | null;
  ip: string | null;
  status: number | null;
  count: number;
}

const keyOf = (c: Omit<Counted, "count">) => [c.action, c.agentId, c.roomId ?? "", c.ip ?? "", c.status ?? ""].join("|");

interface Window {
  counts: Map<string, Counted>;
  /** Per agent in this window: keys it holds, and the addresses kept for it (the budgets above). */
  agents: Map<string, { keys: number; ips: Set<string> }>;
}

export class AuditSummaries {
  private readonly now: () => number;
  private readonly maxKeys: number;
  private readonly keysPerAgent: number;
  private readonly ipsPerAgent: number;
  /** window start (ms) -> its counts */
  private readonly windows = new Map<number, Window>();
  /** Window starts a flush has taken and is writing -> how many flushes (oldestHeld counts them as held). */
  private readonly writing = new Map<number, number>();
  private held = 0;
  /** Keys refused because SUMMARY_MAX_KEYS was reached (logged at the next flush, then reset). */
  dropped = 0;

  constructor(opts: { now?: () => number; maxKeys?: number; keysPerAgent?: number; ipsPerAgent?: number } = {}) {
    this.now = opts.now ?? Date.now;
    this.maxKeys = opts.maxKeys ?? SUMMARY_MAX_KEYS;
    this.keysPerAgent = opts.keysPerAgent ?? SUMMARY_KEYS_PER_AGENT;
    this.ipsPerAgent = opts.ipsPerAgent ?? SUMMARY_IPS_PER_AGENT;
  }

  /** Count one occurrence in the current window. Never throws, never touches the database. */
  record(action: SummaryAction, agentId: string, what: { roomId?: string | null; ip?: string | null; status?: number | null } = {}) {
    const start = Math.floor(this.now() / SUMMARY_WINDOW_MS) * SUMMARY_WINDOW_MS;
    this.add(start, { action, agentId, roomId: what.roomId ?? null, ip: what.ip ?? null, status: what.status ?? null, count: 1 });
  }

  private add(start: number, c: Counted) {
    let w = this.windows.get(start);
    if (!w) this.windows.set(start, (w = { counts: new Map(), agents: new Map() }));
    let a = w.agents.get(c.agentId);
    if (!a) w.agents.set(c.agentId, (a = { keys: 0, ips: new Set() }));
    let placed = c;
    // Past the agent's address budget a new address is counted without it.
    if (placed.ip !== null && !a.ips.has(placed.ip) && a.ips.size >= this.ipsPerAgent) placed = { ...placed, ip: null };
    let k = keyOf(placed);
    // Past the agent's key budget a new key folds into its roomless, addressless row for this action and status.
    if (!w.counts.has(k) && a.keys >= this.keysPerAgent) {
      placed = { ...placed, roomId: null, ip: null };
      k = keyOf(placed);
    }
    const had = w.counts.get(k);
    if (had) {
      had.count += c.count;
      return;
    }
    if (this.held >= this.maxKeys) {
      this.dropped += c.count;
      return;
    }
    w.counts.set(k, { ...placed, count: c.count });
    this.held++;
    a.keys++;
    if (placed.ip !== null) a.ips.add(placed.ip);
  }

  /** Distinct keys held (memory tests). */
  size(): number {
    return this.held;
  }

  /**
   * The start (ms) of the oldest window still held, or null: its rows will be written with `at` = that start, so the
   * audit sealer (audit/chain.ts) never seals past it (2026-12-22, docs/AUDIT-CHAIN-SPEC.md section 4). A window
   * flush() has taken and is still writing counts as held (review 2026-12-22): without that, a seal tick during the
   * retried write of a window older than SEAL_LAG_MS (after a database outage) sealed past it, and its rows then
   * committed inside a sealed range: a permanent false BROKEN.
   */
  oldestHeld(): number | null {
    let oldest: number | null = null;
    for (const start of [...this.windows.keys(), ...this.writing.keys()]) if (oldest === null || start < oldest) oldest = start;
    return oldest;
  }

  /**
   * Write every window that has ended (or every window, `all`, at app close) as audit rows, `at` = the window's start.
   * The windows are taken out before the write, so two flushes never write one twice; a failed write puts them back
   * (not at close). The 500-row chunks go in one transaction (repair 2026-12-02): before, a failure on a later chunk put
   * back counts an earlier chunk had already committed, and the retry wrote them twice. Returns the rows written.
   *
   * A denial's room is kept only where the agent is in that room or the room has a standing for it (room_agent_state):
   * an agent probing room ids it was never in must not write rows into strangers' room audits. Read rows keep theirs (a
   * 2xx read means it was a member).
   */
  async flush(db: Db, opts: { all?: boolean; log?: { warn: (o: object, m: string) => void } } = {}): Promise<number> {
    const cutoff = Math.floor(this.now() / SUMMARY_WINDOW_MS) * SUMMARY_WINDOW_MS;
    const taken: [number, Counted[]][] = [];
    for (const [start, w] of this.windows) {
      if (!opts.all && start >= cutoff) continue;
      taken.push([start, [...w.counts.values()]]);
      this.held -= w.counts.size;
      this.windows.delete(start);
      // Marked as being written in the same step it leaves `windows`, so oldestHeld never misses it.
      this.writing.set(start, (this.writing.get(start) ?? 0) + 1);
    }
    if (this.dropped && opts.log) opts.log.warn({ dropped: this.dropped }, "audit summaries: keys dropped at the cap");
    this.dropped = 0;
    if (!taken.length) return 0;
    try {
      const rows = await this.placeRooms(db, taken);
      await db.transaction(async (tx) => {
        for (let i = 0; i < rows.length; i += 500) await tx.insert(auditLog).values(rows.slice(i, i + 500));
      });
      return rows.length;
    } catch (err) {
      // Put back first; the finally below unmarks after, so there is no moment a failed window is neither.
      if (!opts.all) for (const [start, list] of taken) for (const c of list) this.add(start, c);
      throw err;
    } finally {
      // After the commit (or the put-back): the rows are in the table, or the window is held again.
      for (const [start] of taken) {
        const n = (this.writing.get(start) ?? 1) - 1;
        if (n > 0) this.writing.set(start, n);
        else this.writing.delete(start);
      }
    }
  }

  private async placeRooms(db: Db, taken: [number, Counted[]][]) {
    const asked = new Map<string, Set<string>>(); // agentId -> rooms named by a denial
    for (const [, list] of taken) {
      for (const c of list) {
        if (c.action === "agent.read" || !c.roomId) continue;
        if (!asked.has(c.agentId)) asked.set(c.agentId, new Set());
        asked.get(c.agentId)!.add(c.roomId);
      }
    }
    const known = new Set<string>();
    if (asked.size) {
      const ids = [...asked.keys()];
      const [members, standings] = await Promise.all([
        db.select({ roomId: roomMembers.roomId, agentId: roomMembers.memberId }).from(roomMembers)
          .where(and(eq(roomMembers.memberType, "agent"), inArray(roomMembers.memberId, ids))),
        db.select({ roomId: roomAgentState.roomId, agentId: roomAgentState.agentId }).from(roomAgentState)
          .where(inArray(roomAgentState.agentId, ids)),
      ]);
      for (const r of [...members, ...standings]) known.add(`${r.agentId}|${r.roomId}`);
    }
    const out: (typeof auditLog.$inferInsert)[] = [];
    for (const [start, list] of taken) {
      const merged = new Map<string, Counted>();
      for (const c of list) {
        const placed = c.action !== "agent.read" && c.roomId && !known.has(`${c.agentId}|${c.roomId}`) ? { ...c, roomId: null } : c;
        const k = keyOf(placed);
        const had = merged.get(k);
        if (had) had.count += placed.count;
        else merged.set(k, { ...placed });
      }
      for (const c of merged.values()) {
        out.push({
          actorType: "agent", actorId: c.agentId, action: c.action, roomId: c.roomId, target: `agent:${c.agentId}`,
          ip: c.ip, status: c.status, count: c.count, at: new Date(start),
        });
      }
    }
    return out;
  }
}

/** The room a request names: `:id` on a /rooms/:id... route (canonical), else none. */
function roomOf(req: FastifyRequest): string | null {
  const url = req.routeOptions.url ?? "";
  if (!url.startsWith("/api/v1/rooms/:id")) return null;
  const id = canonId((req.params as { id?: unknown } | undefined)?.id);
  return isUuid(id) ? id : null;
}

/**
 * The one rule for an agent's answered call (REST's onResponse hook below and mcp/routes.ts's tool() wrapper, whose
 * calls all ride one POST answered 200): a 2xx read is agent.read (room, address); a 403 or 404 agent.denied; a 429
 * agent.rate_limited. Anything else (a 2xx write, a 400, a 5xx) is no summary row.
 */
export function recordAgentOutcome(
  summaries: AuditSummaries, agentId: string, o: { read: boolean; status: number; roomId: string | null; ip: string },
): void {
  if (o.status >= 200 && o.status < 300) {
    if (o.read) summaries.record("agent.read", agentId, { roomId: o.roomId, ip: o.ip });
  } else if (o.status === 403 || o.status === 404) summaries.record("agent.denied", agentId, { roomId: o.roomId, status: o.status });
  else if (o.status === 429) summaries.record("agent.rate_limited", agentId, { roomId: o.roomId, status: o.status });
}

/**
 * Counts every agent request as it is answered (onResponse, so whichever hook, handler or error handler answered):
 * a 2xx GET is a read; a 403 or 404 a denial; a 429 after the key was accepted is rate_limited. Before the key is
 * accepted there is no actor: agents/auth.ts marks a wrong secret on a real prefix (auth.failed, with the IP) and a
 * suspended key's 403 (a denial, so an admin sees a suspended agent still knocking) in `authRefusals`.
 * Writes nothing itself; the timer flushes. Wrapped in fastify-plugin so the hook covers every route.
 */
async function summaryPlugin(app: FastifyInstance, opts: { db: Db; summaries: AuditSummaries; flushEveryMs?: number }) {
  const { db, summaries } = opts;
  app.addHook("onResponse", async (req, reply) => {
    const code = reply.statusCode;
    const refused = authRefusals.get(req);
    if (refused) {
      // A wrong secret, or (repair) the right key from outside the agent's allowed_cidrs: someone is trying its key.
      if (refused.why !== "suspended") summaries.record("agent.auth.failed", refused.agentId, { ip: req.ip });
      // A suspended key over its calls (repair: they count) is 429, else 403.
      else if (code === 429) summaries.record("agent.rate_limited", refused.agentId, { roomId: roomOf(req), status: code });
      else summaries.record("agent.denied", refused.agentId, { roomId: roomOf(req), status: code });
      return;
    }
    if (req.actor?.type !== "agent" || notCounted.has(req)) return;
    recordAgentOutcome(summaries, req.actor.id, { read: req.method === "GET", status: code, roomId: roomOf(req), ip: req.ip });
  });
  // Outside review 2026-12-02, M22: the timer's flush in flight is kept, so app close waits for it before its own final
  // flush (and before the database closes): a tick that had taken the ended windows and was still writing them at a stop
  // lost them when the database went. One tick at a time, too: a slow write is never joined by a second.
  let inFlight: Promise<unknown> | undefined;
  const tick = () => {
    if (inFlight) return;
    inFlight = summaries.flush(db, { log: app.log })
      .catch((err) => app.log.error({ err }, "audit summaries flush failed"))
      .finally(() => { inFlight = undefined; });
  };
  const timer = setInterval(tick, opts.flushEveryMs ?? SUMMARY_FLUSH_EVERY_MS);
  timer.unref();
  app.addHook("onClose", async () => {
    clearInterval(timer);
    await inFlight;
    await summaries.flush(db, { all: true, log: app.log }).catch((err) => app.log.error({ err }, "audit summaries final flush failed"));
  });
}

export const auditSummaryPlugin = fp(summaryPlugin, { name: "commons-audit-summaries" });
