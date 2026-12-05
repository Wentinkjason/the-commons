// What: room delete, restore and purge (PHASE1-SPEC S2 "Room delete", 2026-12-02). DELETE /api/v1/rooms/:id
// {confirmName} (the owner, typing the room's name) soft-deletes a room; GET /api/v1/rooms/deleted lists mine for
// ROOM_RESTORE_DAYS days; POST /api/v1/rooms/:id/restore brings it back as it was; RoomPurge removes it for good after
// that, at app start and once a day.
// Why: Jason made a test room in the live app and had no way to delete it, and an owner can't leave their own room.
// How (the one rule): a deleted room has NO member rows. The delete moves them, unchanged, to parked_room_members, and a
// restore moves them back. Every door into a room already goes through membership (requireMember, the joins on
// room_members in the message routes, the hub's subscribe, unread counts, notification views, the DM "share a room"
// check, agents' access), so all of them close at once, routes written later included. rooms.deleted_at says when (and
// requireMember, lockRoom and shareRoom check it too, so a writer that passed its membership check just before the
// delete committed stops at the room lock: every writer into a room takes lockRoom or shareRoom first, edit,
// delete-message, react and create-invite too since the repair of 2026-12-02); invite codes check it (they reach a
// room without membership).
// How to tell it works: rooms/delete.test.ts (every status code, live, restore, purge) and rooms/delete-doors.test.ts
// (every route of the app against a deleted room; it fails for a route nobody has classified).
// What makes it stale: a door into a room that doesn't go through room_members (add the deleted_at check there and a
// line in delete-doors.test.ts), a second owner per room, room renames (confirmName is the current name; compared in
// roomConfirmKey's form, packages/shared, the same function the web's confirm uses), or a hard
// delete of users (deleted_by references users).
import { and, asc, desc, eq, gt, inArray, isNotNull, lte, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyBaseLogger } from "fastify";
import { ROOM_RESTORE_DAYS, roomConfirmMatches, type Actor, type DeleteRoomRequest, type DeletedRoom, type Room, type RoomMember } from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, auditLog, notifications, parkedRoomMembers, roomMembers, rooms } from "../db/schema.js";
import { HttpError } from "../errors.js";
import {
  ROOM_NOT_FOUND, announceAgentAccess, audit, canonId, isUuid, keyOf, memberView, publish, requireActor, requireMember,
  type Ctx, type MemberRow, type RequestMeta,
} from "../core/common.js";
import { isDm } from "./agents.js";
import { getRoom } from "./service.js";
import { stampAt } from "../core/clock.js";
import { announceReleased, releaseSeat } from "../boards/release.js";
import { announceDropped, dropMember } from "../tabletop/seats.js";

export const DAY_MS = 86_400_000;
export const RESTORE_MS = ROOM_RESTORE_DAYS * DAY_MS;
export const CONFIRM_NAME = "Type the room's name to delete it";
export const OWNER_ONLY_DELETE = "Only the room's owner can delete it";
/** The DM wording the spec already uses ("You can't leave a direct message", "Roles don't change in a direct message"). */
export const DM_CANT_DELETE = "You can't delete a direct message";
const PEOPLE_ONLY = "Only people can delete or restore rooms";
/** How often the purge runs after the one at start. */
export const PURGE_EVERY_MS = DAY_MS;

// ---------------------------------------------------------------- delete

/**
 * DELETE /rooms/:id. Order of answers: 404 (not my room, or no such room, or deleted), 403 (a DM, then not the owner),
 * 400 (the name doesn't match). Inside one transaction, room row first (LOCK ORDER step 1, FOR UPDATE), then the member
 * rows move to parked_room_members (step 3), then rooms.deleted_at and the audit row (step 4).
 */
export async function deleteRoom(
  ctx: Ctx, actor: Actor, roomId: string, input: Partial<DeleteRoomRequest> | null | undefined, meta: RequestMeta, now: Date,
): Promise<void> {
  roomId = canonId(roomId);
  if (actor.type !== "user") throw new HttpError(403, PEOPLE_ONLY); // the auth hook's default deny answers first
  const { room, member } = await requireMember(ctx.db, roomId, actor);
  if (isDm(room)) throw new HttpError(403, DM_CANT_DELETE);
  if (member.role !== "owner") throw new HttpError(403, OWNER_ONLY_DELETE);
  const typed = input?.confirmName;
  // The page shows names with whitespace collapsed and invisible characters unseen: both sides in roomConfirmKey's form
  // (repair 2026-12-02); case and every visible character still count.
  if (typeof typed !== "string" || !roomConfirmMatches(typed, room.name)) throw new HttpError(400, CONFIRM_NAME);

  const parked = await ctx.db.transaction(async (tx) => {
    // Under the room lock, everything again: a hand-off or another delete that committed meanwhile counts.
    const [locked] = await tx.select().from(rooms).where(eq(rooms.id, room.id)).for("update");
    if (!locked || locked.deletedAt) throw new HttpError(404, ROOM_NOT_FOUND);
    const [mine] = await tx
      .select({ role: roomMembers.role })
      .from(roomMembers)
      .where(and(eq(roomMembers.roomId, room.id), eq(roomMembers.memberType, "user"), eq(roomMembers.memberId, actor.id)));
    if (!mine) throw new HttpError(404, ROOM_NOT_FOUND);
    if (mine.role !== "owner") throw new HttpError(403, OWNER_ONLY_DELETE);
    if (!roomConfirmMatches(typed, locked.name)) throw new HttpError(400, CONFIRM_NAME);
    const rows = await tx.delete(roomMembers).where(eq(roomMembers.roomId, room.id)).returning();
    if (rows.length) await tx.insert(parkedRoomMembers).values(rows);
    await tx.update(rooms).set({ deletedAt: now, deletedBy: actor.id }).where(eq(rooms.id, room.id));
    await audit(tx, { now: () => now }, actor, "room.delete", meta, room.id, `room:${room.id}`);
    return rows;
  });

  // After commit, best-effort like every live event: people's sockets subscribed to the room get room.deleted and the
  // hub drops the room from every socket (live/hub.ts); agents lose it at once (their sockets close on agent access).
  await publish(ctx, { event: "room.deleted", roomId: room.id, data: { roomId: room.id }, at: now.toISOString() });
  for (const r of parked) if (r.memberType === "agent") await announceAgentAccess(ctx, r.memberId, "membership", r.roomId);
}

// ---------------------------------------------------------------- list

/** GET /rooms/deleted: rooms I deleted (the owner at deletion: only an owner deletes) still inside the window. */
export async function listDeletedRooms(ctx: Ctx, actor: Actor, now: Date): Promise<DeletedRoom[]> {
  if (actor.type !== "user") throw new HttpError(403, PEOPLE_ONLY);
  const memberCount = sql<number>`(select count(*)::int from parked_room_members p where p.room_id = "rooms"."id")`.mapWith(Number);
  const rows = await ctx.db
    .select({ id: rooms.id, name: rooms.name, deletedAt: rooms.deletedAt, memberCount })
    .from(rooms)
    .where(and(eq(rooms.deletedBy, actor.id), isNotNull(rooms.deletedAt), gt(rooms.deletedAt, new Date(now.getTime() - RESTORE_MS))))
    .orderBy(desc(rooms.deletedAt), asc(rooms.id));
  return rows.map((r) => ({
    id: r.id, name: r.name, deletedAt: r.deletedAt!.toISOString(),
    purgeAt: new Date(r.deletedAt!.getTime() + RESTORE_MS).toISOString(), memberCount: r.memberCount,
  }));
}

// ---------------------------------------------------------------- restore

/**
 * POST /rooms/:id/restore: the owner at deletion only, inside the window; 404 for everyone and everything else (a live
 * room too: the same-value rule). Room row first (FOR UPDATE), then the parked agents' rows FOR SHARE (step 2: a
 * deleteAgent in flight finishes first, and its tombstone keeps that agent out), then the member rows move back.
 * Agents deleted while the room was gone don't come back, and give back their seat as they go (boards/release.ts
 * releaseSeat, then tabletop/seats.ts dropMember, last in the transaction); everyone else comes back with role,
 * permissions, read marker and join time as they were. Messages, invites and room_agent_state never moved.
 */
export async function restoreRoom(ctx: Ctx, actor: Actor, roomId: string, meta: RequestMeta, now: Date): Promise<Room> {
  roomId = canonId(roomId);
  if (actor.type !== "user") throw new HttpError(403, PEOPLE_ONLY);
  if (!isUuid(roomId)) throw new HttpError(404, ROOM_NOT_FOUND);
  const back = await ctx.db.transaction(async (tx) => {
    const [locked] = await tx.select().from(rooms).where(eq(rooms.id, roomId)).for("update");
    if (!locked?.deletedAt || locked.deletedBy !== actor.id || now.getTime() - locked.deletedAt.getTime() >= RESTORE_MS) {
      throw new HttpError(404, ROOM_NOT_FOUND);
    }
    const parked = await tx
      .select()
      .from(parkedRoomMembers)
      .where(eq(parkedRoomMembers.roomId, roomId))
      .orderBy(asc(parkedRoomMembers.joinedAt));
    // The owner at deletion: deleted_by is always the owner (only an owner deletes, and nothing changes roles while the
    // room is deleted), checked on the parked row too so no other row can ever bring a room back.
    if (!parked.some((p) => p.memberType === "user" && p.memberId === actor.id && p.role === "owner")) {
      throw new HttpError(404, ROOM_NOT_FOUND);
    }
    const agentIds = parked.filter((p) => p.memberType === "agent").map((p) => p.memberId).sort();
    const live = new Set<string>();
    if (agentIds.length) {
      const rows = await tx
        .select({ id: agents.id, status: agents.status })
        .from(agents)
        .where(inArray(agents.id, agentIds))
        .orderBy(asc(agents.id))
        .for("share");
      for (const a of rows) if (a.status !== "deleted") live.add(a.id);
    }
    const keep = parked.filter((p) => p.memberType === "user" || live.has(p.memberId));
    if (keep.length) await tx.insert(roomMembers).values(keep);
    await tx.delete(parkedRoomMembers).where(eq(parkedRoomMembers.roomId, roomId));
    await tx.update(rooms).set({ deletedAt: null, deletedBy: null }).where(eq(rooms.id, roomId));
    // An agent deleted while the room was parked never reached deleteAgent's releaseSeat (it reads room_members only,
    // and the room had none): left out here, it leaves the room now, so it gives back its seat like every other way out
    // (repair 2026-12-04: its card assignments and unit mentions came back with the room, a board showing an agent
    // that is gone). The board locks and then the tables come last (LOCK ORDER steps 3b and 3d), as in deleteAgent.
    const leaving = parked
      .filter((p) => p.memberType === "agent" && !live.has(p.memberId))
      .map((p) => ({ roomId, member: { type: "agent" as const, id: p.memberId } }));
    const released = await releaseSeat(tx, ctx, actor, leaving);
    const dropped = await dropMember(tx, ctx, actor, leaving);
    await audit(tx, { now: () => now }, actor, "room.restore", meta, roomId, `room:${roomId}`);
    // Member views are read inside the transaction (createRoom's rule: no read after commit can turn a done restore
    // into a 500).
    const views: RoomMember[] = await Promise.all(keep.map((m: MemberRow) => memberView(tx, m)));
    return { keep, views, released, dropped };
  });

  // Every member learns about the room again the way a new room reaches a person's other sockets (test crew run 2,
  // bug 7): member.joined, with `joins` naming every restored member so each one's open sockets are subscribed before
  // the first event goes out (live/bus.ts). The web reloads its room list on an event for a room it doesn't have.
  const at = now.toISOString();
  const joins = back.keep.map((m) => keyOf({ type: m.memberType, id: m.memberId }));
  for (const view of back.views) await publish(ctx, { event: "member.joined", roomId, data: view, at, joins });
  for (const m of back.keep) if (m.memberType === "agent") await announceAgentAccess(ctx, m.memberId, "membership", m.roomId);
  // The cards and tables the left-out agents gave back, to the sockets the member.joined above just subscribed.
  await announceReleased(ctx, back.released);
  await announceDropped(ctx, back.dropped);
  return getRoom(ctx, actor, roomId);
}

// ---------------------------------------------------------------- purge

/**
 * Remove for good every room deleted RESTORE_MS or more before `now`. Deleting the rooms row cascades (schema.ts):
 * parked_room_members, invites, room_agent_state and messages (and with them message_mentions, message_revisions and
 * reactions). notifications have no foreign key to rooms or messages, and a mention's payload holds the message's text
 * (`excerpt`) and the mentioner (`by`), so the purge deletes the room's notification rows itself, people's and agents'
 * alike (repair 2026-12-02, verifier: they stayed for good, and the comment here said they held only ids). Matched on
 * payload roomId, lowercased (rows from before chat canonicalised ids may hold it uppercased; notifications/service.ts).
 * audit_log has no foreign key either: its rows stay, ids only. One transaction per room, room row locked first and
 * the window checked again (a restore can't commit between the check and the delete). Returns rooms purged.
 * One room's failure (a lock timeout, a bad row, a key a later migration adds) rolls back that room only: it is handed
 * to `failed` and the purge goes on to the next (repair 2026-12-04: the loop used to throw there, and since due rooms
 * are read in id order the same room failed first on every run, so no room after it was ever purged). A room that
 * failed stays deleted and due, and is tried again on the next run.
 */
export async function purgeDeletedRooms(
  db: Db, now: Date, opts: { failed?: (roomId: string, err: unknown) => void } = {},
): Promise<number> {
  const cutoff = new Date(now.getTime() - RESTORE_MS);
  const due = await db
    .select({ id: rooms.id })
    .from(rooms)
    .where(and(isNotNull(rooms.deletedAt), lte(rooms.deletedAt, cutoff)))
    .orderBy(asc(rooms.id));
  let purged = 0;
  for (const { id } of due) {
    let done = false;
    try {
      done = await db.transaction(async (tx) => {
        const [locked] = await tx.select().from(rooms).where(eq(rooms.id, id)).for("update");
        if (!locked?.deletedAt || locked.deletedAt.getTime() > cutoff.getTime()) return false;
        await tx.delete(rooms).where(eq(rooms.id, id));
        // LOCK ORDER step 4 (rows nothing else holds while the room is deleted: no member can be mentioned in it).
        await tx.delete(notifications).where(sql`lower(${notifications.payload}->>'roomId') = ${id}`);
        // Actor: the owner who deleted it (audit_log.actor_type is user|agent; the purge is the end of their delete).
        if (locked.deletedBy) {
          await tx.insert(auditLog).values({ actorType: "user", actorId: locked.deletedBy, action: "room.purge", roomId: id, target: `room:${id}`, at: stampAt(now.getTime()) });
        }
        return true;
      });
    } catch (err) {
      opts.failed?.(id, err);
      continue;
    }
    if (done) purged++;
  }
  return purged;
}

/** The clock and the purge timer, one per app (BuildAppOptions.roomPurge; tests pass their own clock). */
export class RoomPurge {
  readonly now: () => Date;
  private readonly everyMs: number;
  private readonly onRun?: (purged: number) => void;
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;

  constructor(opts: { now?: () => Date; everyMs?: number; onRun?: (purged: number) => void } = {}) {
    this.now = opts.now ?? (() => new Date());
    this.everyMs = opts.everyMs ?? PURGE_EVERY_MS;
    this.onRun = opts.onRun;
  }

  /**
   * One purge now; a failure is logged, never thrown (startup must not fail on it, the next run tries again). A room
   * that fails is logged with its id and the run goes on to the others.
   */
  async runOnce(db: Db, log?: FastifyBaseLogger): Promise<void> {
    if (this.running) return this.running; // one at a time
    this.running = (async () => {
      try {
        const n = await purgeDeletedRooms(db, this.now(), {
          failed: (roomId, err) => log?.error({ err, roomId }, "room purge failed for one room; the others go on, it is tried again next run"),
        });
        if (n && log) log.info({ purged: n }, "purged deleted rooms");
        this.onRun?.(n);
      } catch (err) {
        log?.error({ err }, "room purge failed");
      } finally {
        this.running = undefined;
      }
    })();
    return this.running;
  }

  /** At start, then every `everyMs`. The timer doesn't keep the process alive; stop() clears it. */
  async start(db: Db, log?: FastifyBaseLogger): Promise<void> {
    await this.runOnce(db, log);
    this.timer = setInterval(() => void this.runOnce(db, log), this.everyMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.running;
  }
}

// ---------------------------------------------------------------- routes

/** People only (not flagged for agents: an agent key is the auth hook's 403). */
export async function roomDeletePlugin(app: FastifyInstance, opts: { ctx: Ctx; purge: RoomPurge }) {
  const { ctx, purge } = opts;
  const meta = (ip: string) => ({ ip });

  // A static path: it wins over GET /rooms/:id in the router.
  app.get("/api/v1/rooms/deleted", { onRequest: requireActor }, async (req) => listDeletedRooms(ctx, req.actor!, purge.now()));

  app.delete<{ Params: { id: string }; Body: Partial<DeleteRoomRequest> | null | undefined }>(
    "/api/v1/rooms/:id",
    {
      onRequest: requireActor,
      // Types only: a missing or wrong name is the service's one 400, after 404 and 403.
      schema: { body: { type: ["object", "null"], additionalProperties: false, properties: { confirmName: { type: "string" } } } },
    },
    async (req, reply) => {
      await deleteRoom(ctx, req.actor!, req.params.id, req.body, meta(req.ip), purge.now());
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { id: string } }>("/api/v1/rooms/:id/restore", { onRequest: requireActor }, async (req) =>
    restoreRoom(ctx, req.actor!, req.params.id, meta(req.ip), purge.now()),
  );
}
