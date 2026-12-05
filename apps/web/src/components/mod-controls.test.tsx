// @vitest-environment jsdom
// What: MOD-CONTROLS-SPEC MC-B1's controls drawn: the owner's buttons on a member (MUTE, SUSPEND, BAN) and a mod's (no
// BAN: TG 37223 item 1); the dialog's title, lengths, quick reasons, the grey action until the reason has 3 characters, the
// request it sends and the short notice after; the muted person's box in place of the composer; MUTED AND BANNED.
// How to tell it works: `npm test -w apps/web -- mod-controls`.
// What makes it stale: ModControls.tsx changing shape.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Room, RoomMember, Sanction } from "@commons/shared";

const fake = vi.hoisted(() => ({
  isMock: false,
  listSanctions: vi.fn(async () => ({ sanctions: [] as unknown[], hasMore: false })),
  createSanction: vi.fn(async (_r: string, req: { kind: string; duration?: number }) => ({
    id: "s1", kind: req.kind, expiresAt: req.duration ? new Date(Date.now() + req.duration * 1000).toISOString() : undefined,
  })),
  liftSanction: vi.fn(async () => ({})),
  subscribe: vi.fn(() => () => undefined),
}));
vi.mock("../api/client", () => ({ api: fake }));

import { ModButtons, ModList, ModProvider, MuteNotice } from "./ModControls";

beforeAll(() => {
  // jsdom has no modal dialogs: open and close are enough here.
  const proto = HTMLDialogElement.prototype as unknown as { showModal?: () => void; close?: () => void };
  proto.showModal ??= function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
  proto.close ??= function (this: HTMLDialogElement) { this.removeAttribute("open"); };
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

const room = (myRole: Room["myRole"], extra: Partial<Room> = {}): Room => ({
  id: "r1", name: "shop", visibility: "private", unread: 0, kind: "workspace", myRole, createdAt: "2031-01-01T00:00:00.000Z", ...extra,
});
const sam: RoomMember = { type: "user", id: "sam", name: "Sam", role: "member", isAgent: false };

async function draw(node: React.ReactNode) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => { root!.render(node); });
}
const buttons = () => [...document.querySelectorAll("button")].map((b) => b.textContent?.trim());

describe("the mod buttons and the dialog (MC-B1)", () => {
  it("the owner gets MUTE, SUSPEND and BAN on a member; a mod no BAN; a member nothing", async () => {
    await draw(<ModProvider room={room("owner")} meId="me" onRoomStale={() => undefined}><ModButtons target={{ ...sam, inRoom: true }} onPick={() => undefined} /></ModProvider>);
    expect(buttons()).toEqual(["MUTE", "SUSPEND", "BAN"]);
    act(() => root!.unmount());
    await draw(<ModProvider room={room("mod")} meId="me" onRoomStale={() => undefined}><ModButtons target={{ ...sam, inRoom: true }} onPick={() => undefined} /></ModProvider>);
    expect(buttons()).toEqual(["MUTE", "SUSPEND"]);
    act(() => root!.unmount());
    await draw(<ModProvider room={room("member")} meId="me" onRoomStale={() => undefined}><ModButtons target={{ ...sam, inRoom: true }} onPick={() => undefined} /></ModProvider>);
    expect(buttons()).toEqual([]);
  });

  it("SUSPEND opens the dialog: the title, 1 day preselected, grey until 3 characters, then the request and the notice", async () => {
    const picked = vi.fn();
    await draw(<ModProvider room={room("owner")} meId="me" onRoomStale={() => undefined}><ModButtons target={{ ...sam, inRoom: true }} onPick={picked} /></ModProvider>);
    await act(async () => { [...document.querySelectorAll("button")].find((b) => b.textContent === "SUSPEND")!.click(); });
    expect(picked).toHaveBeenCalled();
    const dialog = document.querySelector("dialog.mod-dialog")!;
    expect(dialog.querySelector("h2")!.textContent).toBe("SUSPEND SAM FROM #SHOP");
    const checked = [...dialog.querySelectorAll<HTMLInputElement>("input[type=radio]")].find((i) => i.checked)!;
    expect(checked.parentElement!.textContent).toBe("1 day");
    expect(dialog.textContent).toContain("Sam will see this reason, and that the room's owner did it (not your name).");
    const go = dialog.querySelector<HTMLButtonElement>("button.mod-go")!;
    expect(go.disabled).toBe(true);
    await act(async () => { [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Spam")!.click(); });
    expect(dialog.querySelector("textarea")!.value).toBe("Spam");
    expect(go.disabled).toBe(false);
    await act(async () => { go.click(); });
    expect(fake.createSanction).toHaveBeenCalledWith("r1", { target: { type: "user", id: "sam" }, kind: "suspend", reason: "Spam", duration: 86400 });
    expect(document.querySelector(".mod-toast")!.textContent).toMatch(/^Sam is suspended until /);
    expect(document.querySelector("dialog.mod-dialog")).toBeNull();
  });

  it("BAN has no length, and says the person's codes stop working", async () => {
    await draw(<ModProvider room={room("owner")} meId="me" onRoomStale={() => undefined}><ModButtons target={{ ...sam, inRoom: true }} onPick={() => undefined} /></ModProvider>);
    await act(async () => { [...document.querySelectorAll("button")].find((b) => b.textContent === "BAN")!.click(); });
    const dialog = document.querySelector("dialog.mod-dialog")!;
    expect(dialog.querySelectorAll("input[type=radio]")).toHaveLength(0);
    expect(dialog.textContent).toContain("Invite codes Sam made for this room stop working.");
  });
});

describe("the muted box and the list", () => {
  it("a muted person reads the mute, with the reason and the role, in place of the composer", async () => {
    const until = new Date(Date.now() + 3_600_000).toISOString();
    await draw(<ModProvider room={room("member")} meId="me" onRoomStale={() => undefined}>
      <MuteNotice room={room("member", { myStanding: { sanctionId: "s1", kind: "mute", reason: "Cool off", byRole: "mod", until, appealed: false } })} />
    </ModProvider>);
    expect(document.querySelector(".mod-muted")!.textContent).toMatch(/^You are muted in #shop until .+\. Reason from a mod: Cool off/);
  });

  it("MUTED AND BANNED lists the open ones for the owner, with LIFT, CHANGE and BAN on a suspension; nothing for a member", async () => {
    const s: Sanction = {
      id: "s9", roomId: "r1", target: { type: "user", id: "sam", name: "Sam", isAgent: false }, kind: "suspend", reason: "Spam", byRole: "mod",
      by: { type: "user", id: "dana", name: "Dana", isAgent: false }, createdAt: "2031-01-01T00:00:00.000Z", expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    };
    fake.listSanctions.mockResolvedValueOnce({ sanctions: [s], hasMore: false });
    await draw(<ModProvider room={room("owner")} meId="me" onRoomStale={() => undefined}><ModList members={[]} /></ModProvider>);
    await act(async () => { await Promise.resolve(); });
    const list = document.querySelector(".mod-list")!;
    expect(list.textContent).toContain("MUTED AND BANNED");
    expect(list.textContent).toContain("Reason from Dana (mod): Spam");
    expect([...list.querySelectorAll(".mod-row button")].map((b) => b.textContent)).toEqual(["LIFT", "CHANGE", "BAN"]);
    act(() => root!.unmount());
    await draw(<ModProvider room={room("member")} meId="me" onRoomStale={() => undefined}><ModList members={[]} /></ModProvider>);
    expect(document.querySelector(".mod-list")).toBeNull();
  });
});
