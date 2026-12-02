// What: the open room's send path (live/room-feed.ts RoomFeed.send) carries the composer's mention picks to the API.
// Why (integration with main, 2026-12-02): main moved RoomView's posting into the feed state machine while Phase 2
// ("A3 mentions by id") made the composer's picks the only way to mention an agent. RoomView now hands its picks to
// the feed's send; if the feed dropped them, an agent picked from the @ list would silently never be mentioned.
// How to tell it works: `npm test -w apps/web` passes. Stale when: posting leaves the feed, or PostMessageRequest
// renames `mentions`.
import { describe, expect, it } from "vitest";
import type { MentionRef, MessageView, PostMessageRequest } from "@commons/shared";
import { openRoomFeed, type RoomFeedApi } from "./room-feed";

const ROOM = "11111111-1111-4111-8111-111111111111";

function harness() {
  const posts: PostMessageRequest[] = [];
  let n = 0;
  const api: RoomFeedApi = {
    listMessages: async () => ({ messages: [], hasMore: false }),
    postMessage: async (_roomId, req) => {
      posts.push(req);
      n++;
      const m: MessageView = {
        id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
        roomId: ROOM,
        author: { type: "user", id: "me", name: "Me", isAgent: false },
        body: req.body,
        createdAt: new Date(Date.UTC(2026, 11, 2, 0, 0, n)).toISOString(),
        reactions: [],
      };
      return m;
    },
    addReaction: async () => [],
    removeReaction: async () => [],
    subscribe: () => () => {},
    isLiveFor: () => false,
    onLiveChange: () => () => {},
  };
  const feed = openRoomFeed({ api, roomId: ROOM, meId: "me", limit: 50, onChange: () => {}, onRead: () => {}, visible: () => true });
  return { feed, posts };
}

describe("room feed send: mention picks reach the API", () => {
  it("sends the picks as `mentions`, and nothing when there are none", async () => {
    const { feed, posts } = harness();
    const agent: MentionRef = { type: "agent", id: "22222222-2222-4222-8222-222222222222" };
    const person: MentionRef = { type: "user", id: "33333333-3333-4333-8333-333333333333" };
    await feed.send("@Helper @Sam hi", undefined, [agent, person]);
    await feed.send("plain", "44444444-4444-4444-8444-444444444444");
    await feed.send("empty picks", undefined, []);
    expect(posts).toEqual([
      { body: "@Helper @Sam hi", replyTo: undefined, mentions: [agent, person] },
      { body: "plain", replyTo: "44444444-4444-4444-8444-444444444444" },
      { body: "empty picks", replyTo: undefined },
    ]);
    expect("mentions" in posts[1]).toBe(false);
    expect("mentions" in posts[2]).toBe(false);
    feed.stop();
  });
});
