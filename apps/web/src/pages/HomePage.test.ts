// What: HomePage's live wiring, run for real: the component function is called under a minimal hook harness (useState,
// useEffect, useRef, useCallback re-implemented below, with re-render until state settles), so its effects run exactly
// as written, against a fake api. Checks: the room list is subscribed live (subscribeRoomList -> api.subscribe with
// every listed room), an event for a room the list doesn't have reloads the list and re-subscribes it with the new
// room (test crew run 2, bug 7: a room created on another device), and unmounting drops the subscription. Room delete
// (2026-12-02): room.deleted drops the room from the list without a reload and leaves it when it is the open one;
// repair: a tab that missed room.deleted leaves the open room when a reload (after a reconnect, or after the hub
// refused a subscribe for a listed room) no longer has it.
// Why (test crew run 2, R6): no test imported HomePage, so nothing went red if the page stopped calling
// subscribeRoomList (the random walk drives room-list-live.ts directly). The repo has no DOM or browser runner in
// `npm test`, so the hooks are emulated instead of rendered.
// How to tell it works: `npm test -w apps/web` passes; delete the subscribeRoomList call (or its effect) in
// HomePage.tsx and "subscribes every listed room" fails.
// Stale when: HomePage uses a hook the harness doesn't emulate (add it below: the test then throws "not emulated"),
// or the room list's live wiring moves out of HomePage.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RoomSummary } from "@commons/shared";

/** The smallest React hook emulation that runs one function component's hooks and effects in order. */
const h = vi.hoisted(() => {
  type Effect = { deps?: unknown[]; fn: () => unknown; cleanup?: () => void; run?: boolean };
  const st = { slots: [] as { v: unknown; deps?: unknown[] }[], i: 0, effects: [] as Effect[], ei: 0, dirty: false };
  const same = (a?: unknown[], b?: unknown[]) => !!a && !!b && a.length === b.length && a.every((x, k) => Object.is(x, b[k]));
  const slot = (init: () => unknown) => {
    const k = st.i++;
    if (!st.slots[k]) st.slots[k] = { v: init() };
    return st.slots[k];
  };
  return {
    st,
    useState(init: unknown) {
      const s = slot(() => (typeof init === "function" ? (init as () => unknown)() : init));
      const set = (v: unknown) => {
        const next = typeof v === "function" ? (v as (p: unknown) => unknown)(s.v) : v;
        if (!Object.is(next, s.v)) { s.v = next; st.dirty = true; }
      };
      return [s.v, set];
    },
    useRef(init: unknown) { return slot(() => ({ current: init })).v; },
    useCallback(fn: unknown, deps: unknown[]) {
      const s = slot(() => fn);
      if (!same(s.deps, deps)) { s.v = fn; s.deps = deps; }
      return s.v;
    },
    useMemo(fn: () => unknown, deps: unknown[]) {
      const s = slot(() => undefined);
      if (!same(s.deps, deps)) { s.v = fn(); s.deps = deps; }
      return s.v;
    },
    useEffect(fn: () => unknown, deps?: unknown[]) {
      const k = st.ei++;
      const prev = st.effects[k];
      if (prev && same(prev.deps, deps)) { prev.run = false; return; }
      st.effects[k] = { deps, fn, cleanup: prev?.cleanup, run: true };
    },
    unmount() {
      for (const e of st.effects) e?.cleanup?.();
      st.slots = []; st.effects = []; st.i = 0; st.ei = 0; st.dirty = false;
    },
  };
});

vi.mock("react", async (orig) => {
  const real = await orig<typeof import("react")>();
  const notEmulated = (name: string) => () => { throw new Error(`${name} is not emulated by HomePage.test.ts`); };
  return {
    ...real,
    useState: h.useState, useRef: h.useRef, useCallback: h.useCallback, useMemo: h.useMemo, useEffect: h.useEffect,
    useLayoutEffect: notEmulated("useLayoutEffect"), useReducer: notEmulated("useReducer"), useContext: notEmulated("useContext"),
  };
});

const rooms: RoomSummary[] = [
  { id: "r1", name: "one", visibility: "private", unread: 0 },
  { id: "r2", name: "two", visibility: "private", unread: 0 },
];
const fake = vi.hoisted(() => ({
  listRooms: vi.fn(),
  getRoom: vi.fn(),
  listMembers: vi.fn(),
  subscribe: vi.fn(),
  onReconnect: vi.fn((_fn: () => void) => () => undefined),
  onRefused: vi.fn((_fn: (roomIds: string[]) => void) => () => undefined),
  markRead: vi.fn(async () => undefined),
  unsubscribed: vi.fn(),
  nav: vi.fn(),
}));
vi.mock("../api/client", () => ({ api: fake }));
vi.mock("../auth", () => ({ useAuth: () => ({ me: { id: "u1", email: "me@example.com", displayName: "Me" }, refreshMe: () => undefined }) }));
vi.mock("react-router-dom", () => ({
  Navigate: () => null,
  useParams: () => ({ roomId: "r1" }),
  useLocation: () => ({ pathname: "/r/r1" }),
  useNavigate: () => fake.nav,
  Link: () => null,
}));
vi.mock("../components/MemberPanel", () => ({ MemberPanel: () => null }));
vi.mock("../components/RoomList", () => ({ RoomList: () => null }));
vi.mock("../components/RoomView", () => ({ RoomView: () => null }));
vi.mock("../live/members", async (orig) => ({
  ...(await orig<typeof import("../live/members")>()),
  useMyProfileSync: () => () => undefined,
}));

const { HomePage } = await import("./HomePage");

/** Render, run the effects whose deps changed, let promises settle, and re-render while state changed. */
async function render() {
  for (let round = 0; round < 20; round++) {
    h.st.i = 0;
    h.st.ei = 0;
    h.st.dirty = false;
    HomePage();
    for (const e of h.st.effects) {
      if (!e?.run) continue;
      e.run = false;
      e.cleanup?.();
      const out = e.fn();
      e.cleanup = typeof out === "function" ? (out as () => void) : undefined;
    }
    for (let k = 0; k < 5; k++) await Promise.resolve();
    if (!h.st.dirty) return;
  }
  throw new Error("HomePage never settled");
}

afterEach(() => {
  h.unmount();
  vi.clearAllMocks();
});

describe("HomePage's room list is live (R6)", () => {
  function setup(list: RoomSummary[]) {
    fake.listRooms.mockResolvedValue(list);
    fake.getRoom.mockImplementation(async (id: string) => ({ ...list.find((r) => r.id === id)!, myRole: "owner", createdAt: "2026-12-02T00:00:00Z" }));
    fake.listMembers.mockResolvedValue([]);
    fake.subscribe.mockImplementation(() => fake.unsubscribed);
  }

  it("subscribes every listed room, and unmounting drops the subscription", async () => {
    setup(rooms);
    await render();
    expect(fake.subscribe).toHaveBeenCalled();
    expect(fake.subscribe.mock.calls.at(-1)![0]).toEqual(["r1", "r2"]);
    h.unmount();
    expect(fake.unsubscribed).toHaveBeenCalled();
  });

  it("an event for a room the list doesn't have (made on another device) reloads the list and subscribes it", async () => {
    setup(rooms);
    await render();
    const handler = fake.subscribe.mock.calls.at(-1)![1] as (ev: unknown) => void;
    const made = { id: "r3", name: "made on device one", visibility: "private" as const, unread: 0 };
    fake.listRooms.mockResolvedValue([made, ...rooms]);
    handler({ event: "member.joined", roomId: "r3", data: { type: "user", id: "u1", name: "Me", role: "owner" }, at: "" });
    await render();
    expect(fake.listRooms).toHaveBeenCalledTimes(2);
    expect(fake.subscribe.mock.calls.at(-1)![0]).toEqual(["r3", "r1", "r2"]);
  });

  it("room delete: room.deleted for the open room drops it, re-subscribes without it and leaves for the next room, no reload", async () => {
    setup(rooms);
    await render();
    const handler = fake.subscribe.mock.calls.at(-1)![1] as (ev: unknown) => void;
    handler({ event: "room.deleted", roomId: "r1", data: { roomId: "r1" }, at: "" });
    await render();
    expect(fake.listRooms).toHaveBeenCalledTimes(1); // no reload: the list drops it itself
    expect(fake.subscribe.mock.calls.at(-1)![0]).toEqual(["r2"]);
    expect(fake.nav).toHaveBeenCalledWith("/r/r2", { replace: true });
  });

  it("room delete: room.deleted for another room drops it and stays; for a room the list lacks, nothing happens", async () => {
    setup(rooms);
    await render();
    const handler = fake.subscribe.mock.calls.at(-1)![1] as (ev: unknown) => void;
    handler({ event: "room.deleted", roomId: "gone-already", data: { roomId: "gone-already" }, at: "" });
    await render();
    expect(fake.listRooms).toHaveBeenCalledTimes(1);
    handler({ event: "room.deleted", roomId: "r2", data: { roomId: "r2" }, at: "" });
    await render();
    expect(fake.subscribe.mock.calls.at(-1)![0]).toEqual(["r1"]);
    expect(fake.nav).not.toHaveBeenCalled();
  });

  // Repair (2026-12-02, verifier): a tab that missed room.deleted (socket down, or the event fell between the list's
  // unsubscribe and re-subscribe) kept the dead room open with a working-looking composer. Now a list re-read that no
  // longer has the open room leaves it, and a subscribe the hub refuses for good re-reads the list.
  it("room delete missed while offline: the reload after the reconnect lacks the open room, so the page leaves it", async () => {
    setup(rooms);
    await render();
    const reconnected = fake.onReconnect.mock.calls.at(-1)![0] as () => void;
    fake.listRooms.mockResolvedValue([rooms[1]]);
    reconnected();
    await render();
    expect(fake.listRooms).toHaveBeenCalledTimes(2);
    expect(fake.nav).toHaveBeenCalledWith("/r/r2", { replace: true });
    expect(fake.subscribe.mock.calls.at(-1)![0]).toEqual(["r2"]);
  });

  it("a reload that still has the open room (or lacks only another room) doesn't leave", async () => {
    setup(rooms);
    await render();
    const reconnected = fake.onReconnect.mock.calls.at(-1)![0] as () => void;
    fake.listRooms.mockResolvedValue([rooms[0]]);
    reconnected();
    await render();
    expect(fake.listRooms).toHaveBeenCalledTimes(2);
    expect(fake.nav).not.toHaveBeenCalled();
  });

  it("a subscribe the hub refuses for a listed room re-reads the list, and leaves the open room when it is gone", async () => {
    setup(rooms);
    await render();
    const refused = fake.onRefused.mock.calls.at(-1)![0] as (ids: string[]) => void;
    refused(["not-listed"]);
    await render();
    expect(fake.listRooms).toHaveBeenCalledTimes(1); // a room the list doesn't have: nothing to re-read
    fake.listRooms.mockResolvedValue([rooms[1]]);
    refused(["r1"]);
    await render();
    expect(fake.listRooms).toHaveBeenCalledTimes(2);
    expect(fake.nav).toHaveBeenCalledWith("/r/r2", { replace: true });
  });

  it("with no rooms yet it still listens, so a first room made on another device appears (review of run 2, finding 4)", async () => {
    setup([]);
    await render();
    expect(fake.subscribe).toHaveBeenCalled();
    expect(fake.subscribe.mock.calls.at(-1)![0]).toEqual([]);
    const handler = fake.subscribe.mock.calls.at(-1)![1] as (ev: unknown) => void;
    const first = { id: "r9", name: "my first room", visibility: "private" as const, unread: 0 };
    fake.listRooms.mockResolvedValue([first]);
    handler({ event: "member.joined", roomId: "r9", data: { type: "user", id: "u1", name: "Me", role: "owner" }, at: "" });
    await render();
    expect(fake.listRooms).toHaveBeenCalledTimes(2);
    expect(fake.subscribe.mock.calls.at(-1)![0]).toEqual(["r9"]);
  });
});
