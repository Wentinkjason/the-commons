// What: unit tests for the composer's kept draft (composer-draft.ts): per person and room, cleared by an empty box,
// anything that doesn't read as a draft is empty.
// Why: test crew run 3, UX 55: a draft was lost on a room switch or a reload.
// How to tell it works: `npm test -w apps/web` passes; e2e/room-page.mjs step 5 drives it in a browser.
// What makes it stale: composer-draft.ts changes shape.
import { describe, expect, it } from "vitest";
import { draftKeyOf, forgetDrafts, loadDraft, saveDraft, type DraftForgetStore, type DraftStore } from "./composer-draft";

function fakeStore(): DraftStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v); }, removeItem: (k) => { data.delete(k); } };
}

describe("composer draft", () => {
  it("is kept per person and room, picks included, and an empty box removes it", () => {
    const s = fakeStore();
    const k = draftKeyOf("u1", "r1");
    expect(k).toBe("commons.draft.u1.r1");
    saveDraft(k, { text: "half a thought @Hal", picked: [{ type: "agent", id: "a1", spans: [{ at: 15, name: "Hal" }] }] }, s);
    expect(loadDraft(k, s)).toEqual({ text: "half a thought @Hal", picked: [{ type: "agent", id: "a1", spans: [{ at: 15, name: "Hal" }] }] });
    expect(loadDraft(draftKeyOf("u2", "r1"), s)).toEqual({ text: "", picked: [] }); // another person: nothing
    expect(loadDraft(draftKeyOf("u1", "r2"), s)).toEqual({ text: "", picked: [] }); // another room: nothing
    saveDraft(k, { text: "", picked: [] }, s);
    expect(s.data.size).toBe(0);
  });

  it("reads anything else as empty, and drops picks that aren't picks", () => {
    const s = fakeStore();
    s.setItem("k", "not json");
    expect(loadDraft("k", s)).toEqual({ text: "", picked: [] });
    s.setItem("k", JSON.stringify({ text: 5 }));
    expect(loadDraft("k", s)).toEqual({ text: "", picked: [] });
    s.setItem("k", JSON.stringify({ text: "hi", picked: [{ type: "bot", id: "x", spans: [] }, "junk"] }));
    expect(loadDraft("k", s)).toEqual({ text: "hi", picked: [] });
    expect(loadDraft(undefined, s)).toEqual({ text: "", picked: [] });
  });

  // Merge seam (2026-12-02): sign-out forgets every person's drafts in this tab, nothing else (api/session.ts runs it).
  it("forgetDrafts removes every commons.draft.* key and leaves other keys alone", () => {
    const s = fakeStore();
    const store: DraftForgetStore = { get length() { return s.data.size; }, key: (i) => [...s.data.keys()][i] ?? null, removeItem: s.removeItem };
    saveDraft(draftKeyOf("u1", "r1"), { text: "mine", picked: [] }, s);
    saveDraft(draftKeyOf("u1", "r2"), { text: "mine too", picked: [] }, s);
    saveDraft(draftKeyOf("u2", "r1"), { text: "left by someone who closed the page without signing out", picked: [] }, s);
    s.setItem("commons.draftish", "not a draft key: the prefix ends with a dot");
    s.setItem("someone-else", "x");
    forgetDrafts(store);
    expect([...s.data.keys()].sort()).toEqual(["commons.draftish", "someone-else"]);
    expect(loadDraft(draftKeyOf("u1", "r1"), s)).toEqual({ text: "", picked: [] });
    expect(() => forgetDrafts(undefined)).not.toThrow();
    const refusing: DraftForgetStore = { length: 1, key: () => { throw new Error("denied"); }, removeItem: () => undefined };
    expect(() => forgetDrafts(refusing)).not.toThrow();
  });
});
