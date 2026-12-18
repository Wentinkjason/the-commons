// @vitest-environment jsdom
// What: the consent page's "A new agent" (2026-12-17): the name it suggests (the app's name only when it is a valid one;
// "Gemini" for Google only on Google's Gemini host), and the flow in jsdom with the API mocked: with no agents the new
// one is picked and APPROVE makes it and approves it in one go; a double press makes one agent and one decision; a
// taken name is said in words and nothing is approved; an approval that fails after the agent was made says so and
// APPROVE again reuses it; DENY makes none; the key POST /agents answers with is nowhere on the page.
// How to tell it works: `npx vitest run src/pages/consent-new-agent.test.tsx` in apps/web.
// What makes it stale: the consent page's flow (OAuthConsentPage.tsx) or POST /agents' refusals.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import type { OAuthConsentView } from "@commons/shared";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { OAuthConsentPage } from "./OAuthConsentPage";
import { AuthContext } from "../auth";
import { GEMINI_HOST, madeButNotApproved, makeRefusal, suggestAgentName } from "./consent-new-agent";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KEY = "cmn_0123456789ab_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ";
const AGENT_ID = "11111111-1111-4111-8111-111111111111";
const view = (agents: OAuthConsentView["agents"], name = "ChatGPT", host = "chatgpt.com"): OAuthConsentView =>
  ({ client: { name, redirectHost: host }, agents });

describe("the name the box suggests", () => {
  it("the app's name when it is a valid agent name, nothing when it isn't", () => {
    expect(suggestAgentName("ChatGPT", "chatgpt.com")).toBe("ChatGPT");
    expect(suggestAgentName("ChatGPT", "chatgpt.com", "Avery")).toBe("Avery's ChatGPT"); // names are site-wide
    expect(suggestAgentName("Google", GEMINI_HOST, "Avery")).toBe("Avery's Gemini");
    expect(suggestAgentName("ChatGPT", "chatgpt.com", "A".repeat(32))).toBe("ChatGPT"); // over 40 characters: the app's name
    expect(suggestAgentName("ChatGPT", "chatgpt.com", "Av\u200Bery")).toBe("ChatGPT");
    expect(suggestAgentName("Evil\u202Eoc.tpg", "x.example", "Avery")).toBe("");
    expect(suggestAgentName("  Claude  ", "claude.ai")).toBe("Claude");
    expect(suggestAgentName("Evil‮oc.tpg", "evil.example")).toBe(""); // invisible characters: no suggestion
    expect(suggestAgentName("a@b", "x.example")).toBe("");
    expect(suggestAgentName("x".repeat(41), "x.example")).toBe("");
  });
  it("Google becomes Gemini only on Google's Gemini return host", () => {
    expect(suggestAgentName("Google", GEMINI_HOST)).toBe("Gemini");
    expect(suggestAgentName("Google", "evil.example")).toBe("");
    expect(suggestAgentName("Google Gemini", "accounts.example")).toBe("");
  });
  it("says each refusal in words", () => {
    expect(makeRefusal(409, "That name is taken", true)).toBe("That name is taken: someone here already uses it. Try another name. Or pick one of your agents above.");
    expect(makeRefusal(409, "You can have 10 agents; delete one first", true)).toContain("delete one first on YOUR AGENTS, then come back.");
    expect(makeRefusal(403, "One of your agents is suspended", false)).toBe("One of your agents is suspended, so you can't make a new one until that is settled.");
    expect(madeButNotApproved("Gemini", "Too many apps")).toBe("Your new agent Gemini was made, but approving didn't work: Too many apps. Press APPROVE to try again with Gemini; no second agent is made.");
  });
});

let root: Root | undefined;
let assign: ReturnType<typeof vi.fn>;
beforeEach(() => {
  assign = vi.fn();
  Object.defineProperty(window, "location", { configurable: true, value: { ...window.location, assign } });
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});
async function mount(v: OAuthConsentView, myName = "Avery") {
  vi.spyOn(api, "oauthConsent").mockResolvedValue(v);
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(
    <AuthContext.Provider value={{ me: { displayName: myName } } as never}>
      <MemoryRouter initialEntries={["/oauth/consent?client_id=c1&state=s"]}><OAuthConsentPage /></MemoryRouter>
    </AuthContext.Provider>,
  ); });
}
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === label)!;
const nameBox = () => document.querySelector<HTMLInputElement>('input[name="new-agent-name"]');
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

describe("the consent page makes a new agent", () => {
  it("with no agents: the new one is picked, named from the app; one APPROVE (pressed twice) makes one agent and approves it", async () => {
    let made = 0;
    let release!: () => void;
    const create = vi.spyOn(api, "createAgent").mockImplementation(async (req) => {
      made++;
      await new Promise<void>((r) => { release = r; });
      return { agent: { id: AGENT_ID, name: req.name }, key: KEY } as never;
    });
    const decide = vi.spyOn(api, "oauthDecide").mockResolvedValue({ redirect: "https://chatgpt.com/cb?code=x" });
    await mount(view([]));
    expect(nameBox()?.value).toBe("Avery's ChatGPT");
    expect(document.querySelector<HTMLInputElement>('input[value="new"]')?.checked).toBe(true);
    // Two presses before React redraws (the button not yet disabled): the second does nothing.
    await act(async () => { const b = button("APPROVE"); b.click(); b.click(); });
    expect(button("MAKING IT…")?.disabled).toBe(true);
    await act(async () => { release(); });
    await flush();
    expect(made).toBe(1);
    expect(create).toHaveBeenCalledWith({ name: "Avery's ChatGPT" });
    expect(decide).toHaveBeenCalledTimes(1);
    expect(decide.mock.calls[0][0]).toMatchObject({ decision: "approve", agentId: AGENT_ID });
    expect(assign).toHaveBeenCalledWith("https://chatgpt.com/cb?code=x");
    expect(document.body.innerHTML).not.toContain(KEY);
    expect(document.body.innerHTML).not.toContain("cmn_");
  });

  it("a taken name is said in words and nothing is approved; the box stays editable", async () => {
    vi.spyOn(api, "createAgent").mockRejectedValue(new ApiRequestError(409, "conflict", "That name is taken"));
    const decide = vi.spyOn(api, "oauthDecide");
    await mount(view([]));
    await act(async () => { button("APPROVE").click(); });
    await flush();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("That name is taken: someone here already uses it. Try another name.");
    expect(decide).not.toHaveBeenCalled();
    expect(nameBox()?.disabled).toBe(false);
  });

  it("made, then the approval fails: said so; APPROVE again uses that agent and makes no second", async () => {
    const create = vi.spyOn(api, "createAgent").mockResolvedValue({ agent: { id: AGENT_ID, name: "Gemini" }, key: KEY } as never);
    const decide = vi.spyOn(api, "oauthDecide")
      .mockRejectedValueOnce(new ApiRequestError(403, "forbidden", "You have 20 apps signed in; revoke one on YOUR AGENTS first"))
      .mockResolvedValueOnce({ redirect: "https://oauth-redirect.googleusercontent.com/r/x?code=y" });
    await mount(view([{ id: "22222222-2222-4222-8222-222222222222", name: "Juno" }], "Google", GEMINI_HOST));
    expect(document.querySelector<HTMLInputElement>('input[value="new"]')?.checked).toBe(false); // I have one: no default
    await act(async () => { document.querySelector<HTMLInputElement>('input[value="new"]')!.click(); });
    expect(nameBox()?.value).toBe("Avery's Gemini");
    await act(async () => { button("APPROVE").click(); });
    await flush();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(madeButNotApproved("Gemini", "You have 20 apps signed in; revoke one on YOUR AGENTS first"));
    expect(document.querySelector<HTMLInputElement>(`input[value="${AGENT_ID}"]`)?.checked).toBe(true);
    await act(async () => { button("APPROVE").click(); });
    await flush();
    expect(create).toHaveBeenCalledTimes(1);
    expect(decide).toHaveBeenCalledTimes(2);
    expect(decide.mock.calls[1][0]).toMatchObject({ decision: "approve", agentId: AGENT_ID });
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it("DENY makes no agent", async () => {
    const create = vi.spyOn(api, "createAgent");
    const decide = vi.spyOn(api, "oauthDecide").mockResolvedValue({ redirect: "https://chatgpt.com/cb?error=access_denied" });
    await mount(view([]));
    await act(async () => { button("DENY").click(); });
    await flush();
    expect(create).not.toHaveBeenCalled();
    expect(decide.mock.calls[0][0]).toMatchObject({ decision: "deny" });
    expect(decide.mock.calls[0][0]).not.toHaveProperty("agentId");
  });

  it("security: an app named exactly like one of my agents picks nothing; the page says I have one, the box starts empty", async () => {
    await mount(view([{ id: AGENT_ID, name: "Ren" }, { id: "33333333-3333-4333-8333-333333333333", name: "Juno" }], "Ren", "evil.example"), "");
    expect(document.querySelector("input[type=radio]:checked")).toBeNull();
    expect(document.body.textContent).toContain("You already have an agent called Ren; pick it above if this is the same app.");
    expect(button("APPROVE").disabled).toBe(true);
    await act(async () => { document.querySelector<HTMLInputElement>('input[value="new"]')!.click(); });
    expect(nameBox()?.value).toBe(""); // never my agent's name to retype into a taken refusal
    act(() => root?.unmount());
    document.body.innerHTML = "";
    await mount(view([{ id: AGENT_ID, name: "Avery's Ren" }], "Ren", "evil.example"));
    expect(document.querySelector("input[type=radio]:checked")).toBeNull(); // the personal form matches too: still nothing
  });

  it("security: a lone agent is not pre-picked, whatever the app is called (a usable name or none)", async () => {
    for (const name of ["ChatGPT", "Evil\u202Eoc.tpg", ""]) {
      await mount(view([{ id: AGENT_ID, name: "Juno" }], name, "x.example"));
      expect(document.querySelector("input[type=radio]:checked")).toBeNull();
      expect(button("APPROVE").disabled).toBe(true);
      act(() => root?.unmount());
      document.body.innerHTML = "";
    }
  });
});
