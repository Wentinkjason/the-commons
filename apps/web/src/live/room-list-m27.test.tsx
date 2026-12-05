// @vitest-environment jsdom
// What: the two keys the outside review (2026-12-02, M27) named. (1) HomePage's room-list subscription re-runs when the
// list's ROOMS change (membershipKey), not its length and not the open room: a same-length swap re-subscribes, a click
// on another room does not. (2) RoomAgents shows only its newest read's answer: room A's late answer, arriving after
// the panel moved to room B, never shows in room B (MemberPanel also mounts it keyed by the room).
// Why: keyed on [length, activeId], a swap kept the old room subscribed and the new room's every event reloaded the list
// (a loop), and every click unsubscribed and subscribed up to 200 rooms; RoomAgents set whatever answer came last.
// How to tell it works: `npm test -w apps/web`; on the code before, the swap and the click compare the wrong way and
// room A's held agent shows in room B.
// What makes it stale: HomePage subscribing its list some other way (room-list-live.ts says), or RoomAgents' HELD HERE
// heading or listRoomAgents changing.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import type { Room, RoomAgentState } from "@commons/shared";
import { membershipKey, roomListLiveDeps } from "./room-list-live";
import { api } from "../api/client";
import { RoomAgents } from "../components/RoomAgents";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const same = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

describe("M27: the room list's subscription key", () => {
  it("a same-length swap (one room gone, another come) changes the key: the list is subscribed again", () => {
    expect(same(roomListLiveDeps([{ id: "a" }, { id: "b" }]), roomListLiveDeps([{ id: "a" }, { id: "c" }]))).toBe(false);
  });

  it("the same rooms in another order, or another open room, don't: no re-subscribe on a click", () => {
    expect(same(roomListLiveDeps([{ id: "a" }, { id: "b" }]), roomListLiveDeps([{ id: "b" }, { id: "a" }]))).toBe(true);
    // The open room is not part of it any more (a second argument, as the old signature took, changes nothing).
    const withOpen = roomListLiveDeps as unknown as (r: { id: string }[], open?: string) => unknown[];
    expect(same(withOpen([{ id: "a" }, { id: "b" }], "a"), withOpen([{ id: "a" }, { id: "b" }], "b"))).toBe(true);
  });

  it("not loaded and loaded empty differ (an empty list still subscribes, so the socket opens)", () => {
    expect(membershipKey(undefined)).toBeUndefined();
    expect(membershipKey([])).toBe("");
    expect(same(roomListLiveDeps(undefined), roomListLiveDeps([]))).toBe(false);
  });
});

describe("M27: RoomAgents shows only its newest answer", () => {
  let root: Root | undefined;
  let host: HTMLDivElement | undefined;
  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    vi.restoreAllMocks();
  });

  const roomOf = (id: string, name: string) => ({ id, name, dm: false, myRole: "owner", visibility: "private" }) as unknown as Room;
  const held = (id: string, name: string): RoomAgentState =>
    ({ agent: { type: "agent", id, name, isAgent: true }, inRoom: false, blocked: true, muted: false, post: true, react: true, work: true, scope: "since_join", at: "2026-12-04T00:00:00Z" }) as unknown as RoomAgentState;

  it("room A's answer arriving after the panel moved to room B is not shown in room B", async () => {
    const answers = new Map<string, (s: RoomAgentState[]) => void>();
    vi.spyOn(api, "listRoomAgents").mockImplementation((roomId: string) => new Promise((resolve) => { answers.set(roomId, resolve); }));
    vi.spyOn(api, "listAgents").mockResolvedValue([]);
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const show = (room: Room) => act(() => root!.render(
      <MemoryRouter><RoomAgents room={room} agents={[]} members={[]} meId="u_me" /></MemoryRouter>,
    ));
    show(roomOf("room-a", "alpha"));
    expect(answers.has("room-a")).toBe(true);
    show(roomOf("room-b", "beta"));
    expect(answers.has("room-b")).toBe(true);
    await act(async () => { answers.get("room-b")!([held("ag-b", "Beta Bot")]); });
    expect(host.textContent).toContain("Beta Bot");
    // Room A's answer, late.
    await act(async () => { answers.get("room-a")!([held("ag-a", "Alpha Bot")]); });
    expect(host.textContent).toContain("Beta Bot");
    expect(host.textContent).not.toContain("Alpha Bot");
  });
});
