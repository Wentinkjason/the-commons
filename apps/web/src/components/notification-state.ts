// The notification bell's state, kept apart from the React component so it can be unit-tested without a browser:
// the reducer, the relative-time label, and the per-account cache that seeds the bell on every mount.
// WHY its own file (repair, 2026-12-01): the cache used to be one module-level value with no owner, so after a
// sign-out and a sign-in in the same tab the next account's bell started with the previous account's badge and
// list (who mentioned them, where, the excerpts). It is now keyed by the signed-in user's id. relativeTime also
// clamps future timestamps (a browser clock behind the server's) to "just now" instead of "in N minutes".
// Works when: notification-state.test.ts passes. Stale when: a second notification kind arrives, or the bell stops
// remounting per room (then the cache isn't needed at all).
import type { NotificationView, NotificationsPage } from "@commons/shared";

export interface BellState { items: NotificationView[]; unread: number; hasMore: boolean }
export type BellAction =
  | { type: "page"; page: NotificationsPage; append: boolean }
  | { type: "live"; n: NotificationView }
  | { type: "read"; ids?: string[]; all?: boolean; at: string }
  | { type: "unread"; unread: number };

export const EMPTY_BELL: BellState = { items: [], unread: 0, hasMore: false };

export function reduceBell(s: BellState, a: BellAction): BellState {
  switch (a.type) {
    case "page": {
      if (!a.append) return { items: a.page.notifications, unread: a.page.unread, hasMore: a.page.hasMore };
      const known = new Set(s.items.map((n) => n.id));
      return { items: [...s.items, ...a.page.notifications.filter((n) => !known.has(n.id))], unread: a.page.unread, hasMore: a.page.hasMore };
    }
    case "live":
      if (s.items.some((n) => n.id === a.n.id)) return s; // the list fetch already had it: don't double count
      return { ...s, items: [a.n, ...s.items], unread: s.unread + (a.n.readAt ? 0 : 1) };
    case "read": {
      const hit = (n: NotificationView) => !n.readAt && (a.all || a.ids?.includes(n.id));
      const newlyRead = s.items.filter(hit).length;
      return {
        ...s,
        items: s.items.map((n) => (hit(n) ? { ...n, readAt: a.at } : n)),
        unread: a.all ? 0 : Math.max(0, s.unread - newlyRead),
      };
    }
    case "unread":
      return { ...s, unread: a.unread };
  }
}

// The bell lives in RoomView, which remounts per room; this keeps the badge from blinking to 0 on every switch.
// Keyed by user id: another account signing in on the same tab starts empty, never with the last account's list.
let cached: { userId: string; state: BellState } | null = null;

/** The state a freshly mounted bell starts from for this user. */
export function bellSeed(userId: string | undefined): BellState {
  return userId !== undefined && cached?.userId === userId ? cached.state : EMPTY_BELL;
}

/** Remember the bell's state for this user (the next mount for the same user starts from it). */
export function rememberBell(userId: string | undefined, state: BellState) {
  cached = userId === undefined ? null : { userId, state };
}

const rtf = typeof Intl !== "undefined" && "RelativeTimeFormat" in Intl ? new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }) : null;
const dateFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
export function relativeTime(iso: string, now = Date.now()): string {
  // Clamp the future to now: a browser clock behind the server's must not say "in 1 minute" for a fresh mention.
  const s = Math.min(0, Math.round((new Date(iso).getTime() - now) / 1000));
  const abs = Math.abs(s);
  if (abs < 45) return "just now";
  if (!rtf) return dateFmt.format(new Date(iso));
  if (abs < 3600) return rtf.format(Math.round(s / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(s / 3600), "hour");
  if (abs < 7 * 86400) return rtf.format(Math.round(s / 86400), "day");
  return dateFmt.format(new Date(iso));
}
