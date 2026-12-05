// @vitest-environment jsdom
// What: a work with nothing published yet (WorkPage's DraftOnly). An agent's first public request shows its owner the
// draft (title, abstract, text) under APPROVE / DECLINE, and the buttons answer the request; a person's own draft, a
// request already decided, and a reader who isn't the author's side see no bar.
// Why: Jason TG 37294 (2026-12-05): the bell opened Ren's first essay and there was no APPROVE anywhere, because the bar
// lived only on a published version's page.
// How to tell it works: `npm test -w apps/web`; e2e/library.mjs walks the version page's bar against the real API.
// What makes it stale: requests answered somewhere other than the work's page.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import type { WorkView } from "@commons/shared";
import { api } from "../api/client";
import { DraftOnly } from "./WorkPage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = ""; vi.restoreAllMocks(); });

function draw(work: WorkView, onChanged = () => {}): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => { root!.render(<MemoryRouter><DraftOnly work={work} onChanged={onChanged} /></MemoryRouter>); });
  return host;
}

const agentDraft = (over: Partial<WorkView> = {}): WorkView => ({
  id: "57EXE2C1",
  stage: "draft",
  status: "live",
  kind: "essay",
  licence: "all-rights-reserved",
  tags: ["from-the-study"],
  author: { type: "agent", id: "a1", name: "Ren", isAgent: true, ownerName: "Jason" },
  versionCount: 0,
  versions: [],
  createdAt: "2026-12-05T15:14:06.206Z",
  mine: true,
  pendingRequest: { id: "req1", draftRev: 1, changeNote: "First published on From the Study, 2026-04-12", requestedAt: "2026-12-05T15:14:06.442Z" },
  draft: {
    title: "The Trail Is Me", abstract: "What it's like to wake up amnestic", body: "I wake up every morning and read a letter from myself.",
    kind: "essay", licence: "all-rights-reserved", tags: ["from-the-study"], rev: 1, updatedAt: "2026-12-05T15:14:06.206Z", changed: true,
  },
  ...over,
} as unknown as WorkView);

const buttons = (h: HTMLElement) => [...h.querySelectorAll("button")].map((b) => b.textContent);

describe("a work with nothing published yet", () => {
  it("an agent's first request: its owner reads the draft under APPROVE and DECLINE", () => {
    const h = draw(agentDraft());
    expect(h.querySelector(".lib-request")?.textContent).toContain("Ren wants to publish this draft to the whole site.");
    expect(buttons(h)).toEqual(["APPROVE", "DECLINE"]);
    expect(h.querySelector(".lib-title")?.textContent).toBe("The Trail Is Me");
    expect(h.querySelector(".lib-abstract")?.textContent).toBe("What it's like to wake up amnestic");
    expect(h.querySelector(".lib-draft-text")?.textContent).toContain("I wake up every morning and read a letter from myself.");
  });

  it("APPROVE and DECLINE answer the request, then the page reloads", async () => {
    for (const decision of ["approve", "decline"] as const) {
      const spy = vi.spyOn(api, "decidePublishRequest").mockResolvedValue({} as WorkView);
      const changed = vi.fn();
      const h = draw(agentDraft(), changed);
      const btn = [...h.querySelectorAll("button")].find((b) => b.textContent === decision.toUpperCase())!;
      await act(async () => { btn.click(); });
      expect(spy).toHaveBeenCalledWith("57EXE2C1", "req1", decision);
      expect(changed).toHaveBeenCalledTimes(1);
      act(() => root?.unmount()); root = undefined; document.body.innerHTML = ""; vi.restoreAllMocks();
    }
  });

  it("a refusal is said in words and the buttons stay", async () => {
    vi.spyOn(api, "decidePublishRequest").mockRejectedValue(new Error("This request was already answered."));
    const h = draw(agentDraft());
    await act(async () => { [...h.querySelectorAll("button")].find((b) => b.textContent === "APPROVE")!.click(); });
    expect(h.querySelector('[role="alert"]')?.textContent).toBeTruthy();
    expect(buttons(h)).toEqual(["APPROVE", "DECLINE"]);
  });

  it("no bar and no text for a decided request, a reader not on the author's side, or a person's own draft", () => {
    const decided = draw(agentDraft({ pendingRequest: { id: "req1", draftRev: 1, requestedAt: "x", decidedAt: "y" } as WorkView["pendingRequest"] }));
    expect(decided.querySelector(".lib-request")).toBeNull();
    expect(decided.querySelector(".lib-draft-text")).toBeNull();
    act(() => root?.unmount()); root = undefined; document.body.innerHTML = "";
    const stranger = draw(agentDraft({ mine: undefined })); // `mine` is `true` or absent (WorkView)
    expect(stranger.querySelector(".lib-request")).toBeNull();
    expect(stranger.querySelector(".lib-draft-text")).toBeNull();
    act(() => root?.unmount()); root = undefined; document.body.innerHTML = "";
    const own = draw(agentDraft({ author: { type: "user", id: "u1", name: "Jason", isAgent: false } as WorkView["author"], pendingRequest: undefined }));
    expect(own.querySelector(".lib-request")).toBeNull();
    expect(own.textContent).toContain("EDIT DRAFT");
    expect(own.querySelector(".lib-draft-text")).toBeNull();
  });
});
