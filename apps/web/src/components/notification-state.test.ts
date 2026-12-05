// Unit tests for the bell's pure state (notification-state.ts): the per-account mount cache and relative time.
// WHY: both defects were invisible in a single-account, clock-in-sync browser check. The cache once carried one
// account's notifications into the next account's bell after a sign-out/sign-in in the same tab, and a timestamp
// ahead of the browser clock read "in 9 hours" (the mock's seeded mention did this every morning). Since 2026-12-04
// also a first page read while notifications came live (it used to drop them from the list and the count).
// Works when: `npm test -w apps/web` passes. Stale when: notification-state.ts changes shape.
import { describe, expect, it } from "vitest";
import type { NotificationView } from "@commons/shared";
import { EMPTY_BELL, bellSeed, reduceBell, relativeTime, rememberBell, type BellState } from "./notification-state";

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

describe("a first page read while notifications come live", () => {
  const at = (id: string, createdAt: string, readAt?: string): NotificationView => ({ id, kind: "mention", createdAt, ...(readAt ? { readAt } : {}) });
  const first = (s: BellState, items: NotificationView[], unread: number, hasMore = false) =>
    reduceBell(s, { type: "page", page: { notifications: items, unread, hasMore }, append: false });

  it("a page read before a live mention keeps that mention in the list and the count", () => {
    let s = first(EMPTY_BELL, [at("n0", "2026-12-04T09:00:00Z")], 1);
    s = reduceBell(s, { type: "live", n: at("n1", "2026-12-04T09:05:00Z") });
    expect(s.unread).toBe(2);
    // The bell read its first page again (a reconnect, the panel opening); the answer was read before n1 was written.
    s = first(s, [at("n0", "2026-12-04T09:00:00Z")], 1);
    expect(s.items.map((n) => n.id)).toEqual(["n1", "n0"]);
    expect(s.unread).toBe(2);
  });

  it("a page that lists the live row is taken as it is, counted once, and the row is the page's from then on", () => {
    let s = first(EMPTY_BELL, [at("n0", "2026-12-04T09:00:00Z")], 1);
    s = reduceBell(s, { type: "live", n: at("n1", "2026-12-04T09:05:00Z") });
    s = first(s, [at("n1", "2026-12-04T09:05:00Z"), at("n0", "2026-12-04T09:00:00Z")], 2);
    expect(s).toEqual({ items: [at("n1", "2026-12-04T09:05:00Z"), at("n0", "2026-12-04T09:00:00Z")], unread: 2, hasMore: false });
    // Read elsewhere since: the next page says so, and nothing live holds it any more.
    s = first(s, [at("n1", "2026-12-04T09:05:00Z", "2026-12-04T09:06:00Z"), at("n0", "2026-12-04T09:00:00Z")], 1);
    expect(s.unread).toBe(1);
  });

  it("a row committed a moment out of time order (older than the page's newest, inside its span) still stays", () => {
    let s = first(EMPTY_BELL, [at("n0", "2026-12-04T09:00:00Z")], 1);
    s = reduceBell(s, { type: "live", n: at("n1", "2026-12-04T09:04:00Z") });
    s = first(s, [at("n2", "2026-12-04T09:05:00Z"), at("n0", "2026-12-04T09:00:00Z")], 2, true);
    expect(s.items.map((n) => n.id)).toEqual(["n2", "n1", "n0"]);
    expect(s.unread).toBe(3);
  });

  it("a live row older than everything on a full page is left to a later page", () => {
    let s = first(EMPTY_BELL, [at("n5", "2026-12-04T09:00:00Z")], 1, true);
    s = reduceBell(s, { type: "live", n: at("old", "2026-12-04T08:00:00Z") });
    s = first(s, [at("n5", "2026-12-04T09:00:00Z")], 2, true);
    expect(s.items.map((n) => n.id)).toEqual(["n5"]);
    expect(s.unread).toBe(2);
  });

  it("a turn notice brought back unread with a new time keeps its live copy over a page read before it", () => {
    const turn = (createdAt: string, readAt?: string): NotificationView => ({ id: "t1", kind: "match.turn", createdAt, ...(readAt ? { readAt } : {}) });
    let s = first(EMPTY_BELL, [turn("2026-12-04T09:00:00Z", "2026-12-04T09:01:00Z")], 0);
    s = reduceBell(s, { type: "live", n: turn("2026-12-04T10:00:00Z") });
    expect(s.unread).toBe(1);
    s = first(s, [turn("2026-12-04T09:00:00Z", "2026-12-04T09:01:00Z")], 0);
    expect(s.items).toEqual([turn("2026-12-04T10:00:00Z")]);
    expect(s.unread).toBe(1);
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

// Turn notices (2026-12-04): every new turn is a new notification id that `replaces` the reader's previous one for the
// match or table (the API deleted it). Before, the same id came back and the bell's "already have it" rule dropped it:
// the badge never moved for a second turn.
describe("bell: turn notices", () => {
  const turn = (id: string, t: number, replaces?: string, readAt?: string): NotificationView => ({
    id, kind: "match.turn", matchId: "ABCDEFGH", turn: t, createdAt: "2026-12-04T14:11:00Z",
    ...(replaces ? { replaces } : {}), ...(readAt ? { readAt } : {}),
  });
  it("a new turn arriving live takes the old one's place: one row a match, the badge up by one", () => {
    let s = reduceBell(EMPTY_BELL, { type: "page", page: { notifications: [turn("t1", 2, undefined, "2026-12-04T14:12:00Z"), n("m", "hi")], unread: 1, hasMore: false }, append: false });
    s = reduceBell(s, { type: "live", n: turn("t2", 4, "t1") });
    expect(s.items.map((x) => x.id)).toEqual(["t2", "m"]);
    expect(s.unread).toBe(2);
  });
  it("an unread old one replaced leaves the count where it was (one unread turn, the newer)", () => {
    let s = reduceBell(EMPTY_BELL, { type: "page", page: { notifications: [turn("t1", 2)], unread: 1, hasMore: false }, append: false });
    s = reduceBell(s, { type: "live", n: turn("t2", 4, "t1") });
    expect(s.items.map((x) => x.id)).toEqual(["t2"]);
    expect(s.unread).toBe(1);
  });
  it("the same id twice is still one row (the list fetch already had it)", () => {
    let s = reduceBell(EMPTY_BELL, { type: "live", n: turn("t2", 4, "t1") });
    s = reduceBell(s, { type: "live", n: turn("t2", 4, "t1") });
    expect([s.items.length, s.unread]).toEqual([1, 1]);
  });
  // With the first-page rule (a page read before a live row keeps it): the page can still list the row the live one
  // replaced, read before the API deleted it. The new turn stays, the old one goes, and the count holds one unread turn.
  it("a first page read before a new turn came live keeps the new turn and drops the old one it still lists", () => {
    const first = (s: BellState, items: NotificationView[], unread: number) =>
      reduceBell(s, { type: "page", page: { notifications: items, unread, hasMore: false }, append: false });
    let s = first(EMPTY_BELL, [turn("t1", 2), n("m", "hi")], 2);
    s = reduceBell(s, { type: "live", n: turn("t2", 4, "t1") });
    expect([s.items.map((x) => x.id), s.unread]).toEqual([["t2", "m"], 2]);
    s = first(s, [turn("t1", 2), n("m", "hi")], 2); // answered from before t2 was written
    expect(s.items.map((x) => x.id)).toEqual(["t2", "m"]);
    expect(s.unread).toBe(2);
    s = first(s, [turn("t2", 4, "t1"), n("m", "hi")], 2); // a later read lists t2: the page's from then on
    expect(s).toEqual({ items: [turn("t2", 4, "t1"), n("m", "hi")], unread: 2, hasMore: false });
  });
  it("a later page read before the old turn was deleted doesn't bring it back under the new one", () => {
    let s = reduceBell(EMPTY_BELL, { type: "page", page: { notifications: [turn("t2", 4, "t1"), n("m", "hi")], unread: 2, hasMore: true }, append: false });
    s = reduceBell(s, { type: "page", page: { notifications: [turn("t1", 2), n("x", "older")], unread: 2, hasMore: false }, append: true });
    expect(s.items.map((x) => x.id)).toEqual(["t2", "m", "x"]);
  });
});

// The MOD-CONTROLS merge (2026-12-05): `moderation` rows (each mute, change, lift a new row) go through the same three
// rules as every kind: a first page read before a live one keeps it; the same id again, changed, replaces it in place;
// and a turn's `replaces` takes only the row it names, never a moderation row beside it, on a first page or a later one.
describe("bell: moderation notices keep the three rules", () => {
  const mod = (id: string, createdAt: string, extra: Partial<NotificationView> = {}): NotificationView => ({
    id, kind: "moderation", createdAt, roomId: "r1", roomName: "shop", sanctionId: "s1", sanctionKind: "mute",
    sanctionWhat: "issued", byRole: "mod", reason: "Spam", ...extra,
  });
  const turn = (id: string, createdAt: string, replaces?: string): NotificationView => ({
    id, kind: "match.turn", matchId: "ABCDEFGH", turn: 2, createdAt, ...(replaces ? { replaces } : {}),
  });
  const first = (s: BellState, items: NotificationView[], unread: number, hasMore = false) =>
    reduceBell(s, { type: "page", page: { notifications: items, unread, hasMore }, append: false });

  it("a first page read before a live mute keeps the mute in the list and the count", () => {
    let s = first(EMPTY_BELL, [n("m0", "hi")], 1);
    s = reduceBell(s, { type: "live", n: mod("x1", "2026-12-01T11:00:00Z") });
    s = first(s, [n("m0", "hi")], 1); // answered from before the mute was written
    expect([s.items.map((x) => x.id), s.unread]).toEqual([["x1", "m0"], 2]);
  });

  it("the same moderation row again, changed (read since, or ended), replaces it in place, counted once", () => {
    let s = first(EMPTY_BELL, [mod("x1", "2026-12-01T11:00:00Z"), n("m0", "hi")], 2);
    s = reduceBell(s, { type: "live", n: mod("x1", "2026-12-01T11:00:00Z", { endedHow: "lifted" }) });
    expect(s.items.map((x) => [x.id, x.endedHow ?? null])).toEqual([["x1", "lifted"], ["m0", null]]);
    expect(s.unread).toBe(2);
  });

  it("a lift is a new row beside the mute's; a turn's `replaces` takes the old turn only, live, on a first page and on a later page", () => {
    let s = first(EMPTY_BELL, [turn("t1", "2026-12-01T10:30:00Z"), mod("x1", "2026-12-01T10:00:00Z")], 2, true);
    s = reduceBell(s, { type: "live", n: mod("x2", "2026-12-01T11:00:00Z", { sanctionWhat: "lifted" }) });
    s = reduceBell(s, { type: "live", n: turn("t2", "2026-12-01T11:05:00Z", "t1") });
    expect([s.items.map((x) => x.id), s.unread]).toEqual([["t2", "x2", "x1"], 3]);
    s = first(s, [turn("t1", "2026-12-01T10:30:00Z"), mod("x1", "2026-12-01T10:00:00Z")], 2, true); // read before both
    expect(s.items.map((x) => x.id)).toEqual(["t2", "x2", "x1"]);
    s = reduceBell(s, { type: "page", page: { notifications: [turn("t1", "2026-12-01T10:30:00Z"), mod("x0", "2026-12-01T09:00:00Z")], unread: 3, hasMore: false }, append: true });
    expect(s.items.map((x) => x.id)).toEqual(["t2", "x2", "x1", "x0"]);
  });
});
