// What: SPACES-SPEC 1.2's word marks on the spine (GAMES `MOVE`, TABLES `TURN`), from my unread notifications: the
// shell reads GET /notifications once, again whenever one reaches my socket (notification.created), after the socket
// comes back, and when something here marks notifications read (the bell, or a match page I'm looking at, call
// notificationsChanged()). It hands spaceMarks (packages/shared spaces.ts) the kinds of the unread ones; WORK's number
// stays its rooms' unread, as before.
// Why: G2 puts GAMES on the spine with its MOVE mark ("a match waits on my move or a challenge waits on my answer");
// until now the shell passed spaceMarks no kinds at all, so no word mark could ever show.
// How to tell it works: components/unread-kinds.test.ts; e2e/games.mjs (Blake's GAMES reads "Games, your move" when
// Avery's challenge arrives, and the mark goes once he has looked at it).
// What makes it stale: more than 50 unread notifications of other kinds hiding a match one (the page is the newest 50),
// FORUMS and LIBRARY's word marks (they come through here too).
import { useEffect, useState } from "react";
import type { NotificationView } from "@commons/shared";
import type { CommonsApi } from "../api/client";

/** The window event notificationsChanged() fires (the bell listens too, so its count follows a match page's marks). */
export const NOTIFICATIONS_CHANGED = "commons:notifications-read";
const CHANGED = NOTIFICATIONS_CHANGED;

/** Tell the shell that notifications were marked read here (it reads them again). */
export function notificationsChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CHANGED));
}

/** The kinds of the unread notifications in a page (each once, in order). */
export function unreadKindsOf(list: readonly Pick<NotificationView, "kind" | "readAt">[]): string[] {
  return [...new Set(list.filter((n) => !n.readAt).map((n) => n.kind))];
}

/** Same kinds, same order: the shell keeps its array (and so the spine's marks) when nothing changed. */
export const sameKinds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((k, i) => k === b[i]);

export function useUnreadKinds(api: Pick<CommonsApi, "listNotifications" | "subscribe" | "onReconnect">, meId: string | undefined): string[] {
  const [kinds, setKinds] = useState<string[]>([]);
  useEffect(() => {
    if (!meId) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      clearTimeout(timer);
      // A burst (an event and a mark together) reads once.
      timer = setTimeout(() => {
        api.listNotifications({ limit: 50 }).then((page) => {
          if (!live) return;
          const next = unreadKindsOf(page.notifications);
          setKinds((prev) => (sameKinds(prev, next) ? prev : next));
        }, () => undefined);
      }, 150);
    };
    read();
    const offEvents = api.subscribe([], (ev) => { if (ev.event === "notification.created") read(); });
    const offReconnect = api.onReconnect(read);
    const w = typeof window === "undefined" ? undefined : window; // HomePage.test.ts runs the shell in Node
    w?.addEventListener(CHANGED, read);
    return () => {
      live = false;
      clearTimeout(timer);
      offEvents?.();
      offReconnect?.();
      w?.removeEventListener(CHANGED, read);
    };
  }, [api, meId]);
  return kinds;
}
