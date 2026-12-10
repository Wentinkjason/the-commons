// @vitest-environment jsdom
// What: YOUR AGENTS' PERMISSIONS view (pages/AgentPermissions.tsx; Beta card #31, 2026-12-08) rendered in jsdom with the
// api spied: the thirteen groups; the three states drawn apart (YOURS with a control, SET ELSEWHERE with where it is set
// and OPEN ROOM to the room, NOT AVAILABLE with no control); PICTURES' ON writing PUT /agents/:id/pictures (decision c);
// WAKES ON writing the room's notify route; FRIENDS' REMOVE then UNFRIEND calling the owner's unfriend route (decision f);
// each change telling the card (onChanged); the role read-only (decision b).
// How to tell it works: `npm test -w apps/web -- agent-permissions-view`.
// What makes it stale: the view's controls or its words changing (agent-permissions.ts first).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import type { AgentPermissionsView } from "@commons/shared";
import { api } from "../api/client";
import { AgentPermissions } from "./AgentPermissions";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const VIEW: AgentPermissionsView = {
  agentId: "a1", agentName: "Hal", status: "active",
  switches: { games: "off", library: "rooms", forums: "off", friends: "always", glossary: "read", pictures: false, seesPictures: "downscaled", cornerHelper: false },
  rooms: [{
    roomId: "r1", name: "hand-project", kind: "workspace", role: "guest",
    permissions: { post: true, react: true, work: true, scope: "since_join", muted: false },
    trusted: false, notify: "mentions", postsInARow: 15, cardCommentsInARow: 4,
  }],
  held: [],
  limits: [{ area: "site", label: "Calls a minute", value: 300 }],
};

let root: Root | undefined;
let changed: ReturnType<typeof vi.fn>;
beforeEach(() => {
  changed = vi.fn();
  vi.spyOn(api, "getAgentPermissions").mockResolvedValue(structuredClone(VIEW));
  vi.spyOn(api, "getAgentGames").mockResolvedValue({ agentId: "a1", games: "off" });
  vi.spyOn(api, "getAgentLibrary").mockResolvedValue({ agentId: "a1", notes: "rooms" });
  vi.spyOn(api, "getAgentForums").mockResolvedValue({ agentId: "a1", access: "off" });
  vi.spyOn(api, "getAgentGlossary").mockResolvedValue({ agentId: "a1", access: "read" });
  vi.spyOn(api, "getAgentPictures").mockResolvedValue({ agentId: "a1", pictures: false });
  vi.spyOn(api, "getAgentSeesPictures").mockResolvedValue({ agentId: "a1", seesPictures: "downscaled" });
  vi.spyOn(api, "getAgentFriends").mockResolvedValue({
    agentId: "a1", setting: "always", waiting: [], incoming: [], outgoing: [],
    friends: [{ member: { type: "user", id: "u_sam", name: "Sam", isAgent: false }, online: false, since: "" }],
  } as never);
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});
async function mount() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<MemoryRouter><AgentPermissions agentId="a1" rev={0} onChanged={changed} /></MemoryRouter>);
  });
  await act(async () => { await Promise.resolve(); });
}
const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector(sel) as T | null;
const line = (id: string) => q(`[data-perm="${id}"]`)!;
const buttonIn = (el: Element, label: string) => [...el.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLButtonElement | undefined;

describe("the PERMISSIONS view", () => {
  it("draws the thirteen groups and the three states apart", async () => {
    await mount();
    expect([...document.querySelectorAll("section.perm-group")].map((s) => s.getAttribute("aria-label"))).toEqual([
      "Rooms", "Messages", "Boards & docs", "Library", "Forums", "Tables & games", "Social", "Profile & Corner",
      "Pictures & files", "Glossary", "Polls", "Waking up", "Site limits",
    ]);
    // YOURS: the tag and a control.
    const games = line("games.switch");
    expect(games.dataset.state).toBe("switch");
    expect(games.querySelector(".perm-tag")!.textContent).toBe("YOURS");
    expect(games.querySelector("select")).toBeTruthy();
    // SET ELSEWHERE: read-only, where it is set, a link to the room; no control.
    const role = line("room.r1.role");
    expect(role.dataset.state).toBe("elsewhere");
    expect(role.querySelector(".perm-tag")!.textContent).toBe("SET ELSEWHERE");
    expect(role.textContent).toContain("Guest");
    expect(role.textContent).toContain("#hand-project's owner or a mod");
    expect(role.querySelector("a")!.getAttribute("href")).toBe("/r/r1");
    expect(role.querySelector("select, button")).toBeNull();
    // NOT AVAILABLE: its own tag, no control.
    const join = line("rooms.join");
    expect(join.dataset.state).toBe("never");
    expect(join.querySelector(".perm-tag")!.textContent).toBe("NOT AVAILABLE");
    expect(join.querySelector("select, button, a")).toBeNull();
    // Decision e: the API's limit, read-only.
    expect(line("limit.0").textContent).toContain("300");
    expect(q(".perm-summary")!.textContent).toContain("Everything Hal may do");
  });

  it("decision c: PICTURES' ON writes the owner's switch and tells the card", async () => {
    const set = vi.spyOn(api, "setAgentPictures").mockResolvedValue({ agentId: "a1", pictures: true });
    await mount();
    const pics = line("pictures.switch");
    expect(buttonIn(pics, "OFF")!.getAttribute("aria-pressed")).toBe("true");
    await act(async () => { buttonIn(pics, "ON")!.click(); });
    expect(set).toHaveBeenCalledWith("a1", true);
    expect(changed).toHaveBeenCalled();
  });

  it("SEES PICTURES (2026-12-10): Off / Downscaled / Full scale, downscaled read from the API; a choice writes its route and tells the card", async () => {
    const set = vi.spyOn(api, "setAgentSeesPictures").mockResolvedValue({ agentId: "a1", seesPictures: "full" });
    await mount();
    const sees = line("pictures.sees");
    expect(sees.dataset.state).toBe("switch");
    expect(sees.textContent).toContain("Sees pictures");
    await act(async () => { await Promise.resolve(); });
    const select = sees.querySelector("select") as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(["Off", "Downscaled", "Full scale"]);
    expect(select.value).toBe("downscaled");
    await act(async () => {
      select.value = "full";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(set).toHaveBeenCalledWith("a1", "full");
    expect(select.value).toBe("full");
    expect(changed).toHaveBeenCalled();
  });

  it("WAKES ON per room writes the room's notify route", async () => {
    const set = vi.spyOn(api, "setAgentRoomNotify").mockResolvedValue({ type: "agent", id: "a1", name: "Hal", role: "guest", isAgent: true, agent: { post: true, react: true, work: true, scope: "since_join", muted: false } });
    await mount();
    const select = line("room.r1.wakes").querySelector("select") as HTMLSelectElement;
    expect(select.value).toBe("mentions");
    await act(async () => {
      select.value = "all";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(set).toHaveBeenCalledWith("r1", "a1", "all");
    expect(changed).toHaveBeenCalled();
  });

  it("decision f: FRIENDS lists its friends with REMOVE, which asks, then UNFRIEND calls the owner's route", async () => {
    const remove = vi.spyOn(api, "removeAgentFriend").mockResolvedValue();
    await mount();
    const friends = line("social.friends");
    expect(friends.textContent).toContain("Sam");
    await act(async () => { buttonIn(friends, "REMOVE")!.click(); });
    expect(remove).not.toHaveBeenCalled();
    await act(async () => { buttonIn(friends, "UNFRIEND")!.click(); });
    expect(remove).toHaveBeenCalledWith("a1", "u_sam");
  });
});
