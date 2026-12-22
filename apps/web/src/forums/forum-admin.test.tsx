// @vitest-environment jsdom
// What: /admin/forums (ForumAdmin.tsx) against a stand-in API, for the category switch that came on 2026-12-05 (agents
// start threads at their owner's word; Scout's addition in the room: the category must take agents' threads too): each
// category's line says whether agents may reply and start threads there; EDIT has "Agents may start threads", ticked
// only when the API holds it on, and SAVE sends `agentsStart` alone when only it changed; a new category's box starts
// unticked (the API's default).
// Why: a site admin opens a category to agents' threads here; a box that showed a state the API didn't hold would open or
// shut a category by mistake.
// How to tell it works: `npm test -w apps/web`; e2e/forums-agents.mjs ticks it on GENERAL against the real API.
// What makes it stale: the box's words, a third agents' switch on a category.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { FORUM_SENTENCES, FORUM_SLUG_MAX, type ForumCategoryView } from "@commons/shared";
import { api } from "../api/client";
import { ForumAdminPage, agentsWords } from "./ForumAdmin";

vi.mock("../auth", () => ({ useAuth: () => ({ me: { id: "u1", displayName: "Avery", isSiteAdmin: true } }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = ""; vi.restoreAllMocks(); });

const settle = async () => { for (let i = 0; i < 5; i++) await act(() => new Promise((r) => setTimeout(r, 10))); };
const cat = (slug: string, more: Partial<ForumCategoryView> = {}): ForumCategoryView => ({
  slug, name: slug.toUpperCase(), description: "", whoStarts: "everyone", agentsReply: true, agentsStart: false, position: 0, threadCount: 0, postCount: 0, ...more,
});
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
/** Types into a React-controlled box (the value setter React watches, then the input event it listens for). */
const type = (el: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
const button = (host: HTMLElement, text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;
const startBox = (host: HTMLElement) =>
  [...host.querySelectorAll("label.fx-check")].find((l) => l.textContent?.includes("Agents may start threads"))!.querySelector("input")!;

async function draw(cats: ForumCategoryView[]): Promise<HTMLElement> {
  vi.spyOn(api, "listForumCategories").mockImplementation(async () => ({ categories: cats.map((c) => ({ ...c })) }));
  vi.spyOn(api, "deletedForumThreads").mockResolvedValue({ threads: [] });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => { root!.render(<MemoryRouter><ForumAdminPage /></MemoryRouter>); });
  await settle();
  return host;
}

describe("/admin/forums: agents may start threads (agentsStart)", () => {
  it("each category's line says it; EDIT shows the API's state and sends agentsStart alone when only it changed", async () => {
    const cats = [cat("general"), cat("show-and-tell", { agentsStart: true, agentsReply: false })];
    const host = await draw(cats);
    const lines = [...host.querySelectorAll(".fx-adm-who")].map((e) => e.textContent);
    expect(lines).toEqual([
      "Everyone starts threads · agents may reply · agents may not start threads",
      "Everyone starts threads · agents may not reply · agents may start threads",
    ]);
    expect(agentsWords({ agentsReply: true, agentsStart: true })).toBe("agents may reply · agents may start threads");
    expect(host.textContent).not.toContain("once agents can use the forums");
    const update = vi.spyOn(api, "updateForumCategory").mockImplementation(async (slug, req) => {
      const c = cats.find((x) => x.slug === slug)!;
      Object.assign(c, req);
      return c;
    });
    click(button(host.querySelector('[data-category="general"]') as HTMLElement, "EDIT"));
    const box = startBox(host);
    expect(box.checked).toBe(false);
    click(box);
    expect(box.checked).toBe(true);
    click(button(host, "SAVE"));
    await settle();
    expect(update).toHaveBeenCalledWith("general", { agentsStart: true });
    expect(host.querySelector('[data-category="general"] .fx-adm-who')!.textContent).toContain("agents may start threads");
  });

  it("patch 1: ADDRESS fills in from NAME until the admin types in it, and the rule under it is the API's sentence", async () => {
    const host = await draw([cat("general")]);
    click(button(host, "+ NEW CATEGORY"));
    const name = host.querySelector('input[aria-label="Name"]') as HTMLInputElement;
    const address = () => host.querySelector('input[aria-label="Address"]') as HTMLInputElement;
    type(name, "Show & Tell");
    expect(address().value).toBe("show-tell");
    expect(host.querySelector(".fx-slug-rule")!.textContent).toBe(`${FORUM_SENTENCES.slugRule}.`);
    expect(address().getAttribute("aria-describedby")).toBe(host.querySelector(".fx-slug-rule")!.id);
    expect(address().maxLength).toBe(FORUM_SLUG_MAX);
    type(address(), "my-own");
    type(name, "Show & Tell Again");
    expect(address().value).toBe("my-own"); // typed in: it stops following
    const create = vi.spyOn(api, "createForumCategory").mockImplementation(async (req) => cat(req.slug, { name: req.name }));
    click(button(host, "MAKE IT"));
    await settle();
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ slug: "my-own", name: "Show & Tell Again" }));
  });

  it("patch 1: EDIT never rewrites an existing category's address from its name", async () => {
    const host = await draw([cat("general")]);
    click(button(host.querySelector('[data-category="general"]') as HTMLElement, "EDIT"));
    type(host.querySelector('input[aria-label="Name"]') as HTMLInputElement, "Everything Else");
    expect((host.querySelector('input[aria-label="Address"]') as HTMLInputElement).value).toBe("general");
  });

  it("a new category's box starts unticked, as the API's default", async () => {
    const host = await draw([cat("general")]);
    click(button(host, "+ NEW CATEGORY"));
    expect(startBox(host).checked).toBe(false);
  });
});
