// What: how a room_sanctions row reads (MOD-CONTROLS-SPEC (MC) section 4): to the room's owner and mods (Sanction, the
// list, the issue and lift answers) and to the person it is about (MySanction, GET /me/sanctions).
// Why: a run-out row nobody has tidied yet must read as ended (`expired`, at its end time) everywhere, and the person's
// own view must never carry who did it (owner's decision 2026-12-04, TG 37223 item 2: they read "a mod"); one file so
// every answer agrees.
// How to tell it works: moderation/mute.test.ts ("a timed mute ends by the clock"), moderation/suspend-ban.test.ts
// (GET /me/sanctions after a delete and a purge), moderation/notices.test.ts.
// What makes it stale: appeals (M4 fills `appeal`, `appealed`), or a new end (SanctionEnd).
import type { Author, MySanction, Sanction, SanctionEnd, SanctionKind } from "@commons/shared";
import type { SanctionRow } from "./seats.js";

/** MC section 4: a run-out row not yet tidied reads as ended `expired` at its end time; any other row as stored. */
export function displayEnd(s: Pick<SanctionRow, "endedAt" | "endedHow" | "expiresAt">, now: Date): { endedAt?: Date; endedHow?: SanctionEnd } {
  if (s.endedAt) return { endedAt: s.endedAt, endedHow: (s.endedHow ?? "expired") as SanctionEnd };
  if (s.expiresAt && s.expiresAt.getTime() <= now.getTime()) return { endedAt: s.expiresAt, endedHow: "expired" };
  return {};
}

/** In force at `now` (the same rule as core/access.ts inForce, on a row already read). */
export const inForceRow = (s: Pick<SanctionRow, "endedAt" | "expiresAt">, now: Date) =>
  !s.endedAt && (!s.expiresAt || s.expiresAt.getTime() > now.getTime());

/** A row as the room's owner and mods read it (names included: they are the room's staff). */
export function toSanction(s: SanctionRow, authors: Map<string, Author>, now: Date): Sanction {
  const end = displayEnd(s, now);
  const by = s.byUserId ? authors.get(`user:${s.byUserId}`) : undefined;
  const endedBy = s.endedBy ? authors.get(`user:${s.endedBy}`) : undefined;
  return {
    id: s.id,
    ...(s.roomId ? { roomId: s.roomId } : {}),
    target: authors.get(`${s.targetType}:${s.targetId}`)!,
    kind: s.kind as SanctionKind,
    reason: s.reason,
    ...(by ? { by } : {}),
    byRole: s.byRole === "owner" ? "owner" : "mod",
    createdAt: s.createdAt.toISOString(),
    ...(s.expiresAt ? { expiresAt: s.expiresAt.toISOString() } : {}),
    ...(end.endedAt ? { endedAt: end.endedAt.toISOString(), endedHow: end.endedHow } : {}),
    ...(endedBy && s.endedHow === "lifted" ? { endedBy } : {}),
    ...(s.endReason ? { endReason: s.endReason } : {}),
  };
}

/**
 * A row as the person it is about reads it. `roomLive`: the room exists and isn't deleted (else no id: section 4,
 * "Deleted and purged rooms"); the name is always the one stored at issue. `by` only for a site admin reader.
 */
export function toMySanction(
  s: SanctionRow, now: Date, opts: { roomLive: boolean; canReturn: boolean; by?: Author },
): MySanction {
  const end = displayEnd(s, now);
  return {
    id: s.id,
    room: { ...(opts.roomLive && s.roomId ? { id: s.roomId } : {}), name: s.roomName },
    kind: s.kind as SanctionKind,
    reason: s.reason,
    ...(opts.by ? { by: opts.by } : {}),
    byRole: s.byRole === "owner" ? "owner" : "mod",
    createdAt: s.createdAt.toISOString(),
    ...(s.expiresAt ? { expiresAt: s.expiresAt.toISOString() } : {}),
    ...(end.endedAt ? { endedAt: end.endedAt.toISOString(), endedHow: end.endedHow } : {}),
    ...(s.endReason ? { endReason: s.endReason } : {}),
    canReturn: opts.canReturn,
    appealed: false,
  };
}
