// @vitest-environment jsdom
// What: the column's ⋮ menu (ColumnMenu.tsx, Beta card #38) in jsdom: closed until ⋮ is pressed; open, it lists the
// column's tools in words with focus on the first; Up/Down/Home/End walk them; Escape closes it and puts focus back on
// ⋮; a click outside closes it; each tool calls its handler once and closes the menu; a tool that can't be used is
// dimmed (aria-disabled) and does nothing; DELETE COLUMN asks first (YES, DELETE / KEEP); busy ignores a choice.
// How to tell it works: `npm test -w apps/web`. Stale when ColumnMenu.tsx's words or roles change.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ColumnMenu, type ColumnMenuProps } from "./ColumnMenu";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement;
let props: ColumnMenuProps;

function mount(extra: Partial<ColumnMenuProps> = {}) {
  props = {
    column: { id: "c2", name: "Doing", done: false }, canLeft: true, canRight: true, last: false, busy: false,
    onRename: vi.fn(), onMoveLeft: vi.fn(), onMoveRight: vi.fn(), onToggleDone: vi.fn(), onDelete: vi.fn(), ...extra,
  };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<div><ColumnMenu {...props} /><button type="button" className="elsewhere">elsewhere</button></div>));
}

const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector(sel) as T | null;
const btn = () => q<HTMLButtonElement>('button[aria-label="Column tools: Doing"]')!;
const menu = () => q<HTMLElement>('.col-menu[role="menu"]');
const items = () => [...document.querySelectorAll<HTMLButtonElement>('.col-menu [role^="menuitem"]')];
const item = (text: string) => items().find((b) => b.textContent === text)!;
const key = (el: Element, k: string) => act(() => { el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); });
const open = () => act(() => btn().click());

beforeEach(() => { document.body.innerHTML = ""; });
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
});

describe("the column menu", () => {
  it("is one ⋮ button, closed until pressed, that says it opens a menu", () => {
    mount();
    expect(menu()).toBeNull();
    expect(btn().textContent).toBe("⋮");
    expect(btn().getAttribute("aria-haspopup")).toBe("menu");
    expect(btn().getAttribute("aria-expanded")).toBe("false");
    open();
    expect(menu()).not.toBeNull();
    expect(btn().getAttribute("aria-expanded")).toBe("true");
    expect(btn().getAttribute("aria-controls")).toBe(menu()!.id);
    expect(items().map((b) => b.textContent)).toEqual(["Rename", "Move left", "Move right", "Make done column", "Delete column"]);
    expect(document.activeElement).toBe(item("Rename"));
    act(() => btn().click());
    expect(menu()).toBeNull();
  });

  it("walks with the arrow keys, Home and End, and wraps; Escape closes it and puts focus back on ⋮", () => {
    mount();
    open();
    key(document.activeElement!, "ArrowDown");
    expect(document.activeElement).toBe(item("Move left"));
    key(document.activeElement!, "End");
    expect(document.activeElement).toBe(item("Delete column"));
    key(document.activeElement!, "ArrowDown");
    expect(document.activeElement).toBe(item("Rename"));
    key(document.activeElement!, "ArrowUp");
    expect(document.activeElement).toBe(item("Delete column"));
    key(document.activeElement!, "Home");
    expect(document.activeElement).toBe(item("Rename"));
    // Escape is the menu's own: it does not reach the page (a card dialog behind would stay open).
    const behind = vi.fn();
    document.addEventListener("keydown", behind);
    key(document.activeElement!, "Escape");
    document.removeEventListener("keydown", behind);
    expect(behind).not.toHaveBeenCalled();
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(btn());
    // ArrowDown on ⋮ opens it too.
    key(btn(), "ArrowDown");
    expect(menu()).not.toBeNull();
  });

  it("closes on a click outside", () => {
    mount();
    open();
    act(() => { q(".elsewhere")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    expect(menu()).toBeNull();
  });

  it("each tool calls its handler once and closes the menu", () => {
    mount();
    const cases: [string, keyof ColumnMenuProps][] = [
      ["Rename", "onRename"], ["Move left", "onMoveLeft"], ["Move right", "onMoveRight"], ["Make done column", "onToggleDone"],
    ];
    for (const [text, handler] of cases) {
      open();
      act(() => item(text).click());
      expect(props[handler]).toHaveBeenCalledTimes(1);
      expect(menu()).toBeNull();
    }
    // A move or the done switch puts focus back on ⋮ (Rename leaves it to the name field).
    expect(document.activeElement).toBe(btn());
  });

  it("the done switch is a menu checkbox in column-done.ts's words", () => {
    mount({ column: { id: "c3", name: "Doing", done: true } });
    open();
    const done = item("Done column ✓");
    expect(done.getAttribute("role")).toBe("menuitemcheckbox");
    expect(done.getAttribute("aria-checked")).toBe("true");
    act(() => done.click());
    expect(props.onToggleDone).toHaveBeenCalledTimes(1);
  });

  it("a tool that can't be used is dimmed, says why, keeps its focus and does nothing", () => {
    mount({ canLeft: false, canRight: false, last: true });
    open();
    for (const text of ["Move left", "Move right", "Delete column"]) {
      const b = item(text);
      expect(b.getAttribute("aria-disabled")).toBe("true");
      expect(b.disabled).toBe(false);
      expect(b.title).not.toBe("");
      act(() => b.click());
    }
    expect(props.onMoveLeft).not.toHaveBeenCalled();
    expect(props.onMoveRight).not.toHaveBeenCalled();
    expect(props.onDelete).not.toHaveBeenCalled();
    expect(q(".col-menu-ask")).toBeNull();
    expect(menu()).not.toBeNull();
    expect(item("Delete column").title).toBe("A board keeps at least one column");
  });

  it("DELETE COLUMN asks first: KEEP goes back, YES, DELETE deletes", () => {
    mount();
    open();
    act(() => item("Delete column").click());
    expect(props.onDelete).not.toHaveBeenCalled();
    expect(q(".col-menu-ask")!.textContent).toBe("Delete column Doing?");
    expect(items().map((b) => b.textContent)).toEqual(["Yes, delete", "Keep"]);
    expect(document.activeElement).toBe(item("Yes, delete"));
    act(() => item("Keep").click());
    expect(items().map((b) => b.textContent)).toContain("Rename");
    act(() => item("Delete column").click());
    act(() => item("Yes, delete").click());
    expect(props.onDelete).toHaveBeenCalledTimes(1);
    expect(menu()).toBeNull();
  });

  it("while a write is in flight a choice does nothing", () => {
    mount({ busy: true });
    open();
    act(() => item("Move right").click());
    act(() => item("Delete column").click());
    expect(props.onMoveRight).not.toHaveBeenCalled();
    expect(q(".col-menu-ask")).toBeNull();
  });
});
