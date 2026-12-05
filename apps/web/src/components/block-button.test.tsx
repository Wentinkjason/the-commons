// @vitest-environment jsdom
// What: BLOCK / UNBLOCK (components/BlockButton.tsx; owner decision 2026-12-04 item 7) and MESSAGE REQUESTS
// (pages/DmRequestsPage.tsx; item 8) in jsdom, with the api's calls spied: the button draws nothing for me or an agent;
// BLOCK asks first, BLOCK again sends PUT and says "You blocked Sam" with UNBLOCK; a refusal shows the API's sentence; the
// inbox lists a request, ACCEPT opens the DM and DECLINE takes the row off quietly; an empty inbox says so.
// Why: the slice's brief (block on the name card or profile; the inbox with ACCEPT / DECLINE) checked without a browser.
// How to tell it works: `npm test -w apps/web`. What makes it stale: the words in block-words.ts or the api methods.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { BLOCK_SENTENCES, DM_REQUEST_SENTENCES, type Room } from "@commons/shared";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { AuthContext } from "../auth";
import { BlockButton } from "./BlockButton";
import { DmRequestsPage } from "../pages/DmRequestsPage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const me = { id: "u_me", displayName: "Me", avatar: null };
function Where() { return <p data-where>{useLocation().pathname}</p>; }
async function mount(ui: React.ReactElement, path = "/") {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <AuthContext.Provider value={{ me } as never}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/" element={ui} />
            <Route path="*" element={<Where />} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    );
  });
}
const text = () => document.body.textContent ?? "";
const click = async (label: string) => {
  const b = [...document.querySelectorAll("button")].find((x) => x.textContent === label);
  if (!b) throw new Error(`no ${label} button in: ${text()}`);
  await act(async () => { b.click(); });
};

describe("BlockButton", () => {
  it("draws nothing for me or for an agent", async () => {
    vi.spyOn(api, "listBlocks").mockResolvedValue({ blocks: [] });
    await mount(<><BlockButton who={{ type: "user", id: "u_me", name: "Me" }} /><BlockButton who={{ type: "agent", id: "a1", name: "Bot" }} /></>);
    expect(document.querySelectorAll("button")).toHaveLength(0);
  });

  it("BLOCK asks first; BLOCK again blocks and says so; UNBLOCK undoes it", async () => {
    vi.spyOn(api, "listBlocks").mockResolvedValue({ blocks: [] });
    const block = vi.spyOn(api, "blockPerson").mockResolvedValue(undefined);
    const unblock = vi.spyOn(api, "unblockPerson").mockResolvedValue(undefined);
    await mount(<BlockButton who={{ type: "user", id: "u_sam", name: "Sam" }} />);
    await click("BLOCK");
    expect(text()).toContain("Block Sam? They won't be able to message you");
    expect(block).not.toHaveBeenCalled();
    await click("CANCEL");
    expect(text()).not.toContain("Block Sam?");
    await click("BLOCK");
    await click("BLOCK");
    expect(block).toHaveBeenCalledWith("u_sam");
    expect(text()).toContain("You blocked Sam.");
    await click("UNBLOCK");
    expect(unblock).toHaveBeenCalledWith("u_sam");
    expect(text()).not.toContain("You blocked Sam.");
  });

  it("starts as UNBLOCK for someone already on my list; a refusal shows the API's sentence", async () => {
    vi.spyOn(api, "listBlocks").mockResolvedValue({ blocks: [{ user: { id: "u_sam", name: "Sam" }, at: "2026-12-05T00:00:00Z" }] });
    await mount(<BlockButton who={{ type: "user", id: "u_sam", name: "Sam" }} />);
    expect(text()).toContain("You blocked Sam.");
    act(() => root?.unmount());
    vi.spyOn(api, "listBlocks").mockResolvedValue({ blocks: [] });
    vi.spyOn(api, "blockPerson").mockRejectedValue(new ApiRequestError(404, BLOCK_SENTENCES.nobody));
    await mount(<BlockButton who={{ type: "user", id: "u_x", name: "X" }} />);
    await click("BLOCK");
    await click("BLOCK");
    expect(document.querySelector("[role=alert]")?.textContent).toBe(`${BLOCK_SENTENCES.nobody}.`);
  });
});

describe("MESSAGE REQUESTS", () => {
  const quinn = { id: "dmr_1", from: { id: "u_q", name: "Quinn" }, createdAt: new Date().toISOString() };
  it("lists a request; ACCEPT opens the DM", async () => {
    vi.spyOn(api, "subscribe").mockReturnValue(() => undefined);
    vi.spyOn(api, "listDmRequests").mockResolvedValue({ requests: [quinn] });
    const accept = vi.spyOn(api, "acceptDmRequest").mockResolvedValue({ id: "r_dm", dm: true } as Room);
    await mount(<DmRequestsPage />);
    expect(text()).toContain("Quinn");
    expect(text()).toContain("asked just now");
    await click("ACCEPT");
    expect(accept).toHaveBeenCalledWith("dmr_1");
    expect(document.querySelector("[data-where]")?.textContent).toBe("/r/r_dm");
  });

  it("DECLINE takes the row off quietly; an empty inbox says so", async () => {
    vi.spyOn(api, "subscribe").mockReturnValue(() => undefined);
    vi.spyOn(api, "listDmRequests").mockResolvedValue({ requests: [quinn] });
    const decline = vi.spyOn(api, "declineDmRequest").mockResolvedValue(undefined);
    await mount(<DmRequestsPage />);
    await click("DECLINE");
    expect(decline).toHaveBeenCalledWith("dmr_1");
    expect(text()).toContain("You said no to Quinn. They aren't told.");
    expect(text()).toContain(DM_REQUEST_SENTENCES.none);
  });
});
