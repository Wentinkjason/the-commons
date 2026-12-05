// @vitest-environment jsdom
// What: the four render crashes the outside review (2026-12-02, M24) named, each with its guard: the composer's mention
// pick when the list shrinks under it (the real Composer in jsdom: Enter takes the last name left, never undefined),
// the avatar editor's cell on a board measured at zero size (boardCell: null, not NaN), a time that isn't one
// (formatWhen and relativeTime: empty, not RangeError), and a stored sprite whose rows aren't a list (hasVisiblePixel:
// false, so Avatar draws its fallback).
// Why: each one threw while drawing or on a key press; with no error boundary the first three blanked the page.
// How to tell it works: `npm test -w apps/web`; on the code before, the composer test leaves "@an" in the box (Enter
// threw), boardCell is missing (it was inline and gave [NaN, NaN]), relativeTime throws RangeError, and
// hasVisiblePixel throws on a string.
// What makes it stale: the composer's popup keys, the editor's board math moving, or Intl no longer throwing.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RoomMember } from "@commons/shared";
import { Composer } from "./Composer";
import { clampPick } from "./mention-picks";
import { boardCell } from "./AvatarEditor";
import { formatWhen } from "./when";
import { relativeTime } from "./notification-state";
import { hasVisiblePixel } from "./sprite-pixels";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const person = (id: string, name: string): RoomMember =>
  ({ type: "user", id, name, isAgent: false, role: "member" }) as unknown as RoomMember;

let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

/** Type into the textarea the way a person does (React's onChange hears it), caret at the end. */
function typeInto(el: HTMLTextAreaElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    set.call(el, value);
    el.setSelectionRange(value.length, value.length);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const key = (el: HTMLElement, k: string) => act(() => { el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); });

describe("M24: the composer's mention pick when the list shrinks under it", () => {
  it("three matches, the third picked, two leave the room: Enter puts in the one left", () => {
    const three = [person("u1", "Ann"), person("u2", "Anna"), person("u3", "Annie")];
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const props = { roomName: "shop", onCancelReply: () => undefined, onSend: vi.fn(async () => undefined), onTyping: () => undefined };
    act(() => root!.render(<Composer {...props} members={three} />));
    const box = host.querySelector("textarea")!;
    typeInto(box, "@an");
    expect(host.querySelectorAll(".mentions [role=option]").length).toBe(3);
    key(box, "ArrowDown");
    key(box, "ArrowDown");
    expect(host.querySelector(".mentions [aria-selected=true]")!.textContent).toContain("Annie");
    // Two leave while the popup is open; the query ("an") is the same, so the pick isn't reset.
    act(() => root!.render(<Composer {...props} members={[three[0]]} />));
    expect(host.querySelectorAll(".mentions [role=option]").length).toBe(1);
    expect(host.querySelector(".mentions [aria-selected=true]")!.textContent).toContain("Ann");
    key(box, "Enter");
    expect(box.value).toBe("@Ann ");
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it("clampPick: inside the list, the last one past its end, 0 for none", () => {
    expect(clampPick(1, 3)).toBe(1);
    expect(clampPick(5, 2)).toBe(1);
    expect(clampPick(-1, 2)).toBe(0);
    expect(clampPick(3, 0)).toBe(0);
  });
});

describe("M24: the avatar editor's cell on a board of zero size", () => {
  it("a zero-width or zero-height board gives no cell; a normal one still maps", () => {
    expect(boardCell(5, 5, { left: 0, top: 0, width: 0, height: 0 }, 16)).toBeNull();
    expect(boardCell(5, 5, { left: 0, top: 0, width: 0, height: 160 }, 16)).toBeNull();
    expect(boardCell(5, 5, { left: 0, top: 0, width: 160, height: 0 }, 16)).toBeNull();
    expect(boardCell(15, 25, { left: 0, top: 0, width: 160, height: 160 }, 16)).toEqual([1, 2]);
    expect(boardCell(170, 5, { left: 0, top: 0, width: 160, height: 160 }, 16)).toBeNull();
  });
});

describe("M24: a time that isn't one", () => {
  const fmt = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
  it("formatWhen: empty (or the fallback) for an invalid, empty or missing time; the time for a real one", () => {
    expect(formatWhen(fmt, "not a time")).toBe("");
    expect(formatWhen(fmt, "")).toBe("");
    expect(formatWhen(fmt, undefined, "—")).toBe("—");
    expect(formatWhen(fmt, Number.NaN)).toBe("");
    expect(formatWhen(fmt, "2026-12-04T15:07:00Z")).toBe("3:07 PM");
  });
  it("relativeTime: empty for an invalid time (it threw RangeError)", () => {
    expect(relativeTime("not a time")).toBe("");
    expect(relativeTime(new Date(Date.now() - 5 * 60_000).toISOString())).not.toBe("");
  });
});

describe("M24: a stored sprite of the wrong shape", () => {
  it("hasVisiblePixel: rows that aren't a list of strings are no pixels (Avatar draws its fallback)", () => {
    expect(hasVisiblePixel("ab" as unknown as string[])).toBe(false);
    expect(hasVisiblePixel({} as unknown as string[])).toBe(false);
    expect(hasVisiblePixel([1, 2] as unknown as string[])).toBe(false);
    expect(hasVisiblePixel(undefined)).toBe(false);
  });
});
