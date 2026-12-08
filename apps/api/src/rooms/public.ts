// What: public rooms (PHASE1-SPEC S2 "Public rooms", 2026-12-02). GET /api/v1/rooms/public lists the rooms anyone
// signed in may join, most recently active first; POST /api/v1/rooms/:id/join joins one without a code; PATCH
// /api/v1/rooms/:id {visibility, confirm?} is the owner's private/public switch. People only on all three (an agent key
// is the auth hook's default-deny 403: an agent joins a room only when its owner adds it, under the room's agent policy).
// Why: Jason asked in the live app (2026-12-02) for "a toggle to make a room private or public". Before this every room
// was invite-only: rooms.visibility was stored on create and nothing read it.
// Home page (2026-12-02): `sort=new` (newest made first, its own `c`-cursor) and `createdAt` on every row, for NEW ROOMS
// (rooms/public-sort.test.ts); the list's rule (public, not deleted, not a DM) is the same WHERE for both orders.
// SPACES-SPEC TT1 (2026-12-04, 2.3): `kind` (default `workspace`): BROWSE ROOMS and Home's lists never show a table;
// TABLETOP's PUBLIC TABLES asks `kind=table` and each row carries its `tableId` (tabletop/kinds.test.ts).
// How to tell it works: rooms/public.test.ts (every status code, the switch's role matrix, paging, live events, the
// join limit), rooms/delete-doors.test.ts (a deleted public room: not listed, not joinable), core/lock-order.test.ts.
// UPLOADS-SPEC F1e (2026-12-03): making a room public sets its files switch to `mods` in the same transaction (unless
// it is `off`); tested in files/remove.test.ts.
// MOD-CONTROLS-SPEC (2026-12-04): refuseBarredJoin refuses a suspended or banned person (403, after the room read), and a
// join seats from the saved seat a suspension or ban kept (moderation/suspend-ban.test.ts). A room made private keeps
// everyone who joined while it was public (owner's decision 2026-12-04, TG 37223 item 6; the owner removes anyone by
// suspending or banning them).
// What makes it stale: Phase 3 M1 (a demotion that sticks after a plain leave: joinPublicRoom must seat a capped person
// as a guest then too), a room rename (the list shows the current name), a second
// API process (the join limiter is in memory per process, like the login limiter), or a room table large enough that
// the list's per-room subqueries need an index on rooms(visibility) or a stored last-activity column.
import { assertShareableRoom, isCornerStorage, ordinaryRoom } from "./corner-storage.js";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  PUBLIC_ROOM_WARNING, ROOM_KINDS,
  type Actor, type RoomKind, type PublicRoom, type PublicRoomsPage, type PublicRoomsSort, type Room, type RoomVisibility, type UpdateRoomRequest,
} from "@commons/shared";
import { roomMembers, rooms } from "../db/schema.js";
import { HttpError } from "../errors.js";
import {
  ROOM_NOT_FOUND, audit, canonId, isUuid, keyOf, loadAuthors, lockRoom, memberView, publish, requireActor, requireMember,
  type Ctx, type RequestMeta, type Tx,
} from "../core/common.js";
import { nowOf, stamp } from "../core/clock.js";
import type { LoginLimiter } from "../accounts/rate-limit.js";
import { DM_NO_SETTINGS, isDm, mergeFilesWho } from "./agents.js";
import { filesWho } from "../files/who.js";
import { refuseUnknownKeys } from "./routes.js";
import { getRoom, tableIdSql, toVisibility } from "./service.js";
import { barFor, takeSavedSeat } from "../moderation/seats.js";

export const OWNER_ONLY_VISIBILITY = "Only the room's owner can make it public or private";
/** The DM wording the spec uses ("You can't leave a direct message", "You can't delete a direct message"). */
export const DM_PUBLIC = "You can't make a direct message public";
export const JOIN_TOO_FAST = "You're joining rooms too fast; try again in a minute";
export const BAD_CURSOR = "before is not a cursor from this list";
const PEOPLE_ONLY = "Only people browse and join public rooms";
export const PUBLIC_PAGE_DEFAULT = 30;
export const PUBLIC_PAGE_MAX = 100;

// ---------------------------------------------------------------- the list

// A room's last activity: its newest message (deleted ones too: they were said), else its creation, cut to the
// millisecond so the cursor (milliseconds, as a JS Date holds them) compares exactly. Outer columns are written
// table-qualified by hand, as rooms/service.ts's lastActivitySql does (drizzle renders them unqualified).
const activityMs = sql<number>`(extract(epoch from date_trunc('milliseconds', coalesce(
  (select max(m.created_at) from messages m where m.room_id = "rooms"."id"), "rooms"."created_at"))) * 1000)::bigint`.mapWith(Number);
const peopleCount = sql<number>`(select count(*)::int from room_members rm
  where rm.room_id = "rooms"."id" and rm.member_type = 'user')`.mapWith(Number);
const agentCount = sql<number>`(select count(*)::int from room_members rm
  where rm.room_id = "rooms"."id" and rm.member_type = 'agent')`.mapWith(Number);
/** A DM never lists, whatever its stored visibility says (DMs are stored private; this is the second lock). */
const notDm = sql`coalesce("rooms"."settings"->'dm' = 'true'::jsonb, false) = false`;

/**
 * The cursor: `<last activity in ms>_<room id>` of the last row of the page before. Opaque to clients (PublicRoomsPage
 * .next). Why not a room id: a room's activity moves while someone pages, so "the rows after room X" read later would
 * hand back rows already shown; a fixed (time, id) pair can't, because activity only ever moves a room up the list.
 */
const CURSOR = /^(c?)(\d{1,16})_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
/**
 * Home page (2026-12-02): `sort=new` orders by creation and its cursor is `c<created ms>_<id>`; the `c` keeps a cursor of
 * one order from being read as the other's (a mixed one is the same 400 as any foreign string).
 */
function parseCursor(before: string, sort: PublicRoomsSort): { ms: number; id: string } | null {
  const m = CURSOR.exec(before);
  // The prefix is read case-blind like the rest (repair, 2026-12-02): an upper-case "C" cursor is still a new cursor.
  if (!m || (m[1].toLowerCase() === "c") !== (sort === "new")) return null;
  return { ms: Number(m[2]), id: m[3].toLowerCase() };
}
// A room's creation time, cut to the millisecond like the activity (the cursor compares exactly).
const createdMs = sql<number>`(extract(epoch from date_trunc('milliseconds', "rooms"."created_at")) * 1000)::bigint`.mapWith(Number);

/**
 * GET /rooms/public: public, not deleted, not a DM; most recently active first (or, `sort: "new"`, newest made first),
 * then by id; `limit` 1..100.
 */
export async function listPublicRooms(
  ctx: Ctx, actor: Actor, opts: { before?: string; limit?: number; sort?: PublicRoomsSort; kind?: RoomKind },
): Promise<PublicRoomsPage> {
  if (actor.type !== "user") throw new HttpError(403, PEOPLE_ONLY); // the auth hook's default deny answers first
  const limit = opts.limit ?? PUBLIC_PAGE_DEFAULT;
  const sort: PublicRoomsSort = opts.sort ?? "active";
  const cursor = opts.before === undefined ? null : parseCursor(opts.before, sort);
  if (opts.before !== undefined && !cursor) throw new HttpError(400, BAD_CURSOR);
  const key = sort === "new" ? createdMs : activityMs;
  const joined = sql<boolean>`exists(select 1 from room_members rm
    where rm.room_id = "rooms"."id" and rm.member_type = 'user' and rm.member_id = ${actor.id})`;
  const rows = await ctx.db
    .select({
      id: rooms.id, name: rooms.name, description: rooms.description,
      memberCount: peopleCount, agentCount, activity: activityMs, created: createdMs, joined, tableId: tableIdSql,
    })
    .from(rooms)
    .where(and(
      eq(rooms.visibility, "public"),
      isNull(rooms.deletedAt),
      notDm, ordinaryRoom(),
      eq(rooms.kind, opts.kind ?? "workspace"), // TT1: one kind a list, workspace unless asked (a table never shows in BROWSE)
      cursor ? sql`(${key}, "rooms"."id") < (${cursor.ms}::bigint, ${cursor.id}::uuid)` : undefined,
    ))
    .orderBy(desc(key), desc(rooms.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const out: PublicRoom[] = page.map((r) => ({
    id: r.id,
    name: r.name,
    ...(r.description ? { description: r.description } : {}),
    memberCount: r.memberCount,
    agentCount: r.agentCount,
    lastActivityAt: new Date(r.activity).toISOString(),
    createdAt: new Date(r.created).toISOString(),
    joined: Boolean(r.joined),
    ...(r.tableId ? { tableId: r.tableId } : {}),
  }));
  const hasMore = rows.length > limit;
  const last = page[page.length - 1];
  const next = last && (sort === "new" ? `c${last.created}_${last.id}` : `${last.activity}_${last.id}`);
  return { rooms: out, hasMore, ...(hasMore && next ? { next } : {}) };
}

// ---------------------------------------------------------------- join

/**
 * MOD-CONTROLS-SPEC (MC-A2, replacing PHASE3-SPEC M3's hook): a person banned from this room, or suspended and the time
 * not up, does not join it through the public door either. Inside the join's transaction, after its room read (never
 * before): tidy their run-out rows, then the bar, 403 `You are banned from this room` or 403 `You are suspended from this
 * room until <ISO>` (moderation/seats.ts barFor; tests in moderation/suspend-ban.test.ts).
 */
export async function refuseBarredJoin(tx: Tx, roomId: string, actor: Actor, now: Date): Promise<HttpError | null> {
  return barFor(tx, roomId, actor.id, now);
}

/**
 * POST /rooms/:id/join. Answers, in order: 429 (this person joined JOINS_PER_MINUTE rooms this minute; every attempt
 * counts, like the login limiter), 404 (not a uuid, unknown, deleted, private or a DM: one answer, so the door can't be
 * used to learn which private rooms exist), 200 with the Room (already a member: nothing written, nothing sent).
 * The room row FOR KEY SHARE first (LOCK ORDER step 1, core/common.ts; what the member insert's foreign key takes
 * anyway): the owner's switch to private and a room delete lock it FOR UPDATE, so a join either commits before them
 * (and is kept: going private keeps members; a delete parks it) or sees their result (404).
 * Seat: always `member`. PHASE 3 M1 NOTE: a person who left as a guest comes back a member here, exactly as an invite
 * accept does today (test crew bug 11). M1 makes a demotion stick: when it lands, this insert must seat a person whose
 * saved seat is capped at guest as a guest, like acceptInvite (docs/PHASE3-SPEC.md M1 says so; rooms/public.test.ts
 * pins today's answer so M1 has a test to change).
 * They read the room's whole history, like anyone invited (people's read scope is the whole room).
 */
export async function joinPublicRoom(ctx: Ctx, actor: Actor, roomId: string, limiter: LoginLimiter, meta: RequestMeta): Promise<Room> {
  roomId = canonId(roomId);
  if (actor.type !== "user") throw new HttpError(403, PEOPLE_ONLY); // the auth hook's default deny answers first
  const gate = limiter.hit(`join|${keyOf(actor)}`);
  if (!gate.allowed) {
    const s = gate.retryAfterSec;
    throw new HttpError(429, JOIN_TOO_FAST, { "retry-after": String(s) }, { retryAfter: s });
  }
  if (!isUuid(roomId) || await isCornerStorage(ctx.db, roomId)) throw new HttpError(404, ROOM_NOT_FOUND);
  const view = await ctx.db.transaction(async (tx) => {
    const [room] = await tx
      .select({ id: rooms.id, visibility: rooms.visibility, settings: rooms.settings, deletedAt: rooms.deletedAt })
      .from(rooms)
      .where(eq(rooms.id, roomId))
      .for("key share");
    if (!room || room.deletedAt || room.visibility !== "public" || isDm(room)) throw new HttpError(404, ROOM_NOT_FOUND);
    // Already a member: nothing written (the bar and the saved seat are for someone coming in).
    const [mine] = await tx.select({ id: roomMembers.memberId }).from(roomMembers)
      .where(and(eq(roomMembers.roomId, room.id), eq(roomMembers.memberType, "user"), eq(roomMembers.memberId, actor.id))).limit(1);
    if (mine) return null;
    const barred = await refuseBarredJoin(tx, room.id, actor, nowOf(ctx));
    if (barred) throw barred;
    // MC-A2: seated from the saved seat a suspension or ban kept (guest if capped, the read marker; deleted once used).
    const seat = await takeSavedSeat(tx, room.id, actor.id);
    // ON CONFLICT: two joins of mine racing both find no row; the second inserts nothing and is "already a member".
    const [joined] = await tx
      .insert(roomMembers)
      .values({
        roomId: room.id, memberType: "user", memberId: actor.id, role: seat.role, lastReadMessageId: seat.lastReadMessageId,
        joinedAt: stamp(ctx),
      })
      .onConflictDoNothing()
      .returning();
    if (!joined) return null; // already a member: no event, no audit row
    await audit(tx, ctx, actor, "room.join", meta, room.id, `room:${room.id}`);
    return memberView(tx, joined); // read inside the transaction: nothing after commit can turn the join into a 500
  });
  // After commit: member.joined, so the room's members see the join and the hub subscribes every open socket of mine
  // (test crew run 2 bug 7's path: another tab or device gets the room without a reload).
  if (view) await publish(ctx, { event: "member.joined", roomId, data: view, at: nowOf(ctx).toISOString() });
  return getRoom(ctx, actor, roomId);
}

// ---------------------------------------------------------------- the owner's switch

/**
 * PATCH /rooms/:id {visibility, confirm?}. Answers, in order: 404 (not my room), 403 (a DM: never public; then not
 * the owner), 200 (the same value: nothing written, nothing sent, `confirm` not needed), 400 (public without
 * `confirm: true`), 200 with the Room. Under the room lock (FOR UPDATE, LOCK ORDER step 1) the owner and the value are
 * read again, so a hand-off or another switch that committed meanwhile counts. Going private keeps every member and
 * stops new joins. Audit `room.visibility`, target `room:<id>:<old>-><new>`. After commit `room.updated`
 * {roomId, visibility, by} to the room: people's sockets only (A4a's agent list doesn't name it, so it is denied).
 */
export async function setRoomVisibility(
  ctx: Ctx, actor: Actor, roomId: string, input: UpdateRoomRequest, meta: RequestMeta,
): Promise<Room> {
  roomId = canonId(roomId);
  if (actor.type !== "user") throw new HttpError(403, OWNER_ONLY_VISIBILITY); // the auth hook's default deny answers first
  const { room, member } = await requireMember(ctx.db, roomId, actor);
  const want: RoomVisibility = input.visibility;
  if (isDm(room)) throw new HttpError(403, want === "public" ? DM_PUBLIC : DM_NO_SETTINGS);
  if (member.role !== "owner") throw new HttpError(403, OWNER_ONLY_VISIBILITY);
  if (want === "public") await assertShareableRoom(ctx.db, room.id);
  if (toVisibility(room.visibility) === want) return getRoom(ctx, actor, room.id);
  if (want === "public" && input.confirm !== true) throw new HttpError(400, PUBLIC_ROOM_WARNING);

  const changed = await ctx.db.transaction(async (tx) => {
    await lockRoom(tx, room.id); // 404 if a delete committed since requireMember
    if (want === "public") await assertShareableRoom(tx, room.id);
    const [locked] = await tx.select({ visibility: rooms.visibility }).from(rooms).where(eq(rooms.id, room.id));
    const [mine] = await tx
      .select({ role: roomMembers.role })
      .from(roomMembers)
      .where(and(eq(roomMembers.roomId, room.id), eq(roomMembers.memberType, "user"), eq(roomMembers.memberId, actor.id)));
    if (!mine) throw new HttpError(404, ROOM_NOT_FOUND);
    if (mine.role !== "owner") throw new HttpError(403, OWNER_ONLY_VISIBILITY);
    const was = toVisibility(locked.visibility);
    if (was === want) return null; // another switch got there first: the same-value no-op
    await tx.update(rooms).set({ visibility: want }).where(eq(rooms.id, room.id));
    // UPLOADS-SPEC F1e: a room made public lets only its owner and mods add files from then on, in this same change
    // (whether or not files are on today, so turning them on later finds it). A room whose files are off stays off.
    if (want === "public") {
      const [now] = await tx.select().from(rooms).where(eq(rooms.id, room.id));
      if (filesWho(now) === "members") await mergeFilesWho(tx, room.id, "mods");
    }
    await audit(tx, ctx, actor, "room.visibility", meta, room.id, `room:${room.id}:${was}->${want}`);
    return (await loadAuthors(tx, [actor])).get(keyOf(actor))!; // read before commit, as createRoom does
  });
  if (changed) {
    await publish(ctx, {
      event: "room.updated", roomId: room.id, data: { roomId: room.id, visibility: want, by: changed }, at: nowOf(ctx).toISOString(),
    });
  }
  return getRoom(ctx, actor, room.id);
}

// ---------------------------------------------------------------- routes

/** People only on all three (none is flagged `agents: true`, so an agent key is the auth hook's 403). */
export async function publicRoomsPlugin(app: FastifyInstance, opts: { ctx: Ctx; joinLimiter: LoginLimiter }) {
  const { ctx, joinLimiter } = opts;
  const meta = (ip: string) => ({ ip });

  // A static path: it wins over GET /rooms/:id in the router (as /rooms/deleted does).
  app.get<{ Querystring: { before?: string; limit?: number; sort?: PublicRoomsSort; kind?: RoomKind } }>(
    "/api/v1/rooms/public",
    {
      onRequest: requireActor,
      schema: {
        querystring: {
          type: "object",
          properties: {
            before: { type: "string" },
            limit: { type: "integer", minimum: 1, maximum: PUBLIC_PAGE_MAX, default: PUBLIC_PAGE_DEFAULT },
            sort: { type: "string", enum: ["active", "new"], default: "active" }, // Home page (2026-12-02): NEW ROOMS
            // SPACES-SPEC TT1 (2.3): BROWSE and Home ask nothing and get workspace rooms; TABLETOP asks `table`.
            kind: { type: "string", enum: [...ROOM_KINDS], default: "workspace" },
          },
        },
      },
    },
    async (req) => listPublicRooms(ctx, req.actor!, req.query),
  );

  app.post<{ Params: { id: string } }>("/api/v1/rooms/:id/join", { onRequest: requireActor }, async (req) =>
    joinPublicRoom(ctx, req.actor!, req.params.id, joinLimiter, meta(req.ip)),
  );

  app.patch<{ Params: { id: string }; Body: UpdateRoomRequest }>(
    "/api/v1/rooms/:id",
    {
      onRequest: requireActor,
      // Fastify's ajv strips unknown keys rather than refusing them (A2's finding); a misspelt key must not be ignored.
      preValidation: refuseUnknownKeys(["visibility", "confirm"]),
      schema: {
        body: {
          type: "object",
          required: ["visibility"],
          additionalProperties: false,
          properties: {
            visibility: { type: "string", enum: ["private", "public"] },
            confirm: { type: "boolean" },
          },
        },
      },
    },
    async (req) => setRoomVisibility(ctx, req.actor!, req.params.id, req.body, meta(req.ip)),
  );
}
