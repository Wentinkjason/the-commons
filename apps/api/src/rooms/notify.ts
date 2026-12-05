// What: the bell setting of one member in one room (every message rings, 2026-12-05). The owner in Ren's Place: "these
// chats should ping every member everytime some one talks" and "that way we can have real conversations here before we
// move to the boards". So every message anyone else posts rings every member (notifications/write.ts
// renewRoomMessageNotices), and each member may turn one room down to "Mentions only" and back to "Every message" (the
// default, the owner's word):
//   - PUT /api/v1/rooms/:id/notify {notify}: a person, their own (people only: an agent key is the auth hook's 403).
//     Answers the Room (its `myNotify`). No live event: nobody else is told what rings my bell.
//   - PUT /api/v1/rooms/:id/agents/:agentId/notify {notify}: an agent's OWNER, for that agent in this room (an agent
//     can't set its own: the owner pays for what wakes it, as with its webhook address). Answers the agent's RoomMember
//     (`agent.notify`), and member.updated tells the room, which shows it on the agent's row like its scope.
// Stored on room_members.notify ('all' | 'mentions', a CHECK), per member per room like an agent's scope
// (room_members.permissions), so it goes with the member row: leaving forgets it, a deleted room parks it with the row
// (parked_room_members.notify) and a restore brings it back.
// Neither is audited: a member's own bell is their own bookkeeping, the same exception as a read marker (PHASE1-SPEC
// S3/S5); a muted person may still change theirs (it says nothing in the room: moderation/walk.test.ts names both routes).
// Order of checks: signed in 401 (agents 403), the body 400 (the route's schema: unknown keys, anything but the two
// words), the room (404 for a room I'm not in or a deleted one), a DM 409 (its messages ring no bell); the agent's: in
// the room 404, mine 403.
// How to tell it works: notifications/room-messages.test.ts ("the setting").
// What makes it stale: a third setting (e.g. "nothing"), an agent setting its own, or a live event to the member's own
// other tabs.
import { and, eq } from "drizzle-orm";
import { ROOM_NOTIFY, type Actor, type Room, type RoomMember, type RoomNotify } from "@commons/shared";
import { agents, roomMembers } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { canonId, isUuid, memberView, publish, requireMember, type Ctx } from "../core/common.js";
import { nowOf } from "../core/clock.js";
import { getRoom } from "./service.js";
import { AGENT_NOT_HERE } from "./agents.js";

export const DM_NO_NOTIFY = "A direct message has no bell setting: its messages show in its unread count";
export const NOTIFY_OWNER_ONLY = "Only the agent's owner sets what wakes it";
export const NOTIFY_SHAPE = 'notify: "all" or "mentions"';

/** The body's one field, as the route schema already checked it (read again here so MCP or a test can't pass junk). */
function notifyOf(body: unknown): RoomNotify {
  const v = (body as { notify?: unknown } | null)?.notify;
  if (typeof v !== "string" || !(ROOM_NOTIFY as readonly string[]).includes(v)) throw new HttpError(400, NOTIFY_SHAPE);
  return v as RoomNotify;
}

/** PUT /rooms/:id/notify: my own bell setting here. */
export async function setMyRoomNotify(ctx: Ctx, actor: Actor, roomId: string, body: unknown): Promise<Room> {
  roomId = canonId(roomId);
  const { room } = await requireMember(ctx.db, roomId, actor);
  if ((room.settings as { dm?: unknown } | null)?.dm === true) throw new HttpError(409, DM_NO_NOTIFY);
  const notify = notifyOf(body);
  // One statement on my own row (no other lock held, so no lock order to keep); a row gone meanwhile is the room's 404.
  const [row] = await ctx.db.update(roomMembers).set({ notify })
    .where(and(eq(roomMembers.roomId, room.id), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id)))
    .returning({ roomId: roomMembers.roomId });
  if (!row) throw new HttpError(404, "Room not found");
  return getRoom(ctx, actor, room.id);
}

/** PUT /rooms/:id/agents/:agentId/notify: what wakes my agent here. */
export async function setAgentRoomNotify(ctx: Ctx, actor: Actor, roomId: string, agentId: string, body: unknown): Promise<RoomMember> {
  roomId = canonId(roomId);
  agentId = canonId(agentId);
  const { room } = await requireMember(ctx.db, roomId, actor);
  if ((room.settings as { dm?: unknown } | null)?.dm === true) throw new HttpError(409, DM_NO_NOTIFY);
  if (!isUuid(agentId)) throw new HttpError(404, AGENT_NOT_HERE);
  const [here] = await ctx.db
    .select({ owner: agents.ownerUserId, status: agents.status })
    .from(roomMembers)
    .innerJoin(agents, eq(agents.id, roomMembers.memberId))
    .where(and(eq(roomMembers.roomId, room.id), eq(roomMembers.memberType, "agent"), eq(roomMembers.memberId, agentId)))
    .limit(1);
  if (!here || here.status === "deleted") throw new HttpError(404, AGENT_NOT_HERE);
  if (actor.type !== "user" || here.owner !== actor.id) throw new HttpError(403, NOTIFY_OWNER_ONLY);
  const notify = notifyOf(body);
  const [row] = await ctx.db.update(roomMembers).set({ notify })
    .where(and(eq(roomMembers.roomId, room.id), eq(roomMembers.memberType, "agent"), eq(roomMembers.memberId, agentId)))
    .returning();
  if (!row) throw new HttpError(404, AGENT_NOT_HERE);
  const view = await memberView(ctx.db, row);
  // The room's tabs redraw the agent's row (its "Mentions only" shows there, like its scope). Best-effort.
  await publish(ctx, { event: "member.updated", roomId: room.id, data: view, at: nowOf(ctx).toISOString() });
  return view;
}
