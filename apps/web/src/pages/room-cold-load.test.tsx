// @vitest-environment jsdom
// What: a cold load of a room's address in the real shell: HomePage with its real RoomView, RoomChat and the rest, under
// StrictMode, against the in-browser mock API made to answer the way the real one does on a cold load (the room list
// first, the room's own read after it). Pins: the load screen's "first data" (home/load-gate.ts bootGate.dataReady) is
// said only once the room's view is in the page; the room view mounts once; the ☰ and the room's header the page shows
// when the picture leaves are the very nodes it shows a second later. A room I can't open still lets the picture go,
// over the page that says so.
// Why: repair 2026-12-04. The gate took the room list alone as the first data, so on a cold load of /r/:roomId the
// picture left (at once under reduced motion, which headless Chrome takes from Windows when its animations are off)
// while the centre still showed the LOADING placeholder with its own ☰, and the room view replaced that placeholder
// 10 to 40 ms later. A browser check (or a person) reaching for the ☰ right after the picture went held a node about to
// be taken out: dm-smoke.mjs and together.mjs failed "Node is detached from document" about one run in two.
// How to tell it works: `npm test -w apps/web`; move bootGate.dataReady() back into HomePage's room-list read and the
// first test fails (the gate is told while the placeholder is up).
// What makes it stale: the load gate's first data moving out of HomePage, or a room's page no longer being RoomView in
// HomePage's centre.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { Me } from "@commons/shared";
import { AuthContext } from "../auth";
import { mockApi } from "../api/mock";
import type { LiveEvent, LiveHandler } from "../api/client";
import { bootGate } from "../home/load-gate";
import { HomePage } from "./HomePage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const me = { id: "u_jason", displayName: "Jason", avatar: null } as unknown as Me;
let root: Root | undefined;
let host: HTMLDivElement;
let observer: MutationObserver | undefined;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = async (ms = 50) => { await act(async () => { await sleep(ms); }); };
async function until(cond: () => boolean, what: string, ms = 5000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await settle();
  }
}
const q = (sel: string) => host.querySelector(sel);

/** What the page held at each moment the gate was told its first data is in. */
interface AtReady { roomview: Element | null; head: Element | null; menu: Element | null; placeholder: Element | null; centre: string }
let atReady: AtReady[];
/** Every .roomview put into or taken out of the page, in order. */
let roomviews: string[];

function mountAt(path: string) {
  host = document.createElement("div");
  document.body.appendChild(host);
  roomviews = [];
  observer = new MutationObserver((recs) => {
    for (const r of recs) {
      for (const n of r.addedNodes) if (n instanceof Element && (n.matches(".roomview") || n.querySelector(".roomview"))) roomviews.push("added");
      for (const n of r.removedNodes) if (n instanceof Element && (n.matches(".roomview") || n.querySelector(".roomview"))) roomviews.push("removed");
    }
  });
  observer.observe(host, { childList: true, subtree: true });
  root = createRoot(host);
  const value = { me, ready: true, login: vi.fn(), signup: vi.fn(), logout: vi.fn(), updateMe: vi.fn(), refreshMe: vi.fn(), recheckMe: vi.fn() };
  act(() => root!.render(
    <StrictMode>
      <AuthContext.Provider value={value as never}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/r/:roomId" element={<HomePage />} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    </StrictMode>,
  ));
}

beforeEach(() => {
  localStorage.clear();
  atReady = [];
  vi.spyOn(bootGate, "dataReady").mockImplementation(() => {
    atReady.push({
      roomview: q(".roomview"), head: q(".roomhead"), menu: q("main.center .menu-btn"), placeholder: q("main.center > .empty"),
      centre: q("main.center")?.textContent ?? "",
    });
  });
  // The real API on a cold load: GET /rooms (both kinds) answers before GET /rooms/:id (measured 2026-12-04 with
  // e2e probes: the list at 68 to 77 ms, the room at 90 ms). The mock answers the room first (40 ms against 90), so its
  // room read is held back here.
  const getRoom = mockApi.getRoom;
  vi.spyOn(mockApi, "getRoom").mockImplementation(async (id: string) => { await sleep(300); return getRoom(id); });
});
afterEach(() => {
  observer?.disconnect();
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  vi.restoreAllMocks();
});

describe("a cold load of a room's address", () => {
  it("tells the load screen its first data only once the room view is drawn, which then mounts once and keeps its ☰", async () => {
    const listed = vi.spyOn(mockApi, "listRooms");
    mountAt("/r/r_work");
    await until(() => listed.mock.results.length > 0 && !!q(".rail-left .roomlink"), "the room list in the rail");
    // The list is in and the room isn't: the centre is the LOADING placeholder, and the picture must still cover it.
    expect(q(".roomview")).toBeNull();
    expect(q("main.center")!.textContent).toContain("LOADING");
    expect(atReady).toEqual([]);

    await until(() => atReady.length > 0, "the gate told its first data");
    const first = atReady[0];
    expect(first.roomview, "the room view is in the page when the picture may leave").not.toBeNull();
    expect(first.head).not.toBeNull();
    expect(first.placeholder, "no LOADING placeholder left to be replaced").toBeNull();
    expect(first.menu && first.roomview!.contains(first.menu), "the ☰ in the centre is the room header's").toBe(true);

    // A second on: messages drawn, nothing replaced.
    await until(() => !!q(".feed article.msg"), "the room's messages");
    await settle(1000);
    expect(roomviews).toEqual(["added"]);
    expect(q(".roomview")).toBe(first.roomview);
    expect(q(".roomhead")).toBe(first.head);
    expect(q("main.center .menu-btn")).toBe(first.menu);
    expect(first.menu!.isConnected).toBe(true);
  });

  // room-page.mjs (2026-12-04 probe): the check posted a message the moment the picture left; its live echo reached the
  // feed before the first page, was drawn alone at the top, and the page landing above it moved it from under the mouse
  // that had just hovered it. Now the feed draws nothing until its first page is in, and the early message shows with it.
  it("a message that arrives live before the feed's first page waits for it, then is drawn once, at the bottom", async () => {
    const handlers: LiveHandler[] = [];
    const subscribe = mockApi.subscribe;
    vi.spyOn(mockApi, "subscribe").mockImplementation((ids: string[], fn: LiveHandler) => {
      if (ids.includes("r_work")) handlers.push(fn);
      return subscribe(ids, fn);
    });
    const listMessages = mockApi.listMessages;
    vi.spyOn(mockApi, "listMessages").mockImplementation(async (id: string, opts?: { before?: string; limit?: number }) => {
      await sleep(400);
      return listMessages(id, opts);
    });
    const early: string[] = [];
    mountAt("/r/r_work");
    const watch = new MutationObserver((recs) => {
      for (const r of recs) {
        for (const n of r.addedNodes) if (n instanceof Element && n.querySelector?.(".body")?.textContent === "early bird") early.push("added");
        for (const n of r.removedNodes) if (n instanceof Element && n.querySelector?.(".body")?.textContent === "early bird") early.push("removed");
      }
    });
    watch.observe(host, { childList: true, subtree: true });
    await until(() => !!q(".roomview .feed"), "the room view");
    const ev = {
      event: "message.created" as const, roomId: "r_work", at: new Date().toISOString(),
      data: { id: "m_early_bird", roomId: "r_work", author: { type: "user", id: "u_blake", name: "Blake", isAgent: false }, body: "early bird", createdAt: new Date(Date.now() + 2 * 86_400_000).toISOString() }, // after the mock's seeds (fixed hours of today)
    };
    act(() => { for (const fn of handlers) fn(ev as LiveEvent); });
    await settle(100);
    expect(q(".feed")!.textContent).toContain("LOADING");
    expect(host.querySelectorAll(".feed article.msg").length, "nothing drawn under LOADING… before the first page").toBe(0);

    await until(() => host.querySelectorAll(".feed article.msg").length > 1, "the first page");
    await settle(300);
    watch.disconnect();
    const bodies = [...host.querySelectorAll(".feed article.msg .body")].map((b) => b.textContent);
    expect(bodies.at(-1)).toBe("early bird");
    expect(bodies.filter((b) => b === "early bird")).toHaveLength(1);
    expect(early).toEqual(["added"]);
  });

  it("a room I can't open still lets the picture go, over the page that says so", async () => {
    mountAt("/r/r_nobody_has_this");
    await until(() => atReady.length > 0, "the gate told its first data");
    expect(atReady[0].roomview).toBeNull();
    expect(atReady[0].centre).toContain("doesn't exist or you're not in it");
  });
});
