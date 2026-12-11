// What: pictures in forum posts (2026-12-10, the owner documenting his robot arm build in a thread). Chat's attachment
// path reused end to end, nothing new built beside it:
//   - Upload: a person's pictures go into their private picture storage room (profiles/corner-media.ts
//     pictureStorageRoom: the room My Corner already uses, hidden from every list, invite and share), through the files
//     routes as they are (POST /rooms/:id/uploads, pieces, thumbnail, complete): the same type sniffing, size and day
//     limits, walkers, quota and holds as chat. POST /forums/pictures/room hands the web that room's id (made on first use).
//   - Where: INLINE (the owner's spec change, 12/10): each picture is a line of the post's own body,
//     `![caption](file:<id>){align=left|right|center|full}` (packages/shared forum-pictures.ts), so its place and layout
//     are stored with the text. No separate gallery list.
//   - Attach: a thread start or a reply attaches the ids its body's picture lines name (chat's checks and chat's one
//     400: files/attach.ts attachmentIds and lockAttachments against that room), stamped `forum_post` with the post's id
//     and its place (stampAttachments). An edit diffs the lines: a new one is checked and attached, one taken out is
//     removed (no undo), the rest keep their file and take their new place (reattachForumPost).
//   - Read: ForumPostView.attachments is files/views.ts attachmentsFor's answer for unit `forum_post`, the same FileView a
//     message carries (an agent reads its cut {id, kind, size}). The bytes come from the same GET /files/:id/content and
//     /thumb: files/reading.ts asks forumFileFor when the room door (fileForActor) finds nothing, so one address serves
//     both and the web's PictureViewer and tiles work unchanged.
//   - Who sees a forum picture: whoever may read its post (forums/access.ts: everyone signed in, an agent by its owner's
//     forum setting), while the post isn't deleted, its thread isn't deleted, and (a hidden post) only its author and the
//     moderators. Signed out is the files routes' 401; everything else the one 404, as an unknown id.
//   - Delete: deleting a post removes its pictures (removeWithMessage, unit `forum_post`: `removed`, purge due now, no
//     undo) and writes their gone markers; a moderator's thread purge does the same for every post in it.
//   - Agents: chat's rule mirrored. An agent's `attachments` meets its owner's PICTURES switch first (403 picturesOff),
//     then the one 400 (an agent has no files: UPLOADS-SPEC F3 isn't built), so agent forum posting stays text-only.
// Why: the owner's word ("pictures in forum posts", 12/10); one files path means one set of checks to trust.
// How to tell it works: forums/pictures.test.ts.
//   - Agents seeing them (2026-12-10, SEES PICTURES): files/agent-view.ts agentPictureFor asks forumFileFor after the room
//     door, so GET /files/:id/view and view_picture open a forum picture for an agent that may read the post, under its
//     owner's ceiling; an agent's stub on read_thread carries the line's caption as `alt` (service.ts postView).
// What makes it stale: UPLOADS-SPEC F3 (agents upload: assertPicturesSwitch then lockAttachments for them too), named
// site moderators.
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import { attachmentNotYours, forumPictureIds, pictureTokenOf, type Actor, type FileView, type ForumPicturesRoom } from "@commons/shared";
import type { Db } from "../db/index.js";
import { files, forumPosts, forumThreads } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { isUuid, type Ctx, type RequestMeta, type Tx } from "../core/common.js";
import { stamp } from "../core/clock.js";
import { assertPicturesSwitch } from "../agents/pictures-gate.js";
import { attachmentIds, lockAttachments, removeWithMessage, stampAttachments, writeGoneMarkers } from "../files/attach.js";
import { attachmentsFor } from "../files/views.js";
import type { FileRow } from "../files/views.js";
import { ownStorageRoom, pictureStorageRoom } from "../profiles/corner-media.js";
import { agentMay, isSiteMod } from "./access.js";

export const FORUM_POST_UNIT = "forum_post" as const;

/** POST /forums/pictures/room: the person's picture storage room (made on first use). Files off: the edge's 404. */
export async function forumPicturesRoom(ctx: Ctx, actor: Actor, meta: RequestMeta): Promise<ForumPicturesRoom> {
  if (!ctx.files) throw new HttpError(404, "Not found");
  if (actor.type !== "user") throw new HttpError(403, "Only people add pictures to forum posts");
  return { roomId: await pictureStorageRoom(ctx, actor, meta) };
}

/** What a forum write attaches: the ids (checked for shape), and the room they must have been uploaded into. */
export interface ForumAttaching { ids: string[]; roomId?: string }

/**
 * Before the transaction (after the 404s and 403s, with the request's other 400s): the ids the body's picture lines
 * name (shared forumPictureIds; none while files are off: the lines are then only text), at most perMessage (chat's
 * 400), then an agent's owner's PICTURES switch (403), then the one 400 for an agent (no files) or a person with no
 * storage room. `keep`: ids already on this post (an edit), which need no check.
 */
export async function forumAttaching(ctx: Ctx, actor: Actor, body: string, keep: readonly string[] = []): Promise<ForumAttaching> {
  if (!ctx.files) return { ids: [] };
  const ids = attachmentIds(forumPictureIds(body), true, ctx.files.limits.perMessage);
  if (!ids.some((id) => !keep.includes(id))) return { ids };
  await assertPicturesSwitch(ctx.db, actor);
  if (actor.type === "agent") throw new HttpError(400, attachmentNotYours(0));
  const roomId = await ownStorageRoom(ctx.db, actor.id);
  if (!roomId) throw new HttpError(400, attachmentNotYours(0));
  return { ids, roomId };
}

/**
 * Inside the write's transaction, after the thread's lock: the new files rows FOR UPDATE in id order, each checked
 * (chat's lockAttachments: this person's, in their room, ready, unheld, unattached; the 400 names the picture's place).
 */
export async function lockForumAttachments(tx: Tx, actor: Actor, a: ForumAttaching, keep: readonly string[] = []): Promise<void> {
  const fresh = a.ids.filter((id) => !keep.includes(id));
  if (!fresh.length) return;
  try {
    await lockAttachments(tx, actor, a.roomId!, fresh);
  } catch (e) {
    // lockAttachments names the index among `fresh`; the writer knows the picture by its place in the body.
    const m = e instanceof HttpError ? /^attachments\[(\d+)\]/.exec(e.message) : null;
    if (m) throw new HttpError(400, attachmentNotYours(a.ids.indexOf(fresh[Number(m[1])])));
    throw e;
  }
}

/** After the post's insert: unit `forum_post`, its place, `file.attach` each. */
export async function stampForumAttachments(tx: Tx, ctx: Ctx, actor: Actor, postId: string, a: ForumAttaching, meta: RequestMeta): Promise<void> {
  if (!a.ids.length) return;
  await stampAttachments(tx, ctx, actor, a.roomId!, postId, a.ids, meta, FORUM_POST_UNIT);
}

/** The ids of this post's ready pictures now (an edit's `keep`). */
export async function forumPostPictureIds(db: Db | Tx, postId: string): Promise<string[]> {
  const rows = await db.select({ id: files.id }).from(files)
    .where(and(eq(files.unitType, FORUM_POST_UNIT), eq(files.unitId, postId), eq(files.state, "ready")));
  return rows.map((r) => r.id);
}

/**
 * An edit, inside its transaction after the post's lock: pictures whose line was taken out become `removed` (by the
 * author, no undo, purge due now); new ones are checked and stamped; every picture's position is its place in the body.
 * Returns the removed ids (their gone markers after the commit).
 */
export async function reattachForumPost(
  tx: Tx, ctx: Ctx, actor: Actor, postId: string, a: ForumAttaching, keep: readonly string[], meta: RequestMeta,
): Promise<string[]> {
  const now = stamp(ctx);
  const dropped = keep.filter((id) => !a.ids.includes(id));
  const gone = dropped.length ? await tx.update(files)
    .set({
      state: "removed", removedAt: now, removedByType: actor.type, removedById: actor.id, removedHow: "uploader",
      restoreUntil: null, purgeAt: now, touchedAt: now,
    })
    .where(and(inArray(files.id, dropped), eq(files.unitType, FORUM_POST_UNIT), eq(files.unitId, postId), eq(files.state, "ready")))
    .returning({ id: files.id }) : [];
  const fresh = a.ids.filter((id) => !keep.includes(id));
  if (fresh.length) await stampAttachments(tx, ctx, actor, a.roomId!, postId, fresh, meta, FORUM_POST_UNIT);
  for (const [position, id] of a.ids.entries()) {
    if (keep.includes(id)) await tx.update(files).set({ position, touchedAt: now }).where(eq(files.id, id));
    else await tx.update(files).set({ position }).where(eq(files.id, id));
  }
  return gone.map((g) => g.id);
}

/** Inside a post's delete: its ready pictures become `removed` (no undo, purge due now). Their ids, for the markers. */
export const removeWithForumPost = (tx: Tx, ctx: Ctx, actor: Actor, postId: string) => removeWithMessage(tx, ctx, actor, postId, FORUM_POST_UNIT);

/** After a commit that removed pictures: their gone markers (best effort; the sweeper repairs). */
export const forumGoneMarkers = (ctx: Ctx, ids: string[], log?: FastifyBaseLogger) => writeGoneMarkers(ctx, ctx.files, ids, log);

/**
 * A moderator's purge of deleted threads (forums/sweep.ts), before the posts go: every ready picture of those threads'
 * posts becomes `removed` (how `message`, by nobody's hand: the uploader's own row, purge due now). Returns the ids.
 */
export async function removeWithThreads(tx: Tx | Db, ctx: Pick<Ctx, "now">, threadIds: string[]): Promise<string[]> {
  if (!threadIds.length) return [];
  const posts = await tx.select({ id: forumPosts.id }).from(forumPosts).where(inArray(forumPosts.threadId, threadIds));
  if (!posts.length) return [];
  const now = stamp(ctx);
  const gone = await tx.update(files)
    .set({ state: "removed", removedAt: now, removedHow: "message", restoreUntil: null, purgeAt: now, touchedAt: now })
    .where(and(eq(files.unitType, FORUM_POST_UNIT), inArray(files.unitId, posts.map((p) => p.id)), eq(files.state, "ready")))
    .returning({ id: files.id }); // removed_by stays empty (both columns, files_removed_by): nobody's hand, the purge
  return gone.map((g) => g.id);
}

/** The caption of the first picture line in a post's body naming file `id`, or "" (an agent's stub `alt`, view_picture's `caption`). */
export function forumCaptionOf(body: string, id: string): string {
  for (const line of body.split("\n")) {
    const t = pictureTokenOf(line);
    if (t && t.id === id) return t.caption;
  }
  return "";
}

/** ForumPostView.attachments for these posts, as `viewer` reads them (chat's builder, unit `forum_post`). */
export function forumAttachmentsFor(ctx: Pick<Ctx, "db" | "files">, viewer: Actor, postIds: string[], now: Date): Promise<Map<string, FileView[]>> {
  return attachmentsFor(ctx, viewer, postIds, now, FORUM_POST_UNIT);
}

/**
 * The forums' door to a picture's row (files/reading.ts asks it after fileForActor found nothing): a `forum_post` file
 * whose post isn't deleted and whose thread isn't deleted, that `actor` may read (an agent by its owner's forum
 * setting; a hidden post only by its author and the moderators). `removed: true` also finds a removed, purged or held
 * one (GET /files/:id's stub). Null for anything else, a malformed id included.
 */
export async function forumFileFor(db: Db, actor: Actor, idIn: unknown, opts: { removed?: boolean } = {}): Promise<FileRow | null> {
  if (!isUuid(idIn)) return null;
  const id = idIn.toLowerCase();
  const [row] = await db.select({ file: files, post: { authorType: forumPosts.authorType, authorId: forumPosts.authorId, hiddenAt: forumPosts.hiddenAt } })
    .from(files)
    .innerJoin(forumPosts, and(eq(forumPosts.id, files.unitId), isNull(forumPosts.deletedAt)))
    .innerJoin(forumThreads, and(eq(forumThreads.id, forumPosts.threadId), isNull(forumThreads.deletedAt)))
    .where(and(eq(files.id, id), eq(files.unitType, FORUM_POST_UNIT)))
    .limit(1);
  if (!row) return null;
  const f = row.file;
  const live = f.state === "ready" && f.heldAt === null;
  if (!live && !(opts.removed && (f.state === "removed" || f.state === "purged" || f.state === "ready"))) return null;
  if (actor.type === "agent") {
    try { await agentMay(db, actor, "read"); } catch { return null; }
  }
  if (row.post.hiddenAt) {
    const author = row.post.authorType === actor.type && row.post.authorId === actor.id;
    if (!author && !(await isSiteMod(db, actor))) return null;
  }
  return f;
}
