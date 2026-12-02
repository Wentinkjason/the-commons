// What: tests for recheckSession (api/session.ts), the one-shot /me re-check a page without a live socket runs.
// Why: repair 2026-12-02 (verifier, low): /agents kept showing the first person's agents (and could make an agent
// under someone else's account with the first person's name on it) after a sign-out or another sign-in in a second
// tab. The page now re-checks on a 401 and when the tab comes back into view; these pin what the re-check does.
// How to tell it works: `npm test -w apps/web`. Stale when: /me stops answering 401 for a dead session, or sessions
// get a refresh flow.
import { describe, expect, it, vi } from "vitest";
import { ApiRequestError } from "./errors";
import { recheckSession } from "./session";

type Who = { id: string };

function harness(start: Who | undefined) {
  let me = start;
  const setMe = vi.fn((m: Who | undefined) => { me = m; });
  return { current: () => me, setMe, set: (m: Who | undefined) => { me = m; } };
}

describe("recheckSession", () => {
  it("a 401 signs out", async () => {
    const h = harness({ id: "a" });
    await recheckSession({ me: async () => { throw new ApiRequestError(401, "Not signed in"); } }, h.current, h.setMe);
    expect(h.setMe).toHaveBeenCalledWith(undefined);
    expect(h.current()).toBeUndefined();
  });

  it("someone else signed in elsewhere: they replace me (the page keys its data on me.id)", async () => {
    const h = harness({ id: "a" });
    await recheckSession({ me: async () => ({ id: "b" }) }, h.current, h.setMe);
    expect(h.current()).toEqual({ id: "b" });
  });

  it("a network error or a 5xx says nothing about the session: keep what we have", async () => {
    const h = harness({ id: "a" });
    await recheckSession({ me: async () => { throw new TypeError("Failed to fetch"); } }, h.current, h.setMe);
    await recheckSession({ me: async () => { throw new ApiRequestError(502, "Bad Gateway"); } }, h.current, h.setMe);
    expect(h.setMe).not.toHaveBeenCalled();
    expect(h.current()).toEqual({ id: "a" });
  });

  it("I signed in by hand while it was in flight: its late 401 (about the old cookie) is dropped", async () => {
    const h = harness({ id: "a" });
    let answer!: (e: unknown) => void;
    const pending = recheckSession({ me: () => new Promise<Who>((_, reject) => { answer = reject; }) }, h.current, h.setMe);
    h.set({ id: "c" }); // signIn in this tab
    answer(new ApiRequestError(401, "Not signed in"));
    await pending;
    expect(h.setMe).not.toHaveBeenCalled();
    expect(h.current()).toEqual({ id: "c" });
  });
});
