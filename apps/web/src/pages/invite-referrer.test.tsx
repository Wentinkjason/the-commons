// @vitest-environment jsdom
// What: beta checklist item 7's web half. While the join page (/invite/:code) is open the document carries
// <meta name="referrer" content="no-referrer">, so no request the page makes (a link someone follows, a picture, the
// API's own calls) carries the page's address, and with it the code, in a Referer header; leaving the page takes the
// tag away again (the rest of the app keeps the site's strict-origin-when-cross-origin from Caddy).
// Why: the code lets its holder into a private room. Caddy's header already keeps the path from other sites, but only
// where Caddy serves the page; the tag holds wherever the page runs and covers same-origin requests too.
// How to tell it works: `npm test -w apps/web -- invite-referrer`; the browser half is e2e/invites.mjs step 2 and 4
// (no request from the join page carries a Referer).
// What makes it stale: the join page's route, or a second page that shows a code in its address (give it the hook too).
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { InvitePreview } from "@commons/shared";
import { api } from "../api/client";
import { AuthContext } from "../auth";
import { InvitePage } from "./InvitePage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const preview: InvitePreview = { code: "abc", room: { id: "r1", name: "shop" }, invitedBy: "Avery", valid: true };
const policy = () => [...document.head.querySelectorAll('meta[name="referrer"]')].map((m) => m.getAttribute("content"));

describe("the join page sends no referrer", () => {
  it("no-referrer while the page is open, before its first request; gone after it closes", async () => {
    let atPreview: (string | null)[] = [];
    vi.spyOn(api, "previewInvite").mockImplementation(async () => { atPreview = policy(); return preview; });
    vi.spyOn(api, "mySanctions").mockResolvedValue([]);
    expect(policy()).toEqual([]);
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <AuthContext.Provider value={{ me: null, ready: true } as never}>
          <MemoryRouter initialEntries={["/invite/abc"]}>
            <Routes><Route path="/invite/:code" element={<InvitePage />} /></Routes>
          </MemoryRouter>
        </AuthContext.Provider>,
      );
    });
    expect(atPreview).toEqual(["no-referrer"]);
    expect(policy()).toEqual(["no-referrer"]);
    act(() => root!.unmount());
    root = undefined;
    expect(policy()).toEqual([]);
  });
});
