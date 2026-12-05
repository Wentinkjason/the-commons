// What: the mock's room invite codes (PHASE3-SPEC M1, 2026-12-05) with the API's rules (apps/api/src/rooms/invites.ts):
// a new code lasts 7 days and 25 uses unless asked otherwise; a code's status (revoked, then used up, then expired, else
// active); the list (the owner and mods every code in the room, anyone else theirs, newest first, who revoked one and when
// for the owner and mods only); REVOKE (the owner and mods any active code, anyone their own; 404 / 403 / 409 in the API's
// words). mock.ts seeds #hand-project with one code of each status so ⚙ > INVITES… has something to show.
// Why: the INVITES section (components/RoomInvites.tsx) is clicked through and screenshotted in mock mode too.
// How to tell it works: api/mock-invites.test.ts.
// What makes it stale: the API's rules or sentences changing (packages/shared INVITE_SENTENCES, INVITE_DEFAULT_*).
import {
  INVITE_DEFAULT_SECONDS, INVITE_DEFAULT_USES, INVITE_SENTENCES as S,
  type Author, type CreateInviteRequest, type Invite, type InviteStatus, type RoomRole,
} from "@commons/shared";
import { ApiRequestError } from "./errors";

export interface MockInvite {
  code: string; roomId: string; uses: number; maxUses?: number; expiresAt?: string; createdAt?: string;
  createdBy?: Author; revokedAt?: string; revokedBy?: Author;
  /** The preview's "invited by" name. */
  invitedBy: string;
}

/** The API's one rule (rooms/invites.ts inviteStatus). */
export function mockInviteStatus(i: MockInvite, now: number): InviteStatus {
  if (i.revokedAt) return "revoked";
  if (i.maxUses !== undefined && i.uses >= i.maxUses) return "used_up";
  if (i.expiresAt && Date.parse(i.expiresAt) <= now) return "expired";
  return "active";
}

const staffRole = (role: RoomRole) => role === "owner" || role === "mod";

/** A code as the list shows it to someone whose role is `role` (who revoked it, and when, for the owner and mods only). */
export function mockInviteView(i: MockInvite, role: RoomRole, now: number): Invite {
  const status = mockInviteStatus(i, now);
  return {
    code: i.code, roomId: i.roomId, uses: i.uses,
    ...(i.maxUses !== undefined ? { maxUses: i.maxUses } : {}),
    ...(i.expiresAt ? { expiresAt: i.expiresAt } : {}),
    ...(i.createdAt ? { createdAt: i.createdAt } : {}),
    ...(i.createdBy ? { createdBy: i.createdBy } : {}),
    status, valid: status === "active",
    ...(staffRole(role) && i.revokedAt ? { revokedAt: i.revokedAt, ...(i.revokedBy ? { revokedBy: i.revokedBy } : {}) } : {}),
  };
}

/** A new code: 25 uses and 7 days unless the request asks otherwise (the owner's decision 5 of 2026-12-04). */
export function mockNewInvite(roomId: string, req: CreateInviteRequest, by: Author, now: number): MockInvite {
  return {
    code: Math.random().toString(36).slice(2, 10), roomId, uses: 0,
    maxUses: req.maxUses ?? INVITE_DEFAULT_USES,
    expiresAt: new Date(now + (req.expiresIn ?? INVITE_DEFAULT_SECONDS) * 1000).toISOString(),
    createdAt: new Date(now).toISOString(), createdBy: by, invitedBy: by.name,
  };
}

interface RoomLike { id: string; dm?: boolean; myRole: RoomRole }

/** GET /rooms/:id/invites over the mock's codes. */
export function mockListInvites(all: readonly MockInvite[], room: RoomLike, meId: string, now: number): Invite[] {
  if (room.dm) throw new ApiRequestError(403, "forbidden", S.dmNone);
  const mine = (i: MockInvite) => staffRole(room.myRole) || i.createdBy?.id === meId;
  const when = (i: MockInvite) => (i.createdAt ? Date.parse(i.createdAt) : -Infinity);
  return all.filter((i) => i.roomId === room.id && mine(i))
    .sort((a, b) => when(b) - when(a) || a.code.localeCompare(b.code))
    .map((i) => mockInviteView(i, room.myRole, now));
}

/** POST /rooms/:id/invites/:code/revoke over the mock's codes (it stamps the code it finds). */
export function mockRevokeInvite(all: MockInvite[], room: RoomLike, code: string, me: Author, now: number): Invite {
  if (room.dm) throw new ApiRequestError(403, "forbidden", S.dmNone);
  const inv = all.find((i) => i.roomId === room.id && i.code === code);
  if (!inv) throw new ApiRequestError(404, "not_found", S.notFound);
  if (!staffRole(room.myRole) && inv.createdBy?.id !== me.id) throw new ApiRequestError(403, "forbidden", S.notYours);
  const status = mockInviteStatus(inv, now);
  if (status !== "active") {
    throw new ApiRequestError(409, "conflict", status === "revoked" ? S.alreadyRevoked : status === "used_up" ? S.usedUp : S.expired);
  }
  inv.revokedAt = new Date(now).toISOString();
  inv.revokedBy = me;
  return mockInviteView(inv, room.myRole, now);
}
