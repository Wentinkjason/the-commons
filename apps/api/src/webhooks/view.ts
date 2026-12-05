// What: AgentView.webhook (WEBHOOK-SPEC 5.1) and the owner's RECENT list (WebhookNoticeView), built from the rows.
// toWebhookView reads the address row with its agent: `off` while the agent is suspended or has no key, `paused` with
// its reason, `failing` while tries are failing, else `on`. Only the owner's GET /agents and the webhook routes call it.
// Why one file: agents/service.ts listAgents and webhooks/service.ts both build the same view.
// How to tell it works: webhooks/delivery.test.ts (the owner's views), webhooks/owner.test.ts.
// What makes it stale: a new state or reason (packages/shared webhooks.ts first), W2 needing a field.
import { inArray } from "drizzle-orm";
import type { AgentWebhookView, WebhookError, WebhookKind, WebhookNoticeState, WebhookNoticeView, WebhookSkipReason } from "@commons/shared";
import type { Db } from "../db/index.js";
import { agentWebhooks, type agentWebhookNotices } from "../db/schema.js";
import type { Tx } from "../core/common.js";
import type { AgentRow } from "../agents/keys.js";

export type WebhookRow = typeof agentWebhooks.$inferSelect;
export type NoticeRow = typeof agentWebhookNotices.$inferSelect;

export function toWebhookView(w: WebhookRow, a: Pick<AgentRow, "status" | "keyHash">): AgentWebhookView {
  // The order a person can act on: a suspension is the site's; a pause needs TEST; no key needs NEW KEY; then failing.
  const state = a.status === "suspended" ? "off" : w.pausedAt ? "paused" : a.keyHash == null ? "off" : w.failCount > 0 ? "failing" : "on";
  return {
    url: w.url,
    host: w.host,
    state,
    ...(state === "off" ? { offReason: a.status === "suspended" ? "suspended" as const : "no_key" as const } : {}),
    ...(w.pausedAt && w.pauseReason ? { pauseReason: w.pauseReason as "failing" | "gone", pausedAt: w.pausedAt.toISOString() } : {}),
    failCount: w.failCount,
    ...(w.retryAt && !w.pausedAt ? { retryAt: w.retryAt.toISOString() } : {}),
    ...(w.lastSuccessAt ? { lastSuccessAt: w.lastSuccessAt.toISOString() } : {}),
    ...(w.lastStatus != null ? { lastStatus: w.lastStatus } : {}),
    ...(w.lastError ? { lastError: w.lastError as WebhookError } : {}),
    secretCreatedAt: w.secretCreatedAt.toISOString(),
  };
}

/** The address rows of these agents, by agent id. */
export async function webhookRowsOf(db: Db | Tx, agentIds: string[]): Promise<Map<string, WebhookRow>> {
  if (!agentIds.length) return new Map();
  const rows = await db.select().from(agentWebhooks).where(inArray(agentWebhooks.agentId, agentIds));
  return new Map(rows.map((r) => [r.agentId, r]));
}

const PENDING: readonly string[] = ["queued", "retry"];

export function toNoticeView(n: NoticeRow): WebhookNoticeView {
  const ping = n.kinds[0] === "ping";
  return {
    eventId: n.eventId,
    type: ping ? "ping" : (n.kinds[0] as WebhookKind),
    kinds: (ping ? [] : n.kinds) as WebhookKind[],
    count: n.count,
    state: n.state as WebhookNoticeState,
    attempts: n.attempts,
    createdAt: n.createdAt.toISOString(),
    ...(n.finishedAt ? { finishedAt: n.finishedAt.toISOString() } : {}),
    ...(PENDING.includes(n.state) ? { nextAt: n.nextAt.toISOString() } : {}),
    ...(n.lastStatus != null ? { lastStatus: n.lastStatus } : {}),
    ...(n.lastError ? { lastError: n.lastError as WebhookError | WebhookSkipReason } : {}),
    ...(n.lastMs != null ? { ms: n.lastMs } : {}),
    ...(n.supersededBy ? { supersededBy: n.supersededBy } : {}),
  };
}
