// Unit tests for the bell's pure state (notification-state.ts): the per-account mount cache and relative time.
// WHY: both defects were invisible in a single-account, clock-in-sync browser check. The cache once carried one
// account's notifications into the next account's bell after a sign-out/sign-in in the same tab, and a timestamp
// ahead of the browser clock read "in 9 hours" (the mock's seeded mention did this every morning).
// Works when: `npm test -w apps/web` passes. Stale when: notification-state.ts changes shape.
import { describe, expect, it } from "vitest";
import type { NotificationView } from "@commons/shared";
import { EMPTY_BELL, bellSeed, reduceBell, relativeTime, rememberBell } from "./notification-state";

const n = (id: string, excerpt: string): NotificationView => ({ id, kind: "mention", excerpt, createdAt: "2026-12-01T10:00:00Z" });

describe("bell cache", () => {
  it("is per account: a different user id starts empty, the same user id gets its own state back", () => {
    const ann = reduceBell(EMPTY_BELL, { type: "page", page: { notifications: [n("1", "@Ann the door code is 4412")], unread: 3, hasMore: false }, append: false });
    rememberBell("ann", ann);
    expect(bellSeed("ann")).toEqual(ann);
    // Ann signs out, Bob signs in on the same tab: Bob's bell must not start with Ann's badge or list.
    expect(bellSeed("bob")).toEqual(EMPTY_BELL);
    expect(bellSeed(undefined)).toEqual(EMPTY_BELL);
    rememberBell("bob", EMPTY_BELL);
    expect(bellSeed("ann")).toEqual(EMPTY_BELL); // only the latest account is kept
  });
});

describe("live notifications", () => {
  const page = (items: NotificationView[], unread: number) =>
    reduceBell(EMPTY_BELL, { type: "page", page: { notifications: items, unread, hasMore: false }, append: false });

  it("a new row goes on top and counts once; the same row again doesn't count twice", () => {
    const s = page([n("1", "older")], 1);
    const fresh = { ...n("2", "newer"), createdAt: "2026-12-01T11:00:00Z" };
    const once = reduceBell(s, { type: "live", n: fresh });
    expect(once.items.map((x) => x.id)).toEqual(["2", "1"]);
    expect(once.unread).toBe(2);
    expect(reduceBell(once, { type: "live", n: fresh })).toEqual(once);
  });

  it("a row the bell lists that comes again changed (a card.comment moved to a card.mention) replaces it in place, counted once", () => {
    const comment: NotificationView = { id: "7", kind: "card.comment", excerpt: "a plain remark", createdAt: "2026-12-01T10:00:00Z" };
    const s = page([{ ...n("8", "newest"), createdAt: "2026-12-01T10:30:00Z" }, comment, { ...n("6", "oldest"), createdAt: "2026-12-01T09:00:00Z" }], 2);
    const moved: NotificationView = { ...comment, kind: "card.mention", excerpt: "can you take this one?" };
    const after = reduceBell(s, { type: "live", n: moved });
    expect(after.items.map((x) => [x.id, x.kind, x.excerpt])).toEqual([
      ["8", "mention", "newest"], ["7", "card.mention", "can you take this one?"], ["6", "mention", "oldest"],
    ]);
    expect(after.unread).toBe(2);
  });

  it("a read row brought back unread with a new time (a turn notice) counts again and moves to its place by time", () => {
    const turn: NotificationView = { id: "5", kind: "match.turn", createdAt: "2026-12-01T09:00:00Z", readAt: "2026-12-01T09:05:00Z" };
    const s = page([{ ...n("8", "newest"), createdAt: "2026-12-01T10:30:00Z" }, turn], 1);
    const back: NotificationView = { id: "5", kind: "match.turn", createdAt: "2026-12-01T11:00:00Z" };
    const after = reduceBell(s, { type: "live", n: back });
    expect(after.items.map((x) => [x.id, x.readAt ?? null])).toEqual([["5", null], ["8", null]]);
    expect(after.unread).toBe(2);
  });
});

describe("relativeTime", () => {
  const now = Date.parse("2026-12-01T10:00:00Z");
  it("says 'just now' for a time ahead of this clock (never 'in N hours')", () => {
    expect(relativeTime("2026-12-01T19:12:00Z", now)).toBe("just now");
    expect(relativeTime("2026-12-01T10:01:30Z", now)).toBe("just now");
  });
  it("still phrases the past", () => {
    expect(relativeTime("2026-12-01T09:59:50Z", now)).toBe("just now");
    expect(relativeTime("2026-12-01T08:00:00Z", now)).toMatch(/2 hours ago/);
  });
});
