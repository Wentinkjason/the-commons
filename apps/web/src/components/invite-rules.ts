// What: the words and rules of a room's INVITES section (RoomInvites.tsx) and the + INVITE popover (RoomView.tsx), PHASE3-SPEC
// M1 as the owner decided it on 2026-12-04 (PLAN.md TG 37223 item 5: "Invite links: a list with REVOKE; new links last 7
// days and 25 uses"): who sees the section, what each row says (its status, who made it and when, uses, when it ends,
// who revoked it for the owner and mods), who may revoke a row, and the confirm's words, which name the code.
// Why: one place for the sentences, so the dialog, the popover and their tests can't drift apart; the API holds the rules
// (apps/api/src/rooms/invites.ts) and these only mirror what it already decided.
// How to tell it works: components/invite-rules.test.ts; components/room-invites.test.tsx; e2e/invites.mjs.
// What makes it stale: the API's defaults (packages/shared INVITE_DEFAULT_*), a new status, or the list gaining paging.
import { INVITE_SENTENCES, type Invite, type InviteStatus, type Room, type RoomRole } from "@commons/shared";

/** The section is for everyone in a room but a DM; a guest makes no codes, so a guest's menu leaves it out. */
export const invitesShown = (room: Pick<Room, "dm" | "myRole">): boolean => !room.dm && room.myRole !== "guest";

/** The owner and mods see every code in the room (and who revoked one); anyone else the codes they made. */
export const seesAll = (role: RoomRole | undefined): boolean => role === "owner" || role === "mod";

/** The line under the dialog's title. */
export const introLine = (role: RoomRole | undefined): string => seesAll(role)
  ? "Every invite link made for this room, newest first. REVOKE stops a link: nobody new can join with it, and people already in stay."
  : "The invite links you made for this room, newest first. REVOKE stops a link: nobody new can join with it, and people already in stay.";

export const emptyLine = (role: RoomRole | undefined): string =>
  seesAll(role) ? "No invite links have been made for this room yet." : "You haven't made any invite links for this room yet.";

/** What the create flow says before a code is made (the API's defaults, in words). */
export const DEFAULTS_LINE = INVITE_SENTENCES.defaults;

const STATUS_WORDS: Record<InviteStatus, string> = { active: "ACTIVE", used_up: "USED UP", expired: "EXPIRED", revoked: "REVOKED" };
/** The row's tag. A code from before the status field reads by `valid`. */
export const statusOf = (inv: Pick<Invite, "status" | "valid">): InviteStatus => inv.status ?? (inv.valid === false ? "expired" : "active");
export const statusWords = (inv: Pick<Invite, "status" | "valid">): string => STATUS_WORDS[statusOf(inv)];

/** "Dec 12, 9:15 PM" (with the year when it isn't this year's), local time; past and future read the same way. */
export function inviteWhen(iso: string | undefined, now: Date): string {
  if (!iso) return "";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const time = at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const sameYear = at.getFullYear() === now.getFullYear();
  const day = at.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
  return `${day}, ${time}`;
}

/** "Made by Sam · Dec 5, 9:15 PM" (no time for a code with no record of when). */
export function madeLine(inv: Pick<Invite, "createdBy" | "createdAt">, meId: string, now: Date): string {
  const who = inv.createdBy ? (inv.createdBy.id === meId ? "you" : inv.createdBy.name) : "someone";
  const when = inviteWhen(inv.createdAt, now);
  return `Made by ${who}${when ? ` · ${when}` : ""}`;
}

/** "3 of 25 uses", "1 of 1 use", or "3 uses, no limit" for a code made before the defaults. */
export function usesLine(inv: Pick<Invite, "uses" | "maxUses">): string {
  if (inv.maxUses == null) return `${inv.uses} ${inv.uses === 1 ? "use" : "uses"}, no limit`;
  return `${inv.uses} of ${inv.maxUses} ${inv.maxUses === 1 ? "use" : "uses"}`;
}

/** "Ends Dec 12, 9:15 PM", "Ended Dec 12, 9:15 PM", or "Never ends" for a code made before the defaults. */
export function endsLine(inv: Pick<Invite, "expiresAt">, now: Date): string {
  if (!inv.expiresAt) return "Never ends";
  const past = new Date(inv.expiresAt).getTime() <= now.getTime();
  return `${past ? "Ended" : "Ends"} ${inviteWhen(inv.expiresAt, now)}`;
}

/** For the owner and mods: "Revoked by Jason · Dec 6, 9:00 AM" (the API sends who and when to them only). */
export function revokedLine(inv: Pick<Invite, "revokedBy" | "revokedAt">, meId: string, now: Date): string | null {
  if (!inv.revokedAt && !inv.revokedBy) return null;
  const who = inv.revokedBy ? (inv.revokedBy.id === meId ? "you" : inv.revokedBy.name) : "someone";
  const when = inviteWhen(inv.revokedAt, now);
  return `Revoked by ${who}${when ? ` · ${when}` : ""}`;
}

/** REVOKE shows on an active code the reader may stop: the owner and mods any, anyone else their own. */
export function canRevoke(inv: Pick<Invite, "status" | "valid" | "createdBy">, role: RoomRole | undefined, meId: string): boolean {
  if (statusOf(inv) !== "active") return false;
  return seesAll(role) || inv.createdBy?.id === meId;
}

/** The one-step confirm, naming the code. */
export const confirmLine = (code: string): string =>
  `Revoke the link with code ${code}? Nobody new can join with it. People already in the room stay.`;

/** The popover's line once a code is made: what this one link is. */
export function madeLinkLine(inv: Pick<Invite, "maxUses" | "expiresAt">, now: Date): string {
  const uses = inv.maxUses == null ? "no use limit" : `${inv.maxUses} ${inv.maxUses === 1 ? "use" : "uses"}`;
  const ends = inv.expiresAt ? `until ${inviteWhen(inv.expiresAt, now)}` : "with no end";
  return `This link: ${uses}, ${ends}.`;
}
