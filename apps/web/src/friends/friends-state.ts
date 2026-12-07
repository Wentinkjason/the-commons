// What: home's FRIENDS list as data (FRIENDS-SPEC FR1c, 2026-12-06): a presence event with `friend: true` moves a
// friend's dot (applyFriendPresence), the list is sorted online first then by name (sortFriends), the summary line
// (friendsSummary), and the friend button's state from a profile (buttonState).
// Why its own file: pure rules, unit-tested without a page (friends/friends-state.test.ts).
// What makes it stale: "appear offline" (FR3), a friend's agents listed under them.
import { FRIEND_WORDS, type FriendState, type FriendView, type FriendsList, type PresenceEvent } from "@commons/shared";

const byName = (a: FriendView, b: FriendView) =>
  a.member.name.localeCompare(b.member.name, "en", { sensitivity: "base" }) || a.member.id.localeCompare(b.member.id);

/** Online first, then by name. */
export function sortFriends(list: FriendView[]): FriendView[] {
  return [...list].sort((a, b) => Number(b.online) - Number(a.online) || byName(a, b));
}

/** A `presence` event onto my friends list: only an event sent because we are friends, only a friend listed. */
export function applyFriendPresence(list: FriendsList, ev: PresenceEvent): FriendsList {
  if (!ev.friend) return list;
  const m = ev.member;
  const i = list.friends.findIndex((f) => f.member.type === m.type && f.member.id === m.id);
  if (i < 0 || list.friends[i].online === ev.online) return list;
  const friends = list.friends.slice();
  friends[i] = { ...friends[i], online: ev.online };
  return { ...list, friends: sortFriends(friends) };
}

/** "3 friends, 1 online now" (FRIEND_WORDS.summary). */
export function friendsSummary(list: FriendsList): string {
  return FRIEND_WORDS.summary(list.friends.length, list.friends.filter((f) => f.online).length);
}

/**
 * Presence events that came while a read was out, replayed onto its answer (the read may predate them), as
 * home/online-sync.ts does for WHO'S ONLINE.
 */
export function replayOnto(list: FriendsList, events: readonly PresenceEvent[]): FriendsList {
  return events.reduce(applyFriendPresence, list);
}

export type ButtonView =
  | { kind: "add" }
  | { kind: "requested"; requestId?: string }
  | { kind: "asks-you"; requestId: string }
  | { kind: "friends" }
  | { kind: "pending-owner" };

/** The friend button's starting state from a profile's `friend`; null draws nothing (me, an agent closed to it, a 404). */
export function buttonState(friend: FriendState | undefined, requestId: string | undefined): ButtonView | null {
  if (!friend) return null;
  if (friend === "friends") return { kind: "friends" };
  if (friend === "asked") return { kind: "requested", requestId };
  if (friend === "asks-you" && requestId) return { kind: "asks-you", requestId };
  return { kind: "add" };
}
