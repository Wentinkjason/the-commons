// What: addressMembers, the one function that writes notification rows and message_mentions rows (PHASE3-SPEC C0b), in
// the caller's transaction. It asks canNotify(from, to) for each target first and writes nothing for a refused one: no
// mention row, no notification. Returns who was written and the notification rows (the caller publishes them after
// commit with publishCreated).
// Why: M8's block must cover every notification and mention kind, present and future, so there is exactly one place
// that writes them. Phase 2's postMessage writes through it; Phase 3's kinds (card.assigned, card.mention, card.comment,
// moderation) will too (unit_mentions rows join it with B6 and D5a).
// How to tell it works: notifications/can-notify.test.ts (a refused target gets neither row), chat.test.ts and
// chat/scope.test.ts (mentions as before).
// B1 (2026-12-02): `notify: false` writes the mention rows only (postSystemLine, chat/system-lines.ts).
// What makes it stale: a new kind of addressing row (unit_mentions: add its option here, never a second writer).
import type { Actor, NotificationKind } from "@commons/shared";
import { messageMentions, notifications } from "../db/schema.js";
import { keyOf, type Tx } from "../core/common.js";
import { stamp, type Clocked } from "../core/clock.js";
import { canNotify } from "./can-notify.js";
import type { NotificationRow } from "./service.js";

export interface AddressOptions {
  /**
   * PHASE3-SPEC B1: `false` writes the message_mentions rows only, and no notification (a stored system line names its
   * agents so they can read it and their wait hears it; its caller, B5's assignment, writes the one notification
   * itself). canNotify is asked all the same. Needs `messageId`.
   */
  notify?: boolean;
  kind: NotificationKind;
  /** Ids only (and, for a mention, the excerpt and author Phase 1 stores). Read back by the kind's view builder. */
  payload: Record<string, unknown>;
  /** A message's mentions: one message_mentions row per target (the read scope reads them), beside each notification. */
  messageId?: string;
}

export async function addressMembers(
  tx: Tx, clock: Clocked, from: Actor, targets: readonly Actor[], opts: AddressOptions,
): Promise<{ written: Actor[]; created: NotificationRow[] }> {
  const seen = new Set<string>();
  const written: Actor[] = [];
  for (const to of targets) {
    if (seen.has(keyOf(to))) continue;
    seen.add(keyOf(to));
    if (await canNotify(tx, from, to)) written.push(to);
  }
  if (!written.length) return { written, created: [] };
  if (opts.messageId) {
    const messageId = opts.messageId;
    await tx
      .insert(messageMentions)
      .values(written.map((m) => ({ messageId, memberType: m.type, memberId: m.id })))
      .onConflictDoNothing();
  }
  if (opts.notify === false) {
    if (!opts.messageId) throw new Error("addressMembers: notify false needs a messageId");
    return { written, created: [] };
  }
  const created = await tx.insert(notifications).values(
    written.map((m) => ({
      ...(m.type === "agent" ? { agentId: m.id } : { userId: m.id }), kind: opts.kind, payload: opts.payload, createdAt: stamp(clock),
    })),
  ).returning();
  return { written, created };
}
