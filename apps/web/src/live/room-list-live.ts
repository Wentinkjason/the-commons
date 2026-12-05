// What: HomePage's live subscription for the room list as two plain functions: the effect body (one subscription for
// every room in the list) and the dependencies React re-runs it on. HomePage.tsx calls exactly these, and the
// random-walk model (room-feed.model.ts) drives the same two, so the gate exercises the re-subscribe the page really
// does: every change of the open room (activeId) or of the list's length runs the cleanup (LiveSocket unsubscribes
// every listed room nobody else holds, i.e. all of them but the one whose RoomView is still mounted) and then
// subscribes the whole list again.
// Why (round 4, 2026-12-02): an independent verifier found that this re-subscribe on every room click lets an ack
// still on the wire from the EARLIER subscribe mark the clicked room live before the hub had re-subscribed it (a
// message posted in that window was never shown and the next one was marked read). The repo's walk wired one
// permanent subscription instead, so it could not see that class; moving the wiring here makes it testable.
// How to tell it works: room-feed.walk.test.ts ("switching rooms" configuration and the others) reports 0 broken,
// and goes red when LiveSocket's per-room `pending` count is removed (docs/PHASE1-SPEC.md, round 4).
// Stale when: HomePage stops subscribing the room list from one effect, or that effect's dependencies change (change
// them HERE, the page and the model both follow).
// Outside review 2026-12-02, M27 (2026-12-04): the dependencies are now the list's rooms (membershipKey), not its
// length and the open room: a room click no longer re-subscribes the list (the walk still drives the re-subscribe a
// join, a leave or a new DM makes), and a same-length swap does re-subscribe (room-list-m27.test.ts).
import type { MessageView } from "@commons/shared";
import type { CommonsApi, LiveHandler } from "../api/client";
import { countsAsUnread } from "./system-lines";

/**
 * Which rooms the list holds, as one string (sorted ids; undefined while the list isn't loaded, "" for a loaded empty
 * list). Outside review 2026-12-02, M27: the subscription keyed on the list's LENGTH, so a same-length swap (one room
 * gone, another come, in one reload) kept subscribing the old room and never the new one, and every event of the new
 * room then reloaded the list again (a loop).
 */
export function membershipKey(rooms: readonly { id: string }[] | undefined): string | undefined {
  return rooms ? rooms.map((r) => r.id).sort().join(",") : undefined;
}

/**
 * The dependency list of HomePage's room-list subscription effect: any change re-subscribes (cleanup, then setup).
 * M27: the rooms the list holds, nothing else. The open room (activeId) is no longer in it: each room click used to
 * unsubscribe and subscribe the whole list again (up to 200 rooms a click); the handler reads the open room from a ref.
 */
export function roomListLiveDeps(rooms: readonly { id: string }[] | undefined): unknown[] {
  return [membershipKey(rooms)];
}

/**
 * The effect body: one subscription for every room in the list (none while the list isn't loaded). A loaded EMPTY
 * list still subscribes (no rooms, like NotificationBell's []), so the socket is dialled and my own member.joined for
 * a first room made or joined on another device reaches this page (review of run 2, finding 4: with zero rooms no
 * component held a subscription, the socket was never opened, and bug 7's fix never reached the most likely case).
 */
export function subscribeRoomList(
  api: Pick<CommonsApi, "subscribe">,
  rooms: readonly { id: string }[] | undefined,
  onEvent: LiveHandler,
): (() => void) | undefined {
  if (!rooms) return undefined;
  return api.subscribe(rooms.map((r) => r.id), onEvent);
}

/**
 * HomePage's live unread: a message.created in a room I'm not looking at adds one to its count, chat only (PHASE3-SPEC
 * B1: a stored system line is never unread, as the API's count agrees). The same list back when nothing changes.
 */
export function bumpUnread<R extends { id: string; unread: number }>(
  rooms: R[] | undefined, roomId: string, message: Partial<MessageView> | undefined, activeId: string | undefined,
): R[] | undefined {
  if (!rooms || roomId === activeId || (message && !countsAsUnread(message as MessageView))) return rooms;
  if (!rooms.some((r) => r.id === roomId)) return rooms;
  return rooms.map((r) => (r.id === roomId ? { ...r, unread: r.unread + 1 } : r));
}
