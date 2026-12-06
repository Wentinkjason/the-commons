// @vitest-environment jsdom
// What: the picture viewer's history entry (components/PictureViewer.tsx) in jsdom: opening it adds one entry; closing it
// any way (CLOSE, Escape, Back) takes that entry back; and when the app moves to another page while the viewer is open,
// closing it never takes the person back off that page (the spent entry is passed over by the next Back instead).
// Why: the viewer called history.back() unchecked on close, the bug card #18 fixed in the emoji picker's sheet.
// How to tell it works: `npm test -w apps/web`. The browser half is e2e/files.mjs (Esc closes).
// What makes it stale: the viewer's CLOSE label, or the `commonsViewer` key in history.state.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { FileView } from "@commons/shared";
import { PictureViewer } from "./PictureViewer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement;
let errors: string[];

const pic = (id: string) => ({
  id, roomId: "r1", kind: "image", size: 1000, width: 10, height: 10, uploader: { type: "user", id: "u_sam" },
  createdAt: new Date().toISOString(),
}) as unknown as FileView;

let setOpen: (v: boolean) => void = () => undefined;
function Host() {
  const [open, set] = useState(true);
  setOpen = set;
  return open ? (
    <PictureViewer attachments={[pic("f1"), pic("f2")]} fileId="f1" authorName="Sam" postedAt={new Date().toISOString()}
      room={{ name: "room1" }} meId="u_me" onClose={() => set(false)} onShow={() => undefined} onFile={() => undefined}
      onRemoved={() => undefined} onReport={() => undefined} />
  ) : null;
}

const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector(sel) as T | null;
const viewer = () => q<HTMLElement>(".viewer");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = () => act(async () => { await sleep(60); });
async function until(cond: () => boolean, what: string, ms = 8000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await act(async () => { await sleep(20); });
  }
}
const ours = () => !!(history.state as { commonsViewer?: unknown } | null)?.commonsViewer;
const key = (k: string) => act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); });
const closeBtn = () => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "CLOSE")!;

function mount() {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Host />));
}

beforeEach(() => {
  errors = [];
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(" ")); });
  history.replaceState(null, "", "/before");
  history.pushState(null, "", "/r/room1");
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  vi.restoreAllMocks();
});

describe("the picture viewer's history entry", () => {
  it("closing the viewer any way takes its history entry back with it: CLOSE, Escape, Back", async () => {
    const len = history.length;
    mount();
    const closeBy: [string, () => void][] = [
      ["CLOSE", () => act(() => closeBtn().click())],
      ["Escape", () => key("Escape")],
      ["Back", () => history.back()],
    ];
    for (const [how, close] of closeBy) {
      if (!viewer()) act(() => setOpen(true));
      await settle();
      expect(viewer(), how).not.toBeNull();
      expect(ours(), how).toBe(true);
      expect(history.length, how).toBe(len + 1);
      close();
      await until(() => !viewer() && !ours(), `${how}: closed, entry gone`);
      await settle();
      expect(ours(), how).toBe(false);
      expect(location.pathname, how).toBe("/r/room1");
    }
    history.back();
    await until(() => location.pathname === "/before", "the page before");
    expect(errors).toEqual([]);
  });

  it("when the app moves to another page while the viewer is open, closing it never takes the person back", async () => {
    mount();
    await settle();
    expect(ours()).toBe(true);
    history.pushState(null, "", "/r/room2"); // the app went somewhere (a link, a notification)
    act(() => closeBtn().click());
    await settle();
    await settle();
    expect(viewer()).toBeNull();
    expect(location.pathname).toBe("/r/room2");
    // Back from there passes the viewer's spent entry: one Back reaches room1, a second the page before it.
    history.back();
    await until(() => location.pathname === "/r/room1" && !ours(), "room1 without the spent entry");
    await settle();
    expect(location.pathname).toBe("/r/room1");
    expect(ours()).toBe(false);
    history.back();
    await until(() => location.pathname === "/before", "the page before");
    expect(errors).toEqual([]);
  });
});
