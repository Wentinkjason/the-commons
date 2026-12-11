// What: UPLOADS-SPEC F1d, attaching files to a message and taking them away with it: attachmentIds (the shape of
// `attachments` on POST /rooms/:id/messages, checked in the service so REST and MCP answer alike), lockAttachments
// (inside postMessage's transaction: the rows FOR UPDATE in ascending id, each checked), stampAttachments (after the
// message insert: unit, position, attached_at; one `file.attach` audit row each), removeWithMessage (inside
// deleteMessage's transaction: the message's ready files become `removed`, how `message`, purge due now, no undo) and
// writeGoneMarkers (after a commit that removed files: their `g/` markers).
// Why: one 400 sentence for every reason an id can't be attached (unknown, malformed, someone else's, another room's,
// unfinished, removed, expired, held, already attached, listed twice), so an id says nothing about a file the poster
// can't see; the row locks come before the message-order lock (core/common.ts LOCK ORDER), so that lock is never held
// while waiting on a file row; a deleted message's pictures are unfetchable at once and erased by the sweeper.
// How to tell it works: files/attach.test.ts (each case of the 400, the 11th id, empty body with a picture, the race
// with a cancel), core/lock-order.test.ts (the SELECT ... FOR UPDATE before the order lock; deleteMessage's order).
// What makes it stale: F1e (files.who from PATCH /rooms/:id/settings is checked here too, already through
// assertMayAddFiles), F3 (agents upload, so an agent's `attachments` meets these checks for real), F4 (comments take
// `attachments` the same way).
import { Readable } from "node:stream";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import { FILE_LIMITS, FILES_SENTENCES, attachmentNotYours, type Actor, type FileUnitType } from "@commons/shared";
import { files } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, isUuid, type Ctx, type MemberRow, type RequestMeta, type RoomRow, type Tx } from "../core/common.js";
import { stamp } from "../core/clock.js";
import type { FilesRuntime } from "./runtime.js";
import { fileKeys } from "./store.js";
import { assertMayAddFiles } from "./who.js";

const S = FILES_SENTENCES;

/** The edge's wording for a field files-off doesn't take (chat/routes.ts refuseUnknownKeys says the same). */
export const ATTACHMENTS_UNKNOWN = "Unknown field: attachments";

/**
 * `attachments` as sent: absent = none; else a list of at most perMessage strings (400 attachmentsShape for anything
 * else, attachmentsMax past the count). A string that isn't a uuid, and a second copy of an id, are the one sentence at
 * that index. Ids lower-cased (canonical). With files off any `attachments` is the unknown-field 400.
 */
export function attachmentIds(input: unknown, filesOn: boolean, perMessage: number = FILE_LIMITS.perMessage): string[] {
  if (input === undefined) return [];
  if (!filesOn) throw new HttpError(400, ATTACHMENTS_UNKNOWN);
  if (!Array.isArray(input) || input.some((x) => typeof x !== "string")) throw new HttpError(400, S.attachmentsShape);
  if (input.length > perMessage) throw new HttpError(400, S.attachmentsMax);
  const seen = new Set<string>();
  return (input as string[]).map((raw, i) => {
    if (!isUuid(raw)) throw new HttpError(400, attachmentNotYours(i));
    const id = raw.toLowerCase();
    if (seen.has(id)) throw new HttpError(400, attachmentNotYours(i));
    seen.add(id);
    return id;
  });
}

/**
 * Before the transaction: a poster whose room's switch changed since the upload (or who is a guest now) meets the
 * start's 403 sentences. Beta card #48 (2026-12-11): an agent too (its owner's PICTURES switch was asked just before,
 * chat/service.ts); its only files are the ones post_message's `pictures` added (files/agent-post.ts), and any other id
 * is lockAttachments' one 400, as for a person.
 */
export function assertMayAttach(_actor: Actor, room: RoomRow, member: MemberRow, ids: string[]): void {
  if (!ids.length) return;
  assertMayAddFiles(room, member);
}

/**
 * In the message's transaction, after the room, agent and member steps and BEFORE takeMessageOrder: the rows FOR UPDATE
 * in ascending id, each checked (this room, the poster uploaded it, `ready`, not held, unattached). The first id in the
 * request's order that fails is the 400.
 */
export async function lockAttachments(tx: Tx, actor: Actor, roomId: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const rows = await tx
    .select({
      id: files.id, roomId: files.roomId, uploaderType: files.uploaderType, uploaderId: files.uploaderId, state: files.state,
      heldAt: files.heldAt, unitId: files.unitId,
    })
    .from(files)
    .where(inArray(files.id, ids))
    .orderBy(asc(files.id))
    .for("update");
  const byId = new Map(rows.map((r) => [r.id, r]));
  ids.forEach((id, i) => {
    const r = byId.get(id);
    const ok = r && r.roomId === roomId && r.uploaderType === actor.type && r.uploaderId === actor.id && r.state === "ready"
      && r.heldAt === null && r.unitId === null;
    if (!ok) throw new HttpError(400, attachmentNotYours(i));
  });
}

/**
 * After the message insert: each file stamped with the message and its place in the list; `file.attach` per file.
 * `unit` (2026-12-10): a forum post's pictures go through here too, as `forum_post` (forums/pictures.ts).
 */
export async function stampAttachments(
  tx: Tx, ctx: Ctx, actor: Actor, roomId: string, messageId: string, ids: string[], meta: RequestMeta, unit: FileUnitType = "message",
): Promise<void> {
  for (const [position, id] of ids.entries()) {
    await tx.update(files)
      .set({ unitType: unit, unitId: messageId, position, attachedAt: stamp(ctx), touchedAt: stamp(ctx) })
      .where(eq(files.id, id));
    await audit(tx, ctx, actor, "file.attach", meta, roomId, `file:${id}:${unit}:${messageId}`);
  }
}

/**
 * Inside deleteMessage's transaction, after its message row: the message's ready files become `removed` (how
 * `message`, by the deleter, purge due now, no undo). Returns their ids (for the markers after the commit).
 */
export async function removeWithMessage(tx: Tx, ctx: Ctx, actor: Actor, messageId: string, unit: FileUnitType = "message"): Promise<string[]> {
  const now = stamp(ctx);
  const gone = await tx.update(files)
    .set({
      state: "removed", removedAt: now, removedByType: actor.type, removedById: actor.id, removedHow: "message",
      restoreUntil: null, purgeAt: now, touchedAt: now,
    })
    .where(and(eq(files.unitType, unit), eq(files.unitId, messageId), eq(files.state, "ready")))
    .returning({ id: files.id });
  return gone.map((g) => g.id);
}

/**
 * After a commit that removed files: each one's zero-byte `g/` marker, then marker_checked_at. Best-effort: a failure
 * is logged and the sweeper's pass 9 repairs it (the row already makes the file unfetchable).
 */
export async function writeGoneMarkers(ctx: Ctx, rt: FilesRuntime | null | undefined, ids: string[], log?: FastifyBaseLogger): Promise<void> {
  if (!rt || !ids.length || !rt.available()) return; // unavailable: never write into a folder that isn't this database's
  for (const id of ids) {
    try {
      await rt.store.put(fileKeys(id).gone, Readable.from([]), 0);
      await ctx.db.update(files).set({ markerCheckedAt: stamp(ctx) }).where(eq(files.id, id));
    } catch (err) {
      log?.error({ err, fileId: id }, "files: writing a gone marker failed; the sweeper repairs it");
    }
  }
}

/** Ready, unheld files attached to this message right now (editMessage: a body may be empty while there is one). */
export async function hasLiveAttachment(db: Ctx["db"] | Tx, messageId: string, unit: FileUnitType = "message"): Promise<boolean> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int`.mapWith(Number) })
    .from(files)
    .where(and(eq(files.unitType, unit), eq(files.unitId, messageId), eq(files.state, "ready"), sql`${files.heldAt} is null`));
  return (row?.n ?? 0) > 0;
}
