// @vitest-environment jsdom
// What: the AGENTS page (admin/AdminAgentsPage.tsx) when a SUSPEND or UNSUSPEND answer and a tab switch race (review card
// #1, Scout 1): the admin starts a change on one tab, switches to ACTIVE before the answer lands, and the two answers
// (the new tab's list and the change) arrive in either order. The page must end showing what the server holds for
// ACTIVE: never a SUSPENDED row under ACTIVE, never an unsuspended agent missing from it. The api's calls are deferred
// promises, resolved by hand in each order.
// Why: change() read `tab` from the render it started in and edited whatever list was on screen when its answer landed,
// so the wrong tab's rule (ALL keeps the row, a filtered tab drops it) was applied to the new tab's list.
// How to tell it works: `npm test -w apps/web`. What makes it stale: the page loading lists some other way (a cache, a
// socket), or SUSPEND losing its question.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import type { AdminAgentView, AdminAgentsPage as Page, AgentStatus, AgentStatusChange } from "@commons/shared";
import { api } from "../api/client";
import { AuthContext } from "../auth";
import { AdminAgentsPage } from "./AdminAgentsPage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

interface Deferred<T> { promise: Promise<T>; resolve: (v: T) => void }
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

const agent = (id: string, name: string, status: AgentStatus): AdminAgentView => ({
  id, name, owner: { id: "u_o", name: "Olive" }, createdAt: "2026-12-01T10:00:00.000Z", status,
});
const page = (...agents: AdminAgentView[]): Page => ({ agents, hasMore: false });

/** Every list request, in order, with what it asked for; each answered by hand. */
let lists: { q: unknown; d: Deferred<Page> }[] = [];
function spyLists() {
  lists = [];
  vi.spyOn(api, "listAdminAgents").mockImplementation((q) => {
    const d = deferred<Page>();
    lists.push({ q, d });
    return d.promise;
  });
}

async function mount() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <AuthContext.Provider value={{ me: { id: "u_admin", displayName: "Admin", avatar: null, isSiteAdmin: true } } as never}>
        <MemoryRouter><AdminAgentsPage /></MemoryRouter>
      </AuthContext.Provider>,
    );
  });
}
const settle = async (fn: () => void) => { await act(async () => { fn(); }); };
const press = async (b: Element | undefined, what: string) => {
  if (!(b instanceof HTMLButtonElement)) throw new Error(`no ${what} in: ${document.body.textContent}`);
  await act(async () => { b.click(); });
};
const tabButton = (label: string) => [...document.querySelectorAll('[aria-label="Which agents"] button')].find((b) => b.textContent === label);
const rowButton = (id: string, label: string) => [...document.querySelectorAll(`li[data-id="${id}"] button`)].find((b) => b.textContent === label);
/** The rows on screen: name and the state word. */
const rows = () => [...document.querySelectorAll("li.aa-item")].map((li) => [li.querySelector("strong")?.textContent, li.querySelector(".aa-state")?.textContent]);

const ada = agent("a_ada", "Ada", "active");
const bob = agent("a_bob", "Bob", "active");
const cy = agent("a_cy", "Cy", "suspended");

describe("AGENTS page: a change's answer and a tab switch race (review card #1, Scout 1)", () => {
  for (const order of ["the list first", "the change first"] as const) {
    it(`ALL -> ACTIVE while SUSPEND is out, ${order}: the suspended agent is not shown under ACTIVE`, async () => {
      spyLists();
      const change = deferred<AgentStatusChange>();
      vi.spyOn(api, "suspendAgent").mockReturnValue(change.promise);
      await mount();
      await settle(() => lists[0].d.resolve(page(ada, bob)));
      expect(rows()).toEqual([["Ada", "ACTIVE"], ["Bob", "ACTIVE"]]);
      await press(rowButton(ada.id, "SUSPEND"), "Ada's SUSPEND");
      await press(rowButton(ada.id, "SUSPEND"), "the question's SUSPEND"); // the question's go button
      expect(api.suspendAgent).toHaveBeenCalledWith(ada.id);
      await press(tabButton("ACTIVE"), "the ACTIVE tab");
      expect(lists).toHaveLength(2);
      expect(lists[1].q).toEqual({ status: "active" });
      // The ACTIVE list was read before the suspension committed: Ada still reads active in it.
      const stale = page(ada, bob);
      const done: AgentStatusChange = { id: ada.id, status: "suspended" };
      if (order === "the list first") {
        await settle(() => lists[1].d.resolve(stale));
        await settle(() => change.resolve(done));
      } else {
        await settle(() => change.resolve(done));
        await settle(() => lists[1].d.resolve(stale));
      }
      // The page reads ACTIVE again (the list moved under the change); the server now holds Bob alone there.
      for (const l of lists.slice(2)) await settle(() => l.d.resolve(page(bob)));
      expect(lists.at(-1)!.q).toEqual({ status: "active" });
      expect(tabButton("ACTIVE")?.getAttribute("aria-pressed")).toBe("true");
      expect(rows()).toEqual([["Bob", "ACTIVE"]]);
    });

    it(`SUSPENDED -> ACTIVE while UNSUSPEND is out, ${order}: the unsuspended agent is shown under ACTIVE`, async () => {
      spyLists();
      const change = deferred<AgentStatusChange>();
      vi.spyOn(api, "unsuspendAgent").mockReturnValue(change.promise);
      await mount();
      await settle(() => lists[0].d.resolve(page(bob, cy)));
      await press(tabButton("SUSPENDED"), "the SUSPENDED tab");
      await settle(() => lists[1].d.resolve(page(cy)));
      expect(rows()).toEqual([["Cy", "SUSPENDED"]]);
      await press(rowButton(cy.id, "UNSUSPEND"), "Cy's UNSUSPEND");
      expect(api.unsuspendAgent).toHaveBeenCalledWith(cy.id);
      await press(tabButton("ACTIVE"), "the ACTIVE tab");
      expect(lists).toHaveLength(3);
      expect(lists[2].q).toEqual({ status: "active" });
      // The ACTIVE list was read before the unsuspension committed: Cy is not in it yet.
      const stale = page(bob);
      const done: AgentStatusChange = { id: cy.id, status: "active" };
      if (order === "the list first") {
        await settle(() => lists[2].d.resolve(stale));
        await settle(() => change.resolve(done));
      } else {
        await settle(() => change.resolve(done));
        await settle(() => lists[2].d.resolve(stale));
      }
      for (const l of lists.slice(3)) await settle(() => l.d.resolve(page(bob, { ...cy, status: "active" })));
      expect(lists.at(-1)!.q).toEqual({ status: "active" });
      expect(rows()).toEqual([["Bob", "ACTIVE"], ["Cy", "ACTIVE"]]);
    });
  }

  it("with no list request since the change went out, the row is edited in place (no second read)", async () => {
    spyLists();
    const change = deferred<AgentStatusChange>();
    vi.spyOn(api, "suspendAgent").mockReturnValue(change.promise);
    await mount();
    await settle(() => lists[0].d.resolve(page(ada, bob)));
    await press(rowButton(ada.id, "SUSPEND"), "Ada's SUSPEND");
    await press(rowButton(ada.id, "SUSPEND"), "the question's SUSPEND");
    await settle(() => change.resolve({ id: ada.id, status: "suspended" }));
    expect(lists).toHaveLength(1);
    expect(rows()).toEqual([["Ada", "SUSPENDED"], ["Bob", "ACTIVE"]]); // ALL keeps it, with its new state
  });
});
