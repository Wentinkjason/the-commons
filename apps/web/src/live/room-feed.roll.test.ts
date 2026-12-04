// What: TABLETOP-SPEC T1b, the open room's roll (live/room-feed.ts roll): the server's `dice.rolled` line joins the feed
// as my own post does ("mine": the view goes to the bottom), its live echo arriving first leaves one copy, and the API's
// refusal comes back to the composer unchanged.
// Why: the composer's `/roll` and dice sheet go through this; a lost line or a doubled one would show the table a
// different roll than the server made.
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: the feed's send path changing (room-feed.ts send), or rolls getting a feed of their own (T2).
import { describe, expect, it } from "vitest";
import type { MessageView } from "@commons/shared";
import { openRoomFeed, type FeedChange, type FeedState, type RoomFeedApi } from "./room-feed";
import type { LiveHandler } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { rollLine } from "../api/mock-dice";

const ROLL: MessageView = (() => {
  const l = rollLine("2d6+3", [[2, 5]]);
  return { id: "m-roll", roomId: "r1", createdAt: "2026-12-03T21:00:00.000Z", body: l.body, system: l.system, author: { type: "user", id: "u1", name: "A", isAgent: false } };
})();

function harness(rollDice: RoomFeedApi["rollDice"]) {
  let handler: LiveHandler | undefined;
  const changes: [FeedState, FeedChange][] = [];
  const api: RoomFeedApi = {
    listMessages: async () => ({ messages: [], hasMore: false }),
    postMessage: async () => { throw new Error("not used"); },
    addReaction: async () => [],
    removeReaction: async () => [],
    subscribe: (_rooms, fn) => { handler = fn; return () => { handler = undefined; }; },
    isLiveFor: () => true,
    onLiveChange: () => () => {},
    rollDice,
  };
  const feed = openRoomFeed({ api, roomId: "r1", meId: "u1", limit: 50, onChange: (s, why) => changes.push([s, why]), onRead: () => {}, visible: () => true });
  return { feed, changes, echo: (m: MessageView) => handler?.({ event: "message.created", roomId: "r1", data: m, at: m.createdAt }) };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("room feed: rolls", () => {
  it("the server's line joins the feed as mine", async () => {
    const h = harness(async (_room, dice) => { expect(dice).toBe("2d6+3"); return ROLL; });
    await tick();
    await h.feed.roll("2d6+3");
    expect(h.feed.state.messages.map((m) => m.id)).toEqual(["m-roll"]);
    expect(h.changes.at(-1)?.[1]).toBe("mine");
    h.feed.stop();
  });

  it("the live echo first: one copy", async () => {
    const h = harness(async () => { h.echo(ROLL); return ROLL; });
    await tick();
    await h.feed.roll("2d6+3");
    expect(h.feed.state.messages.filter((m) => m.id === "m-roll")).toHaveLength(1);
    h.feed.stop();
  });

  it("a refusal comes back with the API's sentence; nothing joins the feed", async () => {
    const h = harness(async () => { throw new ApiRequestError(400, "bad_request", "Up to 30 dice in one roll."); });
    await tick();
    await expect(h.feed.roll("31d6")).rejects.toThrow("Up to 30 dice in one roll.");
    expect(h.feed.state.messages).toEqual([]);
    h.feed.stop();
  });

  it("without rollDice (an API that can't roll) it says so", async () => {
    const h = harness(undefined);
    await expect(h.feed.roll("1d6")).rejects.toThrow("Rolling isn't available here.");
    h.feed.stop();
  });
});
