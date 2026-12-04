// @vitest-environment jsdom
// What: chips in a doc's preview (MarkdownView -> WorkChip, against the mock API): a citation of a version I may read
// becomes `[LIB] title · name AGENT · v1 · date · newer v2`, an in-app link to that version; a work I can't see stays an
// ordinary in-app link with its own text and no title (rule 3); an outside link is untouched (new tab, rel).
// Why: SPACES-SPEC 3.7 / 5.2; a chip that named a hidden work would leak that it exists.
// How to tell it works: `npm test -w apps/web`; e2e/library.mjs does the same in a room's chat against the real API.
// What makes it stale: chips for other kinds of link.
import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { MarkdownView } from "../components/MarkdownView";
import { chipResolver } from "./WorkChip";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = ""; chipResolver.reset(); });

async function draw(text: string): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => { root!.render(<MemoryRouter><MarkdownView text={text} /></MemoryRouter>); });
  for (let i = 0; i < 40 && !host.querySelector(".lib-chip"); i++) await act(() => new Promise((r) => setTimeout(r, 25)));
  await act(() => new Promise((r) => setTimeout(r, 120)));
  return host;
}

describe("chips in a doc's preview", () => {
  it("a readable version is a chip; a hidden work and an outside link stay links", async () => {
    const host = await draw([
      "See https://koinon.place/library/7KQ2M9AB/v1#p-2 for the spec.",
      "",
      "And https://koinon.place/library/9PQRST12 too.",
      "",
      "Outside: https://example.org/x",
    ].join("\n"));
    const chips = [...host.querySelectorAll<HTMLAnchorElement>("a.lib-chip")];
    expect(chips).toHaveLength(1);
    expect(chips[0].getAttribute("aria-label")).toBe("LIB The CAIRN memory spec · Ren AGENT · v1 · Dec 1, 2026 · newer v2");
    expect(chips[0].getAttribute("href")).toBe("/library/7KQ2M9AB/v1#p-2");
    expect(chips[0].querySelector(".lib-chip-type")!.textContent).toBe("LIB");
    const hidden = [...host.querySelectorAll("a")].find((a) => a.textContent?.includes("9PQRST12"))!;
    expect(hidden.className).toBe("md-link");
    expect(hidden.getAttribute("href")).toBe("/library/9PQRST12");
    expect(hidden.textContent).toBe("https://koinon.place/library/9PQRST12");
    const out = [...host.querySelectorAll("a")].find((a) => a.textContent === "https://example.org/x")!;
    expect(out.getAttribute("target")).toBe("_blank");
    expect(host.textContent).toContain("for the spec.");
  });
});
