// @vitest-environment jsdom
// What: PHASE3-SPEC M1's web (2026-12-05): the INVITES dialog (RoomInvites.tsx) drawn for the owner and for a member, the
// one-step confirm that names the code, REVOKE's request and the row taking its answer, a refusal shown on its row in
// the API's words, the empty list; the menu line in the owner's ⚙ and a mod's or member's ⋯ (never a guest's); and the
// + INVITE popover (InviteButton.tsx) saying the defaults before MAKE LINK makes the code.
// How to tell it works: `npm test -w apps/web -- room-invites`.
// What makes it stale: RoomInvites.tsx or InviteButton.tsx changing shape.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Invite, Room } from "@commons/shared";

const fake = vi.hoisted(() => ({
  isMock: false,
  listInvites: vi.fn(async (_roomId: string): Promise<unknown[]> => []),
  revokeInvite: vi.fn(async (_roomId: string, code: string): Promise<unknown> => ({ code, status: "revoked", valid: false })),
  createInvite: vi.fn(async (roomId: string): Promise<unknown> => ({
    code: "NEWcode1", roomId, uses: 0, maxUses: 25, expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), status: "active", valid: true,
  })),
  subscribe: vi.fn(() => () => undefined),
}));
vi.mock("../api/client", () => ({ api: fake }));

import { InvitesDialog } from "./RoomInvites";
import { InviteButton } from "./InviteButton";
import { RoomOptions } from "./LeaveRoom";
import { RoomMenu } from "./RoomDelete";

beforeAll(() => {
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

async function draw(node: React.ReactNode) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => { root!.render(node); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); // the list's read lands
}
const click = async (el: Element | null | undefined) => { await act(async () => { (el as HTMLElement).click(); }); };
const buttonsIn = (el: ParentNode) => [...el.querySelectorAll("button")].map((b) => b.textContent?.trim());
const rowOf = (code: string) => document.querySelector(`li.invite-row[data-code="${code}"]`)!;

const me = { type: "user" as const, id: "u_me", name: "Jason", isAgent: false };
const sam = { type: "user" as const, id: "u_sam", name: "Sam", isAgent: false };
const day = 86_400_000;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();
const rows = (): Invite[] => [
  { code: "Act1ve00", roomId: "r1", uses: 2, maxUses: 25, expiresAt: at(6 * day), createdAt: at(-day), createdBy: me, status: "active", valid: true },
  { code: "Sams0wn1", roomId: "r1", uses: 0, maxUses: 25, expiresAt: at(5 * day), createdAt: at(-2 * day), createdBy: sam, status: "active", valid: true },
  { code: "Full0000", roomId: "r1", uses: 5, maxUses: 5, expiresAt: at(4 * day), createdAt: at(-3 * day), createdBy: sam, status: "used_up", valid: false },
  { code: "Gone0000", roomId: "r1", uses: 1, maxUses: 25, expiresAt: at(-day), createdAt: at(-8 * day), createdBy: me, status: "expired", valid: false },
  { code: "Stop0000", roomId: "r1", uses: 0, maxUses: 25, expiresAt: at(3 * day), createdAt: at(-4 * day), createdBy: sam, status: "revoked", valid: false,
    revokedAt: at(-day), revokedBy: me },
];
const room = (myRole: Room["myRole"]): Pick<Room, "id" | "name" | "myRole"> => ({ id: "r1", name: "shop", myRole });

describe("INVITES (M1): the dialog", () => {
  it("the owner: every row with its status in words, who made it, uses and end; REVOKE on the active rows only; who revoked", async () => {
    fake.listInvites.mockResolvedValueOnce(rows());
    await draw(<InvitesDialog room={room("owner")} meId="u_me" onClose={() => undefined} />);
    expect(fake.listInvites).toHaveBeenCalledWith("r1");
    expect(document.querySelector("h2")!.textContent).toBe("▶ INVITES TO #SHOP");
    expect(document.querySelector(".room-invites")!.textContent).toContain("Every invite link made for this room, newest first.");
    const tags = [...document.querySelectorAll(".invite-status")].map((t) => t.textContent);
    expect(tags).toEqual(["ACTIVE", "ACTIVE", "USED UP", "EXPIRED", "REVOKED"]);
    expect(rowOf("Act1ve00").textContent).toContain("Made by you");
    expect(rowOf("Sams0wn1").textContent).toContain("Made by Sam");
    expect(rowOf("Act1ve00").textContent).toContain("2 of 25 uses");
    expect(rowOf("Gone0000").textContent).toContain("Ended ");
    expect(rowOf("Stop0000").textContent).toContain("Revoked by you");
    const revokable = [...document.querySelectorAll("button.invite-revoke")].map((b) => b.closest("li")!.getAttribute("data-code"));
    expect(revokable).toEqual(["Act1ve00", "Sams0wn1"]);
  });

  it("REVOKE asks once, naming the code; CANCEL takes it back; REVOKE sends it and the row reads REVOKED", async () => {
    fake.listInvites.mockResolvedValueOnce(rows());
    fake.revokeInvite.mockResolvedValueOnce({ ...rows()[1], status: "revoked", valid: false, revokedBy: me, revokedAt: new Date().toISOString() });
    await draw(<InvitesDialog room={room("owner")} meId="u_me" onClose={() => undefined} />);
    await click(rowOf("Sams0wn1").querySelector("button.invite-revoke"));
    expect(rowOf("Sams0wn1").querySelector(".invite-confirm")!.textContent).toContain("Revoke the link with code Sams0wn1?");
    expect(fake.revokeInvite).not.toHaveBeenCalled();
    await click([...rowOf("Sams0wn1").querySelectorAll("button")].find((b) => b.textContent === "CANCEL"));
    expect(rowOf("Sams0wn1").querySelector(".invite-confirm")).toBeNull();
    await click(rowOf("Sams0wn1").querySelector("button.invite-revoke"));
    await click(rowOf("Sams0wn1").querySelector("button.invite-revoke-go"));
    expect(fake.revokeInvite).toHaveBeenCalledWith("r1", "Sams0wn1");
    expect(rowOf("Sams0wn1").querySelector(".invite-status")!.textContent).toBe("REVOKED");
    expect(rowOf("Sams0wn1").textContent).toContain("Revoked by you");
    expect(rowOf("Sams0wn1").querySelector("button.invite-revoke")).toBeNull();
  });

  it("a refusal shows on its row in the API's words", async () => {
    fake.listInvites.mockResolvedValueOnce(rows());
    fake.revokeInvite.mockRejectedValueOnce(new Error("That invite is already revoked"));
    await draw(<InvitesDialog room={room("mod")} meId="u_me" onClose={() => undefined} />);
    await click(rowOf("Act1ve00").querySelector("button.invite-revoke"));
    await click(rowOf("Act1ve00").querySelector("button.invite-revoke-go"));
    expect(rowOf("Act1ve00").querySelector('[role="alert"]')!.textContent).toBe("That invite is already revoked");
  });

  it("a member: their own codes as the API sends them, REVOKE on their own active one; an empty list says so", async () => {
    fake.listInvites.mockResolvedValueOnce([{ ...rows()[0] }, { ...rows()[4], createdBy: me, revokedAt: undefined, revokedBy: undefined }]);
    await draw(<InvitesDialog room={room("member")} meId="u_me" onClose={() => undefined} />);
    expect(document.querySelector(".room-invites")!.textContent).toContain("The invite links you made for this room");
    expect([...document.querySelectorAll("button.invite-revoke")]).toHaveLength(1);
    expect(rowOf("Stop0000").textContent).not.toContain("Revoked by");
    act(() => root!.unmount());
    fake.listInvites.mockResolvedValueOnce([]);
    await draw(<InvitesDialog room={room("member")} meId="u_me" onClose={() => undefined} />);
    expect(document.querySelector(".invite-empty")!.textContent).toBe("You haven't made any invite links for this room yet.");
  });

  it("the menus: the owner's ⚙ and a mod's or member's ⋯ hold INVITES…; a guest's ⋯ doesn't", async () => {
    await draw(<RoomMenu roomId="r1" roomName="shop" onDeleted={() => undefined} meId="u_me" />);
    await click(document.querySelector('button[aria-label="Room settings"]'));
    expect(buttonsIn(document.querySelector(".roommenu-pop")!)).toContain("INVITES…");
    await click([...document.querySelectorAll(".roommenu-pop button")].find((b) => b.textContent === "INVITES…"));
    expect(document.querySelector(".room-invites h2")!.textContent).toBe("▶ INVITES TO #SHOP");
    expect(fake.listInvites).toHaveBeenCalledWith("r1");
    for (const [myRole, shown] of [["mod", true], ["member", true], ["guest", false]] as const) {
      act(() => root!.unmount());
      const full: Room = { id: "r1", name: "shop", visibility: "private", unread: 0, kind: "workspace", myRole, createdAt: "2026-12-01T00:00:00.000Z" };
      await draw(<RoomOptions room={full} onLeft={() => undefined} meId="u_me" />);
      await click(document.querySelector('button[aria-label="Room options"]'));
      expect(buttonsIn(document.querySelector(".roommenu-pop")!).includes("INVITES…"), myRole).toBe(shown);
    }
  });
});

describe("+ INVITE (M1): the defaults before the code", () => {
  it("opens with 'A new link lasts 7 days, 25 uses.' and MAKE LINK; nothing is made until MAKE LINK; then the link and its own line", async () => {
    await draw(<InviteButton roomId="r1" />);
    await click(document.querySelector('button[aria-label="Invite people"]'));
    const pop = document.querySelector(".invite-pop")!;
    expect(pop.querySelector(".invite-defaults")!.textContent).toBe("A new link lasts 7 days, 25 uses.");
    expect(buttonsIn(pop)).toContain("MAKE LINK");
    expect(pop.querySelector(".invite-link")).toBeNull();
    expect(fake.createInvite).not.toHaveBeenCalled();
    await click(pop.querySelector("button.invite-make"));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(fake.createInvite).toHaveBeenCalledTimes(1);
    expect(fake.createInvite).toHaveBeenCalledWith("r1");
    const link = document.querySelector<HTMLInputElement>(".invite-link")!;
    expect(link.value).toBe(`${location.origin}/invite/NEWcode1`);
    expect(document.querySelector(".invite-made")!.textContent).toMatch(/^This link: 25 uses, until /);
    // Closed and opened again: the same link, no second code.
    await click(document.querySelector('button[aria-label="Close"]'));
    await click(document.querySelector('button[aria-label="Invite people"]'));
    expect(document.querySelector<HTMLInputElement>(".invite-link")!.value).toBe(`${location.origin}/invite/NEWcode1`);
    expect(fake.createInvite).toHaveBeenCalledTimes(1);
  });
});
