// @vitest-environment jsdom
// What: the floating chat (FloatingChat.tsx) rendered in jsdom against the in-browser mock API, the way the shell holds
// it (useFloatChatState + FloatChatContext + the panel), beside a stand-in for a doc editor: the room's messages come
// through the room page's own RoomChat; the picker lists the shell's rooms and switches; nothing takes the focus from
// the editor (opening, a reload of the room list); Escape in the editor leaves the chat alone; Escape in the chat
// shrinks it to its bar and gives the bar's name the focus, and Enter on it opens it again; an open reaction picker
// takes Escape first; ⧉ pops a room out and its page shows the note; the state is written to this device and read
// back; CHAT on the spine opens and closes it. console.error is spied: no React warning.
// Why: Escape and focus are what decide whether a floating window helps or gets in the way of the page under it (the
// owner's TG 36999: "If I'm on the CAD screen but I still wanted to chat").
// How to tell it works: `npm test -w apps/web`. What makes it stale: the mock's seeded rooms (#workroom, r_work), or the
// panel's labels ("Chat room", "Shrink the chat to a bar", the bar's "Open the chat: …").
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import type { Me, RoomSummary } from "@commons/shared";
import { AuthContext } from "../auth";
import { mockApi } from "../api/mock";
import { FloatChatContext, FloatingChat, PopOutButton, PoppedOut, escapeShrinks, useFloatChatState, type FloatChatControls } from "./FloatingChat";
import { floatChatKey, readFloatChat } from "./float-chat-state";
import { Spine } from "./Spine";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const me = { id: "u_jason", displayName: "Jason", avatar: null } as unknown as Me;
let root: Root | undefined;
let host: HTMLDivElement;
let errors: string[];
let ctl: FloatChatControls | undefined;
let rooms: RoomSummary[];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = async (ms = 400) => { await act(async () => { await sleep(ms); }); };
/** Waits (in steps, inside act) until `cond` holds; the mock answers each call after 90 ms. */
async function until(cond: () => boolean, what: string, ms = 4000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await settle(50);
  }
}

function Shell({ list }: { list: RoomSummary[] }) {
  const float = useFloatChatState(me.id, list, undefined);
  ctl = float;
  return (
    <FloatChatContext.Provider value={float}>
      <textarea className="doc-text" aria-label="The doc" defaultValue="# Bracket v2" />
      <PopOutButton roomId="r_work" />
      {float.heldRoomId === "r_work" && <PoppedOut roomName="workroom" />}
      <Spine me={me} pathname="/library" marks={{}} workHref="/workspace" inDrawer={false} listSpace="library" onSwitch={() => undefined} />
      <FloatingChat ctl={float} rooms={list} meId={me.id} shellMembers={[]} onRead={() => undefined} />
    </FloatChatContext.Provider>
  );
}

function mount(list = rooms) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const value = { me, ready: true, login: vi.fn(), signup: vi.fn(), logout: vi.fn(), updateMe: vi.fn(), refreshMe: vi.fn(), recheckMe: vi.fn() };
  const render = (l: RoomSummary[]) => root!.render(
    <AuthContext.Provider value={value as never}>
      <MemoryRouter initialEntries={["/library"]}><Shell list={l} /></MemoryRouter>
    </AuthContext.Provider>,
  );
  act(() => render(list));
  return { rerender: (l: RoomSummary[]) => act(() => render(l)) };
}

const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector(sel) as T | null;
const panel = () => q<HTMLElement>("section.floatchat");
const key = (el: Element, k: string) => act(() => { el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); });

beforeEach(async () => {
  localStorage.clear();
  errors = [];
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(" ")); });
  rooms = await mockApi.listRooms("workspace");
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  ctl = undefined;
  vi.restoreAllMocks();
});

describe("the floating chat", () => {
  it("is closed until asked; ⧉ pops a room out, its page shows the note, and the room's messages come through RoomChat", async () => {
    mount();
    expect(panel()).toBeNull();
    const pop = q<HTMLButtonElement>(".float-pop")!;
    expect(pop.getAttribute("aria-label")).toBe("Pop the chat out");
    act(() => pop.click());
    expect(panel()).not.toBeNull();
    expect(pop.getAttribute("aria-pressed")).toBe("true");
    expect(q(".popped-out")!.textContent).toContain("#WORKROOM IS IN THE FLOATING CHAT");
    const select = q<HTMLSelectElement>(".floatchat-pick")!;
    expect(select.value).toBe("r_work");
    await until(() => panel()!.querySelectorAll(".feed article.msg").length > 0, "#workroom's messages in the panel");
    expect(panel()!.querySelector(".compose textarea")).not.toBeNull();
    // Saved on this device for this person.
    expect(readFloatChat(localStorage, me.id)).toMatchObject({ open: true, shrunk: false, roomId: "r_work" });
    expect(localStorage.getItem(floatChatKey(me.id))).toContain("r_work");
    expect(errors).toEqual([]);
  });

  it("lists the shell's rooms in its picker and switches room", async () => {
    mount();
    act(() => ctl!.popOut("r_work"));
    await settle();
    const select = q<HTMLSelectElement>(".floatchat-pick")!;
    const groups = [...select.querySelectorAll("optgroup")].map((g) => g.label);
    expect(groups[0]).toBe("ROOMS");
    const ids = [...select.querySelectorAll("option")].map((o) => o.value);
    expect(ids).toEqual(expect.arrayContaining(rooms.map((r) => r.id)));
    const other = rooms.find((r) => r.id !== "r_work" && !r.dm)!;
    act(() => { select.value = other.id; select.dispatchEvent(new Event("change", { bubbles: true })); });
    await settle();
    expect(ctl!.heldRoomId).toBe(other.id);
    expect(q(".popped-out")).toBeNull(); // #workroom's page has its chat back
    expect(errors).toEqual([]);
  });

  it("never takes the focus from the editor under it, and the editor's Escape is the editor's", async () => {
    const { rerender } = mount();
    const editor = q<HTMLTextAreaElement>("textarea.doc-text")!;
    act(() => editor.focus());
    act(() => ctl!.toggle()); // the spine's CHAT: opens on the first room
    await settle();
    expect(panel()).not.toBeNull();
    expect(panel()!.querySelector(".feed")).not.toBeNull();
    expect(document.activeElement).toBe(editor);
    // The room list changes (unread counts, a reload): still the editor.
    rerender(rooms.map((r) => ({ ...r, unread: r.unread + 1 })));
    await settle(50);
    expect(document.activeElement).toBe(editor);
    key(editor, "Escape");
    expect(ctl!.shrunk).toBe(false);
    expect(document.activeElement).toBe(editor);
    expect(errors).toEqual([]);
  });

  it("Escape in the chat shrinks it to its bar, the bar's name takes the focus, and Enter opens it again", async () => {
    mount();
    act(() => ctl!.popOut("r_work"));
    await settle();
    const box = panel()!.querySelector<HTMLTextAreaElement>(".compose textarea")!;
    expect(document.activeElement).toBe(box); // ⧉ is a person asking for the chat: its composer takes the caret
    key(box, "Escape");
    expect(ctl!.shrunk).toBe(true);
    expect(panel()!.classList.contains("is-bar")).toBe(true);
    expect(panel()!.querySelector(".feed")).toBeNull(); // shrunk, the chat is unmounted (its unread climbs in the list)
    await settle(50);
    const name = q<HTMLButtonElement>(".floatchat-barname")!;
    expect(name.getAttribute("aria-label")).toContain("Open the chat: #workroom");
    expect(document.activeElement).toBe(name);
    // A keyboard click (detail 0) opens it.
    act(() => { name.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 })); });
    expect(ctl!.shrunk).toBe(false);
    await settle();
    expect(panel()!.querySelector(".feed")).not.toBeNull();
    expect(errors).toEqual([]);
  });

  it("an open reaction picker, menu or dialog inside it takes Escape first", () => {
    const p = document.createElement("section");
    const msg = document.createElement("article");
    const btn = document.createElement("button");
    msg.appendChild(btn); p.appendChild(msg); document.body.appendChild(p);
    const esc = (target: EventTarget | null, defaultPrevented = false) => escapeShrinks({ key: "Escape", defaultPrevented, target }, p);
    expect(esc(btn)).toBe(true);
    expect(esc(btn, true)).toBe(false); // the composer's mention list or reply bar took it
    expect(escapeShrinks({ key: "Enter", defaultPrevented: false, target: btn }, p)).toBe(false);
    msg.classList.add("is-picking");
    expect(esc(btn)).toBe(false);
    msg.classList.remove("is-picking");
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    p.appendChild(dialog);
    expect(esc(btn)).toBe(false);
    dialog.remove();
    expect(esc(document.body)).toBe(false); // focus outside the panel (a doc, a model view)
    expect(esc(btn)).toBe(true);
    p.remove();
  });

  it("CHAT on the spine opens it and closes it; ✕ closes it; a room that left the list is let go", async () => {
    const { rerender } = mount();
    const chat = q<HTMLButtonElement>(".spine-chat")!;
    expect(chat.getAttribute("aria-pressed")).toBe("false");
    act(() => chat.click());
    expect(panel()).not.toBeNull();
    expect(chat.getAttribute("aria-pressed")).toBe("true");
    const held = ctl!.heldRoomId!;
    expect(held).toBe(rooms.find((r) => !r.dm)!.id);
    await settle();
    rerender(rooms.filter((r) => r.id !== held)); // left or deleted elsewhere
    await settle(50);
    expect(ctl!.heldRoomId).toBeUndefined();
    expect(panel()!.textContent).toContain("Pick a room to chat in.");
    act(() => q<HTMLButtonElement>('button[aria-label="Close the floating chat"]')!.click());
    expect(panel()).toBeNull();
    expect(readFloatChat(localStorage, me.id).open).toBe(false);
    expect(errors).toEqual([]);
  });

  it("comes back as it was left: open, shrunk, its room and its place", async () => {
    localStorage.setItem(floatChatKey(me.id), JSON.stringify({ open: true, shrunk: true, roomId: "r_work", rect: { x: 40, y: 60, w: 360, h: 420 } }));
    mount();
    expect(panel()!.classList.contains("is-bar")).toBe(true);
    expect(panel()!.style.left).toBe("40px");
    expect(panel()!.style.top).toBe("60px");
    expect(panel()!.style.width).toBe("360px");
    expect(document.activeElement).toBe(document.body); // a reload with it open takes no focus
    await settle(50);
    expect(errors).toEqual([]);
  });
});
