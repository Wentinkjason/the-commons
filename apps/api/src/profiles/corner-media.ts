// Corner pictures reuse the existing upload transport, walkers, limits, file rows, removal and byte sender.
// A dedicated owner-only staging room is never a source of room attachments for Corner.
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import {
  cornerImageIds, cornerSlot, FILES_SENTENCES,
  type Actor, type CornerImageRefs, type CornerImageView, type CornerLayout, type CornerMediaView,
} from "@commons/shared";
import { audit, isUuid, shareRoom, type Ctx, type RequestMeta, type Tx } from "../core/common.js";
import { stamp } from "../core/clock.js";
import type { Db } from "../db/index.js";
import { files, profileCornerMediaRooms, roomMembers, rooms, users } from "../db/schema.js";
import { HttpError } from "../errors.js";
import type { FilesRuntime } from "../files/runtime.js";
import { fileKeys } from "../files/store.js";
import { startUpload } from "../files/uploads.js";
import type { FileRow } from "../files/views.js";

const gone = () => new HttpError(404, FILES_SENTENCES.fileNotFound);
const IMAGE_LIMIT = 24;
export const mediaOn = (ctx: Pick<Ctx, "files">): boolean => ctx.files?.available() === true;
export function cornerFiles(ctx: Ctx): FilesRuntime {
  if (!ctx.files) throw new HttpError(404, "Not found");
  if (!ctx.files.available()) throw new HttpError(503, FILES_SENTENCES.unavailable);
  return ctx.files;
}
function person(actor: Actor) {
  if (actor.type !== "user") throw new HttpError(403, "Only the owner can upload Corner pictures");
}
async function stagingRoom(db: Db | Tx, ownerId: string) {
  const [row] = await db.select({ id: rooms.id }).from(profileCornerMediaRooms)
    .innerJoin(rooms, and(eq(rooms.id, profileCornerMediaRooms.roomId), isNull(rooms.deletedAt),
      eq(rooms.visibility, "private"), eq(rooms.createdBy, ownerId), isNull(rooms.dmKey)))
    .innerJoin(roomMembers, and(eq(roomMembers.roomId, rooms.id), eq(roomMembers.memberType, "user"),
      eq(roomMembers.memberId, ownerId), eq(roomMembers.role, "owner")))
    .where(eq(profileCornerMediaRooms.userId, ownerId)).limit(1);
  return row?.id;
}

async function registered(db: Db | Tx, ownerId: string, ids?: readonly string[]): Promise<FileRow[]> {
  if (ids && !ids.length) return [];
  const roomId = await stagingRoom(db, ownerId);
  if (!roomId) return [];
  return db.select().from(files).where(and(eq(files.roomId, roomId), eq(files.unitType, "corner"), eq(files.unitId, ownerId),
    eq(files.ownerUserId, ownerId), eq(files.uploaderType, "user"), eq(files.uploaderId, ownerId),
    eq(files.state, "ready"), eq(files.kind, "image"), isNull(files.heldAt),
    ids ? inArray(files.id, [...ids]) : undefined)).orderBy(desc(files.completedAt), files.id).limit(IMAGE_LIMIT);
}
async function withoutMarkers(rt: FilesRuntime, rows: FileRow[]) {
  const valid = await Promise.all(rows.map(async (row) => {
    // After DB-only restoration, the removal marker has priority before even the picture's metadata leaves.
    if (await rt.store.exists(fileKeys(row.id).gone).catch(() => true)) return undefined;
    return row;
  }));
  return valid.filter((row): row is FileRow => !!row);
}
const viewOf = (r: FileRow): CornerImageView => ({
  id: r.id, ...(r.alt ? { alt: r.alt } : {}), ...(r.width ? { width: r.width } : {}),
  ...(r.height ? { height: r.height } : {}), hasThumb: !!r.thumbSize,
});

export async function startCornerUpload(ctx: Ctx, actor: Actor, raw: unknown, meta: RequestMeta) {
  const rt = cornerFiles(ctx);
  person(actor);
  const roomId = await pictureStorageRoom(ctx, actor, meta);
  return startUpload(ctx, rt, actor, roomId, raw, meta);
}

/** A person's own registered picture storage room (no write; undefined when there is none or it isn't intact). */
export const ownStorageRoom = (db: Db | Tx, ownerId: string): Promise<string | undefined> => stagingRoom(db, ownerId);

/**
 * The person's private picture storage room, made on first use (audit `profile.corner_storage`). 2026-12-10: the forums'
 * pictures are uploaded here too (forums/pictures.ts), so one hidden room per person serves both, and every room list,
 * invite and share already leaves it out (rooms/corner-storage.ts).
 */
export async function pictureStorageRoom(ctx: Ctx, actor: Actor, meta: RequestMeta): Promise<string> {
  person(actor);
  return ctx.db.transaction(async (tx) => {
    const [owner] = await tx.select({ deletedAt: users.deletedAt }).from(users).where(eq(users.id, actor.id)).for("update");
    if (!owner || owner.deletedAt) throw gone();
    const [registeredRoom] = await tx.select({ roomId: profileCornerMediaRooms.roomId }).from(profileCornerMediaRooms)
      .where(eq(profileCornerMediaRooms.userId, actor.id)).limit(1);
    if (registeredRoom) {
      const existing = await stagingRoom(tx, actor.id);
      if (!existing) throw new HttpError(409, "Restore your private My Corner picture storage room before adding pictures");
      return existing;
    }
    const [room] = await tx.insert(rooms).values({
      name: "My Corner picture storage", createdBy: actor.id, visibility: "private", createdAt: stamp(ctx),
    }).returning({ id: rooms.id });
    await tx.insert(roomMembers).values({ roomId: room.id, memberId: actor.id, memberType: "user", role: "owner", joinedAt: stamp(ctx) });
    await tx.insert(profileCornerMediaRooms).values({ userId: actor.id, roomId: room.id });
    await audit(tx, ctx, actor, "profile.corner_storage", meta);
    return room.id;
  });
}

export async function registerCornerImage(ctx: Ctx, actor: Actor, rawId: string, meta: RequestMeta): Promise<CornerImageView> {
  const rt = cornerFiles(ctx);
  person(actor);
  if (!isUuid(rawId)) throw gone();
  return ctx.db.transaction(async (tx) => {
    const [user] = await tx.select({ deletedAt: users.deletedAt }).from(users).where(eq(users.id, actor.id)).for("update");
    if (!user || user.deletedAt) throw gone();
    const roomId = await stagingRoom(tx, actor.id);
    if (!roomId) throw gone();
    await shareRoom(tx, roomId);
    if (await stagingRoom(tx, actor.id) !== roomId) throw gone();
    const [r] = await tx.select().from(files).where(and(eq(files.id, rawId.toLowerCase()), eq(files.roomId, roomId),
      eq(files.ownerUserId, actor.id), eq(files.uploaderType, "user"), eq(files.uploaderId, actor.id),
      eq(files.state, "ready"), eq(files.kind, "image"), isNull(files.heldAt))).for("update");
    if (!r || !(await withoutMarkers(rt, [r])).length) throw gone();
    if (r.unitType === "corner" && r.unitId === actor.id) return viewOf(r);
    if (r.unitType !== null || r.unitId !== null) throw gone();
    if ((await registered(tx, actor.id)).length >= IMAGE_LIMIT) throw new HttpError(409, "Remove an existing Corner picture first");
    await tx.update(files).set({ unitType: "corner", unitId: actor.id, touchedAt: stamp(ctx) }).where(eq(files.id, r.id));
    await audit(tx, ctx, actor, "profile.corner_picture", meta);
    return viewOf(r);
  });
}

export async function ownCornerImages(ctx: Ctx, actor: Actor) {
  const rt = cornerFiles(ctx);
  person(actor);
  return { images: (await withoutMarkers(rt, await registered(ctx.db, actor.id))).map(viewOf) };
}
export async function cornerImageChoices(ctx: Ctx, ownerId: string): Promise<string[]> {
  if (!mediaOn(ctx) || !ctx.files) return [];
  return (await withoutMarkers(ctx.files, await registered(ctx.db, ownerId))).map((r) => r.id);
}
export async function requireCornerImages(ctx: Ctx, db: Db | Tx, ownerId: string, images: CornerImageRefs | undefined) {
  const ids = cornerImageIds(images);
  if (!ids.length) return;
  const rt = cornerFiles(ctx);
  if ((await withoutMarkers(rt, await registered(db, ownerId, ids))).length !== ids.length) throw gone();
}
export async function visibleCornerMedia(ctx: Ctx, ownerId: string, layout: CornerLayout, respectPlacement = true): Promise<CornerMediaView | undefined> {
  if (!mediaOn(ctx) || !ctx.files || !layout.images) return;
  const rows = await withoutMarkers(ctx.files, await registered(ctx.db, ownerId, cornerImageIds(layout.images)));
  const map = new Map(rows.map((r) => [r.id, viewOf(r)]));
  const canShow = (block: "banner" | "photo" | "gallery") => !respectPlacement || cornerSlot(layout.design, block) !== "hidden";
  const banner = canShow("banner") && layout.images.banner ? map.get(layout.images.banner) : undefined;
  const photo = canShow("photo") && layout.images.photo ? map.get(layout.images.photo) : undefined;
  const gallery = canShow("gallery") ? (layout.images.gallery ?? []).flatMap((id) => map.get(id) ?? []) : [];
  return banner || photo || gallery.length ? { ...(banner ? { banner } : {}), ...(photo ? { photo } : {}), ...(gallery.length ? { gallery } : {}) } : undefined;
}
export async function cornerImageFile(ctx: Ctx, ownerId: string, id: string) {
  const rt = cornerFiles(ctx);
  if (!isUuid(id)) throw gone();
  const [row] = await withoutMarkers(rt, await registered(ctx.db, ownerId, [id.toLowerCase()]));
  if (!row) throw gone();
  return row;
}
