// @vitest-environment jsdom
// What: the real Composer in jsdom with Beta card #32's boxes in the @ list: three names ticked (an agent among them,
// by a click on the box and by Shift+Enter), the query typed on to filter, then one press, and the message goes to
// onSend with all three mention ids; a single pick with nothing ticked still works as before; Escape adds nothing;
// a name already mentioned is shown ticked and not added twice; the list's screen-reader semantics.
// Why: the owner's design ("just a checkbox comes up next to each name ... and then send them all at once"); every
// ticked name must be a mention by id (the only way an agent is reached), and the one-name pick must not change.
// How to tell it works: `npx vitest run src/components/mention-ticks.test.tsx` in apps/web. On the code before the card
// there is no .mention-tick and Shift+Enter picks the lit name, so the first test fails.
// What makes it stale: the @ list's classes (.mentions, .mention-tick, .mentions-add), its keys, or the Composer's
// onSend signature changing.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RoomMember } from "@commons/shared";
import { Composer } from "./Composer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const member = (type: "user" | "agent", id: string, name: string): RoomMember =>
  ({ type, id, name, isAgent: type === "agent", role: "member" }) as unknown as RoomMember;
const ana = member("user", "u1", "Ana Bell");
const abe = member("user", "u2", "Abe");
const ace = member("agent", "a1", "Ace Bot");
const bo = member("user", "u3", "Bo");
const room = [ana, abe, ace, bo];

let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

function mount() {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const onSend = vi.fn(async (_body: string, _replyTo?: string, _mentions?: unknown[]) => undefined);
  act(() => root!.render(<Composer roomName="shop" members={room} onCancelReply={() => undefined} onSend={onSend} onTyping={() => undefined} />));
  return { box: host.querySelector("textarea")!, onSend };
}

function typeInto(el: HTMLTextAreaElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    set.call(el, value);
    el.setSelectionRange(value.length, value.length);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const key = (el: HTMLElement, k: string, shiftKey = false) =>
  act(() => { el.dispatchEvent(new KeyboardEvent("keydown", { key: k, shiftKey, bubbles: true, cancelable: true })); });
const options = () => [...host!.querySelectorAll<HTMLLIElement>(".mentions [role=option]")];
const option = (name: string) => options().find((o) => o.querySelector(".mention-name")?.textContent === name)!;
const down = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })); });
/** Let the composer's requestAnimationFrame (caret after the insert) run. */
const frame = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => r())));
/** Let the send queue's answer land (it sets the "Sending..." count after onSend resolves). */
const settle = () => act(async () => undefined);

describe("card #32: ticking names in the @ list", () => {
  it("three ticked (box click, box click, Shift+Enter), filtered between, one press: three mention ids reach onSend", async () => {
    const { box, onSend } = mount();
    typeInto(box, "hi @a");
    expect(options().map((o) => o.getAttribute("aria-checked"))).toEqual(["false", "false", "false"]);
    down(option("Ana Bell").querySelector(".mention-tick")!); // the box ticks; the box keeps the text as it was
    down(option("Ace Bot").querySelector(".mention-tick")!);
    expect(box.value).toBe("hi @a");
    expect(option("Ana Bell").getAttribute("aria-checked")).toBe("true");
    expect(host!.querySelector(".mentions-status")!.textContent).toBe("2 ticked: Ana Bell, Ace Bot.");
    // Typing on to filter keeps the ticks: "@ab" shows Abe only, and Abe is ticked by Shift+Enter on the lit name.
    typeInto(box, "hi @ab");
    expect(options().map((o) => o.textContent)).toEqual([expect.stringContaining("Abe")]);
    key(box, "Enter", true);
    expect(box.value).toBe("hi @ab");
    expect(host!.querySelector(".mentions-status")!.textContent).toBe("3 ticked: Ana Bell, Ace Bot, Abe.");
    const add = host!.querySelector<HTMLButtonElement>(".mentions-add")!;
    expect(add.textContent).toBe("ADD 3");
    act(() => add.click());
    await frame();
    expect(box.value).toBe("hi @Ana Bell @Ace Bot @Abe ");
    expect(host!.querySelector(".mentions")).toBeNull();
    key(box, "Enter");
    await settle();
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0][2]).toEqual([{ type: "user", id: "u1" }, { type: "agent", id: "a1" }, { type: "user", id: "u2" }]);
  });

  it("with names ticked, Enter on another name adds it with them", async () => {
    const { box, onSend } = mount();
    typeInto(box, "@");
    down(option("Bo").querySelector(".mention-tick")!);
    key(box, "ArrowDown"); // the lit name moves to Abe (second)
    key(box, "Enter");
    await frame();
    expect(box.value).toBe("@Bo @Abe ");
    key(box, "Enter");
    await settle();
    expect(onSend.mock.calls[0][2]).toEqual([{ type: "user", id: "u3" }, { type: "user", id: "u2" }]);
  });

  it("nothing ticked: Enter, Tab and a click on the name pick one name as before", async () => {
    const { box } = mount();
    typeInto(box, "@b");
    key(box, "Enter");
    await frame();
    expect(box.value).toBe("@Bo ");
    typeInto(box, "@Bo @ab");
    key(box, "Tab");
    await frame();
    expect(box.value).toBe("@Bo @Abe ");
    typeInto(box, "@Bo @Abe @ac");
    down(option("Ace Bot").querySelector(".mention-name")!);
    await frame();
    expect(box.value).toBe("@Bo @Abe @Ace Bot ");
  });

  it("Escape closes the list without adding the ticked names, and the ticks are gone when it opens again", () => {
    const { box } = mount();
    typeInto(box, "@a");
    down(option("Ana Bell").querySelector(".mention-tick")!);
    key(box, "Escape");
    expect(host!.querySelector(".mentions")).toBeNull();
    expect(box.value).toBe("@a");
    typeInto(box, "@an");
    expect(option("Ana Bell").getAttribute("aria-checked")).toBe("false");
  });

  it("a name already mentioned shows ticked, can't be unticked, and isn't added twice", async () => {
    const { box, onSend } = mount();
    typeInto(box, "@bo");
    key(box, "Enter");
    await frame();
    typeInto(box, "@Bo @");
    const boRow = option("Bo");
    expect(boRow.getAttribute("aria-checked")).toBe("true");
    expect(boRow.textContent).toContain("in message");
    down(boRow.querySelector(".mention-tick")!);
    expect(option("Bo").getAttribute("aria-checked")).toBe("true");
    down(option("Abe").querySelector(".mention-tick")!);
    down(option("Bo").querySelector(".mention-name")!); // Bo picked along with the tick: Bo is already there
    await frame();
    expect(box.value).toBe("@Bo @Abe ");
    key(box, "Enter");
    await settle();
    expect(onSend.mock.calls[0][2]).toEqual([{ type: "user", id: "u3" }, { type: "user", id: "u2" }]);
  });

  it("at the cap: 20 ticked, a click on a 21st name adds the 20 and says under the box that one was left out", async () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const many = Array.from({ length: 21 }, (_, i) => member("user", `m${i}`, `Mem${String(i).padStart(2, "0")}`));
    act(() => root!.render(<Composer roomName="shop" members={many} onCancelReply={() => undefined} onSend={vi.fn(async () => undefined)} onTyping={() => undefined} />));
    const box = host.querySelector("textarea")!;
    // The list shows six at a time: tick through it by filtering on each name.
    for (let i = 0; i < 20; i++) {
      typeInto(box, `@mem${String(i).padStart(2, "0")}`);
      down(option(`Mem${String(i).padStart(2, "0")}`).querySelector(".mention-tick")!);
    }
    typeInto(box, "@mem20");
    expect(host.querySelector(".mentions-status")!.textContent).toBe("20 ticked: " + many.slice(0, 20).map((m) => m.name).join(", ") + ".");
    down(option("Mem20").querySelector(".mention-tick")!); // full: no tick, the cap is said in the list
    expect(host.querySelector(".mentions-status")!.textContent).toBe("A message can mention 20 people and agents at most.");
    down(option("Mem20").querySelector(".mention-name")!); // picked with the 20 ticked: one too many
    await frame();
    expect(box.value).toBe(many.slice(0, 20).map((m) => `@${m.name} `).join(""));
    expect(host.querySelector(".mentions")).toBeNull();
    expect(host.querySelector(".compose-cap")?.textContent).toBe("A message can mention 20 people and agents at most. One name was left out.");
    typeInto(box, `${box.value}x`); // the next edit clears it
    expect(host.querySelector(".compose-cap")).toBeNull();
  });

  it("a ticked member who leaves while the list is open is ticked no more, and isn't added (cold review, 2026-12-17)", async () => {
    const { box, onSend } = mount();
    typeInto(box, "hi @");
    down(option("Abe").querySelector(".mention-tick")!);
    down(option("Bo").querySelector(".mention-tick")!);
    expect(host!.querySelector(".mentions-status")!.textContent).toBe("2 ticked: Abe, Bo.");
    act(() => root!.render(<Composer roomName="shop" members={[ana, abe, ace]} onCancelReply={() => undefined} onSend={onSend} onTyping={() => undefined} />));
    expect(host!.querySelector(".mentions-status")!.textContent).toBe("1 ticked: Abe.");
    act(() => host!.querySelector<HTMLButtonElement>(".mentions-add")!.click());
    await frame();
    expect(box.value).toBe("hi @Abe ");
  });

  it("screen reader: a listbox of options with aria-checked; the box names the lit option", () => {
    const { box } = mount();
    typeInto(box, "@a");
    const list = host!.querySelector("[role=listbox]")!;
    expect(box.getAttribute("aria-controls")).toBe(list.id);
    expect(box.getAttribute("aria-activedescendant")).toBe(options()[0].id);
    key(box, "ArrowDown");
    expect(box.getAttribute("aria-activedescendant")).toBe(options()[1].id);
    expect(options()[1].getAttribute("aria-selected")).toBe("true");
    expect(host!.querySelector(".mentions-status")!.getAttribute("role")).toBe("status");
    expect(host!.querySelector(".mention-tick")!.getAttribute("aria-hidden")).toBe("true");
  });
});
