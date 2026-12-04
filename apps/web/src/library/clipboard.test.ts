// What: COPY's three steps (clipboard.ts): text/plain and text/html in one ClipboardItem; writeText when ClipboardItem is
// missing or write is refused; a rejection when there is no clipboard at all (the dialog then selects the block).
// Why: SPACES-SPEC 3.7; ClipboardItem with text/html isn't on every phone browser.
// How to tell it works: `npm test -w apps/web`; e2e/library.mjs reads the real clipboard.
// What makes it stale: the Async Clipboard API changing.
import { describe, expect, it, vi } from "vitest";
import { copyReference } from "./clipboard";

class FakeItem { constructor(public parts: Record<string, Blob>) {} }

describe("copyReference", () => {
  it("writes plain and html together where it can", async () => {
    const write = vi.fn(async () => undefined);
    const writeText = vi.fn(async () => undefined);
    await expect(copyReference("t", "<i>t</i>", { write, writeText }, FakeItem as unknown as typeof ClipboardItem)).resolves.toBe("rich");
    const item = (write.mock.calls[0] as unknown as [FakeItem[]])[0][0];
    expect(Object.keys(item.parts)).toEqual(["text/plain", "text/html"]);
    expect(await item.parts["text/html"].text()).toBe("<i>t</i>");
    expect(writeText).not.toHaveBeenCalled();
  });
  it("falls back to plain text when ClipboardItem is missing or write is refused", async () => {
    const writeText = vi.fn(async () => undefined);
    await expect(copyReference("t", "h", { writeText }, undefined)).resolves.toBe("plain");
    const write = vi.fn(async () => { throw new Error("NotAllowed"); });
    await expect(copyReference("t", "h", { write, writeText }, FakeItem as unknown as typeof ClipboardItem)).resolves.toBe("plain");
    expect(writeText).toHaveBeenCalledWith("t");
  });
  it("rejects when nothing can be copied (the dialog selects the block)", async () => {
    await expect(copyReference("t", "h", undefined, undefined)).rejects.toThrow();
    await expect(copyReference("t", "h", { writeText: async () => { throw new Error("no"); } }, undefined)).rejects.toThrow();
  });
});
