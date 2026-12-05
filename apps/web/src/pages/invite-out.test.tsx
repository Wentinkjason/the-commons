// @vitest-environment jsdom
// What: the invite page for a person who is out of the invite's room (MOD-CONTROLS, 2026-12-05, from the merge's
// screenshots: the banned page showed ▶ JOIN ROOM above "You are banned from this room"). Signed in and banned (or
// suspended, still running) by my own record (GET /me/sanctions): the refusal and its next line, and no JOIN ROOM. A
// suspension that ran out, another room's ban, or none: JOIN ROOM as before. An accept refused 403 (a ban made while the
// page was open) takes JOIN ROOM's place too. And outOfInviteRoom's rule alone.
// How to tell it works: `npm test -w apps/web`. What makes it stale: MOD_SENTENCES, the page's button text.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { MOD_SENTENCES as S, type InvitePreview, type MySanction } from "@commons/shared";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { AuthContext } from "../auth";
import { InvitePage, outOfInviteRoom } from "./InvitePage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const me = { id: "u_me", displayName: "Me", avatar: null };
const preview: InvitePreview = { code: "abc", room: { id: "r1", name: "shop" }, invitedBy: "Avery", valid: true };
const now = new Date("2031-01-06T12:00:00Z");
const rec = (extra: Partial<MySanction>): MySanction => ({
  id: "s1", room: { id: "r1", name: "shop" }, kind: "ban", reason: "Abuse", byRole: "owner", createdAt: "2031-01-06T11:00:00Z",
  canReturn: false, appealed: false, ...extra,
});

async function mount() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <AuthContext.Provider value={{ me, ready: true } as never}>
        <MemoryRouter initialEntries={["/invite/abc"]}>
          <Routes><Route path="/invite/:code" element={<InvitePage />} /><Route path="*" element={<p>elsewhere</p>} /></Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    );
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
const text = () => document.body.textContent ?? "";
const joinButton = () => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("JOIN ROOM"));

describe("outOfInviteRoom", () => {
  it("a ban, or a suspension still running, in this room is the refusal; anything else is nothing", () => {
    expect(outOfInviteRoom("r1", [rec({})], now)).toMatchObject({ text: S.banned, next: expect.stringContaining("Only that room's owner can lift a ban") });
    const until = "2031-01-06T13:00:00.000Z";
    expect(outOfInviteRoom("r1", [rec({ kind: "suspend", expiresAt: until })], now)?.text).toBe(S.suspendedUntil(until));
    expect(outOfInviteRoom("r1", [rec({ kind: "suspend", expiresAt: "2031-01-06T11:59:00.000Z" })], now)).toBeUndefined(); // ran out
    expect(outOfInviteRoom("r1", [rec({ endedAt: "2031-01-06T11:30:00Z" })], now)).toBeUndefined(); // lifted
    expect(outOfInviteRoom("r1", [rec({ room: { id: "r2", name: "other" } })], now)).toBeUndefined();
    expect(outOfInviteRoom("r1", [rec({ kind: "mute" })], now)).toBeUndefined(); // a mute: still a member, nothing to join
    expect(outOfInviteRoom("r1", [], now)).toBeUndefined();
  });
});

describe("the invite page for someone out of the room", () => {
  it("banned: the words and the next line, and no JOIN ROOM", async () => {
    vi.spyOn(api, "previewInvite").mockResolvedValue(preview);
    vi.spyOn(api, "mySanctions").mockResolvedValue([rec({})]);
    await mount();
    expect(text()).toContain(S.banned);
    expect(text()).toContain("Only that room's owner can lift a ban.");
    expect(joinButton()).toBeUndefined();
  });

  it("not out of it: JOIN ROOM as before", async () => {
    vi.spyOn(api, "previewInvite").mockResolvedValue(preview);
    vi.spyOn(api, "mySanctions").mockResolvedValue([rec({ room: { id: "r2", name: "other" } })]);
    await mount();
    expect(joinButton()).toBeTruthy();
    expect(text()).not.toContain(S.banned);
  });

  it("an accept refused 403 (banned while the page was open) takes JOIN ROOM's place", async () => {
    vi.spyOn(api, "previewInvite").mockResolvedValue(preview);
    vi.spyOn(api, "mySanctions").mockResolvedValue([]);
    vi.spyOn(api, "acceptInvite").mockRejectedValue(new ApiRequestError(403, "forbidden", S.banned));
    await mount();
    await act(async () => { joinButton()!.click(); });
    expect(text()).toContain(S.banned);
    expect(joinButton()).toBeUndefined();
  });
});
