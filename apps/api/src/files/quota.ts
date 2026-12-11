// What: what one person may still start (UPLOADS-SPEC "Limits", "What counts where"), counted from rows (rule 8):
// readQuotaFacts runs the sums (a room's total and my part of it, the site's total, the people in the room, my rows
// started in the last 24 hours, my unfinished uploads), quotaLimits turns a room into its numbers (the room's limit,
// one person's share), startRefusal says which sentence a start meets, if any, and roomUsage is GET
// /rooms/:id/files/usage's answer from the same facts.
// Why: a start reserves its whole declared size before a byte arrives, so the sums must be read under the quota lock
// (files/uploads.ts startUpload: shareRoom, then FILES_QUOTA_LOCK, then these sums, then the insert), and the usage page
// must count exactly what a start counts.
// How to tell it works: core/lock-order.test.ts (the sums come after the lock and before the insert); files/upload.test.ts
// (the usage route; the 7th open upload); files/limits.test.ts "the quota matrix" (F1c part 2, 2026-12-03: day bytes and
// files with retryAfter, counted after cancel and removal, room full, the share rule, the site ceiling, the disk levels).
// What makes it stale: F3 (agents' own allowance; an
// agent's rows count in its owner's day through owner_user_id), a new state that holds bytes (add it to HOLDING).
import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import {
  dayBytesUsed, dayFilesUsed, FILES_SENTENCES, roomFilesFull, shareUsed, uploadsGoing, type Actor, type RoomFileUsage,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { files, roomMembers } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { RateLimitError } from "../core/limits.js";
import type { Tx } from "../core/common.js";
import { personShare, type FilesLimits } from "./limits.js";

/** States whose bytes count against a room and the site (a removed file still holds its bytes until purged). */
export const HOLDING = ["uploading", "checking", "ready", "removed"] as const;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Bytes a row holds: the stored size (or the declared size until it is known) plus its thumbnail. */
const held = sql`coalesce(${files.size}, ${files.declaredSize}) + coalesce(${files.thumbSize}, 0)`;

export interface QuotaFacts {
  /** The room's files, in bytes, and my part of them. */
  roomBytes: number;
  mineBytes: number;
  /** People (not agents) in the room now. */
  people: number;
  /** Every holding row on the site, rooms deleted or purged and held ones included. */
  siteBytes: number;
  /** My rows in `uploading` or `checking`, in any room. */
  openUploads: number;
  /** My rows started in the last 24 hours, any state, oldest first. */
  day: { at: number; size: number }[];
}

/** The sums, in the order the lock-order test reads them. `nowMs` is the files clock. */
export async function readQuotaFacts(db: Db | Tx, actor: Actor, roomId: string, nowMs: number, ownerId: string = actor.id): Promise<QuotaFacts> {
  // Beta card #48 (2026-12-11): every count is by owner_user_id, so a person's part includes their agents' pictures and
  // an agent (`ownerId` its owner) counts in its owner's share, day and open uploads: never an allowance of its own.
  const [room] = await db
    .select({
      room: sql<number>`coalesce(sum(${held}), 0)::bigint`.mapWith(Number),
      mine: sql<number>`coalesce(sum(${held}) filter (where ${files.ownerUserId} = ${ownerId}), 0)::bigint`.mapWith(Number),
    })
    .from(files)
    .where(and(eq(files.roomId, roomId), inArray(files.state, [...HOLDING])));
  const [site] = await db
    .select({ bytes: sql<number>`coalesce(sum(${held}), 0)::bigint`.mapWith(Number) })
    .from(files)
    .where(inArray(files.state, [...HOLDING]));
  const [open] = await db
    .select({ n: sql<number>`count(*)::int`.mapWith(Number) })
    .from(files)
    .where(and(eq(files.ownerUserId, ownerId), inArray(files.state, ["uploading", "checking"])));
  const day = await db
    .select({ at: files.createdAt, size: files.declaredSize })
    .from(files)
    .where(and(eq(files.ownerUserId, ownerId), gt(files.createdAt, new Date(nowMs - DAY_MS))))
    .orderBy(asc(files.createdAt));
  const [people] = await db
    .select({ n: sql<number>`count(*)::int`.mapWith(Number) })
    .from(roomMembers)
    .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "user")));
  return {
    roomBytes: room?.room ?? 0,
    mineBytes: room?.mine ?? 0,
    people: people?.n ?? 0,
    siteBytes: site?.bytes ?? 0,
    openUploads: open?.n ?? 0,
    day: day.map((r) => ({ at: r.at.getTime(), size: r.size })),
  };
}

/** A room's numbers: its limit (a DM's is smaller) and one person's share of it, people counted now. */
export function quotaLimits(limits: FilesLimits, room: { isDm: boolean }, people: number) {
  const roomMax = room.isDm ? limits.dmBytes : limits.roomBytes;
  return { roomMax, share: personShare(roomMax, people) };
}

/** Seconds until enough of the day's rows are older than a day that one more (of `size` bytes) fits. */
function dayWait(day: QuotaFacts["day"], nowMs: number, fits: (dropped: number) => boolean): number {
  for (let i = 0; i < day.length; i++) {
    if (fits(i + 1)) return Math.max(1, Math.ceil((day[i].at + DAY_MS - nowMs) / 1000));
  }
  return Math.ceil(DAY_MS / 1000);
}

/**
 * The refusal a start of `size` bytes meets, or null. Checked in this order (the spec lists the sentences, not an
 * order): 6 unfinished uploads (409), the day's files and bytes (429 with retryAfter), the site's ceiling (507), the
 * room full (409), my share (409).
 */
export function startRefusal(limits: FilesLimits, facts: QuotaFacts, room: { isDm: boolean }, size: number, nowMs: number): HttpError | null {
  if (facts.openUploads >= limits.openUploads) return new HttpError(409, uploadsGoing(limits.openUploads));
  const count = facts.day.length;
  if (count >= limits.dayFiles) {
    const wait = dayWait(facts.day, nowMs, (dropped) => count - dropped < limits.dayFiles);
    return new RateLimitError(wait, dayFilesUsed(wait * 1000));
  }
  const dayBytes = facts.day.reduce((s, r) => s + r.size, 0);
  if (dayBytes + size > limits.dayBytes) {
    let freed = 0;
    const wait = dayWait(facts.day, nowMs, (dropped) => {
      freed = facts.day.slice(0, dropped).reduce((s, r) => s + r.size, 0);
      return dayBytes - freed + size <= limits.dayBytes;
    });
    return new RateLimitError(wait, dayBytesUsed(wait * 1000));
  }
  if (facts.siteBytes + size > limits.siteBytes) return new HttpError(507, FILES_SENTENCES.noRoom);
  const { roomMax, share } = quotaLimits(limits, room, facts.people);
  if (facts.roomBytes + size > roomMax) return new HttpError(409, roomFilesFull(roomMax));
  if (facts.mineBytes + size > share) return new HttpError(409, shareUsed(share));
  return null;
}

/** GET /rooms/:id/files/usage from the same facts. */
export function roomUsage(limits: FilesLimits, facts: QuotaFacts, room: { isDm: boolean }): RoomFileUsage {
  const { roomMax, share } = quotaLimits(limits, room, facts.people);
  return {
    usedBytes: facts.roomBytes,
    maxBytes: roomMax,
    mine: { bytes: facts.mineBytes, maxBytes: share },
    day: { bytes: facts.day.reduce((s, r) => s + r.size, 0), maxBytes: limits.dayBytes, files: facts.day.length, maxFiles: limits.dayFiles },
  };
}
