// What: queueWebhookNotices (WEBHOOK-SPEC 4.2), called by notifications/write.ts in the event's own transaction: at the
// end of addressMembers (the rows it created; since the turn-notice repair of 2026-12-04 a new turn is a new row
// written through it too, renewTurnNotice deleting the previous one, so there is no second call site).
// For each row to an agent, of one of WEBHOOK_KINDS, not from the agent itself, while the agent is active, holds a key
// that works (not past its owner-set end, since 2026-12-22)
// and has an address that isn't paused: the agent's pending notice gains the event.
//   - none pending: a new `queued` notice (count 1, kinds [kind], a new event id), due now;
//   - `queued` (not tried yet): count + 1, the kind added if new (bursts share one notice, rule 2);
//   - `retry` (tried and failed: its id may have reached the receiver, so it never changes): it becomes `superseded`
//     and a new `queued` notice carries its count and kinds plus this event, with its first time.
// Why here: the notice exists exactly when the event committed (an outbox): a rolled-back write leaves none, a
// committed one always has one, and a restart loses none (4.1).
// LOCK ORDER (core/common.ts step 5): agent_webhooks rows FOR UPDATE, ascending agent id, then their pending notices:
// the last row locks of any transaction. Every writer of an agent's pending notice holds its agent_webhooks row first
// (this, the sender's claim and record, the owner's routes, deleteAgent), so the one-pending-notice index is never
// raced. A transaction queues once (one addressMembers call per kind that rings); several calls would have to come in
// ascending agent order.
// How to tell it works: webhooks/delivery.test.ts (which events ring, a refused post writes none, bursts),
// webhooks/state.test.ts (folding and superseding), core/lock-order.test.ts (last, in id order).
// What makes it stale: a new kind in WEBHOOK_KINDS (nothing here changes), a second writer of notification rows (it
// must call this too), a notice that may change after it was tried (the receiver's dedupe would then lie).
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { isWebhookKind, type Actor, type WebhookKind } from "@commons/shared";
import { agentWebhookNotices, agentWebhooks, agents } from "../db/schema.js";
import type { Tx } from "../core/common.js";
import { nowOf, stamp, type Clocked } from "../core/clock.js";
import type { NotificationRow } from "../notifications/service.js";
import { newEventId } from "./sign.js";
import { keyLiveSql } from "../agents/keys.js"; // key expiry (2026-12-22): an expired key is no key here

/** Kinds in arrival order, each once. */
export const mergeKinds = (had: readonly string[], add: readonly string[]): string[] => {
  const out = [...had];
  for (const k of add) if (!out.includes(k)) out.push(k);
  return out;
};

/** Returns how many agents' notices gained an event (0 when nothing rang). */
export async function queueWebhookNotices(tx: Tx, clock: Clocked, from: Actor, rows: readonly NotificationRow[]): Promise<number> {
  const events = new Map<string, WebhookKind[]>(); // agent id -> the kinds of its events here, in order
  for (const r of rows) {
    if (!r.agentId || !isWebhookKind(r.kind)) continue;
    if (from.type === "agent" && from.id.toLowerCase() === r.agentId.toLowerCase()) continue; // rule 3: never its own act
    const list = events.get(r.agentId) ?? [];
    list.push(r.kind);
    events.set(r.agentId, list);
  }
  if (!events.size) return 0;
  // Most agents have no address: one plain read finds out, so a transaction with nothing to ring takes no lock here.
  // (An address committed after this read missed an event that happened before it existed.)
  const withAddress = await tx.select({ agentId: agentWebhooks.agentId }).from(agentWebhooks)
    .where(inArray(agentWebhooks.agentId, [...events.keys()]));
  if (!withAddress.length) return 0;
  const ids = withAddress.map((r) => r.agentId).sort();
  // Rule 4 and the lock: only a live agent with a live address, its address row held to commit (a pause or a clear
  // committing meanwhile is seen here, re-read under the lock). The agents row is joined, not locked.
  const live = await tx
    .select({ agentId: agentWebhooks.agentId, status: agents.status, hasKey: keyLiveSql(nowOf(clock).getTime()), pausedAt: agentWebhooks.pausedAt })
    .from(agentWebhooks)
    .innerJoin(agents, eq(agents.id, agentWebhooks.agentId))
    .where(inArray(agentWebhooks.agentId, ids))
    .orderBy(asc(agentWebhooks.agentId))
    .for("update", { of: agentWebhooks });
  const at = stamp(clock);
  // Due times are plain milliseconds (the claim compares them with the clock's now); stamp() is for ordering, and its
  // microseconds would put a notice made now just after "now" under a frozen test clock.
  const due = nowOf(clock);
  let rang = 0;
  for (const w of live) {
    if (w.status !== "active" || !w.hasKey || w.pausedAt) continue;
    const kinds = events.get(w.agentId) ?? [];
    if (!kinds.length) continue;
    const [pending] = await tx
      .select()
      .from(agentWebhookNotices)
      .where(and(eq(agentWebhookNotices.agentId, w.agentId), inArray(agentWebhookNotices.state, ["queued", "retry"])))
      .limit(1);
    if (!pending) {
      await tx.insert(agentWebhookNotices).values({
        eventId: newEventId(), agentId: w.agentId, kinds: mergeKinds([], kinds), count: kinds.length, firstAt: at,
        state: "queued", nextAt: due, createdAt: at,
      });
    } else if (pending.state === "queued") {
      await tx.update(agentWebhookNotices)
        .set({ count: sql`${agentWebhookNotices.count} + ${kinds.length}`, kinds: mergeKinds(pending.kinds, kinds) })
        .where(eq(agentWebhookNotices.id, pending.id));
    } else {
      // `retry`: tried already, so it never changes; a new notice carries its events onward.
      const eventId = newEventId();
      await tx.update(agentWebhookNotices)
        .set({ state: "superseded", supersededBy: eventId, finishedAt: at })
        .where(eq(agentWebhookNotices.id, pending.id));
      await tx.insert(agentWebhookNotices).values({
        eventId, agentId: w.agentId, kinds: mergeKinds(pending.kinds, kinds), count: pending.count + kinds.length,
        firstAt: pending.firstAt, state: "queued", nextAt: due, createdAt: at,
      });
    }
    rang++;
  }
  return rang;
}
