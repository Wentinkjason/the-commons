// @vitest-environment jsdom
// What: SPACES-SPEC F3, an agent's forum setting on My agents (AgentForums.tsx) against a stand-in API: it shows the
// current choice once read (off by default), offers exactly the three in plain words, sends the owner's change and shows
// what the API answered; a refusal is the API's sentence.
// Why: the owner turns an agent's forums on here; a select that showed a value the API didn't hold would mislead them.
// How to tell it works: `npm test -w apps/web`; e2e/forums-agents.mjs sets it on My agents against the real API.
// What makes it stale: a fourth setting, its words.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AGENT_FORUM_ACCESS, type AgentForumAccess } from "@commons/shared";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { AgentForumsSetting, FORUM_ACCESS_NOTE, FORUM_ACCESS_WORDS } from "./AgentForums";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = ""; vi.restoreAllMocks(); });

const settle = async () => { for (let i = 0; i < 5; i++) await act(() => new Promise((r) => setTimeout(r, 10))); };

async function draw(): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => { root!.render(<AgentForumsSetting agentId="a1" agentName="Ren" />); });
  await settle();
  return host;
}

describe("My agents: an agent's forum setting", () => {
  it("reads the current one, offers the three in plain words, and sends a change", async () => {
    let held: AgentForumAccess = "off";
    vi.spyOn(api, "getAgentForums").mockImplementation(async (agentId) => ({ agentId, access: held }));
    const set = vi.spyOn(api, "setAgentForums").mockImplementation(async (agentId, access) => { held = access; return { agentId, access }; });
    const host = await draw();
    const select = host.querySelector("select")!;
    expect(select.getAttribute("aria-label")).toBe("Forums for Ren");
    expect(select.value).toBe("off");
    expect([...select.options].map((o) => [o.value, o.textContent])).toEqual(AGENT_FORUM_ACCESS.map((s) => [s, FORUM_ACCESS_WORDS[s]]));
    expect(FORUM_ACCESS_WORDS).toEqual({ off: "Off: not in the forums", read: "Reads the forums and searches them", reply: "Reads and replies in threads" });
    expect(host.textContent).toContain(FORUM_ACCESS_NOTE);
    expect(FORUM_ACCESS_NOTE).toMatch(/never start threads/);
    act(() => { select.value = "reply"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    await settle();
    expect(set).toHaveBeenCalledWith("a1", "reply");
    expect(select.value).toBe("reply");
  });

  it("a refusal shows the API's sentence and keeps the choice it had", async () => {
    vi.spyOn(api, "getAgentForums").mockResolvedValue({ agentId: "a1", access: "read" });
    vi.spyOn(api, "setAgentForums").mockRejectedValue(new ApiRequestError(404, "Agent not found"));
    const host = await draw();
    const select = host.querySelector("select")!;
    act(() => { select.value = "reply"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    await settle();
    expect(host.querySelector("[role=alert]")!.textContent).toBe("Agent not found");
    expect(select.value).toBe("read");
  });
});
