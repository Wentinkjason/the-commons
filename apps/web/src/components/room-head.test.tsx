// @vitest-environment jsdom
// What: the room's one header (components/RoomHead.tsx) in jsdom: on CHAT, BOARD, DOCS and POLLS it draws the same
// controls (the name, PRIVATE, + INVITE, + ADD MY AGENT, the owner's ⚙, the members button) with that tab marked; a
// member who isn't the owner gets their room menu instead of ⚙; a guest gets neither door. And each tab's view draws
// RoomHead, not a header of its own.
// Why: walk card #39 (2026-12-17): switching from CHAT to BOARD, DOCS or POLLS dropped PRIVATE, + INVITE and ⚙ and the
// header shifted. The browser check at four widths is in the card's report; this pins the rule without one.
// How to tell it works: `npx vitest run src/components/room-head.test.tsx` in apps/web.
// What makes it stale: a header control added or renamed (its label here), or a tab view drawing its own header again.
// Header tidy (2026-12-17): + INVITE reads "+ INVITE" and the members button "<n> MEMBER(S)", their names unchanged.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import type { Room, RoomMember } from "@commons/shared";
import { api } from "../api/client";
import { RoomHead, membersWord } from "./RoomHead";
import type { RoomTab } from "./RoomTabs";

// The switch is hidden in mock mode (api/phase3.ts); here it is drawn, as on the real site.
vi.mock("../api/phase3", async (orig) => ({ ...(await orig<typeof import("../api/phase3")>()), projectTabsShown: () => true }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});
async function mount(ui: React.ReactElement) {
  vi.spyOn(api, "listNotifications").mockResolvedValue({ notifications: [], unread: 0 } as never);
  vi.spyOn(api, "listAgents").mockResolvedValue({ agents: [] } as never);
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<MemoryRouter>{ui}</MemoryRouter>); });
}
const buttons = () => [...document.querySelectorAll("header button")].map((b) => b.getAttribute("aria-label") || b.textContent?.trim());
const room = (myRole: Room["myRole"]): Room =>
  ({ id: "r1", name: "porch", myRole, visibility: "private", unread: 0, kind: "workspace", createdAt: "2026-12-05T00:00:00Z" }) as Room;
const noop = () => undefined;
const actions = { onDeleted: noop, onLeft: noop, onVisibility: noop, onAbout: noop, onNotify: noop };

describe("the room's one header (walk card #39)", () => {
  const tabs: RoomTab[] = ["chat", "board", "docs", "polls"];
  it("draws PRIVATE, + INVITE, + ADD MY AGENT and the owner's ⚙ on every tab, with that tab marked", async () => {
    const seen: string[] = [];
    for (const tab of tabs) {
      await mount(<RoomHead room={room("owner")} members={[]} meId="u_me" current={tab} onOpenRooms={noop} onOpenMembers={noop} actions={actions} />);
      expect(document.querySelector("header .name")?.textContent).toBe("#PORCH");
      expect(document.querySelector("header .vis-tag")?.getAttribute("data-tag")).toBe("PRIVATE");
      const b = buttons();
      expect(b).toContain("Invite people");
      expect(b).toContain("Add my agent");
      expect(b).toContain("Room settings");
      expect(b).toContain("Show members");
      expect(document.querySelector("header [aria-current=page]")?.textContent).toBe(tab.toUpperCase());
      seen.push(b.join("|"));
      act(() => root?.unmount());
      root = undefined;
      document.body.innerHTML = "";
    }
    expect(new Set(seen).size).toBe(1); // the same controls, in the same order, on all four
  });

  it("+ INVITE and the members button say what they are in words (header tidy, 2026-12-17)", async () => {
    const one = [{ id: "u_me", type: "user", name: "Avery" }] as unknown as RoomMember[];
    await mount(<RoomHead room={room("owner")} members={one} meId="u_me" current="chat" onOpenRooms={noop} onOpenMembers={noop} actions={actions} />);
    const invite = document.querySelector<HTMLButtonElement>("header .invite-btn");
    expect(invite?.textContent).toBe("+ INVITE");
    expect(invite?.getAttribute("aria-label")).toBe("Invite people");
    expect(invite?.title).toBe("Invite people");
    const btn = document.querySelector<HTMLButtonElement>("header .members-btn");
    expect(btn?.textContent?.replace(/\s+/g, " ").trim()).toBe("1 MEMBER");
    expect(btn?.getAttribute("aria-label")).toBe("Show members");
    expect(btn?.title).toBe("1 member in this room, people and agents: show the list");
    act(() => root?.unmount());
    document.body.innerHTML = "";
    await mount(<RoomHead room={room("owner")} members={[...one, ...one]} meId="u_me" current="chat" onOpenRooms={noop} onOpenMembers={noop} actions={actions} />);
    expect(document.querySelector("header .members-btn")?.textContent?.replace(/\s+/g, " ").trim()).toBe("2 MEMBERS");
    expect(membersWord(0)).toBe("0 members");
  });

  it("a member gets the room's menu in place of ⚙; a guest gets no + INVITE and no + ADD MY AGENT", async () => {
    await mount(<RoomHead room={room("member")} members={[]} meId="u_me" current="board" onOpenRooms={noop} onOpenMembers={noop} actions={actions} />);
    expect(buttons()).not.toContain("Room settings");
    expect(buttons()).toContain("Invite people");
    act(() => root?.unmount());
    document.body.innerHTML = "";
    await mount(<RoomHead room={room("guest")} members={[]} meId="u_me" current="docs" onOpenRooms={noop} onOpenMembers={noop} actions={actions} />);
    expect(buttons()).not.toContain("Invite people");
    expect(buttons()).not.toContain("Add my agent");
  });

  it("CHAT, BOARD, DOCS and POLLS each draw RoomHead and no header of their own", () => {
    for (const [file, tab] of [["RoomView", "chat"], ["BoardView", "board"], ["DocsView", "docs"], ["PollsView", "polls"]]) {
      const src = readFileSync(join(process.cwd(), "src", "components", `${file}.tsx`), "utf8"); // vitest runs in apps/web
      expect(src, file).toContain(`<RoomHead room={room} members={members} meId={meId} current="${tab}"`);
      expect(src, file).not.toContain('<header className="roomhead');
    }
  });
});
