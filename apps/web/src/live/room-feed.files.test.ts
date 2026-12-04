// What: the open room's feed (room-feed.ts) and a message's pictures (UPLOADS-SPEC F1g "Live"): file.removed swaps the
// picture for the stub everyone reads (by whom, no undo), file.restored puts the view back, file.updated swaps the
// description, setFile puts my own answer in place (the remover's stub with its undo), and a message.deleted drops the
// pictures. Events for another room, or about a unit that isn't a message, change nothing.
// Why: "file.removed and file.restored swap the tile; file.updated swaps the description" without a reload.
// How to tell it works: `npm test -w apps/web`. What makes it stale: the events' data (shared FileRemovedEvent...).
import { describe, expect, it } from "vitest";
import { isRemovedFile, type FileView, type LiveFileView, type MessageView } from "@commons/shared";
import type { LiveEvent, LiveHandler } from "../api/client";
import { openRoomFeed, type FeedState, type RoomFeedApi } from "./room-feed";

const pic = (id: string, over: Partial<LiveFileView> = {}): LiveFileView => ({
  id, roomId: "r1", kind: "image", size: 10, width: 10, height: 10, uploader: { type: "user", id: "u_sam" }, createdAt: "2026-12-03T20:00:00.000Z", ...over,
});
const m1: MessageView = {
  id: "m1", roomId: "r1", author: { type: "user", id: "u_sam", name: "Sam", isAgent: false }, body: "", createdAt: "2026-12-03T20:00:00.000Z",
  attachments: [pic("f1"), pic("f2", { alt: "old" })],
};

async function open() {
  let handler: LiveHandler | undefined;
  const api = {
    listMessages: async () => ({ messages: [structuredClone(m1)], hasMore: false }),
    postMessage: async () => { throw new Error("no"); },
    addReaction: async () => [], removeReaction: async () => [],
    subscribe: (_rooms: string[], fn: LiveHandler) => { handler = fn; return () => undefined; },
    isLiveFor: () => true, onLiveChange: () => () => undefined,
  } as unknown as RoomFeedApi;
  let state: FeedState | undefined;
  const feed = openRoomFeed({ api, roomId: "r1", meId: "u_me", limit: 50, onChange: (s) => { state = s; }, onRead: () => undefined, visible: () => true });
  await new Promise((r) => setTimeout(r, 0));
  const fire = (event: string, data: unknown, roomId = "r1") => handler!({ event, roomId, data, at: "2026-12-03T20:05:00.000Z" } as LiveEvent);
  const files = () => state!.messages.find((m) => m.id === "m1")?.attachments;
  return { feed, fire, files, state: () => state! };
}

describe("room feed: a message's pictures, live", () => {
  it("file.removed swaps the stub in; file.restored puts the view back; file.updated swaps the description", async () => {
    const { fire, files } = await open();
    fire("file.removed", { roomId: "r1", fileId: "f1", unit: { type: "message", id: "m1" }, by: "mod" });
    expect(files()?.[0]).toEqual({ id: "f1", roomId: "r1", removed: { by: "mod", at: "2026-12-03T20:05:00.000Z", canRestore: false } });
    fire("file.restored", { roomId: "r1", unit: { type: "message", id: "m1" }, file: pic("f1") });
    expect(isRemovedFile(files()![0])).toBe(false);
    fire("file.updated", { roomId: "r1", fileId: "f2", unit: { type: "message", id: "m1" }, alt: "the wrist mount" });
    expect((files()![1] as LiveFileView).alt).toBe("the wrist mount");
    fire("file.updated", { roomId: "r1", fileId: "f2", unit: { type: "message", id: "m1" } });
    expect(files()![1]).not.toHaveProperty("alt");
  });
  it("another room's event, or a unit that isn't a message, changes nothing", async () => {
    const { fire, files } = await open();
    const before = files();
    fire("file.removed", { roomId: "r2", fileId: "f1", unit: { type: "message", id: "m1" }, by: "mod" }, "r2");
    fire("file.removed", { roomId: "r1", fileId: "f1", unit: { type: "card", id: "m1" }, by: "mod" });
    expect(files()).toBe(before);
  });
  it("setFile puts my own answer in place (the remover's undo); a later file.removed keeps it; message.deleted drops the pictures", async () => {
    const { feed, fire, files, state } = await open();
    const mine: FileView = { id: "f1", roomId: "r1", removed: { by: "mod", at: "2026-12-03T20:04:00.000Z", canRestore: true, restoreUntil: "2026-12-03T21:04:00.000Z" } };
    feed.setFile("m1", mine);
    fire("file.removed", { roomId: "r1", fileId: "f1", unit: { type: "message", id: "m1" }, by: "mod" });
    expect(files()?.[0]).toEqual(mine);
    fire("message.deleted", { ...m1, deleted: true, body: "" });
    expect(state().messages[0].deleted).toBe(true);
    expect(files()).toBeUndefined();
  });
});
