// @vitest-environment jsdom
// What: PEOPLE's web pieces in jsdom (2026-12-06), with the api's methods spied: a person card (PersonRow: name to their
// page, the bio's line, member since, the dot only where presence shows) and its INVITE TO A ROOM list (one click:
// INVITE -> INVITED ✓ and the line; a refusal in the API's words), MESSAGE's request line, + INVITE's member search
// (InviteMembers), the paste box (a link goes to the join page; junk says so), and the bell's JOIN / NO THANKS.
// Why: the owner's 2026-12-06 ask; these are the clicks he and his son make.
// How to tell it works: `npm test -w apps/web -- people-view`.
// What makes it stale: the components' words or the api methods they call.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { DM_REQUEST_SENTENCES, PASTE_WORDS, PEOPLE_SENTENCES, type NotificationView, type PersonCard, type Room } from "@commons/shared";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { PersonRow } from "./PeopleView";
import { InviteMembers } from "./InviteMembers";
import { PasteInvite } from "./PasteInvite";
import { NotificationBell } from "../components/NotificationBell";
import { rememberBell } from "../components/notification-state";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  rememberBell(undefined, { items: [], unread: 0, hasMore: false });
  vi.restoreAllMocks();
});

let path = "";
function Where() { path = useLocation().pathname; return null; }
async function draw(node: React.ReactNode, at = "/people") {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<MemoryRouter initialEntries={[at]}><Where /><Routes><Route path="*" element={node} /></Routes></MemoryRouter>);
  });
  await settle();
}
const settle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const click = async (el: Element | null | undefined) => { await act(async () => { (el as HTMLElement).click(); }); await settle(); };
const byLabel = (l: string) => document.querySelector(`[aria-label="${l}"]`);
const text = () => document.body.textContent ?? "";

const dale: PersonCard = { id: "u_dale", name: "Dale", bio: "Builds birdhouses.", joinedAt: "2026-12-06T02:00:00Z" };

describe("a person card", () => {
  it("name to their page, bio, member since; no dot without a shared room; a dot with one", async () => {
    await draw(<ul><PersonRow p={dale} /><PersonRow p={{ ...dale, id: "u_sam", name: "Sam", sharesRoom: true, online: true }} /></ul>);
    const cards = document.querySelectorAll(".person-card");
    expect(cards[0].querySelector("a.person-name")!.getAttribute("href")).toBe("/u/u_dale");
    expect(cards[0].textContent).toContain("Builds birdhouses.");
    expect(cards[0].textContent).toContain("Member since Dec 2026");
    expect(cards[0].querySelector(".person-dot")).toBeNull();
    expect(cards[1].querySelector(".person-dot.on")).not.toBeNull();
    expect(cards[1].textContent).toContain("online now");
  });

  // FRIENDS (ship 39): the card's ADD FRIEND, from the list's own `friend`; none without it.
  it("ADD FRIEND from the card's `friend` (asks, then REQUESTED ✓); no button when the list carries none", async () => {
    const ask = vi.spyOn(api, "askFriend").mockResolvedValue({ kind: "requested", request: { id: "fr1", member: { type: "user", id: "u_dale", name: "Dale", isAgent: false }, direction: "out", createdAt: "", lapsesAt: "" } });
    await draw(<ul><PersonRow p={{ ...dale, friend: "none" }} /><PersonRow p={{ ...dale, id: "u_sam", name: "Sam" }} /></ul>);
    const cards = document.querySelectorAll(".person-card");
    expect(cards[1].querySelector(".friend-ctl")).toBeNull();
    await click([...cards[0].querySelectorAll("button")].find((b) => b.textContent === "ADD FRIEND"));
    expect(ask).toHaveBeenCalledWith({ type: "user", id: "u_dale" });
    expect(cards[0].textContent).toContain("REQUESTED ✓");
  });

  it("INVITE TO A ROOM lists my rooms; one click invites; the row reads INVITED ✓ and the line names the room", async () => {
    vi.spyOn(api, "inviteRoomsFor").mockResolvedValue({ rooms: [
      { id: "r1", name: "dale's room", state: "none" }, { id: "r2", name: "family", state: "member" },
    ] });
    const invite = vi.spyOn(api, "invitePerson").mockResolvedValue({ roomId: "r1", userId: "u_dale", expiresAt: "2026-12-13T00:00:00Z" });
    await draw(<ul><PersonRow p={dale} /></ul>);
    await click(byLabel("Invite Dale to a room"));
    expect(byLabel("Dale: already in #family")).not.toBeNull();
    await click(byLabel("Invite Dale to #dale's room"));
    expect(invite).toHaveBeenCalledWith("r1", "u_dale");
    expect(text()).toContain("INVITED ✓");
    expect(text()).toContain(PEOPLE_SENTENCES.invited("Dale", "dale's room"));
  });

  it("a refusal shows in the API's words; no rooms says how to make one", async () => {
    vi.spyOn(api, "inviteRoomsFor").mockResolvedValue({ rooms: [{ id: "r1", name: "shop", state: "none" }] });
    vi.spyOn(api, "invitePerson").mockRejectedValue(new ApiRequestError(429, PEOPLE_SENTENCES.tooMany(12), undefined, { retryAfter: 700 }));
    await draw(<ul><PersonRow p={dale} /></ul>);
    await click(byLabel("Invite Dale to a room"));
    await click(byLabel("Invite Dale to #shop"));
    expect(document.querySelector('[role="alert"]')!.textContent).toBe(PEOPLE_SENTENCES.tooMany(12));
    act(() => root?.unmount());
    vi.spyOn(api, "inviteRoomsFor").mockResolvedValue({ rooms: [] });
    await draw(<ul><PersonRow p={dale} /></ul>);
    await click(byLabel("Invite Dale to a room"));
    expect(text()).toContain(PEOPLE_SENTENCES.noRooms);
  });

  it("MESSAGE: a DM opens it; a request says so", async () => {
    vi.spyOn(api, "openDm").mockResolvedValueOnce({ requested: true, userId: "u_dale", requestedAt: "2026-12-06T00:00:00Z" } as never);
    await draw(<ul><PersonRow p={dale} /></ul>);
    await click(byLabel("Message Dale"));
    expect(text()).toContain(DM_REQUEST_SENTENCES.sent("Dale"));
    vi.spyOn(api, "openDm").mockResolvedValueOnce({ id: "dm1", dm: true } as Room);
    await click(byLabel("Message Dale"));
    expect(path).toBe("/r/dm1");
  });
});

describe("+ INVITE's member search", () => {
  it("lists the directory with states; INVITE invites", async () => {
    const search = vi.spyOn(api, "roomInviteCandidates").mockResolvedValue({ people: [
      { ...dale, state: "none" }, { id: "u_sam", name: "Sam", joinedAt: "2026-11-01T00:00:00Z", state: "member" },
    ] });
    const invite = vi.spyOn(api, "invitePerson").mockResolvedValue({ roomId: "r1", userId: "u_dale", expiresAt: "x" });
    await draw(<InviteMembers roomId="r1" roomName="shop" />);
    expect(search).toHaveBeenCalledWith("r1", undefined);
    expect(byLabel("Sam: already in")).not.toBeNull();
    await click(byLabel("Invite Dale"));
    expect(invite).toHaveBeenCalledWith("r1", "u_dale");
    expect(text()).toContain(PEOPLE_SENTENCES.invited("Dale", "shop"));
  });

  it("walk card #39: nobody listed before anything is typed says to type a name, never \"by that name\"", async () => {
    vi.spyOn(api, "roomInviteCandidates").mockResolvedValue({ people: [] });
    await draw(<InviteMembers roomId="r1" roomName="shop" />);
    expect(text()).toContain(PEOPLE_SENTENCES.noOneYet);
    expect(text()).not.toContain(PEOPLE_SENTENCES.noOne);
  });
});

describe("the paste box", () => {
  const type = async (value: string) => {
    const input = document.querySelector<HTMLInputElement>(".paste-input")!;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  it("a pasted link goes to its join page; a bare code too; junk says so", async () => {
    await draw(<PasteInvite />, "/");
    await type("https://elsewhere.example/invite/AbC123xyz_-9");
    await click(document.querySelector(".paste-invite button[type=submit]"));
    expect(path).toBe("/invite/AbC123xyz_-9");
    act(() => root?.unmount());
    await draw(<PasteInvite />, "/");
    await type("not a link");
    await click(document.querySelector(".paste-invite button[type=submit]"));
    expect(path).toBe("/");
    expect(document.querySelector(".paste-said")!.textContent).toBe(PASTE_WORDS.none);
  });
  it("keeps a short placeholder and gives the example link its own line under the box (Beta card #42)", async () => {
    await draw(<PasteInvite />, "/");
    const input = document.querySelector<HTMLInputElement>(".paste-input")!;
    expect(input.placeholder).toBe(PASTE_WORDS.placeholder);
    expect(PASTE_WORDS.placeholder.length).toBeLessThanOrEqual(28); // shows whole in the box at 344 px (e2e/people.mjs measures it)
    expect(PASTE_WORDS.placeholder).not.toContain("/invite/");
    const hint = document.getElementById(input.getAttribute("aria-describedby")!)!;
    expect(hint.className).toBe("paste-hint");
    expect(hint.textContent).toBe(PASTE_WORDS.hint);
    expect(hint.textContent).toContain("/invite/");
  });
});

describe("the bell: JOIN / NO THANKS", () => {
  const row = (over: Partial<NotificationView> = {}): NotificationView => ({
    id: "n1", kind: "room.invite", createdAt: new Date().toISOString(), by: { type: "user", id: "u_dale", name: "Dale", isAgent: false },
    roomName: "dale's room", inviteCode: "AbC123xyz_-9", inviteState: "open", ...over,
  });
  async function openBell(n: NotificationView) {
    vi.spyOn(api, "listNotifications").mockResolvedValue({ notifications: [n], unread: 1, hasMore: false });
    vi.spyOn(api, "markNotificationsRead").mockResolvedValue({ unread: 0 });
    vi.spyOn(api, "subscribe").mockImplementation(() => () => undefined);
    vi.spyOn(api, "onReconnect").mockImplementation(() => () => undefined);
    await draw(<NotificationBell meId="u_me" />, "/");
    await click(document.querySelector(".nbell-btn"));
  }
  it("reads 'Dale invited you to #dale's room'; JOIN accepts the code and opens the room", async () => {
    const accept = vi.spyOn(api, "acceptInvite").mockResolvedValue({ id: "r9" } as Room);
    await openBell(row());
    expect(document.querySelector(".nbell-line")!.textContent).toBe("Dale invited you to #dale's room");
    await click(byLabel("Join #dale's room"));
    expect(accept).toHaveBeenCalledWith("AbC123xyz_-9");
    expect(path).toBe("/r/r9");
  });
  it("NO THANKS declines; the row then says so and its buttons go", async () => {
    const decline = vi.spyOn(api, "declineInvite").mockResolvedValue(undefined);
    await openBell(row());
    // The bell reads its list again after an answer (notificationsChanged): the server's copy then says declined.
    vi.mocked(api.listNotifications).mockResolvedValue({ notifications: [row({ inviteState: "declined", inviteCode: undefined, readAt: new Date().toISOString() })], unread: 0, hasMore: false });
    await click(byLabel("No thanks to #dale's room"));
    expect(decline).toHaveBeenCalledWith("AbC123xyz_-9");
    expect(document.querySelector(".nbell-line")!.textContent).toBe("You said no thanks to #dale's room");
    expect(byLabel("Join #dale's room")).toBeNull();
  });
});
