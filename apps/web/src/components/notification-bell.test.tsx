// @vitest-environment jsdom
// What: the notification bell (components/NotificationBell.tsx) when its reads and marks race live notifications, in
// jsdom: api.listNotifications, api.markNotificationsRead, api.subscribe and api.onReconnect are spied, so each test
// decides when an answer or a notification lands.
// Why: the badge is the one number a person trusts to say someone needs them. A mark-read's answer counted before a
// new mention was written must not take that mention's 1 away, and of two first-page reads in flight only the newest
// may replace the list.
// How to tell it works: `npm test -w apps/web` (this file). Both tests failed before the bell numbered its reads and
// counted live notifications against its marks.
// What makes it stale: the bell's labels ("Notifications, N unread", MARK ALL READ), the api methods it calls.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import type { NotificationView, NotificationsPage } from "@commons/shared";
import { api, type LiveEvent } from "../api/client";
import { NotificationBell } from "./NotificationBell";
import { rememberBell } from "./notification-state";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  rememberBell(undefined, { items: [], unread: 0, hasMore: false });
  vi.restoreAllMocks();
});

const note = (id: string, createdAt: string, readAt?: string): NotificationView =>
  ({ id, kind: "mention", createdAt, roomId: "r1", roomName: "planning", excerpt: id, ...(readAt ? { readAt } : {}) });
const page = (items: NotificationView[], unread: number): NotificationsPage => ({ notifications: items, unread, hasMore: false });
const label = () => document.querySelector(".nbell-btn")?.getAttribute("aria-label");

/** The bell mounted with its reads and marks held: `answer(i, page)` answers the i-th read, `live` sends one. */
async function mountBell() {
  const reads: ((p: NotificationsPage) => void)[] = [];
  vi.spyOn(api, "listNotifications").mockImplementation(() => new Promise((resolve) => { reads.push(resolve); }));
  const marks: ((r: { unread: number }) => void)[] = [];
  vi.spyOn(api, "markNotificationsRead").mockImplementation(() => new Promise((resolve) => { marks.push(resolve); }));
  let onUser: ((ev: LiveEvent) => void) | undefined;
  vi.spyOn(api, "subscribe").mockImplementation((_ids, fn) => { onUser = fn; return () => undefined; });
  let reconnect: (() => void) | undefined;
  vi.spyOn(api, "onReconnect").mockImplementation((fn) => { reconnect = fn; return () => undefined; });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<MemoryRouter><NotificationBell meId="u_bell" /></MemoryRouter>); });
  return {
    reads: () => reads.length,
    answer: async (i: number, p: NotificationsPage) => { await act(async () => { reads[i](p); }); },
    markAnswer: async (i: number, unread: number) => { await act(async () => { marks[i]({ unread }); }); },
    live: async (n: NotificationView) => {
      await act(async () => { onUser!({ event: "notification.created", roomId: "", at: "", data: n } as unknown as LiveEvent); });
    },
    reconnect: async () => { await act(async () => { reconnect!(); }); },
    click: async (sel: string) => { await act(async () => { (document.querySelector(sel) as HTMLElement).click(); }); },
  };
}

describe("the bell: reads and marks against live notifications", () => {
  it("a mark-read answer counted before a live mention does not take that mention's 1 away", async () => {
    const bell = await mountBell();
    await bell.answer(0, page([note("n0", "2026-12-04T09:00:00Z")], 1));
    expect(label()).toBe("Notifications, 1 unread");
    await bell.click(".nbell-btn"); // the panel opens and reads its first page again
    await bell.answer(1, page([note("n0", "2026-12-04T09:00:00Z")], 1));
    await bell.click(".nbell-all"); // MARK ALL READ: sent, the badge goes to 0 at once
    expect(label()).toBe("Notifications");
    await bell.live(note("n1", "2026-12-04T09:02:00Z")); // a new mention, live, while the mark is out
    expect(label()).toBe("Notifications, 1 unread");
    await bell.markAnswer(0, 0); // the mark's answer, counted before n1 was written
    expect(label()).toBe("Notifications, 1 unread");
    // The bell reads again after a mark; that answer has the server's word on both.
    expect(bell.reads()).toBe(3);
    await bell.answer(2, page([note("n1", "2026-12-04T09:02:00Z"), note("n0", "2026-12-04T09:00:00Z", "2026-12-04T09:01:00Z")], 1));
    expect(label()).toBe("Notifications, 1 unread");
  });

  it("two first-page reads in flight: the older one's answer, landing last, does not replace the newer one's", async () => {
    const bell = await mountBell();
    await bell.answer(0, page([], 0));
    await bell.reconnect();
    await bell.reconnect();
    expect(bell.reads()).toBe(3);
    await bell.answer(2, page([note("n2", "2026-12-04T09:05:00Z")], 1));
    expect(label()).toBe("Notifications, 1 unread");
    await bell.answer(1, page([], 0)); // read before n2 was written
    expect(label()).toBe("Notifications, 1 unread");
  });
});
