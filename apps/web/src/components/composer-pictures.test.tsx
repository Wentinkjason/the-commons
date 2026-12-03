// What: uploads spec F0's web half (composer-pictures.ts, Composer.tsx): a pasted or dropped picture shows
// PICTURES_SOON under the box and is not inserted; pasted text is untouched; a dragover or drop anywhere on the window
// is cancelled (so a dropped file never replaces the app), except dragged text over a text box; mock mode the same.
// Why: before F0 a file dropped on the page was opened by the browser in the tab and the app was gone.
// How to tell it works: `npm test -w apps/web`; the browser check is e2e/f0-pictures.mjs.
// What makes it stale: F1 ships picture uploads (the composer then uploads instead of saying the sentence).
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { PICTURES_SOON } from "@commons/shared";
import {
  carriesFiles, guardDrag, hasPicture, installDropGuard, pastedPicture, pictureHandlers, type TransferLike,
} from "./composer-pictures";
import { PicturesSoon } from "./Composer";

const png = { kind: "file", type: "image/png" };
/** A clipboard or drag payload: `text` is its text/plain. */
function transfer(opts: { files?: { type: string }[]; items?: { kind: string; type: string }[]; text?: string; types?: string[] }): TransferLike {
  return {
    files: opts.files ?? [],
    items: opts.items ?? [],
    types: opts.types ?? [...(opts.files?.length ? ["Files"] : []), ...(opts.text ? ["text/plain"] : [])],
    getData: (f: string) => (f === "text/plain" ? opts.text ?? "" : ""),
  };
}
function event(extra: Record<string, unknown> = {}) {
  const e = { prevented: false, preventDefault() { e.prevented = true; }, ...extra };
  return e;
}
const textOf = (html: string) => html.replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, "").trim();

describe("composer: a pasted or dropped picture (F0)", () => {
  it("a pasted screenshot is not inserted and shows the sentence", () => {
    const show = vi.fn();
    const e = event({ clipboardData: transfer({ items: [png], files: [{ type: "image/png" }] }) });
    pictureHandlers(show).onPaste(e);
    expect(e.prevented).toBe(true);
    expect(show).toHaveBeenCalledTimes(1);
  });

  it("a dropped picture file is not inserted and shows the sentence", () => {
    const show = vi.fn();
    const e = event({ dataTransfer: transfer({ files: [{ type: "image/jpeg" }] }) });
    pictureHandlers(show).onDrop(e);
    expect(e.prevented).toBe(true);
    expect(show).toHaveBeenCalledTimes(1);
  });

  it("pasted text is untouched (plain text, and text that came with a picture of itself)", () => {
    const show = vi.fn();
    const plain = event({ clipboardData: transfer({ text: "hello there", items: [{ kind: "string", type: "text/plain" }] }) });
    pictureHandlers(show).onPaste(plain);
    const sheet = event({ clipboardData: transfer({ text: "A1\tB1", items: [{ kind: "string", type: "text/plain" }, png] }) });
    pictureHandlers(show).onPaste(sheet);
    expect(plain.prevented).toBe(false);
    expect(sheet.prevented).toBe(false);
    expect(show).not.toHaveBeenCalled();
  });

  it("dragged text and a non-picture file are not called pictures", () => {
    const show = vi.fn();
    pictureHandlers(show).onDrop(event({ dataTransfer: transfer({ text: "words" }) }));
    pictureHandlers(show).onDrop(event({ dataTransfer: transfer({ files: [{ type: "application/pdf" }] }) }));
    expect(show).not.toHaveBeenCalled();
    expect(hasPicture(null)).toBe(false);
    expect(pastedPicture(undefined)).toBe(false);
  });

  it("the line under the box is exactly the shared sentence", () => {
    expect(textOf(renderToString(<PicturesSoon />))).toBe("Pictures are coming soon; paste a link for now.");
    expect(PICTURES_SOON).toBe("Pictures are coming soon; paste a link for now.");
    expect(renderToString(<PicturesSoon />)).toContain('role="status"');
  });
});

describe("window: dragover and drop are cancelled everywhere (F0)", () => {
  it("a file dropped anywhere on the window is prevented (dragover too)", () => {
    const win = new EventTarget();
    const undo = installDropGuard(win);
    for (const type of ["dragover", "drop"]) {
      const e = new Event(type, { cancelable: true });
      Object.defineProperty(e, "dataTransfer", { value: transfer({ files: [{ type: "image/png" }] }) });
      win.dispatchEvent(e);
      expect(e.defaultPrevented, type).toBe(true);
    }
    // A drag the page can't read yet (dragover lists only "Files") is prevented too.
    const over = new Event("dragover", { cancelable: true });
    Object.defineProperty(over, "dataTransfer", { value: { types: ["Files"] } });
    win.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    undo();
    const after = new Event("drop", { cancelable: true });
    win.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });

  it("a drop with no data at all (a link, a bare drag) on the page is prevented", () => {
    const e = event({ target: { closest: () => null }, dataTransfer: transfer({ text: "https://example.test" }) });
    guardDrag(e);
    expect(e.prevented).toBe(true);
  });

  it("text dragged into a text box (message box, card comment box) is left to the browser; a file there is not", () => {
    const textBox = { closest: (sel: string) => (sel.includes("textarea") ? {} : null) };
    const text = event({ target: textBox, dataTransfer: transfer({ text: "moved words" }) });
    guardDrag(text);
    expect(text.prevented).toBe(false);
    const file = event({ target: textBox, dataTransfer: transfer({ files: [{ type: "image/png" }] }) });
    guardDrag(file);
    expect(file.prevented).toBe(true);
    expect(carriesFiles({ types: ["Files"] })).toBe(true);
    expect(carriesFiles({ types: ["text/plain"] })).toBe(false);
  });
});

describe("mock mode (F0)", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

  it("shows the sentence with the mock API as with the real one (the composer reads no API for it)", async () => {
    for (const mode of ["1", "0"]) {
      vi.stubEnv("VITE_MOCK", mode);
      vi.resetModules();
      const client = await import("../api/client");
      expect(client.USE_MOCK).toBe(mode !== "0");
      const composer = await import("./Composer");
      const pictures = await import("./composer-pictures");
      const show = vi.fn();
      pictures.pictureHandlers(show).onPaste(event({ clipboardData: transfer({ items: [png] }) }));
      expect(show, `VITE_MOCK=${mode}`).toHaveBeenCalledTimes(1);
      expect(textOf(renderToString(<composer.PicturesSoon />))).toBe(PICTURES_SOON);
    }
  });
});
