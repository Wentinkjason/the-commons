// What: AGENT-PERMISSIONS-SPEC P1, the trusted agent (per room). PUT /api/v1/rooms/:id/agents/:agentId/trusted marks an
// agent in the room TRUSTED; DELETE on the same path takes it away. People only (an agent key is the auth hook's 403):
// the room's owner or a mod, never the agent's owner as such. Both answer the agent's RoomMember (`agent.trusted` while
// on). A trusted agent may make boards, add, rename and reorder columns on any board, and rename, archive and bring back
// the boards it made (board rights stay a member's: canChangeBoard, review card #11): the verb `arrange`
// (core/access.ts), asked by boards/service.ts and the MCP board tools. It never sanctions anyone (the wall:
// rooms/trusted-wall.test.ts walks every moderator and owner route with a trusted agent's key).
// Why: Jason's yes in Ren's Place 2026-12-05 16:03, call 1 of AGENT-PERMISSIONS-SPEC ("Trusted agent per room,
// owner-granted, visible, with the powers above"). Calls 2 (approver for its own owner) and 4 (the help desk's report
// grant) are later slices.
// How it works:
//   - Stored on the agent's member row (room_members.trusted, CHECK agents only), so it lives as long as this stay: a
//     leave, a removal, a block, policy off, the owner's suspension or ban, and the agent's delete all forget it with the
//     row, and an agent brought back starts untrusted. A deleted room parks it and a restore brings it back.
//   - Beta card #49 (2026-12-17): the one grant not made here. When the room's OWNER brings their own agent in,
//     rooms/agents.ts addAgentToRoom inserts its row trusted (and migration 0054_owners_agents_trusted did the same once
//     for such agents already in, skipping any whose trust was taken away in that stay). Only at the add: a DELETE here
//     takes it away for the rest of the stay, and nothing re-grants it on a read.
//   - Order of checks: signed in (401), agent key (403, the hook), a member of the room or 404, a DM 403, the owner or a
//     mod or 403, muted 403 (assertNotMuted, in the mute's words), the agent in the room or 404 (AGENT_NOT_HERE).
//   - One transaction: lockRoom (LOCK ORDER step 1, FOR UPDATE: every board write holds the room FOR KEY SHARE and
//     re-reads its member row under it, so a grant taken away counts from the next write, and a write in flight finishes
//     first), the caller's role and mute again under the lock, the agent's member row, then one UPDATE of it and one
//     audit row (`room.agent.trust` or `room.agent.untrust`, target agent:<id>: AGENT ACTIVITY's room filter takes every
//     room.agent.% row). A same-value request writes nothing: no row, no audit, no line, no event.
//   - After commit: member.updated (the room's tabs redraw the TRUSTED tag) and one stored system line, `agent.trusted`
//     or `agent.untrusted`, by the person, naming the agent ({type, id}: the line is visible to it under every scope and
//     wakes its wait). Ids only; the web draws "Jason made Juno a trusted agent here".
// How to tell it works: rooms/trusted.test.ts (grant and revoke by owner and mod, refused for a member and for any key,
// the lines, the opened acts, the audit rows, revocation at once, the mute), rooms/trusted-wall.test.ts,
// core/lock-order.test.ts, rooms/delete-doors.test.ts, moderation/walk.test.ts.
// What makes it stale: an act added to `arrange` (TRUSTED_SENTENCES.canDo and docs/AGENTS.md say what it opens), calls
// 2 or 4 of the spec, or trust that should outlive a stay (then it moves to room_agent_state).
import { and, eq } from "drizzle-orm";
import { TRUSTED_SENTENCES, type Actor, type RoomMember } from "@commons/shared";
import { roomMembers } from "../db/schema.js";
import { HttpError } from "../errors.js";
import {
  audit, canonId, isModerator, isUuid, lockRoom, memberView, publish, requireMember, ROOM_NOT_FOUND,
  type Ctx, type MemberRow, type RequestMeta,
} from "../core/common.js";
import { assertNotMuted } from "../core/access.js";
import { nowOf } from "../core/clock.js";
import { postSystemLine, type LineLog } from "../chat/system-lines.js";
import { AGENT_NOT_HERE, isDm } from "./agents.js";

export const TRUST_MODS_ONLY = TRUSTED_SENTENCES.modsOnly;
export const DM_NO_TRUST = TRUSTED_SENTENCES.dm;

const memberWhere = (roomId: string, type: "user" | "agent", id: string) =>
  and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, type), eq(roomMembers.memberId, id));

/** PUT (trusted: true) or DELETE (false) /rooms/:id/agents/:agentId/trusted: see the header. */
export async function setAgentTrusted(
  ctx: Ctx, actor: Actor, roomId: string, agentId: string, trusted: boolean, meta: RequestMeta, log?: LineLog,
): Promise<RoomMember> {
  roomId = canonId(roomId);
  agentId = canonId(agentId);
  const { room, member: me } = await requireMember(ctx.db, roomId, actor);
  if (isDm(room)) throw new HttpError(403, DM_NO_TRUST);
  if (actor.type !== "user" || !isModerator(me.role)) throw new HttpError(403, TRUST_MODS_ONLY);
  await assertNotMuted(ctx.db, roomId, actor, nowOf(ctx)); // MC-A1: a muted owner or mod grants nothing
  if (!isUuid(agentId)) throw new HttpError(404, AGENT_NOT_HERE);

  const out = await ctx.db.transaction(async (tx) => {
    await lockRoom(tx, roomId);
    // My role and my mute again, under the lock (H5's pattern): a demotion or a mute that committed meanwhile counts.
    const [mine] = await tx.select({ role: roomMembers.role }).from(roomMembers).where(memberWhere(roomId, "user", actor.id)).limit(1);
    if (!mine) throw new HttpError(404, ROOM_NOT_FOUND);
    if (!isModerator(mine.role)) throw new HttpError(403, TRUST_MODS_ONLY);
    await assertNotMuted(tx, roomId, actor, nowOf(ctx));
    const [row] = await tx.select().from(roomMembers).where(memberWhere(roomId, "agent", agentId)).limit(1);
    if (!row) throw new HttpError(404, AGENT_NOT_HERE);
    if (row.trusted === trusted) return { row, wrote: false as const };
    const [updated] = await tx.update(roomMembers).set({ trusted }).where(memberWhere(roomId, "agent", agentId)).returning();
    if (!updated) throw new HttpError(404, AGENT_NOT_HERE);
    await audit(tx, ctx, actor, trusted ? "room.agent.trust" : "room.agent.untrust", meta, roomId, `agent:${agentId}`);
    return { row: updated as MemberRow, wrote: true as const };
  });

  const view = await memberView(ctx.db, out.row);
  if (out.wrote) {
    await publish(ctx, { event: "member.updated", roomId, data: view, at: nowOf(ctx).toISOString() });
    await postSystemLine(ctx, {
      roomId, actor, system: { kind: trusted ? "agent.trusted" : "agent.untrusted", assignee: { type: "agent", id: agentId } },
    }, log);
  }
  return view;
}
