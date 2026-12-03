// What: PHASE3-SPEC B1 in the open room's feed (live/room-feed.ts): a STORED system line (a message row the API pages,
// `system` = {kind, ids}) is a server message like any other: it anchors a page, the read marker may land on it, "scroll
// up" pages before it when it is the oldest, a hide (message.edited carrying `hidden`) turns it hidden live, and a page
// never un-hides it. Phase 1-2's DRAWN lines (join, leave, public/private, made by the feed from events) stay client-only.
// Why: the feed told "client-only line" from "server message" by `!m.system`; with stored lines that would page from the
// wrong message (a hole above a line that is the oldest on screen) and never mark a newest line read.
// How to tell it works: `npm test -w apps/web`.
// Stale when: the feed's rule for which messages are the server's changes (room-feed.ts header), or B1's hidden shape.
import { describe, expect, it } from "vitest";
import type { MessagePage, MessageView } from "@commons/shared";
import type { LiveEvent } from "../api/client";
import { openRoomFeed, type FeedState, type RoomFeedApi } from "./room-feed";

const ROOM = "11111111-1111-4111-8111-111111111111";
const O = { type: "user" as const, id: "u-o", name: "Owner", isAgent: false };
const at = (n: number) => `2026-12-02T10:00:${String(n).padStart(2, "0")}.000Z`;
const chat = (n: number): MessageView => ({ id: `m${n}`, roomId: ROOM, author: O, body: `chat ${n}`, createdAt: at(n), reactions: [] });
const stored = (n: number): MessageView => ({
  id: `s${n}`, roomId: ROOM, author: O, body: "card #3 moved", createdAt: at(n), reactions: [],
  system: { kind: "card.moved", boardId: "b", cardId: "c", cardNumber: 3, fromColumnId: "x", toColumnId: "y" },
});

function harness(pages: MessagePage[]) {
  let handler: ((ev: LiveEvent) => void) | undefined;
  let state: FeedState = { messages: [], hasMore: false, loading: true, loadingOlder: false };
  const asked: { before?: string }[] = [];
  const reads: string[] = [];
  const api: RoomFeedApi = {
    listMessages: async (_room, opts) => { asked.push({ before: opts?.before }); return pages.shift() ?? { messages: [], hasMore: false }; },
    postMessage: async () => { throw new Error("unused"); },
    addReaction: async () => [],
    removeReaction: async () => [],
    subscribe: (_ids, h) => { handler = h; return () => {}; },
    isLiveFor: () => true,
    onLiveChange: () => () => {},
  };
  const feed = openRoomFeed({
    api, roomId: ROOM, meId: "u-me", limit: 2, onChange: (s) => { state = s; }, onRead: (id) => reads.push(id), visible: () => true,
  });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { feed, asked, reads, settle, state: () => state, send: (ev: LiveEvent) => handler!(ev) };
}

describe("room feed: stored system lines (B1)", () => {
  it("a stored line that is the oldest on screen is the cursor for scrolling up", async () => {
    const h = harness([{ messages: [chat(5), stored(4)], hasMore: true }, { messages: [chat(3), chat(2)], hasMore: false }]);
    await h.settle();
    await h.feed.loadOlder();
    expect(h.asked.at(-1)).toEqual({ before: "s4" });
    expect(h.state().messages.map((m) => m.id)).toEqual(["m2", "m3", "s4", "m5"]);
  });

  it("the read marker may land on a stored line (the newest anchored message)", async () => {
    const h = harness([{ messages: [stored(6), chat(5)], hasMore: false }]);
    await h.settle();
    expect(h.reads).toEqual(["s6"]);
  });

  it("a drawn join line is still client-only: never a cursor, never read", async () => {
    const h = harness([{ messages: [chat(5), chat(4)], hasMore: true }, { messages: [chat(3)], hasMore: false }]);
    await h.settle();
    h.send({
      event: "member.joined", roomId: ROOM, at: at(6),
      data: { type: "user", id: "u-new", name: "New", role: "member", isAgent: false },
    } as LiveEvent);
    expect(h.state().messages.at(-1)?.system?.kind).toBe("member.joined");
    await h.feed.loadOlder();
    expect(h.asked.at(-1)).toEqual({ before: "m4" });
    expect(h.reads).toEqual(["m5"]);
  });

  it("a hide arrives as message.edited with `hidden`: the line reads hidden at once", async () => {
    const line = stored(6);
    const h = harness([{ messages: [line, chat(5)], hasMore: false }]);
    await h.settle();
    const hidden: MessageView = { ...line, body: "(hidden by a mod)", system: { kind: "hidden" }, hidden: true };
    h.send({ event: "message.edited", roomId: ROOM, at: at(9), data: hidden } as LiveEvent);
    expect(h.state().messages.find((m) => m.id === "s6")).toEqual(hidden);
  });
});
