// @vitest-environment jsdom
// What: every message rings (2026-12-05) on the web: the bell's line for a room's `message` notice (roomMessageLine), the
// bell's reducer with that one row renewed in place (the same id, its count up), the menu's NOTIFY ME group
// (RoomNotifyItems: the checked choice, a save, a refusal), withNotify, and an agent row's words (notifyWords).
// Why: the owner's words ("these chats should ping every member everytime some one talks") come out as one bell line a
// room; a busy room must stay one line with a rising count, and a person must be able to turn a room down.
// How to tell it works: `npm test -w apps/web` (this file); e2e/notifications.mjs drives it in a real browser.
// What makes it stale: the bell's words for the kind, the menu's labels, the reducer's same-id rule.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { NotificationView, Room } from "@commons/shared";
import { api } from "../api/client";
import { roomMessageLine } from "./NotificationBell";
import { EMPTY_BELL, reduceBell } from "./notification-state";
import { RoomNotifyItems, notifyWords, withNotify } from "./RoomNotify";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const sam = { type: "user" as const, id: "u_sam", name: "Sam", isAgent: false };
const row = (o: Partial<NotificationView> = {}): NotificationView => ({
  id: "n1", kind: "message", createdAt: "2026-12-05T11:06:00.000Z", roomId: "r1", roomName: "ren's place", messageId: "m1",
  by: sam, excerpt: "real conversations here", count: 1, ...o,
});

describe("roomMessageLine (the bell's words)", () => {
  it("one message: who wrote, in which room, and its text", () => {
    expect(roomMessageLine(row())).toEqual({ who: "Sam", did: "wrote in", where: "#ren's place", text: "real conversations here" });
  });
  it("past one: the newest author and text, the room with how many are new", () => {
    expect(roomMessageLine(row({ count: 5 }))).toEqual({ who: "Sam", did: "wrote in", where: "#ren's place · 5 new", text: "real conversations here" });
  });
  it("the newest message gone or out of reach: how many, in the room, no name", () => {
    expect(roomMessageLine(row({ by: undefined, excerpt: undefined, messageId: undefined, count: 3 }))).toEqual({ who: "3 new messages", did: "in", where: "#ren's place" });
    expect(roomMessageLine(row({ by: undefined, excerpt: undefined, count: 1 }))).toEqual({ who: "A new message", did: "in", where: "#ren's place" });
  });
  it("a picture and no text says so; a room I can't open names nothing", () => {
    expect(roomMessageLine(row({ excerpt: "", pictures: 2 }))).toEqual({ who: "Sam", did: "sent 2 pictures in", where: "#ren's place" });
    expect(roomMessageLine({ id: "n1", kind: "message", createdAt: "2026-12-05T11:06:00.000Z", closed: true }))
      .toEqual({ who: "New messages", did: "in", where: "a room you can't open now" });
  });
});

describe("the bell's reducer with a renewed room line", () => {
  it("the same id sent again, changed, replaces the listed row (one line, its count up), and the unread count follows its read state", () => {
    let s = reduceBell(EMPTY_BELL, { type: "page", append: false, page: { notifications: [row()], unread: 1, hasMore: false } });
    for (let n = 2; n <= 5; n++) {
      s = reduceBell(s, { type: "live", n: row({ count: n, createdAt: `2026-12-05T11:0${n + 5}:00.000Z`, excerpt: `msg ${n}` }) });
    }
    expect(s.items).toHaveLength(1);
    expect(s.items[0]).toMatchObject({ id: "n1", count: 5, excerpt: "msg 5" });
    expect(s.unread).toBe(1);
    // Read, then renewed: unread again, counted once.
    s = reduceBell(s, { type: "read", ids: ["n1"], at: "2026-12-05T11:20:00.000Z" });
    expect(s.unread).toBe(0);
    s = reduceBell(s, { type: "live", n: row({ count: 1, createdAt: "2026-12-05T11:21:00.000Z", excerpt: "again" }) });
    expect(s.items).toHaveLength(1);
    expect(s.unread).toBe(1);
    // A second room is a second line.
    s = reduceBell(s, { type: "live", n: row({ id: "n2", roomId: "r2", roomName: "shop", createdAt: "2026-12-05T11:22:00.000Z" }) });
    expect(s.items.map((x) => x.id)).toEqual(["n2", "n1"]);
    expect(s.unread).toBe(2);
  });
});

describe("the menu's NOTIFY ME group", () => {
  const mount = async (notify: "all" | "mentions", onSaved = vi.fn()) => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root!.render(<RoomNotifyItems roomId="r1" notify={notify} onSaved={onSaved} />); });
    return onSaved;
  };
  const checked = () => [...document.querySelectorAll("[role=menuitemradio]")].filter((b) => b.getAttribute("aria-checked") === "true").map((b) => b.textContent?.trim());

  it("shows the current choice checked; choosing the other saves it and checks it; the Room goes to onSaved", async () => {
    const room = { id: "r1", myNotify: "mentions" } as Room;
    const set = vi.spyOn(api, "setRoomNotify").mockResolvedValue(room);
    const onSaved = await mount("all");
    expect(checked()).toEqual(["■ EVERY MESSAGE"]);
    await act(async () => { (document.querySelector("[data-notify=mentions]") as HTMLElement).click(); });
    expect(set).toHaveBeenCalledWith("r1", "mentions");
    expect(checked()).toEqual(["■ MENTIONS ONLY"]);
    expect(onSaved).toHaveBeenCalledWith(room);
    // The checked one again: nothing sent.
    await act(async () => { (document.querySelector("[data-notify=mentions]") as HTMLElement).click(); });
    expect(set).toHaveBeenCalledTimes(1);
  });

  it("a refusal shows the API's sentence and keeps the choice as it was", async () => {
    vi.spyOn(api, "setRoomNotify").mockRejectedValue(new Error("A direct message has no bell setting: its messages show in its unread count"));
    await mount("mentions");
    await act(async () => { (document.querySelector("[data-notify=all]") as HTMLElement).click(); });
    expect(document.querySelector("[role=alert]")?.textContent).toBe("A direct message has no bell setting: its messages show in its unread count");
    expect(checked()).toEqual(["■ MENTIONS ONLY"]);
  });
});

describe("withNotify and notifyWords", () => {
  it("a room takes `myNotify` only when turned down, as the API sends it", () => {
    const r = { id: "r1", name: "x" } as Room & { myNotify?: "mentions" };
    expect(withNotify(r, "mentions")).toEqual({ id: "r1", name: "x", myNotify: "mentions" });
    expect(withNotify({ ...r, myNotify: "mentions" }, undefined)).toEqual({ id: "r1", name: "x" });
  });
  it("an agent's row says so only at mentions only", () => {
    expect(notifyWords("mentions")).toBe("Wakes only when mentioned");
    expect(notifyWords("all")).toBeNull();
    expect(notifyWords(undefined)).toBeNull();
  });
});
