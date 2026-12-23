// What: key expiry's one notice (2026-12-22, an outside security review): the KeyExpirySweeper finds agent keys whose
// owner-set end is KEY_EXPIRY_NOTICE_DAYS (7) days away or less and not yet passed, and rings the owner's bell once per key
// (`agent.key_expiring`, from the agent, through the one writer notifications/write.ts addressMembers). Its view builder
// is registered here too.
// Why: a key that stops working with no warning takes an agent offline by surprise; a week's notice lets the owner
// rotate first. One notice per key: agents.key_expiry_notice_at is claimed in the notice's own transaction (guarded on
// the key hash, so a key replaced meanwhile gets none), and rotate, revoke and delete clear it with the other key columns
// (agents/keys.ts NO_KEY_COLUMNS), so a new key with an end gets its own. A key already replaced is never noticed: the
// sweep reads only current keys, and a notice whose key has since been replaced or revoked reads `closed`.
// Timing: an unref'd timer on the app's clock every KEY_EXPIRY_SWEEP_MS (BuildAppOptions.keyExpirySweepMs; 0 = no timer:
// tests call sweepOnce()). The hour's grain means a notice lands between 7 days and 7 days minus an hour before the end.
// No email: the bell only (the brief's rule). A suspended agent's key gets no notice while suspended.
// How to tell it works: agents/key-expiry.test.ts ("the owner's notice").
// What makes it stale: a second API process (two sweeps race on the claim's UPDATE: one wins, the other writes nothing),
// a second key per agent, or a notice wanted by email.
import type { FastifyBaseLogger } from "fastify";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { KEY_EXPIRY_NOTICE_DAYS, type NotificationView } from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents } from "../db/schema.js";
import { isUuid, loadAuthors, type Ctx } from "../core/common.js";
import { msOf, stamp } from "../core/clock.js";
import { addressMembers } from "../notifications/write.js";
import { baseView, publishCreated, registerNotificationView, type NotificationRow } from "../notifications/service.js";

export const KEY_EXPIRY_SWEEP_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const BATCH = 200;

/** One pass: a notice for each current key ending within the week and not noticed yet. Returns how many it wrote. */
export async function noticeExpiringKeys(ctx: Ctx): Promise<number> {
  const now = msOf(ctx);
  const due = await ctx.db
    .select({ id: agents.id, owner: agents.ownerUserId, keyHash: agents.keyHash, keyExpiresAt: agents.keyExpiresAt })
    .from(agents)
    .where(and(
      eq(agents.status, "active"), isNotNull(agents.keyHash), isNull(agents.keyExpiryNoticeAt), isNotNull(agents.keyExpiresAt),
      // ISO text cast in SQL, never a Date parameter (production's driver refuses one: testing/driver-guard.ts).
      sql`${agents.keyExpiresAt} > ${new Date(now).toISOString()}::timestamptz`,
      sql`${agents.keyExpiresAt} <= ${new Date(now + KEY_EXPIRY_NOTICE_DAYS * DAY_MS).toISOString()}::timestamptz`,
    ))
    .limit(BATCH);
  let wrote = 0;
  for (const d of due) {
    const created = await ctx.db.transaction(async (tx) => {
      // Claimed for this key only: a rotate or revoke committed since the read above changed the hash, and gets nothing.
      const [claimed] = await tx.update(agents).set({ keyExpiryNoticeAt: stamp(ctx) })
        .where(and(eq(agents.id, d.id), eq(agents.keyHash, d.keyHash!), isNull(agents.keyExpiryNoticeAt)))
        .returning({ id: agents.id });
      if (!claimed) return [];
      const { created } = await addressMembers(tx, ctx, { type: "agent", id: d.id }, [{ type: "user", id: d.owner }], {
        kind: "agent.key_expiring", payload: { agentId: d.id, expiresAt: d.keyExpiresAt!.toISOString() },
      });
      return created;
    });
    wrote += created.length;
    await publishCreated(ctx, created);
  }
  return wrote;
}

export class KeyExpirySweeper {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<number>;

  constructor(private readonly ctx: Ctx, private readonly everyMs = KEY_EXPIRY_SWEEP_MS) {}

  /** One pass now: how many notices it wrote. A failure is logged, never thrown. */
  async sweepOnce(log?: FastifyBaseLogger): Promise<number> {
    if (this.running) return this.running;
    this.running = (async () => {
      try {
        return await noticeExpiringKeys(this.ctx);
      } catch (err) {
        log?.error({ err }, "key expiry notices failed; the next run tries again");
        return 0;
      } finally {
        this.running = undefined;
      }
    })();
    return this.running;
  }

  /** At start, then every everyMs (0: nothing; tests call sweepOnce()). */
  start(log?: FastifyBaseLogger) {
    if (this.everyMs <= 0 || this.timer) return;
    void this.sweepOnce(log);
    this.timer = setInterval(() => void this.sweepOnce(log), this.everyMs);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}

declare module "fastify" {
  interface FastifyInstance {
    keyExpirySweeper: KeyExpirySweeper;
  }
}

// ---------------------------------------------------------------- the bell's view

const fieldsOf = (p: unknown): { agentId?: string; expiresAt?: string } => {
  const o = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
  return {
    ...(isUuid(o.agentId) ? { agentId: o.agentId.toLowerCase() } : {}),
    ...(typeof o.expiresAt === "string" && !Number.isNaN(Date.parse(o.expiresAt)) ? { expiresAt: o.expiresAt } : {}),
  };
};

/**
 * `agent` (by its current name) and `keyExpiresAt`, while the agent is the reader's and still holds the key the notice
 * was about (same end). Closed once the agent is deleted, or the key was rotated or revoked: that key is gone.
 */
async function expiringViews(db: Db, rows: NotificationRow[]): Promise<NotificationView[]> {
  const parsed = rows.map((r) => fieldsOf(r.payload));
  const ids = [...new Set(parsed.flatMap((p) => (p.agentId ? [p.agentId] : [])))];
  const live = new Map((ids.length
    ? await db.select({ id: agents.id, owner: agents.ownerUserId, status: agents.status, keyHash: agents.keyHash, end: agents.keyExpiresAt })
      .from(agents).where(inArray(agents.id, ids))
    : []).map((a) => [a.id, a]));
  const authors = await loadAuthors(db, ids.map((id) => ({ type: "agent", id })));
  return rows.map((r, i) => {
    const p = parsed[i];
    const a = p.agentId ? live.get(p.agentId) : undefined;
    const same = a && a.keyHash && a.end && p.expiresAt && a.end.getTime() === Date.parse(p.expiresAt);
    if (!a || a.status === "deleted" || a.owner !== r.userId || !same) return { ...baseView(r), closed: true as const };
    return { ...baseView(r), agent: authors.get(`agent:${a.id}`)!, keyExpiresAt: a.end!.toISOString() };
  });
}

registerNotificationView("agent.key_expiring", expiringViews);
