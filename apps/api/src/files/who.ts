// What: the room's files switch as F1 reads it: filesWho (a room's `files.who`, a DM always `members`) and
// assertMayAddFiles (the start's three 403 sentences: guests, files off, mods only). Moved here from files/uploads.ts
// in F1d (2026-12-03), which re-exports both.
// Why: postMessage checks the switch again when it attaches (files/attach.ts), and chat/service.ts must not import
// files/uploads.ts (that file imports chat/service.ts for the quota lock: a cycle).
// How to tell it works: files/upload.test.ts (the start's 403s), files/attach.test.ts (the same 403s at attach).
// F1e (2026-12-03): PATCH /rooms/:id/settings writes `files.who` and making a room public sets `mods` (rooms/agents.ts
// mergeFilesWho); GET /rooms/:id reads it through filesWho (files/remove.test.ts "the room's switch").
// What makes it stale: F3 (an agent's `upload` permission joins assertCan, and this check moves in there).
import { FILES_SENTENCES } from "@commons/shared";
import { HttpError } from "../errors.js";
import type { MemberRow, RoomRow } from "../core/common.js";

const S = FILES_SENTENCES;

/** What files.who a room has (F1e sets it; a DM is always members). */
export type FilesWho = "members" | "mods" | "off";
export function filesWho(room: RoomRow): FilesWho {
  if (room.dmKey) return "members";
  const who = (room.settings as { files?: { who?: unknown } } | null)?.files?.who;
  return who === "mods" || who === "off" ? who : "members";
}

/** May this member add files here (UPLOADS-SPEC F1c start, F1d attach, F1e's switch)? Throws the 403 sentence if not. */
export function assertMayAddFiles(room: RoomRow, member: MemberRow): void {
  if (member.role === "guest") throw new HttpError(403, S.guests);
  const who = filesWho(room);
  if (who === "off") throw new HttpError(403, S.roomOff);
  if (who === "mods" && member.role !== "owner" && member.role !== "mod") throw new HttpError(403, S.modsOnly);
}
