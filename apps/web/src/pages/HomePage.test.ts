// What: HomePage's live wiring, run for real: the component function is called under a minimal hook harness (useState,
// useEffect, useRef, useCallback re-implemented below, with re-render until state settles), so its effects run exactly
// as written, against a fake api. Checks: the room list is subscribed live (subscribeRoomList -> api.subscribe with
// every listed room), an event for a room the list doesn't have reloads the list and re-subscribes it with the new
// room (test crew run 2, bug 7: a room created on another device), and unmounting drops the subscription. Room delete
// (2026-12-02): room.deleted drops the room from the list without a reload and leaves it when it is the open one;
// repair: a tab that missed room.deleted leaves the open room when a reload (after a reconnect, or after the hub
// refused a subscribe for a listed room) no longer has it. Public rooms (2026-12-02): room.updated changes the room's
// visibility in the list and the open room (the tag) with no reload; /browse opens no room and shows the public list.
// Home page (2026-12-02): "/" opens no room and shows HomeView with this list (no redirect), member events bump its
// WHO'S ONLINE re-read, the shell's empty keeper subscription outlives every re-subscribe, and a failed first load
// shows the error page with TRY AGAIN. Repair (2026-12-02): YOUR ROOMS' activity order survives a visit to a room.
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
    // Cutscenes (2026-12-04): HomePage's usePageLoading (home/cutscene-rules.ts) is a layout effect; with no DOM here it
    // runs in the same ordered list as the effects (it only counts the page as loading for a cutscene).
    useLayoutEffect: h.useEffect, useReducer: notEmulated("useReducer"), useContext: notEmulated("useContext"),
  };
});

const rooms: RoomSummary[] = [
  { id: "r1", name: "one", visibility: "private", unread: 0, kind: "workspace" },
  { id: "r2", name: "two", visibility: "private", unread: 0, kind: "workspace" },
];
const fake = vi.hoisted(() => ({
  listRooms: vi.fn(),
  getRoom: vi.fn(),
  listMembers: vi.fn(),
  subscribe: vi.fn(),
  onReconnect: vi.fn((_fn: () => void) => () => undefined),
  onRefused: vi.fn((_fn: (roomIds: string[]) => void) => () => undefined),
  // SPACES-SPEC G2: the shell reads my unread notifications' kinds for the spine's word marks (components/unread-kinds.ts).
  listNotifications: vi.fn(async () => ({ notifications: [], unread: 0, hasMore: false })),
  markRead: vi.fn(async () => undefined),
  unsubscribed: vi.fn(),
  nav: vi.fn(),
  /** The URL's params: a room by default; `{}` is "/" (the home page, 2026-12-02). */
  params: { roomId: "r1" } as { roomId?: string; tid?: string },
  /** SPACES-SPEC TT1: the address bar (the room's by default). */
  pathname: "/r/r1",
  getTable: vi.fn(),
}));
vi.mock("../api/client", () => ({ api: fake }));
vi.mock("../auth", () => ({ useAuth: () => ({ me: { id: "u1", email: "me@example.com", displayName: "Me" }, refreshMe: () => undefined }) }));
vi.mock("react-router-dom", () => ({
  Navigate: () => null,
  useParams: () => fake.params,
  useLocation: () => ({ pathname: fake.pathname }),
  useNavigate: () => fake.nav,
  Link: () => null,
}));
vi.mock("../components/MemberPanel", () => ({ MemberPanel: () => null }));
vi.mock("../components/RoomList", () => ({ RoomList: () => null }));
vi.mock("../components/RoomView", () => ({ RoomView: () => null }));
vi.mock("../home/HomeView", () => ({ HomeView: () => null }));
vi.mock("../home/ErrorPage", () => ({ ErrorPage: () => null }));
vi.mock("../live/members", async (orig) => ({
  ...(await orig<typeof import("../live/members")>()),
  useMyProfileSync: () => () => undefined,
}));

/**
 * SPACES-SPEC TT1: the shell reads its rooms per kind (GET /rooms?kind=workspace, then ?kind=table: tabletop-rules.ts
 * loadRoomLists), every first load and every re-read. One read of the list is one `workspace` call; every call names a
 * kind (none asks for both, so a table's events can never put it in WORK's list).
 */
function listReads(): number {
  const kinds = fake.listRooms.mock.calls.map((c: unknown[]) => c[0]);
  expect(kinds.every((k: unknown) => k === "workspace" || k === "table")).toBe(true);
  expect(kinds.filter((k: unknown) => k === "table").length).toBe(kinds.filter((k: unknown) => k === "workspace").length);
  return kinds.filter((k: unknown) => k === "workspace").length;
}

const { HomePage } = await import("./HomePage");
const { RoomList } = await import("../components/RoomList");
const { MemberPanel } = await import("../components/MemberPanel");
const { RoomView } = await import("../components/RoomView");
const { BrowseRooms } = await import("../components/BrowseRooms");
const { HomeView } = await import("../home/HomeView");
const { ErrorPage } = await import("../home/ErrorPage");
const { yourRooms } = await import("../home/home-state");

/** The last tree HomePage returned (elements only: child components are never called, so their props are read here). */
let tree: unknown;
/** Props of the first element in `tree` whose type is `type`. */
function propsOf(type: unknown): Record<string, any> | undefined {
  const walk = (n: any): Record<string, any> | undefined => {
    if (!n || typeof n !== "object") return undefined;
    if (Array.isArray(n)) { for (const x of n) { const f = walk(x); if (f) return f; } return undefined; }
    if (n.type === type) return n.props;
    return walk(n.props?.children);
  };
  return walk(tree);
}

/** The text inside the first element in `tree` whose className has `cls` (strings and numbers joined), if any. */
function textOf(cls: string): string | undefined {
  const text = (n: any): string =>
    n == null || typeof n === "boolean" ? "" : typeof n !== "object" ? String(n) : Array.isArray(n) ? n.map(text).join("") : text(n.props?.children);
  const walk = (n: any): string | undefined => {
    if (!n || typeof n !== "object") return undefined;
    if (Array.isArray(n)) { for (const x of n) { const f = walk(x); if (f !== undefined) return f; } return undefined; }
    if (typeof n.props?.className === "string" && n.props.className.split(" ").includes(cls)) return text(n.props.children);
    return walk(n.props?.children);
  };
  return walk(tree);
}

/** Render, run the effects whose deps changed, let promises settle, and re-render while state changed. */
async function render(props?: { browse?: boolean; tabletop?: boolean }) {
  for (let round = 0; round < 20; round++) {
    h.st.i = 0;
    h.st.ei = 0;
    h.st.dirty = false;
    tree = HomePage(props);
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
  fake.params = { roomId: "r1" };
  fake.pathname = "/r/r1";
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
    expect(listReads()).toBe(2);
    expect(fake.subscribe.mock.calls.at(-1)![0]).toEqual(["r3", "r1", "r2"]);
  });

  // Outside review 2026-12-02, M27: the subscription keyed on the list's length, so a reload that swapped one room for
  // another kept the old room subscribed, and each event of the new room reloaded the list again (a loop).
  it("M27: a reload that swaps one room for another (same length) subscribes the new list; its next event reloads nothing", async () => {
    setup(rooms);
    await render();
    const handler = fake.subscribe.mock.calls.at(-1)![1] as (ev: unknown) => void;
    const swapped = [rooms[0], { id: "r3", name: "three", visibility: "private" as const, unread: 0, kind: "workspace" as const }];
    fake.listRooms.mockResolvedValue(swapped);
    handler({ event: "message.created", roomId: "r3", data: {}, at: "" }); // r2 went (missed), r3 came: same length
    await render();
    expect(listReads()).toBe(2);
    expect(fake.subscribe.mock.calls.at(-1)![0]).toEqual(["r1", "r3"]);
    const now = fake.subscribe.mock.calls.at(-1)![1] as (ev: unknown) => void;
    now({ event: "message.created", roomId: "r3", data: {}, at: "" });
    await render();
    expect(listReads()).toBe(2); // r3 is in the list now: an unread bump, not another reload
  });

  it("room delete: room.deleted for the open room drops it, re-subscribes without it and leaves for the next room, no reload", async () => {
    setup(rooms);
    await render();
    const handler = fake.subscribe.mock.calls.at(-1)![1] as (ev: unknown) => void;
    handler({ event: "room.deleted", roomId: "r1", data: { roomId: "r1" }, at: "" });
    await render();
    expect(listReads()).toBe(1); // no reload: the list drops it itself
    expect(fake.subscribe.mock.calls.at(-1)![0]).toEqual(["r2"]);
    expect(fake.nav).toHaveBeenCalledWith("/r/r2", { replace: true });
  });

  it("room delete: room.deleted for another room drops it and stays; for a room the list lacks, nothing happens", async () => {
    setup(rooms);
    await render();
    const handler = fake.subscribe.mock.calls.at(-1)![1] as (ev: unknown) => void;
    handler({ event: "room.deleted", roomId: "gone-already", data: { roomId: "gone-already" }, at: "" });
    await render();
    expect(listReads()).toBe(1);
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
    expect(listReads()).toBe(2);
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
    expect(listReads()).toBe(2);
    expect(fake.nav).not.toHaveBeenCalled();
  });

  // A7b review (finding 3): a member.* event that landed while the socket was down was lost for good: the open room's
  // agent rows and @ list kept the old standing until a reload. The reconnect now re-reads the room and its members.
  it("a reconnect re-reads the open room and its members, not only the room list", async () => {
    setup(rooms);
    await render();
    expect(fake.getRoom).toHaveBeenCalledTimes(1);
    expect(fake.listMembers).toHaveBeenCalledTimes(1);
    const reconnected = fake.onReconnect.mock.calls.at(-1)![0] as () => void;
    reconnected();
    await render();
    expect(listReads()).toBe(2);
    expect(fake.getRoom).toHaveBeenCalledTimes(2);
    expect(fake.listMembers).toHaveBeenCalledTimes(2);
    expect(fake.listMembers.mock.calls.at(-1)![0]).toBe("r1");
  });

  it("a subscribe the hub refuses for a listed room re-reads the list, and leaves the open room when it is gone", async () => {
    setup(rooms);
    await render();
    const refused = fake.onRefused.mock.calls.at(-1)![0] as (ids: string[]) => void;
    refused(["not-listed"]);
    await render();
    expect(listReads()).toBe(1); // a room the list doesn't have: nothing to re-read
    fake.listRooms.mockResolvedValue([rooms[1]]);
    refused(["r1"]);
    await render();
    expect(listReads()).toBe(2);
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
    expect(listReads()).toBe(2);
    expect(fake.subscribe.mock.calls.at(-1)![0]).toEqual(["r9"]);
  });

  it("public rooms: room.updated changes that room's visibility in the list and the open room, with no reload", async () => {
    setup(rooms);
    await render();
    expect(propsOf(RoomView)!.room.visibility).toBe("private");
    const handler = fake.subscribe.mock.calls.at(-1)![1] as (ev: unknown) => void;
    const by = { type: "user", id: "u2", name: "Owner", isAgent: false };
    handler({ event: "room.updated", roomId: "r1", data: { roomId: "r1", visibility: "public", by }, at: "" });
    await render();
    expect(listReads()).toBe(1);
    expect(propsOf(RoomView)!.room.visibility).toBe("public");
    expect(propsOf(RoomList)!.rooms.map((r: RoomSummary) => r.visibility)).toEqual(["public", "private"]);
    handler({ event: "room.updated", roomId: "r2", data: { roomId: "r2", visibility: "public", by }, at: "" });
    await render();
    expect(propsOf(RoomList)!.rooms.map((r: RoomSummary) => r.visibility)).toEqual(["public", "public"]);
    expect(propsOf(RoomView)!.room.visibility).toBe("public");
  });

  // Repair (2026-12-02, verifier finding 1): a tab whose socket was down when the room went public kept the PRIVATE tag
  // after the reconnect (the re-read list changed, the open room didn't), and nothing said so.
  it("public rooms: room.updated missed while offline, the reload after the reconnect changes the open room's tag and says so", async () => {
    setup(rooms);
    await render();
    expect(propsOf(RoomView)!.room.visibility).toBe("private");
    const reconnected = fake.onReconnect.mock.calls.at(-1)![0] as () => void;
    fake.listRooms.mockResolvedValue([{ ...rooms[0], visibility: "public" }, rooms[1]]);
    // Merge of A7b with public rooms (2026-12-02): a reconnect now also re-reads the open room (refreshOpenRoom), so the
    // fake server answers that read with the same truth as the list. Before this line the stale fake put PRIVATE back.
    fake.getRoom.mockImplementation(async (id: string) => ({ ...rooms.find((r) => r.id === id)!, visibility: id === rooms[0].id ? "public" : rooms.find((r) => r.id === id)!.visibility, myRole: "owner", createdAt: "2026-12-02T00:00:00Z" }));
    reconnected();
    await render();
    expect(listReads()).toBe(2);
    expect(propsOf(RoomView)!.room.visibility).toBe("public");
    expect(textOf("vis-notice")).toContain("#one is now public");
    expect(fake.nav).not.toHaveBeenCalled();
  });

  // Repair (verifier finding 3): a member looking at another room got no word that a room of theirs went public.
  it("public rooms: room.updated to public for a room that isn't open shows a notice; to private, or the open room, doesn't", async () => {
    setup(rooms);
    await render();
    const handler = fake.subscribe.mock.calls.at(-1)![1] as (ev: unknown) => void;
    const by = { type: "user", id: "u2", name: "Owner", isAgent: false };
    handler({ event: "room.updated", roomId: "r1", data: { roomId: "r1", visibility: "public", by }, at: "" });
    await render();
    expect(textOf("vis-notice")).toBeUndefined(); // the open room: its feed draws the line
    handler({ event: "room.updated", roomId: "r2", data: { roomId: "r2", visibility: "public", by }, at: "" });
    await render();
    expect(textOf("vis-notice")).toContain("#two is now public");
    expect(textOf("vis-notice")).toContain("read everything already said");
    expect(propsOf(RoomList)!.rooms.map((r: RoomSummary) => r.visibility)).toEqual(["public", "public"]);
  });

  it("public rooms: a reload that finds another room went public while offline shows the notice too", async () => {
    setup(rooms);
    await render();
    const reconnected = fake.onReconnect.mock.calls.at(-1)![0] as () => void;
    fake.listRooms.mockResolvedValue([rooms[0], { ...rooms[1], visibility: "public" }]);
    reconnected();
    await render();
    expect(textOf("vis-notice")).toContain("#two is now public");
    expect(propsOf(RoomView)!.room.visibility).toBe("private");
  });

  // Repair (verifier finding 4): /browse kept the last open room's member panel in the right rail.
  // Wide pages (2026-12-09): with no room open and nobody to list, the member panel is left out (.app.no-right), not
  // drawn as an empty 240 px column; it used to stay, emptied.
  it("public rooms: going to /browse from a room takes the right rail's member panel away, and the room brings it back", async () => {
    setup(rooms);
    fake.listMembers.mockResolvedValue([{ type: "user", id: "u1", name: "Me", role: "owner" }]);
    await render();
    expect(propsOf(MemberPanel)!.members.length).toBe(1);
    expect(String(propsOf("div")?.className ?? "")).not.toContain("no-right");
    await render({ browse: true });
    expect(propsOf(MemberPanel)).toBeUndefined();
    expect(String(propsOf("div")?.className ?? "")).toContain("no-right");
    await render();
    expect(propsOf(MemberPanel)!.members.length).toBe(1);
  });

  it("public rooms: /browse opens no room, shows the public list, and JOIN adds the room and opens it", async () => {
    setup(rooms);
    await render({ browse: true });
    expect(fake.getRoom).not.toHaveBeenCalled();
    expect(propsOf(RoomView)).toBeUndefined();
    const browse = propsOf(BrowseRooms)!;
    expect(propsOf(RoomList)!.browsing).toBe(true);
    const joined = { id: "r7", name: "lobby", visibility: "public" as const, unread: 0, myRole: "member", createdAt: "2026-12-02T00:00:00Z" };
    browse.onJoined(joined);
    await render({ browse: true });
    expect(fake.nav).toHaveBeenCalledWith("/r/r7");
    expect(propsOf(RoomList)!.rooms.map((r: RoomSummary) => r.id)).toEqual(["r7", "r1", "r2"]);
  });

  // Home page (2026-12-02): "/" used to redirect to the first room (a <Navigate>); now it is the home page.
  it("home page: \"/\" opens no room and shows the home page with the room list's own rows, never redirecting", async () => {
    setup(rooms);
    fake.params = {};
    await render();
    expect(fake.getRoom).not.toHaveBeenCalled();
    expect(propsOf(RoomView)).toBeUndefined();
    const home = propsOf(HomeView)!;
    expect(home.rooms).toBe(propsOf(RoomList)!.rooms); // the same list: one source for the unread counts
    expect(fake.nav).not.toHaveBeenCalled();
    // A message in another room raises the unread the home card shows, as the room list's.
    const handler = fake.subscribe.mock.calls.at(-1)![1] as (ev: unknown) => void;
    handler({ event: "message.created", roomId: "r2", data: {}, at: "" });
    await render();
    expect(propsOf(HomeView)!.rooms.find((r: RoomSummary) => r.id === "r2").unread).toBe(1);
    // Someone joins one of my rooms: WHO'S ONLINE is told to re-read (a new roommate may be online already).
    const tick = propsOf(HomeView)!.memberTick as number;
    handler({ event: "member.joined", roomId: "r2", data: { type: "user", id: "u5", name: "New", role: "member" }, at: "" });
    await render();
    expect(propsOf(HomeView)!.memberTick).toBe(tick + 1);
    // JOIN from the home page adds the room and opens it, as BROWSE does.
    propsOf(HomeView)!.onJoined({ id: "r8", name: "hot", visibility: "public", unread: 0, myRole: "member", createdAt: "2026-12-02T00:00:00Z" });
    await render();
    expect(fake.nav).toHaveBeenCalledWith("/r/r8");
  });

  it("home page: the shell holds one empty subscription from mount to unmount, so home <-> room never drops the socket", async () => {
    setup(rooms);
    const keeperOff = vi.fn();
    fake.subscribe.mockImplementation((ids: string[]) => (ids.length === 0 ? keeperOff : fake.unsubscribed));
    fake.params = {};
    await render();
    expect(fake.subscribe.mock.calls[0][0]).toEqual([]); // the keeper, first
    const listSubs = () => fake.subscribe.mock.calls.filter((c) => (c[0] as string[]).length > 0).length;
    const before = listSubs();
    // Home -> a room -> home: the keeper stays put throughout. Outside review 2026-12-02, M27: the list no longer
    // re-subscribes when the open room changes (its key is the list's rooms, live/room-list-live.ts membershipKey).
    fake.params = { roomId: "r1" };
    await render();
    fake.params = {};
    await render();
    expect(listSubs()).toBe(before);
    // SPACES-SPEC G2: the second empty subscription is the spine's word marks hearing notification.created
    // (components/unread-kinds.ts); like the keeper, it is made once and held from mount to unmount.
    // MOD-CONTROLS-SPEC (2026-12-04): a third, made once and held the same way: my own sanctions (ModHome.tsx useModHome,
    // a moderation notice to me). (ModControls.tsx's ModProvider holds a fourth the same way; it is a child component,
    // which this emulation of the page's own hooks does not draw.)
    expect(fake.subscribe.mock.calls.filter((c) => (c[0] as string[]).length === 0)).toHaveLength(3);
    expect(keeperOff).not.toHaveBeenCalled();
    h.unmount(); // sign-out: the shell goes, and the keeper with it
    expect(keeperOff).toHaveBeenCalledTimes(3);
  });

  // Repair (2026-12-02, reviewers): HomeView kept the activity order itself and is gone while a room is open, so coming
  // home showed the order of the app's first GET /rooms: the room with the newest message (and the only unread) last,
  // and my own post in the open room moved nothing. The shell keeps the stamps now and hands them to HomeView.
  it("home page: YOUR ROOMS order survives a visit to a room (a message elsewhere, then my own post in the open room)", async () => {
    setup([...rooms, { id: "r3", name: "three", visibility: "private", unread: 0, kind: "workspace" }]);
    fake.params = { roomId: "r1" };
    await render();
    const handler = fake.subscribe.mock.calls.at(-1)![1] as (ev: unknown) => void;
    handler({ event: "message.created", roomId: "r3", data: {}, at: "" }); // someone posts in r3 while r1 is open
    await render();
    fake.params = {};
    await render();
    const order = () => yourRooms(propsOf(HomeView)!.rooms, propsOf(HomeView)!.activity).rooms.map((r: RoomSummary) => r.id);
    expect(order()).toEqual(["r3", "r1", "r2"]);
    // My own post in r2 (message.created reaches the poster's tabs too), then home again.
    fake.params = { roomId: "r2" };
    await render();
    (fake.subscribe.mock.calls.at(-1)![1] as (ev: unknown) => void)({ event: "message.created", roomId: "r2", data: {}, at: "" });
    await render();
    fake.params = {};
    await render();
    expect(order()).toEqual(["r2", "r3", "r1"]);
    // A reconnect's fresh GET /rooms is the truth for everything before it was sent: the old stamps go.
    fake.listRooms.mockResolvedValue([{ ...rooms[1] }, { ...rooms[0] }, { id: "r3", name: "three", visibility: "private", unread: 0, kind: "workspace" }]);
    (fake.onReconnect.mock.calls.at(-1)![0] as () => void)();
    await render();
    expect(propsOf(HomeView)!.activity.size).toBe(0);
    expect(order()).toEqual(["r2", "r1", "r3"]);
  });

  it("home page: a failed first load shows the error page (TRY AGAIN reads again), not a frozen LOADING", async () => {
    setup(rooms);
    fake.params = {};
    fake.listRooms.mockRejectedValueOnce(new Error("network down"));
    await render();
    expect(propsOf(ErrorPage)).toMatchObject({ kind: "load", detail: "network down" });
    propsOf(ErrorPage)!.onRetry();
    await render();
    expect(listReads()).toBe(2);
    expect(propsOf(ErrorPage)).toBeUndefined();
    expect(propsOf(HomeView)!.rooms.map((r: RoomSummary) => r.id)).toEqual(["r1", "r2"]);
  });
});

// SPACES-SPEC TT1 (2026-12-04): the shell holds both kinds (each read with its own ?kind=), and WORK's views never see a
// table; a table room's workspace address goes to its table page; /tabletop/:tid opens its table's room.
describe("HomePage and room kinds (SPACES-SPEC TT1)", () => {
  const table: RoomSummary = { id: "t1", name: "The Sunken Library", visibility: "private", unread: 2, kind: "table", tableId: "7KQ2M9AB" };
  function setupKinds() {
    fake.listRooms.mockImplementation(async (kind?: string) => (kind === "table" ? [table] : kind === "workspace" ? rooms : [...rooms, table]));
    fake.getRoom.mockImplementation(async (id: string) => ({ ...[...rooms, table].find((r) => r.id === id)!, myRole: "owner", createdAt: "2026-12-02T00:00:00Z" }));
    fake.listMembers.mockResolvedValue([]);
    fake.subscribe.mockImplementation(() => fake.unsubscribed);
  }

  it("WORK's room list and Home get workspace rows only; the table is still subscribed (its unread stays live)", async () => {
    setupKinds();
    fake.params = {};
    fake.pathname = "/";
    await render();
    expect(propsOf(RoomList)!.rooms.map((r: RoomSummary) => r.id)).toEqual(["r1", "r2"]);
    expect(propsOf(HomeView)!.rooms.map((r: RoomSummary) => r.id)).toEqual(["r1", "r2"]);
    expect(fake.subscribe.mock.calls.at(-1)![0]).toEqual(["r1", "r2", "t1"]);
    expect(fake.listRooms.mock.calls.map((c: unknown[]) => c[0]).sort()).toEqual(["table", "workspace"]);
  });

  it("/r/<a table room> goes to /tabletop/<tid> (replace), never drawing the workspace view", async () => {
    setupKinds();
    fake.params = { roomId: "t1" };
    fake.pathname = "/r/t1";
    await render();
    expect(fake.nav).toHaveBeenCalledWith("/tabletop/7KQ2M9AB", { replace: true });
    expect(propsOf(RoomView)).toBeUndefined();
  });

  it("/tabletop/<tid> (any case) opens that table's room in the STORY view; a workspace room never opens there", async () => {
    setupKinds();
    fake.params = { tid: "7kq2m9ab" };
    fake.pathname = "/tabletop/7kq2m9ab";
    await render({ tabletop: true });
    expect(fake.getRoom).toHaveBeenCalledWith("t1");
    expect(propsOf(RoomView)!.room).toMatchObject({ id: "t1", kind: "table" });
    expect(fake.nav).not.toHaveBeenCalled();
  });

  it("/tabletop/<tid> not in the list asks GET /tables/:tid once; a 404 says the table isn't there", async () => {
    setupKinds();
    fake.getTable.mockRejectedValue(new Error("Table not found"));
    fake.params = { tid: "ZZZZZZZZ" };
    fake.pathname = "/tabletop/ZZZZZZZZ";
    await render({ tabletop: true });
    expect(fake.getTable).toHaveBeenCalledTimes(1);
    expect(propsOf(RoomView)).toBeUndefined();
    expect(textOf("empty")).toContain("That table doesn't exist or you're not at it.");
  });
});
