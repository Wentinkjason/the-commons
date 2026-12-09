// The notification bell's state, kept apart from the React component so it can be unit-tested without a browser:
// the reducer, the relative-time label, and the per-account cache that seeds the bell on every mount.
// WHY its own file (repair, 2026-12-01): the cache used to be one module-level value with no owner, so after a
// sign-out and a sign-in in the same tab the next account's bell started with the previous account's badge and
// list (who mentioned them, where, the excerpts). It is now keyed by the signed-in user's id. relativeTime also
// clamps future timestamps (a browser clock behind the server's) to "just now" instead of "in N minutes".
// 2026-12-04: a live notification.created for a row the bell already lists replaces it when it changed (the server
// rewrites a row in place: a card.comment moved to a card.mention); before, the bell kept the old copy, so a mention
// showed as "commented on".
// 2026-12-04: a first page no longer drops a notification that came live while it was being read (it replaced the
// list and the count as read, so the new mention vanished from both until the next read): rows that came live and that
// the page can't have known are kept on it, and counted (firstPage).
// Turn notices (2026-12-04): a turn notice is no longer brought back under its old id; each new turn is a new id whose
// `replaces` names the old one, which the API deleted. The bell drops the replaced row and its unread mark, whether it
// was listed already (live), still on a first page read before the new one (firstPage), or on a later page (append).
// Works when: notification-state.test.ts passes. Stale when: a second notification kind arrives, or the bell stops
// remounting per room (then the cache isn't needed at all).
import type { NotificationView, NotificationsPage } from "@commons/shared";

export interface BellState {
  items: NotificationView[];
  unread: number;
  hasMore: boolean;
  /** Outside review 33 (2026-12-08, NT05): the last page read's `next` cursor, what OLDER asks for (absent: its last id). */
  next?: string;
  /** Ids of rows that came live and no first page has listed since: a first page read before them must not drop them. */
  liveOnly?: string[];
}
export type BellAction =
  | { type: "page"; page: NotificationsPage; append: boolean }
  | { type: "live"; n: NotificationView }
  | { type: "read"; ids?: string[]; all?: boolean; at: string }
  | { type: "unread"; unread: number };

export const EMPTY_BELL: BellState = { items: [], unread: 0, hasMore: false };

/** The server's order, newest first: by time, then by id. */
const newer = (a: NotificationView, b: NotificationView) => a.createdAt > b.createdAt || (a.createdAt === b.createdAt && a.id > b.id);

/**
 * A first page replaces the list, but it was read at one moment and the socket kept talking meanwhile. A row that came
 * live and that the page lacks, though the page covers its time (newer than the page's oldest row, or the page is the
 * whole list), wasn't there when the page was read: it stays, and counts. A row that came live again with a newer time
 * than the page's copy (rewritten in place: a card.comment moved to a card.mention) was rewritten after the read: its live
 * copy stays. Anything
 * else is the page's (a live row older than a full page belongs to a later page).
 */
function firstPage(s: BellState, page: NotificationsPage): BellState {
  const live = new Map(s.items.filter((n) => s.liveOnly?.includes(n.id)).map((n) => [n.id, n]));
  const next = page.next ? { next: page.next } : {};
  if (!live.size) return { items: page.notifications, unread: page.unread, hasMore: page.hasMore, ...next };
  const oldest = page.notifications.reduce<NotificationView | undefined>((m, n) => (!m || newer(m, n) ? n : m), undefined);
  let unread = page.unread;
  const still: string[] = [];
  const items = page.notifications.map((n) => {
    const l = live.get(n.id);
    live.delete(n.id);
    if (!l || l.createdAt <= n.createdAt) return n;
    still.push(l.id);
    unread += (l.readAt ? 0 : 1) - (n.readAt ? 0 : 1);
    return l;
  });
  for (const l of live.values()) {
    if (page.hasMore && oldest && !newer(l, oldest)) continue;
    still.push(l.id);
    items.push(l);
    if (!l.readAt) unread++;
  }
  // A turn notice kept here may replace a row the page, read before it was written, still lists: that row is gone.
  const kept = dropReplaced(items, unread, items.filter((n) => still.includes(n.id)));
  kept.items.sort((a, b) => (newer(a, b) ? -1 : newer(b, a) ? 1 : 0));
  return { items: kept.items, unread: Math.max(0, kept.unread), hasMore: page.hasMore, ...next, ...(still.length ? { liveOnly: still } : {}) };
}

/**
 * Turn notices (2026-12-04): a notification carrying `replaces` took the place of that id, which the API deleted, so a
 * listed row with that id leaves the list, and leaves the count if it was unread.
 */
function dropReplaced(items: NotificationView[], unread: number, by: readonly NotificationView[]): { items: NotificationView[]; unread: number } {
  const ids = new Set(by.flatMap((n) => (n.replaces ? [n.replaces] : [])));
  if (!ids.size) return { items, unread };
  const gone = items.filter((n) => ids.has(n.id));
  if (!gone.length) return { items, unread };
  return { items: items.filter((n) => !ids.has(n.id)), unread: unread - gone.filter((n) => !n.readAt).length };
}

export function reduceBell(s: BellState, a: BellAction): BellState {
  switch (a.type) {
    case "page": {
      if (!a.append) return firstPage(s, a.page);
      const known = new Set(s.items.map((n) => n.id));
      // A later page read before a turn notice's replacement was deleted can still hold it: the newer one listed wins.
      const replaced = new Set(s.items.flatMap((n) => (n.replaces ? [n.replaces] : [])));
      const more = a.page.notifications.filter((n) => !known.has(n.id) && !replaced.has(n.id));
      const { next: _old, ...rest } = s;
      return { ...rest, items: [...s.items, ...more], unread: a.page.unread, hasMore: a.page.hasMore, ...(a.page.next ? { next: a.page.next } : {}) };
    }
    case "live": {
      const had = s.items.find((n) => n.id === a.n.id);
      const liveOnly = s.liveOnly?.includes(a.n.id) ? s.liveOnly : [...(s.liveOnly ?? []), a.n.id];
      if (!had) {
        // Turn notices (2026-12-04): each new turn is a new id that `replaces` my previous one for the match or table
        // (the API deleted it): it leaves the list, and its unread mark with it, so the bell keeps one row per match.
        const { items, unread } = dropReplaced(s.items, s.unread, [a.n]);
        const kept = liveOnly.filter((id) => id !== a.n.replaces);
        return { ...s, items: [a.n, ...items], unread: Math.max(0, unread + (a.n.readAt ? 0 : 1)), liveOnly: kept };
      }
      // A row the bell lists, sent again: unchanged, it is the list fetch's copy (don't double count); changed, the
      // server rewrote it (a card.comment moved to a card.mention), so it replaces the old one, in its place by time,
      // and the count follows its read state.
      if (JSON.stringify(had) === JSON.stringify(a.n)) return s;
      const rest = s.items.filter((n) => n.id !== a.n.id);
      const at = rest.findIndex((n) => n.createdAt < a.n.createdAt || (n.createdAt === a.n.createdAt && n.id < a.n.id));
      const items = at < 0 ? [...rest, a.n] : [...rest.slice(0, at), a.n, ...rest.slice(at)];
      const unread = Math.max(0, s.unread + (had.readAt ? 0 : -1) + (a.n.readAt ? 0 : 1));
      return { ...s, items, unread, liveOnly };
    }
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
  const t = new Date(iso).getTime();
  // Outside review 2026-12-02, M24: a time that isn't one says nothing (RelativeTimeFormat and DateTimeFormat both
  // throw RangeError on it, from inside the bell's render).
  if (!Number.isFinite(t)) return "";
  const s = Math.min(0, Math.round((t - now) / 1000));
  const abs = Math.abs(s);
  if (abs < 45) return "just now";
  if (!rtf) return dateFmt.format(new Date(iso));
  if (abs < 3600) return rtf.format(Math.round(s / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(s / 3600), "hour");
  if (abs < 7 * 86400) return rtf.format(Math.round(s / 86400), "day");
  return dateFmt.format(new Date(iso));
}
