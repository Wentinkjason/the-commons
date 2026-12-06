// @vitest-environment jsdom
// What: the quick reaction row's MORE and the full emoji picker it opens (components/MessageActions.tsx,
// emoji/EmojiPicker.tsx) in jsdom: MORE ends the row with its label; it opens a dialog (card #18: a non-modal popover
// when wide, Tab past either end back to MORE, a press outside closes it and focus never lands on a removed node; a
// modal sheet at 390, Tab kept inside, its history entry taken back on every close and never by a back() that would
// leave a page the app moved to); planted storage values dropped and drawn as nothing; "poop" finds 💩 and a
// click sends it through onReact (the quick row's own path) and closes it, focus back on React; a reaction I have is
// pressed and picking it sends it again (the room takes it back) without adding it to RECENTLY USED; a new pick heads
// RECENTLY USED next time; the keyboard path (search box focused, Down, Right, Enter; Up back to the box; Escape closes
// and gives React the focus); every emoji button is named; the skin tone changes the offer and the labels and is kept;
// only the groups near the view are drawn where an IntersectionObserver can tell (End draws the last and focuses it);
// a failed fetch of the picker's chunk says so and MORE tries again. console.error is spied: no React warning.
// Why: the owner (Ren's Place 2026-12-05 23:29): six emoji "seems antiquated... I don't even get a poop emoji."
// How to tell it works: `npm test -w apps/web`. The browser half is e2e/room-page.mjs step 8.
// What makes it stale: the labels ("More reactions", "Search emoji", "Skin tone: ..."), or the row's markup (.picker).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { MessageView, Reaction } from "@commons/shared";
import { MessageActionBar } from "../components/MessageActions";
import { RECENT_KEY, TONE_KEY, type EmojiDataFile } from "./emoji-core";
import raw from "./emoji-data.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement;
let errors: string[];
let reacted: string[];

const msg = (reactions: Reaction[] = []) => ({
  id: "m1", roomId: "r1", body: "look at this", createdAt: new Date().toISOString(),
  author: { type: "user", id: "u_avery", name: "Avery", isAgent: false }, reactions,
}) as unknown as MessageView;

function Bar({ m }: { m: MessageView }) {
  const [picking, setPicking] = useState(true);
  return (
    <MessageActionBar m={m} picking={picking} onReply={() => undefined} onPick={setPicking}
      onReact={(e) => { setPicking(false); reacted.push(e); }} />
  );
}

function mount(m = msg()) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Bar m={m} />));
}

const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector(sel) as T | null;
const dialog = () => q<HTMLElement>('[role="dialog"]');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, what: string, ms = 8000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await act(async () => { await sleep(20); });
  }
}
const key = (el: Element, k: string) => act(() => { el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); });
function type(input: HTMLInputElement, text: string) {
  act(() => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function openMore() {
  const more = q<HTMLButtonElement>('.picker button[aria-label="More reactions"]')!;
  act(() => more.click());
  await until(() => !!dialog(), "the full picker");
  return more;
}
const cell = (label: string) => dialog()!.querySelector<HTMLButtonElement>(`.emoji-cell[aria-label="${label}"]`);
const reactBtn = () => q<HTMLButtonElement>('button[aria-label="React"]')!;

beforeEach(() => {
  localStorage.clear();
  reacted = [];
  errors = [];
  Element.prototype.scrollIntoView ??= function scrollIntoView() { /* jsdom has none */ };
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(" ")); });
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("MORE and the full emoji picker", () => {
  it("MORE ends the quick row, after the six, named for a screen reader", () => {
    mount();
    const row = [...document.querySelectorAll<HTMLButtonElement>(".picker button")];
    expect(row.map((b) => b.textContent)).toEqual(["👍", "❤️", "😂", "🎉", "🔧", "👀", "+"]);
    const more = row[6];
    expect(more.getAttribute("aria-label")).toBe("More reactions");
    expect(more.getAttribute("aria-haspopup")).toBe("dialog");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(dialog()).toBeNull();
    expect(errors).toEqual([]);
  });

  it('opens a dialog (a popover on a wide screen: not modal); "poop" finds 💩 first; a click reacts with it, closes, and gives React the focus', async () => {
    mount();
    const more = await openMore();
    expect(more.getAttribute("aria-expanded")).toBe("true");
    const d = dialog()!;
    expect(d.getAttribute("aria-modal")).toBeNull();
    expect(d.getAttribute("aria-label")).toBe("More reactions for Avery's message");
    const search = d.querySelector<HTMLInputElement>('input[aria-label="Search emoji"]')!;
    expect(document.activeElement).toBe(search); // a mouse screen: the search box first
    type(search, "poop");
    const results = [...d.querySelectorAll<HTMLButtonElement>(".emoji-cell")];
    expect(results[0].textContent).toBe("💩");
    expect(results[0].getAttribute("aria-label")).toBe("pile of poo");
    expect(d.querySelector('[role="status"]')!.textContent).toMatch(/emoji found\./);
    act(() => results[0].click());
    expect(reacted).toEqual(["💩"]);
    expect(dialog()).toBeNull();
    expect(q(".picker")).toBeNull(); // the quick row closed too, as after a quick-row tap
    expect(document.activeElement).toBe(reactBtn());
    expect(JSON.parse(localStorage.getItem(RECENT_KEY)!)).toEqual(["💩"]);
    expect(errors).toEqual([]);
  });

  it("a reaction I have is pressed; picking it sends it again (the room takes it back) and leaves RECENTLY USED alone", async () => {
    mount(msg([{ emoji: "💩", count: 2, mine: true }, { emoji: "🎉", count: 1, mine: false }]));
    await openMore();
    type(dialog()!.querySelector<HTMLInputElement>("input")!, "pile of poo");
    const poo = cell("pile of poo")!;
    expect(poo.getAttribute("aria-pressed")).toBe("true");
    type(dialog()!.querySelector<HTMLInputElement>("input")!, "party popper");
    expect(cell("party popper")!.getAttribute("aria-pressed")).toBe("false"); // someone else's, not mine
    type(dialog()!.querySelector<HTMLInputElement>("input")!, "pile of poo");
    act(() => cell("pile of poo")!.click());
    expect(reacted).toEqual(["💩"]);
    expect(localStorage.getItem(RECENT_KEY)).toBeNull();
  });

  it("RECENTLY USED comes first, newest first", async () => {
    localStorage.setItem(RECENT_KEY, JSON.stringify(["🦄", "💩"]));
    mount();
    await openMore();
    const first = dialog()!.querySelector(".emoji-section")!;
    expect(first.querySelector("h3")!.textContent).toBe("RECENTLY USED");
    expect([...first.querySelectorAll(".emoji-cell")].map((b) => b.textContent)).toEqual(["🦄", "💩"]);
    expect(dialog()!.querySelector('.emoji-cats button')!.getAttribute("aria-label")).toBe("Recently used");
    // A new pick goes to the front.
    type(dialog()!.querySelector<HTMLInputElement>("input")!, "fire");
    act(() => cell("fire")!.click());
    expect(JSON.parse(localStorage.getItem(RECENT_KEY)!)).toEqual(["🔥", "🦄", "💩"]);
  });

  it("card #18: planted bad values in this device's storage are dropped on read and drawn as nothing (plain React text)", async () => {
    localStorage.setItem(RECENT_KEY, JSON.stringify(['<img src=x onerror="window.__pwned=1">', "🦄", "x".repeat(500)]));
    localStorage.setItem(TONE_KEY, "0x3");
    mount();
    await openMore();
    const d = dialog()!;
    expect(d.querySelector(".emoji-tone-btn")!.getAttribute("aria-label")).toBe("Skin tone: default");
    const first = d.querySelector(".emoji-section")!;
    expect(first.querySelector("h3")!.textContent).toBe("RECENTLY USED");
    expect([...first.querySelectorAll(".emoji-cell")].map((b) => b.textContent)).toEqual(["🦄"]);
    expect(d.querySelector("img")).toBeNull();
    expect(d.innerHTML).not.toContain("onerror");
    // An overlong stored list: no RECENTLY USED at all.
    act(() => root!.unmount());
    root = undefined;
    host.remove();
    localStorage.setItem(RECENT_KEY, JSON.stringify(Array<string>(20_000).fill("🦄")));
    mount();
    await openMore();
    expect(dialog()!.querySelector(".emoji-section h3")!.textContent).toBe("SMILEYS & EMOTION");
    expect(errors).toEqual([]);
  });

  it("card #18: nothing in the picker or the row sets HTML from a string", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    for (const f of ["EmojiPicker.tsx", "emoji-core.ts", "../components/MessageActions.tsx"]) {
      const src = readFileSync(join(here, f), "utf8");
      expect(src, f).not.toMatch(/dangerouslySetInnerHTML|\.innerHTML\s*=|insertAdjacentHTML|outerHTML\s*=/);
    }
  });

  it("every emoji has its name as its label, and the groups follow in Unicode's order", async () => {
    mount();
    await openMore();
    const cells = [...dialog()!.querySelectorAll<HTMLButtonElement>(".emoji-cell")];
    expect(cells.length).toBeGreaterThan(1800);
    expect(cells.filter((b) => !(b.getAttribute("aria-label") ?? "").trim())).toEqual([]);
    expect([...dialog()!.querySelectorAll(".emoji-section h3")].map((h) => h.textContent)).toEqual([
      "SMILEYS & EMOTION", "PEOPLE & BODY", "ANIMALS & NATURE", "FOOD & DRINK", "TRAVEL & PLACES", "ACTIVITIES", "OBJECTS", "SYMBOLS", "FLAGS",
    ]);
    // One tab stop in the grid (roving): the first emoji.
    expect(cells.filter((b) => b.tabIndex === 0)).toEqual([cells[0]]);
  });

  it("the keyboard: Down from the search box, Right, Enter picks; Up from the first row is the search box", async () => {
    mount();
    await openMore();
    const d = dialog()!;
    const search = d.querySelector<HTMLInputElement>("input")!;
    type(search, "face");
    key(search, "ArrowDown");
    const cells = () => [...d.querySelectorAll<HTMLButtonElement>(".emoji-cell")];
    expect(document.activeElement).toBe(cells()[0]);
    key(cells()[0], "ArrowRight");
    expect(document.activeElement).toBe(cells()[1]);
    expect(cells()[1].tabIndex).toBe(0);
    key(cells()[1], "ArrowDown");
    expect(document.activeElement).toBe(cells()[9]); // 8 columns in jsdom (no layout)
    key(cells()[9], "ArrowUp");
    key(cells()[1], "ArrowUp");
    expect(document.activeElement).toBe(search);
    key(search, "ArrowDown");
    const want = (document.activeElement as HTMLElement).textContent!;
    act(() => { (document.activeElement as HTMLButtonElement).click(); }); // Enter on a button is a click
    expect(reacted).toEqual([want]);
    expect(document.activeElement).toBe(reactBtn());
  });

  it("Enter in the search box picks the first result", async () => {
    mount();
    await openMore();
    const search = dialog()!.querySelector<HTMLInputElement>("input")!;
    type(search, "poop");
    key(search, "Enter");
    expect(reacted).toEqual(["💩"]);
  });

  it("Escape closes it (and the quick row) and gives React the focus; so does a click outside", async () => {
    mount();
    await openMore();
    key(dialog()!.querySelector("input")!, "Escape");
    expect(dialog()).toBeNull();
    expect(q(".picker")).toBeNull();
    expect(document.activeElement).toBe(reactBtn());
    expect(reacted).toEqual([]);
    // Open again (the chunk is already here: no wait), and press outside it (the popover has no scrim).
    act(() => reactBtn().click());
    act(() => q<HTMLButtonElement>('button[aria-label="More reactions"]')!.click());
    expect(dialog()).not.toBeNull();
    act(() => { document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); });
    expect(dialog()).toBeNull();
    await until(() => document.activeElement === reactBtn(), "React to have the focus");
    // A click inside the picker (not on an emoji) keeps it open.
    act(() => reactBtn().click());
    act(() => q<HTMLButtonElement>('button[aria-label="More reactions"]')!.click());
    act(() => { q<HTMLElement>(".emoji-preview")!.click(); });
    expect(dialog()).not.toBeNull();
    expect(errors).toEqual([]);
  });

  it("the skin tone changes what is offered and its label, and is kept on this device", async () => {
    mount();
    await openMore();
    const d = dialog()!;
    const toneBtn = d.querySelector<HTMLButtonElement>(".emoji-tone-btn")!;
    expect(toneBtn.getAttribute("aria-label")).toBe("Skin tone: default");
    act(() => toneBtn.click());
    const radios = [...d.querySelectorAll<HTMLButtonElement>('[role="radiogroup"] [role="radio"]')];
    expect(radios.map((r) => r.getAttribute("aria-label"))).toEqual(["default", "light", "medium-light", "medium", "medium-dark", "dark"]);
    act(() => radios[3].click());
    expect(toneBtn.getAttribute("aria-label")).toBe("Skin tone: medium");
    expect(document.activeElement).toBe(toneBtn);
    expect(localStorage.getItem(TONE_KEY)).toBe("3");
    type(d.querySelector<HTMLInputElement>("input")!, "thumbs up");
    const thumbs = cell("thumbs up: medium skin tone")!;
    expect(thumbs.textContent).toBe("👍🏽");
    expect(cell("pile of poo")).toBeNull(); // (not in these results)
    type(d.querySelector<HTMLInputElement>("input")!, "poop");
    expect(cell("pile of poo")!.textContent).toBe("💩"); // takes no tone
    type(d.querySelector<HTMLInputElement>("input")!, "thumbs up");
    act(() => cell("thumbs up: medium skin tone")!.click());
    expect(reacted).toEqual(["👍🏽"]);
  });

  it("with an IntersectionObserver only the groups near the view are drawn; one nearing it is drawn; End draws the last and focuses it", async () => {
    let seen: IntersectionObserverCallback = () => undefined;
    vi.stubGlobal("IntersectionObserver", class {
      constructor(cb: IntersectionObserverCallback) { seen = cb; }
      observe() { /* the test says what is near */ }
      unobserve() { /* nothing */ }
      disconnect() { /* nothing */ }
      takeRecords() { return []; }
    });
    mount();
    await openMore();
    const d = dialog()!;
    const drawnNow = () => [...d.querySelectorAll(".emoji-section")].filter((s) => s.querySelector(".emoji-grid")).map((s) => s.getAttribute("data-section"));
    expect(drawnNow()).toEqual(["smileys-emotion"]);
    expect(d.querySelectorAll(".emoji-later").length).toBe(8); // the other groups: a block of their height under their heading
    expect(d.querySelectorAll(".emoji-section h3").length).toBe(9);
    act(() => seen([{ isIntersecting: true, target: d.querySelector('[data-section="food-drink"]')! } as unknown as IntersectionObserverEntry], {} as IntersectionObserver));
    expect(drawnNow()).toEqual(["smileys-emotion", "food-drink"]);
    const first = d.querySelector<HTMLButtonElement>(".emoji-cell")!;
    act(() => first.focus());
    key(first, "End");
    const groups = (raw as EmojiDataFile).groups;
    const last = groups[groups.length - 1].emoji.at(-1)!;
    expect(document.activeElement?.getAttribute("aria-label")).toBe(last[1]);
    expect(document.activeElement?.textContent).toBe(last[0]);
    expect(drawnNow()).toContain("flags");
    expect(errors).toEqual([]);
  });

  describe("card #18: a non-modal popover on a wide screen, a modal sheet on a narrow one", () => {
    // jsdom lays nothing out: every connected element has a box, so the picker's Tab list sees them.
    beforeEach(() => {
      vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function (this: Element) {
        return (this.isConnected ? [{}] : []) as unknown as DOMRectList;
      });
    });
    const tabbables = () => [...dialog()!.querySelectorAll<HTMLElement>("input, button:not([tabindex='-1'])")];
    const tab = (el: Element, shift = false) => act(() => {
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: shift, bubbles: true, cancelable: true }));
    });
    const down = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true })); });

    it("wide: not modal, no scrim over the page; Tab past either end leaves for MORE (the row stays), never for a removed node", async () => {
      mount();
      const more = await openMore();
      const d = dialog()!;
      expect(d.getAttribute("aria-modal")).toBeNull();
      expect(q(".emoji-scrim")).toBeNull();
      // Tab from the last stop: the picker closes and MORE has the focus.
      const last = tabbables().at(-1)!;
      act(() => last.focus());
      tab(last);
      expect(dialog()).toBeNull();
      expect(q(".picker")).not.toBeNull();
      expect(document.activeElement).toBe(more);
      expect(more.isConnected).toBe(true);
      expect(more.getAttribute("aria-expanded")).toBe("false");
      // Shift+Tab from the search box: the same.
      act(() => more.click());
      await until(() => !!dialog(), "the picker again");
      tab(dialog()!.querySelector("input")!, true);
      expect(dialog()).toBeNull();
      expect(document.activeElement).toBe(more);
      expect(errors).toEqual([]);
    });

    it("wide: a press outside closes it; focus that was in it goes to React, never left on the body; focus taken by the press stays there", async () => {
      const outside = document.createElement("p");
      const box = document.createElement("textarea");
      document.body.append(outside, box);
      try {
        mount();
        await openMore();
        expect(document.activeElement?.closest(".emoji-picker")).not.toBeNull();
        down(outside);
        expect(dialog()).toBeNull();
        expect(q(".picker")).toBeNull();
        await until(() => document.activeElement === reactBtn(), "React to have the focus");
        // Outside again, onto something that takes the focus: it keeps it.
        act(() => reactBtn().click());
        await openMore();
        down(box);
        act(() => box.focus());
        expect(dialog()).toBeNull();
        await act(async () => { await sleep(30); });
        expect(document.activeElement).toBe(box);
        // A press on MORE itself is MORE's toggle, not "outside".
        act(() => reactBtn().click());
        const more = await openMore();
        down(more);
        expect(dialog()).not.toBeNull();
        expect(errors).toEqual([]);
      } finally {
        outside.remove();
        box.remove();
      }
    });

    describe("narrow (390 px)", () => {
      let w: number;
      beforeEach(() => {
        w = innerWidth;
        Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
        history.replaceState(null, "", "/before");
        history.pushState(null, "", "/r/room1");
      });
      afterEach(() => { Object.defineProperty(window, "innerWidth", { configurable: true, value: w }); });
      const settle = () => act(async () => { await sleep(60); });
      const ours = () => !!(history.state as { commonsEmoji?: unknown } | null)?.commonsEmoji;

      it("a modal sheet over a scrim; Tab stays inside; Escape gives React the focus", async () => {
        mount();
        await openMore();
        const d = dialog()!;
        expect(d.getAttribute("aria-modal")).toBe("true");
        expect(d.classList.contains("is-sheet")).toBe(true);
        expect(q(".emoji-scrim.is-sheet")).not.toBeNull();
        const list = tabbables();
        act(() => list.at(-1)!.focus());
        tab(list.at(-1)!);
        expect(document.activeElement).toBe(list[0]);
        tab(list[0], true);
        expect(document.activeElement).toBe(list.at(-1));
        key(document.activeElement!, "Escape");
        expect(dialog()).toBeNull();
        expect(document.activeElement).toBe(reactBtn());
        await settle();
      });

      it("closing the sheet any way takes its history entry back with it: Escape, a tap outside, a pick, Back", async () => {
        const len = history.length;
        mount();
        const closeBy: [string, () => void][] = [
          ["Escape", () => key(dialog()!.querySelector("input")!, "Escape")],
          ["a tap outside", () => act(() => { q<HTMLElement>(".emoji-scrim")!.click(); })],
          ["a pick", () => { type(dialog()!.querySelector("input")!, "poop"); act(() => cell("pile of poo")!.click()); }],
          ["Back", () => history.back()],
        ];
        for (const [how, close] of closeBy) {
          if (!q(".picker")) act(() => reactBtn().click());
          await openMore();
          await until(ours, `${how}: the sheet's entry`);
          expect(ours(), how).toBe(true);
          expect(history.length, how).toBe(len + 1);
          close();
          await until(() => !dialog() && !ours(), `${how}: closed, entry gone`);
          await settle();
          expect(ours(), how).toBe(false);
          expect(location.pathname, how).toBe("/r/room1");
        }
        // Back from here is the page before the room: nothing skipped, nothing left over.
        history.back();
        await until(() => location.pathname === "/before", "the page before");
      });

      it("when the app moves to another page while the sheet is open, closing it never takes the person back", async () => {
        mount();
        await openMore();
        await settle();
        expect(ours()).toBe(true);
        history.pushState(null, "", "/r/room2"); // the app went somewhere (a link, a notification)
        key(dialog()!.querySelector("input")!, "Escape");
        await settle();
        await settle();
        expect(location.pathname).toBe("/r/room2");
        // Back from there passes the sheet's spent entry: one Back reaches room1 as it was, a second the page before it.
        history.back();
        await until(() => location.pathname === "/r/room1" && !ours(), "room1 without the spent entry");
        await settle();
        expect(location.pathname).toBe("/r/room1");
        expect(ours()).toBe(false);
        history.back();
        await until(() => location.pathname === "/before", "the page before");
      });
    });
  });

  it("a failed fetch of the picker's chunk says so, and MORE asks again", async () => {
    vi.resetModules();
    vi.doMock("./EmojiPicker", () => { throw new Error("Failed to fetch dynamically imported module"); });
    const fresh = await import("../components/MessageActions");
    function FreshBar() {
      const [picking, setPicking] = useState(true);
      return <fresh.MessageActionBar m={msg()} picking={picking} onReply={() => undefined} onPick={setPicking} onReact={(e) => reacted.push(e)} />;
    }
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<FreshBar />));
    act(() => q<HTMLButtonElement>('button[aria-label="More reactions"]')!.click());
    await until(() => !!q(".picker-error"), "the row's error line");
    expect(q(".picker-error")!.textContent).toBe("Couldn't load more emoji. Press + to try again.");
    expect(q(".picker-error")!.getAttribute("role")).toBe("alert");
    expect(dialog()).toBeNull();
    vi.doUnmock("./EmojiPicker");
    vi.resetModules();
    act(() => q<HTMLButtonElement>('button[aria-label="More reactions"]')!.click());
    await until(() => !!dialog(), "the picker on the second try");
    expect(q(".picker-error")).toBeNull();
    errors = errors.filter((e) => !e.includes("Failed to fetch dynamically imported module"));
    expect(errors).toEqual([]);
  });
});
