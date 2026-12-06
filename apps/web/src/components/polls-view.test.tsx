// @vitest-environment jsdom
// What: POLLS' page parts (components/PollsView.tsx) in jsdom, with the api's calls spied: + NEW POLL's form (the draft's
// problem in the API's words before any request; ASK THE ROOM sends the trimmed question, the filled options, the close
// time and PEOPLE ONLY); a poll before I vote (the options, VOTE, "Results show after you vote..."); VOTE sends my
// choice and the bars appear with their words (people's and agents' apart, the totals, YOUR VOTE); CHANGE VOTE; a
// closed poll's results readable with no VOTE; CLOSE POLL asks once first, and only its maker, the owner or a mod sees it.
// Why: the owner's brief ("people and an agent can vote", tallies split) checked without a browser; e2e/polls.mjs drives
// the real thing.
// How to tell it works: `npm test -w apps/web -- polls-view`. What makes it stale: the words in poll-words.ts, the api.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { POLL_SENTENCES as S, type PollView, type Room } from "@commons/shared";
import { api } from "../api/client";
import { NewPollForm, PollCard } from "./PollsView";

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
  await act(async () => { root!.render(<MemoryRouter>{ui}</MemoryRouter>); });
}
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("button")].find((x) => x.textContent === label);
const click = async (label: string) => {
  const b = button(label);
  if (!b) throw new Error(`no ${label} button in: ${text()}`);
  await act(async () => { b.click(); });
};
const typeInto = async (el: HTMLInputElement, value: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { set.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
};

const room = { id: "r1", name: "porch", myRole: "member", visibility: "private", unread: 0, kind: "workspace", createdAt: "2026-12-05T00:00:00Z" } as Room;
const avery = { type: "user" as const, id: "u_avery", name: "Avery", isAgent: false };
const poll: PollView = {
  id: "p1", roomId: "r1", question: "Tea or coffee?", options: [{ id: "a", label: "Tea" }, { id: "b", label: "Coffee" }], choice: "single",
  peopleOnly: false, createdBy: avery, createdAt: new Date().toISOString(), closed: false,
};
const results = (myVote: string): PollView => ({
  ...poll, myVote,
  results: { people: 2, agents: 1, total: 3, options: [{ optionId: "a", people: 1, agents: 1, total: 2 }, { optionId: "b", people: 1, agents: 0, total: 1 }] },
});

describe("+ NEW POLL", () => {
  it("says the draft's problem in the API's words before any request; ASK THE ROOM sends the filled options, the close time and PEOPLE ONLY", async () => {
    const create = vi.spyOn(api, "createPoll").mockResolvedValue(poll);
    const made = vi.fn();
    await mount(<NewPollForm room={room} onMade={made} onCancel={() => undefined} />);
    const [question, first, second] = [...document.querySelectorAll("input:not([type])")] as HTMLInputElement[];
    await typeInto(question, "  Tea or coffee? ");
    await typeInto(first, "Tea");
    // Card #16: the form says the one privacy claim, word for word, and when results show.
    expect(text()).toContain(S.privacy);
    expect(text()).toContain(S.resultsLater);
    await click("ASK THE ROOM");
    expect(document.querySelector("[role=alert]")?.textContent).toBe(S.optionsCount);
    expect(create).not.toHaveBeenCalled();
    await typeInto(second, "tea");
    await click("ASK THE ROOM");
    expect(document.querySelector("[role=alert]")?.textContent).toBe(S.optionsSame);
    await click("+ ADD OPTION");
    const third = document.querySelector('input[aria-label="Option 3"]') as HTMLInputElement;
    await typeInto(second, "Coffee");
    await typeInto(third, "  ");
    const select = document.querySelector("select") as HTMLSelectElement;
    await act(async () => { select.value = "1h"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    await act(async () => { (document.querySelector('input[type="checkbox"]') as HTMLInputElement).click(); });
    const before = Date.now();
    await click("ASK THE ROOM");
    expect(create).toHaveBeenCalledTimes(1);
    const [roomId, req] = create.mock.calls[0];
    expect(roomId).toBe("r1");
    expect(req).toMatchObject({ question: "Tea or coffee?", options: ["Tea", "Coffee"], peopleOnly: true });
    const at = Date.parse(req.closesAt!);
    expect(at - before).toBeGreaterThanOrEqual(3_600_000 - 5);
    expect(at - before).toBeLessThan(3_600_000 + 5_000);
    expect(made).toHaveBeenCalledWith(poll);
  });
});

describe("a poll", () => {
  it("before I vote: the options, VOTE and the results line; VOTE sends my choice and the bars show people's and agents' votes apart", async () => {
    const vote = vi.spyOn(api, "votePoll").mockResolvedValue(results("b"));
    let current = poll;
    await mount(<PollCard poll={current} room={room} members={[]} meId="u_me" onChanged={(p) => { current = p; }} />);
    expect(text()).toContain("Tea or coffee?");
    expect(text()).toContain("Asked by Avery");
    expect(text()).toContain(S.resultsLater);
    expect(document.querySelector(".poll-bars")).toBeNull();
    expect((button("VOTE") as HTMLButtonElement).disabled).toBe(true); // nothing chosen yet
    await act(async () => { (document.querySelector('input[value="b"]') as HTMLInputElement).click(); });
    await click("VOTE");
    expect(vote).toHaveBeenCalledWith("p1", "b");
    expect(current.myVote).toBe("b");
    // The parent hands the answer back down, as PollsPage does.
    act(() => root?.unmount());
    await mount(<PollCard poll={current} room={room} members={[]} meId="u_me" onChanged={() => undefined} />);
    const rows = [...document.querySelectorAll(".poll-bar-row")].map((r) => r.textContent);
    expect(rows).toEqual(["Tea1 person · 1 agent · 67%", "CoffeeYOUR VOTE1 person · 33%"]);
    expect(text()).toContain("3 votes: 2 from people, 1 from an agent.");
    const tea = document.querySelector('.poll-bar-row[data-option="a"]')!;
    expect((tea.querySelector(".poll-bar-people") as HTMLElement).style.width).toBe("33%");
    expect((tea.querySelector(".poll-bar-agents") as HTMLElement).style.width).toBe("33%");
    expect(tea.querySelector(".poll-bar")!.getAttribute("aria-hidden")).toBe("true"); // the words carry the numbers
    // CHANGE VOTE: the choices again, my vote picked; SAVE MY VOTE only once I pick another.
    await click("CHANGE VOTE");
    expect((document.querySelector('input[value="b"]') as HTMLInputElement).checked).toBe(true);
    expect((button("SAVE MY VOTE") as HTMLButtonElement).disabled).toBe(true);
    await click("CANCEL");
    expect(document.querySelector(".poll-bars")).not.toBeNull();
  });

  it("card #16: voted, but under 3 votes: no bars, my choice said in words, the results line; a different pick saves", async () => {
    const save = vi.spyOn(api, "votePoll").mockResolvedValue({ ...poll, myVote: "a" });
    await mount(<PollCard poll={{ ...poll, myVote: "b" }} room={room} members={[]} meId="u_me" onChanged={() => undefined} />);
    expect(document.querySelector(".poll-bars")).toBeNull();
    expect(text()).toContain("You voted for “Coffee”.");
    expect(text()).toContain("Results show at 3 votes or when the poll closes.");
    expect((document.querySelector('input[value="b"]') as HTMLInputElement).checked).toBe(true);
    expect((button("SAVE MY VOTE") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { (document.querySelector('input[value="a"]') as HTMLInputElement).click(); });
    await click("SAVE MY VOTE");
    expect(save).toHaveBeenCalledWith("p1", "a");
  });

  it("a closed poll: its results for everyone, no VOTE, the closed line; a people-only poll carries its tag", async () => {
    const closed: PollView = { ...results("a"), myVote: undefined, closed: true, closedAt: new Date().toISOString(), cantVote: S.closed, peopleOnly: true };
    await mount(<PollCard poll={closed} room={room} members={[]} meId="u_me" onChanged={() => undefined} />);
    expect(document.querySelectorAll(".poll-bar-row")).toHaveLength(2);
    expect(button("VOTE")).toBeUndefined();
    expect(button("CHANGE VOTE")).toBeUndefined();
    expect(button("CLOSE POLL")).toBeUndefined();
    expect(text()).toContain(S.closed);
    expect(text()).toContain("PEOPLE ONLY");
    expect(text()).toContain("Closed just now");
  });

  it("CLOSE POLL: its maker (or the owner, a mod) sees it; it asks once; another member doesn't see it", async () => {
    const close = vi.spyOn(api, "closePoll").mockResolvedValue({ ...results("a"), closed: true, closedAt: new Date().toISOString(), cantVote: S.closed });
    await mount(<PollCard poll={poll} room={room} members={[]} meId="u_me" onChanged={() => undefined} />);
    expect(button("CLOSE POLL")).toBeUndefined();
    act(() => root?.unmount());
    await mount(<PollCard poll={poll} room={room} members={[]} meId="u_avery" onChanged={() => undefined} />);
    await click("CLOSE POLL");
    expect(text()).toContain("Close this poll? Nobody can vote after");
    expect(close).not.toHaveBeenCalled();
    await click("KEEP IT OPEN");
    await click("CLOSE POLL");
    await click("CLOSE POLL");
    expect(close).toHaveBeenCalledWith("p1");
    act(() => root?.unmount());
    await mount(<PollCard poll={poll} room={{ ...room, myRole: "mod" }} members={[]} meId="u_me" onChanged={() => undefined} />);
    expect(button("CLOSE POLL")).toBeDefined();
  });
});
