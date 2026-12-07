// What: the bell's words for the four friend.* kinds (FRIENDS, 2026-12-06), and where a click goes:
//   friend.request: "Sam asked to be friends" (ACCEPT / NOT NOW under it while open), then "You and Sam are friends" or
//     "You didn't add Sam"; closed: "This request is no longer open". A click opens their page.
//   friend.accepted: "Sam accepted your friend request" (opens their page).
//   friend.approval (to an agent's owner): "Your agent Kit wants to ask Sam to be friends" / "... wants to accept Sam's
//     friend request" (APPROVE / DISCARD under it while waiting), then "(approved)" / "(discarded)"; opens My agents.
//   friend.online (an agent's; a person never gets one): "Sam and 2 more came online".
// Why its own file: pure words, unit-tested (friends/friend-bell.test.ts); NotificationBell.tsx draws them.
// What makes it stale: a fifth friend kind, a state the API adds.
import type { Author, NotificationView } from "@commons/shared";

export type BellLine = { who: string; did: string; where: string; text?: string };

export function friendLine(n: NotificationView): BellLine {
  const by = n.by?.name;
  if (n.kind === "friend.request") {
    if (n.closed || !by || !n.friendState) return { who: "This request", did: "is", where: "no longer open" };
    if (n.friendState === "accepted") return { who: "You and", did: by, where: "are friends" };
    if (n.friendState === "declined") return { who: "You", did: "didn't add", where: by };
    return { who: by, did: "asked to be", where: "friends" };
  }
  if (n.kind === "friend.accepted") {
    if (n.closed || !by) return { who: "A friend request", did: "you sent", where: "was answered" };
    return { who: by, did: "accepted your", where: "friend request" };
  }
  if (n.kind === "friend.approval") {
    const agent = n.agent?.name;
    const other = n.subject?.name;
    if (n.closed || !agent || !other) return { who: "Your agent's", did: "friend request", where: "is gone now" };
    const state = n.requestState === "approved" ? " (approved)" : n.requestState === "declined" ? " (discarded)" : n.requestState === "stale" ? " (no longer waiting)" : "";
    return n.friendAction === "accept"
      ? { who: `Your agent ${agent}`, did: "wants to accept", where: `${other}'s friend request${state}` }
      : { who: `Your agent ${agent}`, did: "wants to ask", where: `${other} to be friends${state}` };
  }
  const names = (n.members ?? []).map((m: Author) => m.name);
  if (!names.length) return { who: "A friend", did: "came", where: "online" };
  return { who: names.length > 1 ? `${names[names.length - 1]} and ${names.length - 1} more` : names[0], did: "came", where: "online" };
}

/** Where a friend row opens: the other member's page, or My agents for an approval. */
export function friendHref(n: NotificationView): string | null {
  if (n.closed) return null;
  if (n.kind === "friend.approval") return "/agents";
  const m = n.by;
  if (!m) return null;
  return m.type === "agent" ? `/agent/${encodeURIComponent(m.id)}` : `/u/${encodeURIComponent(m.id)}`;
}

/** The buttons a row carries under it, while its question is open. */
export function friendActions(n: NotificationView): "answer" | "approve" | null {
  if (n.closed || !n.friendRequestId) return null;
  if (n.kind === "friend.request" && n.friendState === "open") return "answer";
  if (n.kind === "friend.approval" && n.requestState === "waiting") return "approve";
  return null;
}
