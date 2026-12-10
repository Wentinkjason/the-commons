// What: UPLOADS-SPEC F1d's reading and describing services: getFile (GET /files/:id: the view, the pending view of my
// unattached file, or the stub of a removed, purged or held file whose unit I can still see), fileForBytes (the content
// and thumb routes' lookup), and describeFile (PATCH /files/:id {alt}: the uploader only, while the file is unattached
// and for 15 minutes after it was attached; same value writes nothing; audit `file.alt`; live `file.updated` to people's
// sockets in the room when the file is on a message).
// Why: a description is 500 characters of text beside a message; without a window it would be an unaudited side channel
// next to message edits. Everything a caller may not see is the one 404 (files/access.ts).
// How to tell it works: files/attach.test.ts (the exact key sets, the description window by the clock, `file.updated`
// reaching people and no agent socket), files/privacy.test.ts (every door the unknown-id answer).
// What makes it stale: F1e (restore and removal change what the stub says; DELETE /files/:id joins), F3 (agents read
// through here, `file.updated` joins AGENT_ROOM_EVENTS), F5 (changing a description after its window, with history).
import { and, eq, isNull } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import { containsAgentKey, FILES_SENTENCES, type Actor, type FileUpdatedEvent, type FileView, type RoomRole } from "@commons/shared";
import { files } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, publish, shareRoom, type Ctx, type RequestMeta } from "../core/common.js";
import { stamp } from "../core/clock.js";
import { assertNotMuted } from "../core/access.js";
import type { FilesRuntime } from "./runtime.js";
import { fileForActor } from "./access.js";
import { fileViewFor, isStubRow, liveView, stubView, type FileRow } from "./views.js";
import { forumFileFor } from "../forums/pictures.js";

const S = FILES_SENTENCES;
const notFound = () => new HttpError(404, S.fileNotFound);
/** PATCH /files/:id without a string `alt` (the spec names no sentence for it). */
export const ALT_REQUIRED = "alt is required";

/** GET /files/:id. */
export async function getFile(ctx: Ctx, rt: FilesRuntime, actor: Actor, id: string): Promise<FileView> {
  const found = await fileForActor(ctx.db, actor, id, { removed: true });
  if (!found) {
    // 2026-12-10: a forum post's picture, read by whoever may read the post (forums/pictures.ts forumFileFor).
    const forum = await forumFileFor(ctx.db, actor, id, { removed: true });
    if (!forum) throw notFound();
    return isStubRow(forum) ? stubView(forum, null, rt.now()) : liveView(forum);
  }
  return fileViewFor(found.file, { actor, role: found.member.role as RoomRole }, rt.limits, rt.now());
}

/** The content and thumb routes (GET and HEAD): the ready file this caller may read, or the 404. */
export async function fileForBytes(ctx: Ctx, actor: Actor, id: string): Promise<FileRow> {
  const found = await fileForActor(ctx.db, actor, id);
  if (found) return found.file;
  const forum = await forumFileFor(ctx.db, actor, id); // 2026-12-10: the forums' door, after the rooms' one
  if (!forum) throw notFound();
  return forum;
}

/** The description as sent: a string (else 400), trimmed, at most altMax characters, never shaped like an agent key. */
function altOf(body: unknown, limits: FilesRuntime["limits"]): string {
  const alt = (body as { alt?: unknown } | null | undefined)?.alt;
  if (typeof alt !== "string") throw new HttpError(400, ALT_REQUIRED);
  const text = alt.trim();
  if ([...text].length > limits.altMax) throw new HttpError(400, S.altTooLong);
  if (containsAgentKey(text)) throw new HttpError(400, S.altKey);
  return text;
}

const inWindow = (row: FileRow, rt: FilesRuntime) =>
  row.unitId === null || (row.attachedAt !== null && rt.now().getTime() <= row.attachedAt.getTime() + rt.limits.altWindowMs);

/** PATCH /files/:id {alt}. `""` clears it. */
export async function describeFile(
  ctx: Ctx, rt: FilesRuntime, actor: Actor, id: string, body: unknown, meta: RequestMeta, _log?: FastifyBaseLogger,
): Promise<FileView> {
  const found = await fileForActor(ctx.db, actor, id);
  if (!found) throw notFound();
  const reader = { actor, role: found.member.role as RoomRole };
  const first = found.file;
  if (first.uploaderType !== actor.type || first.uploaderId !== actor.id) throw new HttpError(403, S.onlyUploaderDescribes);
  // MOD-CONTROLS-SPEC (2026-12-04): a muted person edits nothing the room sees, a picture's description included.
  await assertNotMuted(ctx.db, first.roomId!, actor, rt.now());
  const text = altOf(body, rt.limits);
  if (!inWindow(first, rt)) throw new HttpError(409, S.describeWindow);
  if ((first.alt ?? "") === text) return fileViewFor(first, reader, rt.limits, rt.now()); // same value: nothing written
  const clock = { now: rt.now };
  const changed = await ctx.db.transaction(async (tx) => {
    try {
      await shareRoom(tx, first.roomId!); // LOCK ORDER step 1, then the one files row
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) throw notFound();
      throw e;
    }
    await assertNotMuted(tx, first.roomId!, actor, rt.now()); // MC: again under the room's KEY SHARE
    const [row] = await tx.select().from(files)
      .where(and(eq(files.id, first.id), eq(files.state, "ready"), isNull(files.heldAt)))
      .for("update");
    if (!row || row.uploaderType !== actor.type || row.uploaderId !== actor.id) throw notFound();
    if (!inWindow(row, rt)) throw new HttpError(409, S.describeWindow);
    if ((row.alt ?? "") === text) return { row, wrote: false };
    const [u] = await tx.update(files).set({ alt: text === "" ? null : text }).where(eq(files.id, row.id)).returning();
    await audit(tx, clock, actor, "file.alt", meta, row.roomId ?? undefined, `file:${row.id}`);
    return { row: u, wrote: true };
  });
  const row = changed.row;
  if (changed.wrote && row.unitType && row.unitId && row.roomId) {
    const data: FileUpdatedEvent = {
      roomId: row.roomId, fileId: row.id, unit: { type: row.unitType as FileUpdatedEvent["unit"]["type"], id: row.unitId },
      ...(row.alt ? { alt: row.alt } : {}),
    };
    // No meta: an event without a message's meta never reaches an agent socket (and file.* isn't listed for agents).
    await publish(ctx, { event: "file.updated", roomId: row.roomId, data, at: rt.now().toISOString() });
  }
  return fileViewFor(row, reader, rt.limits, rt.now());
}
