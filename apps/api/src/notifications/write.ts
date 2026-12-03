// What: addressMembers, the one function that writes notification rows and message_mentions rows (PHASE3-SPEC C0b), in
// the caller's transaction. It asks canNotify(from, to) for each target first and writes nothing for a refused one: no
// mention row, no notification. Returns who was written and the notification rows (the caller publishes them after
// commit with publishCreated).
// Why: M8's block must cover every notification and mention kind, present and future, so there is exactly one place
// that writes them. Phase 2's postMessage writes through it; Phase 3's kinds (card.assigned, card.mention, card.comment,
// moderation) do or will too (card.assigned since B5, card.mention and card.comment since B6).
// How to tell it works: notifications/can-notify.test.ts (a refused target gets neither row), chat.test.ts and
// chat/scope.test.ts (mentions as before).
// B1 (2026-12-02): `notify: false` writes the mention rows only (postSystemLine, chat/system-lines.ts).
// B6 (2026-12-03): `unit` writes one unit_mentions row per target (a card comment's explicit mentions from a person
// who is not a guest: boards/comments.ts), the rows core/access.ts unitVisibleSql reads. D5a's message and share
// grants write theirs through the same option.
// What makes it stale: a new kind of addressing row (add its option here, never a second writer).
import type { Actor, NotificationKind } from "@commons/shared";
import { messageMentions, notifications, unitMentions } from "../db/schema.js";
import { keyOf, type Tx } from "../core/common.js";
import { stamp, type Clocked } from "../core/clock.js";
import { canNotify } from "./can-notify.js";
import type { NotificationRow } from "./service.js";

export interface AddressOptions {
  /**
   * PHASE3-SPEC B1: `false` writes the message_mentions rows only, and no notification (a stored system line names its
   * agents so they can read it and their wait hears it; its caller, B5's assignment, writes the one notification
   * itself). canNotify is asked all the same. Needs `messageId` or `unit` (else the call would write nothing).
   */
  notify?: boolean;
  kind: NotificationKind;
  /** Ids only (and, for a mention, the excerpt and author Phase 1 stores). Read back by the kind's view builder. */
  payload: Record<string, unknown>;
  /** A message's mentions: one message_mentions row per target (the read scope reads them), beside each notification. */
  messageId?: string;
  /**
   * PHASE3-SPEC B6: one unit_mentions row per target, which addresses the unit (a card or a doc) to them: an agent
   * whose scope hides the unit reads it from then on. `sourceId` is what did the addressing (the comment, the message,
   * or the unit itself for a share); deleting that source deletes the rows. A target already addressed by the same
   * source is left as it is.
   */
  unit?: { unitType: "card" | "doc"; unitId: string; roomId: string; via: "comment" | "message" | "share"; sourceId: string };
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
  if (opts.unit) {
    const u = opts.unit;
    await tx
      .insert(unitMentions)
      .values(written.map((m) => ({
        unitType: u.unitType, unitId: u.unitId, roomId: u.roomId, memberType: m.type, memberId: m.id, via: u.via,
        sourceId: u.sourceId, byType: from.type, byId: from.id, at: stamp(clock),
      })))
      .onConflictDoNothing();
  }
  if (opts.notify === false) {
    if (!opts.messageId && !opts.unit) throw new Error("addressMembers: notify false needs a messageId or a unit");
    return { written, created: [] };
  }
  const created = await tx.insert(notifications).values(
    written.map((m) => ({
      ...(m.type === "agent" ? { agentId: m.id } : { userId: m.id }), kind: opts.kind, payload: opts.payload, createdAt: stamp(clock),
    })),
  ).returning();
  return { written, created };
}
