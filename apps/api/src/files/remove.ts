// What: UPLOADS-SPEC F1e, a person's removal and its undo: removeFile (DELETE /files/:id {reason?, now?, report?}) and
// restoreFile (POST /files/:id/restore), plus removalReason (the 3-to-500-character rule the site admin's routes share).
//   - Who removes: the uploader (no reason; never `report`), or the room's owner or a mod on someone else's file (a
//     reason, shown to the uploader; `report: true` writes a reports row from the remover in the same transaction). In a
//     DM only the uploader. Anyone else who can see it: 403. Everything a caller can't see: the one 404 (files/access.ts).
//   - Unfetchable from the commit; the bytes are erased by the sweeper after the hour (files/limits.ts undoMs), or at its
//     next pass with `now` (then there is no undo; `now` on a removed file moves its purge to now). With `report` there is
//     no undo for anyone, and while an open report names the file the sweeper keeps its bytes whatever `now` says.
//   - The answer is 204 whether or not anything changed or a report exists. The marker after the commit; `file.removed`
//     to people's sockets; audit `file.remove` or `file.remove.mod` (a removal with `report` audits as `file.remove.mod`
//     too: the room's log must not say who was reported); the reason is stored on the row (and in the report), never in
//     audit. A mod's removal notifies the uploader (kind `file.removed`, payload `{roomId, fileId}` only:
//     files/notify.ts builds the view from the row).
//   - Restore: inside the hour, by whoever removed it, and for a mod's removal by the owner and the other mods too, never
//     the uploader; 409 when its message was deleted; everything else (purged, removed with its message, with `now` or
//     `report`, by the admin, held, anyone else) the 404. Its transaction: the room share, the message row FOR SHARE with
//     deleted_at read under it, then the file row FOR UPDATE (deleteMessage's order: message, then file), so a restore and
//     a delete of the same message can never leave a `ready` file on a deleted message. The marker is deleted first, then
//     the row committed; `file.restored` to people's sockets; audit `file.restore`.
// Why: rule 6 (removal is real) and rule 7 (kept, not deleted, when a report or a hold says so; nobody but the site's
// admin is told a file is reported), with an undo for a slip.
// How to tell it works: files/remove.test.ts (the role matrix, 404 at once, the hour by the clock, `now`, undo by each
// allowed person, the notification and its room name, no reason in audit, the room's switch), files/hold.test.ts
// (reports keep bytes; the uploader's answers are byte-for-byte equal with and without a report), core/lock-order.test.ts
// (restore's order), files/pg-races.test.ts (remove against restore against deleteMessage; real PostgreSQL only).
// What makes it stale: F3 (an agent's file: a mod's removal notifies its owner; file.* events join AGENT_ROOM_EVENTS),
// F4 (cards, comments and docs: restore's unit row lock is the message's today), M2a's moderation log (a mod's removal
// may want a sanction-style record).
import { and, eq, isNull } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import {
  FILES_SENTENCES, containsAgentKey, type Actor, type FileRemovedBy, type FileRemovedEvent, type FileRestoredEvent, type FileView,
  type RoomRole,
} from "@commons/shared";
import { files, messages, reports, roomMembers, rooms } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, isModerator, isUuid, publish, shareRoom, type Ctx, type RequestMeta } from "../core/common.js";
import { stamp, stampAt, type Clocked } from "../core/clock.js";
import { addressMembers } from "../notifications/write.js";
import { publishCreated, type NotificationRow } from "../notifications/service.js";
import type { FilesRuntime } from "./runtime.js";
import { fileForActor } from "./access.js";
import { writeGoneMarkers } from "./attach.js";
import { fileKeys } from "./store.js";
import { fileViewFor, isStubRow, liveView, mayRestore, type FileReader, type FileRow } from "./views.js";

const S = FILES_SENTENCES;
const notFound = () => new HttpError(404, S.fileNotFound);
const same = (a: Actor, type: string | null, id: string | null) => a.type === type && a.id === id;

/**
 * A removal's (or a hold's) reason as sent: a string, trimmed, 3 to 500 characters, never shaped like an agent key;
 * anything else is the 400 `sentence`. (Text Postgres can't hold, NUL or a lone surrogate, is the edge's 400 first.)
 */
export function removalReason(raw: unknown, limits: FilesRuntime["limits"], sentence: string = S.removeReason): string {
  if (typeof raw !== "string") throw new HttpError(400, sentence);
  const text = raw.trim();
  const n = [...text].length;
  if (n < limits.removeReasonMin || n > limits.removeReasonMax || containsAgentKey(text)) throw new HttpError(400, sentence);
  return text;
}

/** DELETE /files/:id's body, read loosely (the route's schema has typed it already). */
interface RemoveBody { reason?: unknown; now?: unknown; report?: unknown }

/** After a commit that removed or held a file: the marker, `file.removed` to the room's people, the notifications. */
export async function afterRemoval(
  ctx: Ctx, rt: FilesRuntime, row: Pick<FileRow, "id" | "roomId" | "unitType" | "unitId">, by: FileRemovedBy | null,
  created: NotificationRow[], log?: FastifyBaseLogger, opts: { marker?: boolean } = {},
): Promise<void> {
  if (opts.marker !== false) await writeGoneMarkers(ctx, rt, [row.id], log);
  if (by && row.roomId && row.unitType && row.unitId) {
    const data: FileRemovedEvent = { roomId: row.roomId, fileId: row.id, unit: { type: row.unitType as FileRemovedEvent["unit"]["type"], id: row.unitId }, by };
    // No meta: an event without a message's meta never reaches an agent socket (file.* isn't on the agents' list, F3).
    await publish(ctx, { event: "file.removed", roomId: row.roomId, data, at: rt.now().toISOString() });
  }
  await publishCreated(ctx, created);
}

/** The uploader's `file.removed` notification (a mod's or the admin's removal): ids only, the view is built from the row. */
export async function notifyUploader(tx: Parameters<typeof addressMembers>[0], clock: Clocked, by: Actor, row: FileRow): Promise<NotificationRow[]> {
  if (row.uploaderType !== "user" || same(by, row.uploaderType, row.uploaderId)) return []; // F3: an agent's owner instead
  const { created } = await addressMembers(tx, clock, by, [{ type: "user", id: row.uploaderId }], {
    kind: "file.removed", payload: { ...(row.roomId ? { roomId: row.roomId } : {}), fileId: row.id },
  });
  return created;
}

/** DELETE /files/:id. 204 whatever happened (a second call, a race lost to another remover, a report or none). */
export async function removeFile(
  ctx: Ctx, rt: FilesRuntime, actor: Actor, id: string, bodyIn: unknown, meta: RequestMeta, log?: FastifyBaseLogger,
): Promise<void> {
  const found = await fileForActor(ctx.db, actor, id, { removed: true });
  if (!found) throw notFound();
  const { file, member, room } = found;
  const mine = same(actor, file.uploaderType, file.uploaderId);
  const modHere = !room.dmKey && isModerator(member.role as RoomRole);
  if (!mine && !modHere) throw new HttpError(403, S.onlyUploaderOrMod);
  const body = (bodyIn ?? {}) as RemoveBody;
  const report = body.report === true;
  if (report && mine) throw new HttpError(400, S.onlyModsReport);
  const reason = mine ? null : removalReason(body.reason, rt.limits);
  const now = body.now === true;
  const clock: Clocked = { now: rt.now };
  const atMs = rt.now().getTime();

  if (isStubRow(file)) {
    // Already removed (or held): nothing new, except that `now` on a removed, unheld file moves its purge to now.
    if (!now || file.state !== "removed" || file.heldAt) return;
    await ctx.db.transaction(async (tx) => {
      try {
        await shareRoom(tx, file.roomId!);
      } catch (e) {
        if (e instanceof HttpError && e.status === 404) return;
        throw e;
      }
      const [row] = await tx.select().from(files).where(and(eq(files.id, file.id), eq(files.state, "removed"), isNull(files.heldAt))).for("update");
      if (!row || (row.purgeAt && row.purgeAt.getTime() <= atMs && !row.restoreUntil)) return;
      await tx.update(files).set({ purgeAt: stampAt(atMs), restoreUntil: null, touchedAt: stampAt(atMs) }).where(eq(files.id, row.id));
    });
    return;
  }

  const done = await ctx.db.transaction(async (tx) => {
    try {
      await shareRoom(tx, file.roomId!); // LOCK ORDER step 1, then the one files row
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) throw notFound();
      throw e;
    }
    const [row] = await tx.select().from(files).where(and(eq(files.id, file.id), eq(files.state, "ready"), isNull(files.heldAt))).for("update");
    if (!row) return null; // removed or held meanwhile: nothing new
    const unattached = row.unitId === null;
    const noUndo = now || report || unattached;
    const purgeMs = now || unattached ? atMs : atMs + rt.limits.undoMs;
    const how: "uploader" | "mod" = mine ? "uploader" : "mod";
    const [u] = await tx.update(files).set({
      state: "removed", removedAt: stampAt(atMs), removedByType: actor.type, removedById: actor.id, removedHow: how,
      removeReason: reason, restoreUntil: noUndo ? null : stampAt(atMs + rt.limits.undoMs), purgeAt: stampAt(purgeMs),
      touchedAt: stampAt(atMs),
    }).where(eq(files.id, row.id)).returning();
    await audit(tx, clock, actor, mine ? "file.remove" : "file.remove.mod", meta, row.roomId ?? undefined, `file:${row.id}`);
    if (report) {
      const [r] = await tx.insert(reports).values({
        userId: actor.id, body: reason!, fileId: row.id, roomId: row.roomId, createdAt: stamp(clock),
      }).returning({ id: reports.id });
      // Site-wide, never under the room (GET /rooms/:id/audit reads room rows): ids only, as POST /reports writes it.
      await audit(tx, clock, actor, "report.create", meta, undefined, `report:${r.id}`);
    }
    const created = mine ? [] : await notifyUploader(tx, clock, actor, u);
    return { row: u, how, created };
  });
  if (!done) return;
  await afterRemoval(ctx, rt, done.row, done.row.unitId ? done.how : null, done.created, log);
}

/** POST /files/:id/restore: 200 with the reader's view of the file, back as it was. */
export async function restoreFile(
  ctx: Ctx, rt: FilesRuntime, actor: Actor, idIn: string, meta: RequestMeta, _log?: FastifyBaseLogger,
): Promise<FileView> {
  if (!isUuid(idIn)) throw notFound();
  const id = idIn.toLowerCase();
  // The row with my member row in its room (a room not deleted). Not fileForActor: a file whose message was deleted is
  // invisible there, and the person who may undo it is told why (409) rather than the 404.
  const [hit] = await ctx.db
    .select({ file: files, role: roomMembers.role })
    .from(files)
    .innerJoin(rooms, and(eq(rooms.id, files.roomId), isNull(rooms.deletedAt)))
    .innerJoin(roomMembers, and(eq(roomMembers.roomId, files.roomId), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id)))
    .where(eq(files.id, id))
    .limit(1);
  if (!hit) throw notFound();
  const reader: FileReader = { actor, role: hit.role as RoomRole };
  const may = (row: FileRow) => row.state === "removed" && row.unitType === "message" && !!row.unitId && mayRestore(row, reader, rt.now());
  if (!may(hit.file)) throw notFound();
  const unitId = hit.file.unitId!;
  const [msg] = await ctx.db.select({ deletedAt: messages.deletedAt }).from(messages)
    .where(and(eq(messages.id, unitId), eq(messages.roomId, hit.file.roomId!))).limit(1);
  if (!msg) throw notFound();
  if (msg.deletedAt) throw new HttpError(409, S.messageDeleted);
  if (!(await fileForActor(ctx.db, actor, id, { removed: true }))) throw notFound(); // its unit still shown to me

  const clock: Clocked = { now: rt.now };
  const row = await ctx.db.transaction(async (tx) => {
    try {
      await shareRoom(tx, hit.file.roomId!); // LOCK ORDER step 1
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) throw notFound();
      throw e;
    }
    // The message row FOR SHARE, deleted_at read under it (a delete committed first is the 409; one that comes later
    // waits for this commit and then removes the restored file with its message).
    const [m] = await tx.select({ deletedAt: messages.deletedAt }).from(messages).where(eq(messages.id, unitId)).for("share");
    if (!m) throw notFound();
    if (m.deletedAt) throw new HttpError(409, S.messageDeleted);
    const [f] = await tx.select().from(files).where(eq(files.id, id)).for("update");
    if (!f || !may(f) || f.heldAt) throw notFound();
    // The marker first (a ready row with a marker is never served), then the row.
    await rt.store.delete(fileKeys(id).gone);
    const [u] = await tx.update(files).set({
      state: "ready", removedAt: null, removedByType: null, removedById: null, removedHow: null, removeReason: null,
      restoreUntil: null, purgeAt: null, markerCheckedAt: null, touchedAt: stamp(clock),
    }).where(eq(files.id, id)).returning();
    await audit(tx, clock, actor, "file.restore", meta, u.roomId ?? undefined, `file:${id}`);
    return u;
  });
  if (row.roomId && row.unitType && row.unitId) {
    const data: FileRestoredEvent = { roomId: row.roomId, unit: { type: row.unitType as FileRestoredEvent["unit"]["type"], id: row.unitId }, file: liveView(row) };
    await publish(ctx, { event: "file.restored", roomId: row.roomId, data, at: rt.now().toISOString() });
  }
  return fileViewFor(row, reader, rt.limits, rt.now());
}
