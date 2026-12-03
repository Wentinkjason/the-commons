// What: the live join and leave lines the open room's feed (live/room-feed.ts) builds from member.joined / member.left
// carry an agent's owner and model label from the event itself.
// Why (PHASE2-SPEC A7a repair, done in A4a 2026-12-02): the line's actor was built without the model label, and RoomView
// filled it from the member row, so a LEFT line lost the label as soon as the agent was gone from the member list. The
// event's RoomMember already carries it (`agent.modelLabel`, API core/common.ts toRoomMember; live/agents-live.test.ts
// checks member.left's payload), so the line takes it from there.
// How to tell it works: `npm test -w apps/web` passes. Stale when: RoomMember stops carrying `agent`, or system lines
// stop being built in the feed.
import { describe, expect, it } from "vitest";
import type { DrawnSystemLine, MessageView, RoomMember } from "@commons/shared";
import type { LiveEvent } from "../api/client";
import { openRoomFeed, type RoomFeedApi } from "./room-feed";

const ROOM = "11111111-1111-4111-8111-111111111111";

function harness() {
  let handler: ((ev: LiveEvent) => void) | undefined;
  let state: { messages: MessageView[] } = { messages: [] };
  const api: RoomFeedApi = {
    listMessages: async () => ({ messages: [], hasMore: false }),
    postMessage: async () => { throw new Error("unused"); },
    addReaction: async () => [],
    removeReaction: async () => [],
    subscribe: (_ids, h) => { handler = h; return () => {}; },
    isLiveFor: () => true,
    onLiveChange: () => () => {},
  };
  const feed = openRoomFeed({
    api, roomId: ROOM, meId: "me", limit: 50, onChange: (s) => { state = s; }, onRead: () => {}, visible: () => true,
  });
  return { feed, send: (ev: LiveEvent) => handler!(ev), lines: () => state.messages.filter((m) => m.system) };
}

const agent: RoomMember = {
  type: "agent", id: "22222222-2222-4222-8222-222222222222", name: "Helper", role: "member", isAgent: true,
  ownerName: "Jason", agent: { modelLabel: "Claude Opus", post: true, react: true, work: true, scope: "since_join", muted: false },
};

describe("room feed: join and leave lines", () => {
  it("an agent's LEFT line keeps its owner and model label from the event, with no member row to read", async () => {
    const { feed, send, lines } = harness();
    await new Promise((r) => setTimeout(r, 0));
    send({ event: "member.joined", roomId: ROOM, data: agent, at: "2026-12-02T10:00:00.000Z" });
    send({ event: "member.left", roomId: ROOM, data: agent, at: "2026-12-02T10:05:00.000Z" });
    const [joined, left] = lines();
    for (const line of [joined, left]) {
      expect((line.system as DrawnSystemLine).actor).toMatchObject({ type: "agent", id: agent.id, isAgent: true, ownerName: "Jason", modelLabel: "Claude Opus" });
    }
    expect(left.system!.kind).toBe("member.left");
    feed.stop();
  });

  it("a person's line carries no agent fields", async () => {
    const { feed, send, lines } = harness();
    await new Promise((r) => setTimeout(r, 0));
    send({ event: "member.left", roomId: ROOM, data: { type: "user", id: "u1", name: "Sam", role: "member", isAgent: false }, at: "2026-12-02T10:00:00.000Z" });
    expect((lines()[0].system as DrawnSystemLine).actor).toEqual({ type: "user", id: "u1", name: "Sam", isAgent: false });
    feed.stop();
  });
});
