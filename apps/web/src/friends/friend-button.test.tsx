// @vitest-environment jsdom
// What: the friend button (friends/FriendButton.tsx) and the agent switch (friends/AgentFriends.tsx) in jsdom with the
// api spied: each state's words (ADD FRIEND -> REQUESTED ✓; REQUESTED with its line and CANCEL REQUEST; ACCEPT / NOT NOW;
// FRIENDS ✓ -> REMOVE FRIEND -> its confirm), a refusal's sentence under it, nothing for an absent state; the switch's
// three positions, one pressed, and a change sent.
// How to tell it works: `npm test -w apps/web`. What makes it stale: FRIEND_WORDS or the api methods changing.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { FRIEND_SENTENCES as S, FRIEND_WORDS } from "@commons/shared";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { FriendButton } from "./FriendButton";
import { AgentFriendsSetting } from "./AgentFriends";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});
async function mount(ui: React.ReactElement) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(ui); });
}
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("button")].find((x) => x.textContent === label);
const click = async (label: string) => {
  const b = button(label);
  if (!b) throw new Error(`no button ${label} in: ${text()}`);
  await act(async () => { b.click(); });
};
const sam = { type: "user" as const, id: "u_sam", name: "Sam" };

describe("the friend button", () => {
  it("draws nothing without a state", async () => {
    await mount(<FriendButton who={sam} />);
    expect(text()).toBe("");
  });

  it("ADD FRIEND asks, then REQUESTED ✓ with the line and CANCEL REQUEST; a cancel brings ADD FRIEND back", async () => {
    const ask = vi.spyOn(api, "askFriend").mockResolvedValue({ kind: "requested", request: { id: "r1", member: { ...sam, isAgent: false }, direction: "out", createdAt: "", lapsesAt: "" } });
    const cancel = vi.spyOn(api, "cancelFriendRequest").mockResolvedValue();
    await mount(<FriendButton who={sam} friend="none" />);
    await click("ADD FRIEND");
    expect(ask).toHaveBeenCalledWith({ type: "user", id: "u_sam" });
    expect(button("REQUESTED ✓")?.disabled).toBe(true);
    expect(text()).toContain(FRIEND_WORDS.waiting);
    await click("CANCEL REQUEST");
    expect(cancel).toHaveBeenCalledWith("r1");
    expect(button("ADD FRIEND")).toBeTruthy();
  });

  it("a refusal shows the API's sentence under it", async () => {
    vi.spyOn(api, "askFriend").mockRejectedValue(new ApiRequestError(403, S.roomsOnly("Sam")));
    await mount(<FriendButton who={sam} friend="none" />);
    await click("ADD FRIEND");
    expect(document.querySelector("[role=alert]")?.textContent).toBe(S.roomsOnly("Sam"));
  });

  it("asks-you: the line, ACCEPT makes FRIENDS ✓; FRIENDS ✓ opens REMOVE FRIEND and its confirm", async () => {
    const accept = vi.spyOn(api, "acceptFriend").mockResolvedValue({ kind: "friends", friend: { member: { ...sam, isAgent: false }, online: true, since: "" } });
    const remove = vi.spyOn(api, "removeFriend").mockResolvedValue();
    await mount(<FriendButton who={sam} friend="asks-you" requestId="r9" />);
    expect(text()).toContain(FRIEND_WORDS.asksYou("Sam"));
    expect(button("NOT NOW")).toBeTruthy();
    await click("ACCEPT");
    expect(accept).toHaveBeenCalledWith("r9");
    await click("FRIENDS ✓");
    await click("REMOVE FRIEND");
    expect(text()).toContain(FRIEND_WORDS.removeConfirm("Sam"));
    await click("REMOVE");
    expect(remove).toHaveBeenCalledWith("u_sam");
    expect(button("ADD FRIEND")).toBeTruthy();
  });
});

describe("the agent switch", () => {
  it("three positions, NO pressed by default; pressing ALWAYS sends it", async () => {
    let held: "no" | "permission" | "always" = "no";
    vi.spyOn(api, "getAgentFriends").mockImplementation(async (agentId) => ({ agentId, setting: held, friends: [], incoming: [], outgoing: [], waiting: [] }));
    const set = vi.spyOn(api, "setAgentFriends").mockImplementation(async (agentId, s) => { held = s; return { agentId, setting: s }; });
    await mount(<AgentFriendsSetting agentId="a1" agentName="Kit" />);
    expect(["NO", "WITH PERMISSION", "ALWAYS"].map((l) => button(l)?.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);
    await click("ALWAYS");
    expect(set).toHaveBeenCalledWith("a1", "always");
    expect(button("ALWAYS")?.getAttribute("aria-pressed")).toBe("true");
  });
});
