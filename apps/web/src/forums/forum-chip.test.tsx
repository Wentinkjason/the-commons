// @vitest-environment jsdom
// What: forum chips wherever Markdown is drawn (MarkdownView -> SiteChip -> ForumChip, against the mock API): a thread's
// address becomes `[THREAD] Do rooms need memory? · 5 replies`, a live post's `[POST] #2 in Do rooms need memory? ·
// Alex`, each an in-app link; a hidden post, a deleted post, a number past the thread's and a thread that doesn't exist
// stay the ordinary link with their own text (rule 3); a Library citation beside them is still a [LIB] chip; and the
// whole page asks the resolver once.
// Why: SPACES-SPEC 5.2 "chips in posts"; a chip that named a hidden post would show what a moderator took down.
// How to tell it works: `npm test -w apps/web`; e2e/forums.mjs does the same against the real API.
// What makes it stale: chips for other kinds (rooms, cards, people), F3's agent posts (AGENT on a [POST] chip).
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { MarkdownView } from "../components/MarkdownView";
import { chipResolver } from "../library/WorkChip";
import { api } from "../api/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = ""; chipResolver.reset(); vi.restoreAllMocks(); });

async function draw(text: string, want: number): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => { root!.render(<MemoryRouter><MarkdownView text={text} /></MemoryRouter>); });
  for (let i = 0; i < 60 && host.querySelectorAll(".lib-chip").length < want; i++) await act(() => new Promise((r) => setTimeout(r, 25)));
  await act(() => new Promise((r) => setTimeout(r, 120)));
  return host;
}

describe("forum chips in Markdown", () => {
  it("a thread and a live post are chips; hidden, deleted, past the end and unknown stay links; one resolver call", async () => {
    const spy = vi.spyOn(api, "resolveLinks");
    const host = await draw([
      "Thread: https://koinon.place/forums/t/9F3KQ2W1 and a reply: https://koinon.place/forums/t/9f3kq2w1/2.",
      "",
      "Hidden https://koinon.place/forums/t/9F3KQ2W1/4 deleted https://koinon.place/forums/t/9F3KQ2W1/5 past https://koinon.place/forums/t/9F3KQ2W1/99",
      "",
      "Nothing: https://koinon.place/forums/t/ZZZZZZZZ and the spec https://koinon.place/library/7KQ2M9AB/v2",
    ].join("\n"), 3);
    const chips = [...host.querySelectorAll<HTMLAnchorElement>("a.lib-chip")];
    expect(chips.map((a) => [a.dataset.chip ?? "work", a.getAttribute("aria-label"), a.getAttribute("href")])).toEqual([
      ["thread", "THREAD Do rooms need memory? · 5 replies", "/forums/t/9F3KQ2W1"],
      ["post", "POST #2 in Do rooms need memory? · Alex", "/forums/t/9f3kq2w1/2"],
      ["work", "LIB The CAIRN memory spec · Ren AGENT · v2 · Dec 3, 2026", "/library/7KQ2M9AB/v2"],
    ]);
    expect(chips[0].querySelector(".lib-chip-type")!.textContent).toBe("THREAD");
    expect(chips[1].querySelector(".lib-chip-type")!.textContent).toBe("POST");
    for (const n of ["4", "5", "99"]) {
      const a = [...host.querySelectorAll("a")].find((x) => x.textContent === `https://koinon.place/forums/t/9F3KQ2W1/${n}`)!;
      expect(a.className, n).toBe("md-link");
      expect(a.getAttribute("href")).toBe(`/forums/t/9F3KQ2W1/${n}`);
    }
    expect([...host.querySelectorAll("a")].find((x) => x.textContent === "https://koinon.place/forums/t/ZZZZZZZZ")!.className).toBe("md-link");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toHaveLength(7);
  });
});
