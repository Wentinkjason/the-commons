// What: UPLOADS-SPEC F1d rule 2, "visible exactly as its unit": fileVisibleSql(f, rm), the SQL that says whether a files
// row (alias f) is visible to a room_members row (alias rm), built on core/access.ts visibleSql; and fileForActor, the
// only door every file read goes through (GET /files/:id, its content and thumb, their HEADs, PATCH /files/:id).
// Why: one query decides, so every door answers the same 404 for everything a caller may not see: an unknown or
// malformed id, another room's file, not a member, a removed member, a deleted room, a deleted message, a message the
// read scope hides, a removed, purged or held file. A caller can't tell any of those apart (rule 2).
// How to tell it works: files/privacy.test.ts (every door as a stranger, a removed member, a member who left, a guessed
// and a malformed id equals the unknown-id answer; another member can't fetch my unattached file; a deleted message's
// file is 404 at once), files/attach.test.ts (the stub only while the unit is still visible).
// What makes it stale: F3 (the JS twin isFileVisible and its fixture test; agents read through here), F4 (cards,
// comments and docs join through unitVisibleSql), Phase 3's unitVisibleSql landing on main.
import { and, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import type { Actor } from "@commons/shared";
import type { Db } from "../db/index.js";
import { files, roomMembers, rooms } from "../db/schema.js";
import { visibleSql } from "../core/access.js";
import { isUuid, type MemberRow, type RoomRow } from "../core/common.js";
import type { FileRow } from "./views.js";

const ALIAS = /^[a-z_][a-z0-9_]*$/;

/**
 * True where files row `f` is visible to room_members row `rm` (same room is the caller's join; this decides the unit
 * only): (a) unattached and `rm` is its uploader, or (b) attached to a message of that room that is not deleted and
 * that visibleSql shows to `rm`. Never NULL (coalesce). Aliases are code constants: anything else throws.
 */
export function fileVisibleSql(f: string, rm: string): SQL {
  if (!ALIAS.test(f) || !ALIAS.test(rm)) throw new Error(`fileVisibleSql: bad alias ${f} / ${rm}`);
  const F = sql.raw(`"${f}"`);
  const R = sql.raw(`"${rm}"`);
  return sql`coalesce((
    (${F}.unit_id is null and ${F}.uploader_type = ${R}.member_type and ${F}.uploader_id = ${R}.member_id)
    or (${F}.unit_type = 'corner' and ${R}.member_type = 'user' and ${F}.unit_id = ${R}.member_id
          and ${F}.uploader_type = 'user' and ${F}.uploader_id = ${R}.member_id)
    or (${F}.unit_type = 'message' and exists (select 1 from messages fv_m
          where fv_m.id = ${F}.unit_id and fv_m.room_id = ${F}.room_id and fv_m.deleted_at is null
            and ${visibleSql("fv_m", rm)}))), false)`;
}

export interface FileForActor { file: FileRow; member: MemberRow; room: RoomRow }

/**
 * The only door (rule 2): the files row by id, joined to the caller's room_members row and to its room with
 * `deleted_at IS NULL`, visible by fileVisibleSql, and `ready` and not held. `removed: true` (GET /files/:id only) also
 * finds a removed or purged file, or a held one, whose unit the caller can still see (the stub). An unattached removed
 * file has no unit to see, so it is never found that way. Null for everything else, malformed ids included.
 */
export async function fileForActor(db: Db, actor: Actor, idIn: unknown, opts: { removed?: boolean } = {}): Promise<FileForActor | null> {
  if (!isUuid(idIn)) return null;
  const id = idIn.toLowerCase();
  const live = and(eq(files.state, "ready"), isNull(files.heldAt));
  const state = opts.removed
    ? or(live, and(isNotNull(files.unitId), or(inArray(files.state, ["removed", "purged"]), and(eq(files.state, "ready"), isNotNull(files.heldAt)))))
    : live;
  const [row] = await db
    .select({ file: files, member: roomMembers, room: rooms })
    .from(files)
    .innerJoin(rooms, and(eq(rooms.id, files.roomId), isNull(rooms.deletedAt)))
    .innerJoin(roomMembers, and(
      eq(roomMembers.roomId, files.roomId), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id),
    ))
    .where(and(eq(files.id, id), state, fileVisibleSql("files", "room_members")))
    .limit(1);
  return row ?? null;
}
