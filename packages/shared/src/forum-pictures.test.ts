// What: forum-pictures.ts, the one reading of a forum post's picture lines (the API's attachments and the web's drawing).
// How to tell it works: `npm test -w packages/shared -- forum-pictures`.
import { describe, expect, it } from "vitest";
import {
  clampPictureWidth, forumBodyParts, forumPictureIds, forumPlainText, pictureLayoutOf, pictureLayoutText, pictureToken, pictureTokenOf,
} from "./forum-pictures.js";

const A = "0d0e0f10-1112-4314-8516-17181a1b1c1d";
const B = "AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE";

describe("forum picture lines", () => {
  it("a token round-trips; center is the default and is written without {align}", () => {
    expect(pictureToken(A)).toBe(`![](file:${A})`);
    expect(pictureToken(A, "the base", "left")).toBe(`![the base](file:${A}){align=left}`);
    for (const align of ["left", "right", "center", "full"] as const) {
      expect(pictureTokenOf(pictureToken(A, "cap", align))).toEqual({ id: A, caption: "cap", align });
    }
    expect(pictureTokenOf(`  ![](file:${B})  `)).toEqual({ id: B.toLowerCase(), caption: "", align: "center" });
    expect(pictureToken(A, "a ] b\nc")).toBe(`![a   b c](file:${A})`);
  });

  it("anything else is text: a bad align, raw HTML, a non-uuid, a token mid-line, a javascript: link", () => {
    for (const line of [
      `![](file:${A}){align=float}`, `<img src=x onerror=alert(1)>`, `![](file:../../etc/passwd)`, `see ![](file:${A}) here`,
      `![x](javascript:alert(1))`, `![x](https://example.com/a.png)`, `![x](file:${A})<script>`,
    ]) expect(pictureTokenOf(line), line).toBeNull();
  });

  it("a size round-trips as width=<percent>; no width reads as before (no width key at all)", () => {
    expect(pictureToken(A, "arm", "left", 40)).toBe(`![arm](file:${A}){align=left width=40}`);
    expect(pictureToken(A, "", "center", 60)).toBe(`![](file:${A}){width=60}`);
    for (const align of ["left", "right", "center", "full"] as const) {
      for (const width of [15, 37, 100]) {
        expect(pictureTokenOf(pictureToken(A, "cap", align, width))).toEqual({ id: A, caption: "cap", align, width });
      }
    }
    // Either order inside the braces, extra spaces too.
    expect(pictureTokenOf(`![](file:${A}){width=55  align=right}`)).toEqual({ id: A, caption: "", align: "right", width: 55 });
    // An old post's line: exactly the old reading, no width key.
    const old = pictureTokenOf(`![x](file:${A}){align=left}`)!;
    expect(old).toEqual({ id: A, caption: "x", align: "left" });
    expect("width" in old).toBe(false);
    expect(pictureLayoutText("center")).toBe("");
  });

  it("an out-of-range width is clamped to 15..100", () => {
    expect(pictureTokenOf(`![](file:${A}){align=left width=3}`)?.width).toBe(15);
    expect(pictureTokenOf(`![](file:${A}){align=left width=0}`)?.width).toBe(15);
    expect(pictureTokenOf(`![](file:${A}){width=250}`)?.width).toBe(100);
    expect(pictureTokenOf(`![](file:${A}){width=999999}`)?.width).toBe(100);
    expect(pictureToken(A, "", "left", 4)).toBe(`![](file:${A}){align=left width=15}`);
    expect(pictureToken(A, "", "left", 400)).toBe(`![](file:${A}){align=left width=100}`);
    expect(clampPictureWidth(50)).toBe(50);
  });

  it("a junk width is dropped (the picture keeps its layout's default size) and nothing throws", () => {
    for (const junk of [
      "40px", "4.5", "-3", "", "1e2", "calc(50%)", "40;color:red", "40%", "abc", "0x20", "9999999999999999999999",
      "40\"onerror=alert(1)", "40</style>",
    ]) {
      const t = pictureTokenOf(`![](file:${A}){align=right width=${junk}}`);
      expect(t, junk).toEqual({ id: A, caption: "", align: "right" });
    }
    for (const v of [NaN, Infinity, 4.5, "4.5", null, undefined, {}, [], "1e2"]) expect(clampPictureWidth(v), String(v)).toBeUndefined();
    expect(() => pictureLayoutOf("width== align== ==")).not.toThrow();
    expect(pictureLayoutOf("width== ==")).toEqual({ align: "center" });
    // Unknown keys are ignored; a bad align is still text; braces can't nest or run long.
    expect(pictureTokenOf(`![](file:${A}){align=left style=color:red}`)).toEqual({ id: A, caption: "", align: "left" });
    expect(pictureTokenOf(`![](file:${A}){align=float width=40}`)).toBeNull();
    expect(pictureTokenOf(`![](file:${A}){width=40}{width=50}`)).toBeNull();
    expect(pictureTokenOf(`![](file:${A}){width=40 ${"x".repeat(100)}}`)).toBeNull();
  });

  it("parts keep their order: text, picture, text; ids first-seen once; excerpts say [picture]", () => {
    const body = `one\n\n${pictureToken(A, "", "left")}\ntwo\n${pictureToken(B)}\n${pictureToken(A)}`;
    expect(forumBodyParts(body).map((p) => (p.kind === "text" ? `t:${p.text.trim()}` : `p:${p.align}`))).toEqual(["t:one", "p:left", "t:two", "p:center", "p:center"]);
    expect(forumPictureIds(body)).toEqual([A, B.toLowerCase()]);
    expect(forumPlainText(body)).toBe("one\n\n[picture]\ntwo\n[picture]\n[picture]");
  });
});
