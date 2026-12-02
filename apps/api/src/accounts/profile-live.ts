// S7 live profile updates: after PATCH /me commits a new displayName or avatar, publish "member.updated" to
// every room the person is in, so other open screens (member panel, message names/avatars, @autocomplete)
// change without a refresh.
// WHY: found 2026-12-01 in the first real room: an avatar change only showed for others after a reload.
// Data is the person's RoomMember for that room (role differs per room), built by the same toRoomMember the
// members list uses, so it can never carry an email or anything RoomMember doesn't already show.
// Works when: profile-live.test.ts passes (B sees A's new avatar/name within 500 ms; strangers, bio-only and
// invalid patches see nothing). Stale when: agents get editable profiles (Phase 2: announce for memberType
// "agent" too), RoomMember gains a field that comes from the profile (then compare it in profileChanged), or
// a member can be in so many rooms that one event per room needs batching.
import { and, eq } from "drizzle-orm";
import { roomMembers } from "../db/schema.js";
import { publish, toRoomMember, type Ctx } from "../core/common.js";
import type { UserRow } from "./sessions.js";

/** True when a field that RoomMember shows (name, avatar) actually changed. bio isn't in RoomMember. */
export function profileChanged(before: Pick<UserRow, "displayName" | "avatar">, after: Pick<UserRow, "displayName" | "avatar">): boolean {
  return before.displayName !== after.displayName || (before.avatar ?? null) !== (after.avatar ?? null);
}

/**
 * Publish member.updated once per room `after` is a member of. Call AFTER the profile transaction commits.
 * Returns how many events went out. Best-effort: never throws (the profile change is already committed,
 * and clients re-read members from REST on their next load).
 */
export async function announceProfileChange(ctx: Ctx, before: UserRow, after: UserRow): Promise<number> {
  if (!profileChanged(before, after)) return 0;
  try {
    // One query: every room this person is in, with their role there.
    const rows = await ctx.db
      .select({ roomId: roomMembers.roomId, memberType: roomMembers.memberType, memberId: roomMembers.memberId, role: roomMembers.role })
      .from(roomMembers)
      .where(and(eq(roomMembers.memberType, "user"), eq(roomMembers.memberId, after.id)));
    const profile = { author: { type: "user" as const, id: after.id, name: after.displayName, isAgent: false }, avatar: after.avatar };
    const at = new Date().toISOString();
    for (const r of rows) {
      await publish(ctx, { event: "member.updated", roomId: r.roomId, data: toRoomMember(r, profile), at });
    }
    return rows.length;
  } catch {
    return 0;
  }
}
