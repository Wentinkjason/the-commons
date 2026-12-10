// @vitest-environment jsdom
// What: pictures inline in forum posts on the web (2026-12-10): the composer's text edits (forums/picture-text.ts: a
// picture inserted at the caret between two paragraphs, its upload line becoming the file's token, layout, caption, move
// and remove), the post drawn with each picture in its place and its layout's class (ForumBody.tsx), a token naming a
// file the post doesn't carry drawn as "Picture unavailable.", raw HTML never becoming an element, the phone fallback rule
// in Forums.css, and the composer's picture rows (the four layout buttons, aria-pressed).
// Why: the owner's spec: "stop one paragraph, insert the picture, and then ... wrap the next paragraph around the picture".
// How to tell it works: `npm test -w apps/web -- forum-pictures`; e2e/forum-pictures.mjs shoots it at 1440 and 390.
// What makes it stale: more layouts, pictures mid-line.
import { afterEach, describe, expect, it } from "vitest";
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The stylesheet as written (vitest hands CSS imports over empty): apps/web is the test run's folder.
const forumsCss = readFileSync(join(process.cwd(), "src", "forums", "Forums.css"), "utf8");
import { forumBodyParts, pictureToken, type FileView, type LiveFileView } from "@commons/shared";
import { ForumBody, PICTURE_UNAVAILABLE, orderedPictures } from "./ForumBody";
import { PREVIEW_HINT, PictureRows, SIZE_HINT, type ForumPictures } from "./ForumPictures";
import {
  hasUploadLines, insertPictureLine, moveLine, pictureLines, removeLine, resolveUpload, setAlign, setCaption, setWidth, stepWidth, uploadLine,
} from "./picture-text";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = "0d0e0f10-1112-4314-8516-17181a1b1c1d";
const B = "1d0e0f10-1112-4314-8516-17181a1b1c1e";
const C = "2d0e0f10-1112-4314-8516-17181a1b1c1f";
const live = (id: string): LiveFileView => ({
  id, roomId: "r", kind: "image", size: 1000, width: 800, height: 600, uploader: { type: "user", id: "u" }, createdAt: "2026-12-10T12:00:00Z",
});

let root: Root | undefined;
afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = ""; });
function draw(node: React.ReactNode): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => { root!.render(<MemoryRouter>{node}</MemoryRouter>); });
  return host;
}

describe("the composer's text (picture-text.ts)", () => {
  it("a picture inserted at the caret between two paragraphs sits on its own line there; typing goes on below it", () => {
    const text = "First paragraph.\n\nSecond paragraph.";
    const caret = "First paragraph.".length;
    const r = insertPictureLine(text, caret, uploadLine("t1"));
    expect(r.text).toBe("First paragraph.\n![](upload:t1)\n\nSecond paragraph.");
    expect(r.text.slice(r.caret)).toBe("\nSecond paragraph.");
    expect(hasUploadLines(r.text)).toBe(true);
    // Mid-word: the line still gets one of its own.
    expect(insertPictureLine("abcdef", 3, "X").text).toBe("abc\nX\ndef");
    // The upload's line becomes the file's token, layout and caption kept; then the post round-trips in place.
    const laid = setCaption(setAlign(r.text, 1, "left"), 1, "the base");
    const saved = resolveUpload(laid, "t1", A);
    expect(saved).toBe(`First paragraph.\n${pictureToken(A, "the base", "left")}\n\nSecond paragraph.`);
    expect(hasUploadLines(saved)).toBe(false);
    expect(forumBodyParts(saved).map((p) => (p.kind === "text" ? p.text.trim() : `pic:${p.id}:${p.align}:${p.caption}`))).toEqual([
      "First paragraph.", `pic:${A}:left:the base`, "Second paragraph.",
    ]);
  });

  it("move past the next paragraph, up and down; remove takes the line (and a blank beside it) out", () => {
    const text = `one\n\n${pictureToken(A)}\n\ntwo\n\nthree`;
    const down = moveLine(text, 2, 1);
    expect(down.text).toBe(`one\n\n\ntwo\n${pictureToken(A)}\n\nthree`);
    expect(pictureLines(down.text)[0].line).toBe(down.line);
    const up = moveLine(text, 2, -1);
    expect(up.text).toBe(`${pictureToken(A)}\none\n\n\ntwo\n\nthree`);
    expect(moveLine(up.text, 0, -1).text).toBe(up.text); // nothing above: stays
    expect(removeLine(text, 2)).toBe("one\n\ntwo\n\nthree");
    expect(removeLine(text, 0)).toBe(text); // not a picture line: untouched
  });

  it("setWidth writes width= into the line (and clears it); an upload's size survives into the file's token; − / + step by tens", () => {
    const text = `para\n${pictureToken(A, "cap", "left")}`;
    const sized = setWidth(text, 1, 42.4);
    expect(sized).toBe(`para\n![cap](file:${A}){align=left width=42}`);
    expect(pictureLines(sized)[0]).toMatchObject({ kind: "file", align: "left", width: 42 });
    expect(setWidth(sized, 1, undefined)).toBe(text);
    expect(setWidth(text, 1, 3)).toBe(`para\n![cap](file:${A}){align=left width=15}`);
    expect(setWidth(text, 0, 50)).toBe(text); // not a picture line
    const up = setWidth(uploadLine("t1", "", "right"), 0, 35);
    expect(up).toBe("![](upload:t1){align=right width=35}");
    expect(resolveUpload(up, "t1", A)).toBe(`![](file:${A}){align=right width=35}`);
    expect(setAlign(sized, 1, "center")).toBe(`para\n![cap](file:${A}){width=42}`); // the size rides through a layout change
    expect([stepWidth(42, 1), stepWidth(42, -1), stepWidth(40, 1), stepWidth(40, -1), stepWidth(20, -1), stepWidth(95, 1), stepWidth(100, 1)])
      .toEqual([50, 40, 50, 30, 15, 100, 100]);
  });
});

describe("a post drawn (ForumBody)", () => {
  it("each layout's class, in body order; text before, between and after; captions as text", () => {
    const body = [
      "Intro paragraph.", pictureToken(A, "left one", "left"), "Wraps beside it.", pictureToken(B, "", "right"),
      "More.", pictureToken(C, "middle"), "", "End.",
    ].join("\n");
    const host = draw(<ForumBody body={body} attachments={[live(C), live(A), live(B)]} authorName="Jason" />);
    const figs = [...host.querySelectorAll("figure")];
    expect(figs.map((f) => f.className)).toEqual(["fx-pic fx-pic-left", "fx-pic fx-pic-right", "fx-pic fx-pic-center"]);
    expect(figs.map((f) => f.getAttribute("data-file"))).toEqual([A, B, C]);
    const kids = [...host.querySelector(".fx-body")!.children].map((e) => (e.tagName === "FIGURE" ? "pic" : e.textContent!.trim()));
    expect(kids).toEqual(["Intro paragraph.", "pic", "Wraps beside it.", "pic", "More.", "pic", "End."]);
    expect(figs[0].querySelector("figcaption")!.textContent).toBe("left one");
    expect(figs[0].querySelector("img")!.getAttribute("alt")).toBe("left one");
    expect(draw(<ForumBody body={pictureToken(A, "", "full")} attachments={[live(A)]} authorName="J" />).querySelector("figure")!.className).toBe("fx-pic fx-pic-full");
    expect(orderedPictures({ body, attachments: [live(C), live(A), live(B)] }).map((f) => f.id)).toEqual([A, B, C]);
  });

  it("a token naming a file the post doesn't carry (someone else's, typed by hand) is the plain unavailable line; raw HTML stays text", () => {
    const body = `${pictureToken(B)}\n<img src=x onerror="alert(1)">\n<script>alert(1)</script>\n![x](javascript:alert(1))`;
    const host = draw(<ForumBody body={body} attachments={[live(A)]} authorName="J" />);
    expect(host.querySelectorAll("figure")).toHaveLength(0);
    expect(host.querySelector(".fx-pic-gone")!.textContent).toBe(PICTURE_UNAVAILABLE);
    expect(host.querySelectorAll("img, script")).toHaveLength(0);
    expect(host.querySelector("a[href^='javascript']")).toBeNull();
    expect(host.textContent).toContain("<img src=x");
    const removed: FileView = { id: A, roomId: "r", removed: { by: "mod", at: "2026-12-10T12:00:00Z", canRestore: false } };
    expect(draw(<ForumBody body={pictureToken(A)} attachments={[removed]} authorName="J" />).querySelector(".fx-pic-gone")!.textContent).toMatch(/removed/i);
  });

  it("on a phone LEFT and RIGHT, and any sized picture, fall back to full width (Forums.css under 600 px)", () => {
    const css = forumsCss.replace(/\r/g, "");
    const rule = /@media \(max-width: 600px\) \{\s*\.fx-pic-left, \.fx-pic-right \{ float: none; width: 100%;[^}]*\}\s*\.fx-pic\.fx-pic-sized \{ width: 100%; \}\s*\.fx-pic-handle \{ display: none; \}\s*\}/;
    expect(css).toMatch(rule);
    expect(css).toMatch(/\.fx-pic-left \{ float: left;/);
    expect(css).toMatch(/\.fx-pic-right \{ float: right;/);
    expect(css).toMatch(/\.fx-body \{ display: flow-root;/);
    // A size is the one variable ForumBody sets; the rule comes after the layouts' default widths.
    expect(css).toMatch(/\.fx-pic\.fx-pic-sized \{ width: var\(--fx-pic-w\); \}/);
    expect(css.indexOf(".fx-pic.fx-pic-sized { width: var(--fx-pic-w)")).toBeGreaterThan(css.indexOf(".fx-pic-full { clear: both;"));
  });

  it("a picture's width draws it at that percent (text still wraps: LEFT keeps its float class); no width draws as before", () => {
    const body = [
      pictureToken(A, "", "left", 40), "Wraps beside it.", pictureToken(B, "", "right"), pictureToken(C, "", "full", 30),
    ].join("\n");
    const host = draw(<ForumBody body={body} attachments={[live(A), live(B), live(C)]} authorName="J" />);
    const [a, b, c] = [...host.querySelectorAll("figure")];
    expect(a.className).toBe("fx-pic fx-pic-left fx-pic-sized");
    expect(a.style.getPropertyValue("--fx-pic-w")).toBe("40%");
    expect(a.getAttribute("data-width")).toBe("40");
    // An old post's line: the same class and no style at all.
    expect(b.className).toBe("fx-pic fx-pic-right");
    expect(b.getAttribute("style")).toBeNull();
    // FULL is the column's width whatever the line says.
    expect(c.className).toBe("fx-pic fx-pic-full");
    expect(c.getAttribute("style")).toBeNull();
    // Not in the composer: no corner handle.
    expect(host.querySelector(".fx-pic-handle")).toBeNull();
  });

  it("a hand-typed width that isn't a whole number never reaches a style; out of range is clamped", () => {
    const lines = [
      `![](file:${A}){align=left width=40px}`, `![](file:${B}){align=left width=50;background:url(x)}`,
      `![](file:${C}){align=center width=calc(100%)}`,
    ];
    const host = draw(<ForumBody body={lines.join("\n")} attachments={[live(A), live(B), live(C)]} authorName="J" />);
    const figs = [...host.querySelectorAll("figure")];
    expect(figs).toHaveLength(3);
    for (const f of figs) { expect(f.getAttribute("style")).toBeNull(); expect(f.className).not.toContain("fx-pic-sized"); }
    const big = draw(<ForumBody body={`![](file:${A}){align=left width=400}\n![](file:${B}){width=2}`} attachments={[live(A), live(B)]} authorName="J" />);
    expect([...big.querySelectorAll("figure")].map((f) => f.style.getPropertyValue("--fx-pic-w"))).toEqual(["100%", "15%"]);
  });
});

describe("the composer's picture rows", () => {
  it("one row per picture line with LEFT / RIGHT / CENTER / FULL; a press rewrites that line's layout", () => {
    const pics: ForumPictures = { on: true, add: () => undefined, posted: () => undefined, refused: () => undefined, tiles: [] };
    let latest = "";
    function Harness() {
      const [text, setText] = useState(`para\n${pictureToken(A)}\nmore\n${pictureToken(B, "", "right")}`);
      latest = text;
      useRef(null);
      return <PictureRows text={text} setText={setText} pics={pics} posted={[live(A), live(B)]} authorName="J" />;
    }
    const host = draw(<Harness />);
    const rows = [...host.querySelectorAll(".fx-pic-row")];
    expect(rows).toHaveLength(2);
    const pressed = (row: Element) => [...row.querySelectorAll(".fx-align")].map((b) => `${b.textContent}:${b.getAttribute("aria-pressed")}`);
    expect(pressed(rows[0])).toEqual(["LEFT:false", "RIGHT:false", "CENTER:true", "FULL:false"]);
    expect(pressed(rows[1])).toEqual(["LEFT:false", "RIGHT:true", "CENTER:false", "FULL:false"]);
    act(() => { (rows[0].querySelector(".fx-align") as HTMLButtonElement).click(); });
    expect(latest).toBe(`para\n${pictureToken(A, "", "left")}\nmore\n${pictureToken(B, "", "right")}`);
    act(() => { (host.querySelector("[aria-label='Remove picture 2']") as HTMLButtonElement).click(); });
    expect(latest).toBe(`para\n${pictureToken(A, "", "left")}\nmore`);
  });

  const pics: ForumPictures = { on: true, add: () => undefined, posted: () => undefined, refused: () => undefined, tiles: [] };
  function sizeHarness(start: string) {
    const out = { latest: start };
    function Harness() {
      const [text, setText] = useState(start);
      out.latest = text;
      return <PictureRows text={text} setText={setText} pics={pics} posted={[live(A), live(B), live(C)]} authorName="J" />;
    }
    return { host: draw(<Harness />), out };
  }

  it("the size control: − / + in 10% steps from AUTO, the percent read out, AUTO back; none for FULL; the phone hint", () => {
    const { host, out } = sizeHarness(`para\n${pictureToken(A, "", "left")}\n${pictureToken(B, "", "full")}`);
    const rows = () => [...host.querySelectorAll(".fx-pic-row")];
    const click = (label: string) => act(() => { (host.querySelector(`[aria-label='${label}']`) as HTMLButtonElement).click(); });
    expect(rows()[0].querySelector(".fx-size-now")!.textContent).toBe("AUTO");
    expect(rows()[0].textContent).toContain(SIZE_HINT);
    expect(rows()[1].querySelector(".fx-pic-size")).toBeNull(); // FULL: no size
    click("Bigger (picture 1)"); // LEFT's default is about 45%: + goes to 50
    expect(out.latest).toBe(`para\n${pictureToken(A, "", "left", 50)}\n${pictureToken(B, "", "full")}`);
    expect(rows()[0].querySelector(".fx-size-now")!.textContent).toBe("50%");
    click("Smaller (picture 1)");
    click("Smaller (picture 1)");
    expect(out.latest).toContain(`{align=left width=30}`);
    for (let i = 0; i < 3; i++) click("Smaller (picture 1)");
    expect(out.latest).toContain(`{align=left width=15}`);
    expect((host.querySelector("[aria-label='Smaller (picture 1)']") as HTMLButtonElement).disabled).toBe(true);
    click("Default size (picture 1)");
    expect(out.latest).toBe(`para\n${pictureToken(A, "", "left")}\n${pictureToken(B, "", "full")}`);
  });

  it("PREVIEW: dragging a picture's corner resizes it live and writes width into its line (right grows leftward); arrows step 5", () => {
    const { host, out } = sizeHarness(`para\n${pictureToken(A, "", "left")}\nmore\n${pictureToken(B, "", "right", 30)}\n${pictureToken(C, "", "full")}`);
    act(() => { (host.querySelector(".fx-preview-btn") as HTMLButtonElement).click(); });
    expect(host.querySelector(".fx-preview")!.textContent).toContain(PREVIEW_HINT);
    const body = host.querySelector(".fx-preview .fx-body") as HTMLElement;
    Object.defineProperty(body, "clientWidth", { value: 800 });
    const figs = [...body.querySelectorAll("figure")] as HTMLElement[];
    figs[0].getBoundingClientRect = () => ({ width: 360 }) as DOMRect; // LEFT at its default, 45% of 800
    figs[1].getBoundingClientRect = () => ({ width: 240 }) as DOMRect; // RIGHT at 30%
    const handles = [...body.querySelectorAll(".fx-pic-handle")] as HTMLElement[];
    expect(handles).toHaveLength(2); // FULL has none
    expect(handles[0].className).toContain("fx-pic-handle-br");
    expect(handles[1].className).toContain("fx-pic-handle-bl");
    const fire = (el: Element, type: string, x: number) => act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x })); });
    fire(handles[0], "pointerdown", 500);
    fire(handles[0], "pointermove", 540); // 360 + 40 = 400 px = 50%
    expect(out.latest.split("\n")[1]).toBe(pictureToken(A, "", "left", 50));
    expect(figs[0].style.getPropertyValue("--fx-pic-w")).toBe("50%"); // live
    fire(handles[0], "pointermove", 420); // 360 - 80 = 280 px = 35%
    fire(handles[0], "pointerup", 420);
    expect(out.latest.split("\n")[1]).toBe(pictureToken(A, "", "left", 35));
    fire(handles[0], "pointermove", 700); // the drag is over: nothing changes
    expect(out.latest.split("\n")[1]).toBe(pictureToken(A, "", "left", 35));
    fire(handles[1], "pointerdown", 300);
    fire(handles[1], "pointermove", 220); // dragging RIGHT's bottom-left corner left: 240 + 80 = 320 px = 40%
    fire(handles[1], "pointerup", 220);
    expect(out.latest.split("\n")[3]).toBe(pictureToken(B, "", "right", 40));
    act(() => { handles[1].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })); });
    expect(out.latest.split("\n")[3]).toBe(pictureToken(B, "", "right", 45));
    act(() => { handles[1].dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })); });
    expect(out.latest.split("\n")[3]).toBe(pictureToken(B, "", "right", 15));
    expect(out.latest.split("\n")[4]).toBe(pictureToken(C, "", "full")); // untouched
  });
});
