// What: the state rules of room delete on the web (PHASE1-SPEC S2 "Room delete", 2026-12-02), as plain functions:
// when the confirm lets DELETE ROOM go, what a room.deleted event does to the room list and the open room, what the
// confirm says, and how the profile's "Deleted rooms" list reads a purge date.
// Why: the page code (RoomView's header menu, HomePage, ProfilePage) only calls these, so `npm test -w apps/web` covers
// the decisions without a DOM; the browser check e2e/room-delete.mjs covers the wiring.
// How to tell it works: room-delete.test.ts passes, and e2e/room-delete.mjs prints ROOM DELETE PASS.
// What makes it stale: the API's confirm rule (roomConfirmMatches, shared) or ROOM_RESTORE_DAYS changing, or room.deleted
// changing shape (packages/shared).
import { ROOM_RESTORE_DAYS, roomConfirmMatches, type DeletedRoom, type RoomSummary } from "@commons/shared";

/**
 * The API's rule (rooms/delete.ts), the same shared function: the typed text equals the room's current name with both
 * read as the page shows them (whitespace runs one space, invisible characters out; packages/shared roomConfirmKey).
 * Case and every visible character count. Repair 2026-12-02: it was trim-then-exact, so "two  spaces" (shown as
 * "two spaces") could never be deleted from the page.
 */
export function confirmMatches(typed: string, roomName: string): boolean {
  return roomConfirmMatches(typed, roomName);
}

/** What the confirm says, plainly: who loses what, now, and how to undo it. */
export function deleteWarning(roomName: string): string {
  return `Everyone in #${roomName} loses the room now: its messages, members and invites go with it. ` +
    `You can restore it from your profile for ${ROOM_RESTORE_DAYS} days; after that it is gone for good.`;
}

export interface RoomDeletedOutcome<T extends { id: string }> {
  /** The list without the room (the same array when it wasn't there). */
  rooms: T[] | undefined;
  /** The room was the open one: leave it (go to the first room left, or the empty page). */
  leave: boolean;
  /** Its name, for the notice ("#name was deleted"), when the list had it. */
  name?: string;
}

/**
 * A room.deleted event (or my own delete's 204): drop the room from the list; if it is the open room, the page must
 * leave it. Idempotent: the event after my own 204 changes nothing.
 */
export function applyRoomDeleted<T extends { id: string; name: string }>(
  rooms: T[] | undefined, roomId: string, activeId: string | undefined,
): RoomDeletedOutcome<T> {
  const gone = rooms?.find((r) => r.id === roomId);
  return {
    rooms: gone ? rooms!.filter((r) => r.id !== roomId) : rooms,
    leave: activeId === roomId,
    ...(gone ? { name: gone.name } : {}),
  };
}

/** Where to go after leaving a deleted room: the first normal room left, else the first DM, else "/". */
export function nextRoomPath(rooms: readonly RoomSummary[] | undefined): string {
  const next = rooms?.find((r) => !r.dm) ?? rooms?.[0];
  return next ? `/r/${next.id}` : "/";
}

const dateFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** "GONE FOR GOOD DEC 31, 2026 (IN 29 DAYS)" for a purge date; "TODAY" inside the last day. */
export function purgeLabel(purgeAt: string, now: Date = new Date()): string {
  const ms = Date.parse(purgeAt) - now.getTime();
  const days = Math.ceil(ms / 86_400_000);
  const when = days <= 1 ? "TODAY" : `IN ${days} DAYS`;
  return `GONE FOR GOOD ${dateFmt.format(new Date(purgeAt)).toUpperCase()} (${when})`;
}

/** The deleted list after a restore (or a refusal saying it's no longer there): that row goes. */
export function withoutDeleted(list: DeletedRoom[], roomId: string): DeletedRoom[] {
  return list.filter((r) => r.id !== roomId);
}

/** "4 members" / "1 member": counts every member it had, agents included. */
export function memberCountLabel(n: number): string {
  return `${n} ${n === 1 ? "member" : "members"}`;
}
