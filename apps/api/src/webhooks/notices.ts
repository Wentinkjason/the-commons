// What: the view builder for `agent.webhook_paused` (WEBHOOK-SPEC 4.4 "Pausing", 6.4), the owner's bell line when one of
// their agents' webhook addresses paused: `agent` (the agent, by its current name) and `pauseReason` (failing | gone).
// Written by webhooks/sender.ts through notifications/write.ts addressMembers, from the agent, payload {agentId, reason,
// lastStatus?, lastError?} (ids and words only). Closed (`closed: true`, nothing else) once the agent is deleted or is
// no longer the reader's.
// Why: a stored payload reaches nobody until a builder decides what may (notifications/service.ts); the agent's name is
// read now, so a rename shows.
// How to tell it works: webhooks/delivery.test.ts ("six failures pause").
// What makes it stale: W2's bell words (they read these fields), a new pause reason.
import { inArray } from "drizzle-orm";
import type { NotificationView, WebhookPauseReason } from "@commons/shared";
import type { Db } from "../db/index.js";
import { isUuid, loadAuthors } from "../core/common.js";
import { agents } from "../db/schema.js";
import { baseView, registerNotificationView, type NotificationRow } from "../notifications/service.js";

const fieldsOf = (p: unknown): { agentId?: string; reason?: WebhookPauseReason } => {
  const o = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
  return {
    ...(isUuid(o.agentId) ? { agentId: o.agentId.toLowerCase() } : {}),
    ...(o.reason === "failing" || o.reason === "gone" || o.reason === "token" ? { reason: o.reason } : {}), // token: K1, a routine's 401
  };
};

async function pausedViews(db: Db, rows: NotificationRow[]): Promise<NotificationView[]> {
  const parsed = rows.map((r) => fieldsOf(r.payload));
  const ids = [...new Set(parsed.flatMap((p) => (p.agentId ? [p.agentId] : [])))];
  const live = new Map((ids.length
    ? await db.select({ id: agents.id, owner: agents.ownerUserId, status: agents.status }).from(agents).where(inArray(agents.id, ids))
    : []).map((a) => [a.id, a]));
  const authors = await loadAuthors(db, ids.map((id) => ({ type: "agent", id })));
  return rows.map((r, i) => {
    const p = parsed[i];
    const a = p.agentId ? live.get(p.agentId) : undefined;
    if (!a || a.status === "deleted" || a.owner !== r.userId || !p.reason) return { ...baseView(r), closed: true as const };
    return { ...baseView(r), agent: authors.get(`agent:${a.id}`)!, pauseReason: p.reason };
  });
}

registerNotificationView("agent.webhook_paused", pausedViews);
