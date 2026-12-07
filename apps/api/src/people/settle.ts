// What: settleInviteNotices, the one write that marks a `room.invite` bell row read once its invite is answered (JOIN in
// rooms/service.ts acceptInvite, NO THANKS in people/invites.ts declinePersonInvite).
// Why its own file: rooms/service.ts needs it and people/invites.ts imports the rooms modules; a file with no app imports
// keeps the two out of a circle.
// How to tell it works: people/invites.test.ts (the unread count drops after JOIN and after NO THANKS).
// What makes it stale: room.invite's payload changing shape (it matches on payload->>'code').
import { sql } from "drizzle-orm";
import { notifications } from "../db/schema.js";
import type { Ctx, Tx } from "../core/common.js";
import { stamp } from "../core/clock.js";

/** A room.invite answered (joined or declined): its unread bell rows leave the unread count. */
export async function settleInviteNotices(tx: Tx, ctx: Pick<Ctx, "now">, code: string): Promise<void> {
  await tx.update(notifications).set({ readAt: stamp(ctx) })
    .where(sql`${notifications.kind} = 'room.invite' and ${notifications.readAt} is null and ${notifications.payload}->>'code' = ${code}`);
}
