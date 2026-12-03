// What: when a reaction plays (src/art/reaction-rules.ts, reactions.ts): my own move into a done column yes; someone
// else's move, a live event, a move that changed nothing, a move inside one column, a move between done columns and a
// card made in the done column no; where the card was before the move comes from the board's record over the
// dialog's possibly stale copy; the "Little celebrations" switch per person; reduced motion; one at a time (a
// second request while one plays is dropped, not queued); a slot with no art plays nothing; the layer's spot in the
// corner moves up past a comment box.
// Why: the thumbs-up thanks the person for what they did; playing it for someone else's work, twice, or under a
// device's ask for less motion would be wrong.
// How to tell it works: `npm test -w apps/web`. Stale when: a new trigger is added (add its yes and no cases here).
import { describe, expect, it } from "vitest";
import { celebrationsKey, celebrationsOn, columnBefore, reactionForCardChange, setCelebrations, type CardChange } from "./reaction-rules";
import { createReactionStore } from "./reactions";
import { placeReaction } from "./ReactionLayer";

const columns = [
  { id: "todo", done: false },
  { id: "doing", done: false },
  { id: "done", done: true },
  { id: "shipped", done: true },
];
const mine = (over: Partial<CardChange> = {}): CardChange => ({
  kind: "move", via: "my-answer", actorId: "me", meId: "me", fromColumnId: "doing", toColumnId: "done", columns, ...over,
});

describe("reactionForCardChange", () => {
  it("my own move into the done column: card-done", () => {
    expect(reactionForCardChange(mine())).toBe("card-done");
    expect(reactionForCardChange(mine({ fromColumnId: "todo" }))).toBe("card-done");
  });

  it("someone else's move: nothing", () => {
    expect(reactionForCardChange(mine({ actorId: "avery" }))).toBeUndefined();
  });

  it("a live event, even of my own move (its answer already played): nothing", () => {
    expect(reactionForCardChange(mine({ via: "live-event" }))).toBeUndefined();
    expect(reactionForCardChange(mine({ via: "live-event", actorId: "avery" }))).toBeUndefined();
  });

  it("a move that changed nothing, or a move inside one column (UP, DOWN, TOP, BOTTOM): nothing", () => {
    expect(reactionForCardChange(mine({ fromColumnId: "done", toColumnId: "done" }))).toBeUndefined();
    expect(reactionForCardChange(mine({ fromColumnId: "doing", toColumnId: "doing" }))).toBeUndefined();
  });

  it("a move between two done columns, or out of Done: nothing", () => {
    expect(reactionForCardChange(mine({ fromColumnId: "done", toColumnId: "shipped" }))).toBeUndefined();
    expect(reactionForCardChange(mine({ fromColumnId: "done", toColumnId: "doing" }))).toBeUndefined();
  });

  it("a card made in the done column, and other kinds of change: nothing", () => {
    expect(reactionForCardChange(mine({ kind: "create", fromColumnId: undefined }))).toBeUndefined();
    expect(reactionForCardChange(mine({ kind: "create" }))).toBeUndefined();
    for (const kind of ["edit", "assign", "archive"] as const) expect(reactionForCardChange(mine({ kind }))).toBeUndefined();
  });

  it("a move with no known starting column, or into a column the board does not list: nothing", () => {
    expect(reactionForCardChange(mine({ fromColumnId: undefined }))).toBeUndefined();
    expect(reactionForCardChange(mine({ toColumnId: "gone" }))).toBeUndefined();
  });
});

describe("columnBefore (where the card was before my move)", () => {
  const board = [{ id: "c4", columnId: "done" }, { id: "c5", columnId: "doing" }];

  it("takes the board's record over the dialog's copy, so a card someone else already moved to Done does not celebrate", () => {
    // The dialog still says Doing (it skipped the news while an edit was open); the board knows it is in Done.
    expect(columnBefore("c4", board, "doing")).toBe("done");
    expect(reactionForCardChange(mine({ fromColumnId: columnBefore("c4", board, "doing") }))).toBeUndefined();
  });

  it("agrees with the dialog when the board says the same, and falls back to it when the board has no such card", () => {
    expect(reactionForCardChange(mine({ fromColumnId: columnBefore("c5", board, "doing") }))).toBe("card-done");
    expect(columnBefore("c9", board, "doing")).toBe("doing");
    expect(columnBefore("c4", undefined, "doing")).toBe("doing");
    expect(columnBefore("c4", undefined, undefined)).toBeUndefined();
  });
});

/** A Storage stand-in. */
function memoryStore(refuse = false) {
  const m = new Map<string, string>();
  return {
    m,
    getItem: (k: string) => { if (refuse) throw new Error("refused"); return m.get(k) ?? null; },
    setItem: (k: string, v: string) => { if (refuse) throw new Error("refused"); m.set(k, v); },
    removeItem: (k: string) => { if (refuse) throw new Error("refused"); m.delete(k); },
  };
}

describe("Little celebrations", () => {
  it("is on by default, off when turned off, per person", () => {
    const s = memoryStore();
    expect(celebrationsOn(s, "u1")).toBe(true);
    setCelebrations(s, "u1", false);
    expect(s.m.get(celebrationsKey("u1"))).toBe("off");
    expect(celebrationsOn(s, "u1")).toBe(false);
    expect(celebrationsOn(s, "u2")).toBe(true);
    setCelebrations(s, "u1", true);
    expect(s.m.has(celebrationsKey("u1"))).toBe(false);
    expect(celebrationsOn(s, "u1")).toBe(true);
  });

  it("a refused or missing storage reads as on and throws nothing", () => {
    expect(celebrationsOn(memoryStore(true), "u1")).toBe(true);
    expect(celebrationsOn(undefined, "u1")).toBe(true);
    expect(() => setCelebrations(memoryStore(true), "u1", false)).not.toThrow();
  });
});

describe("the reaction store", () => {
  const make = (opts: { reduced?: boolean; store?: ReturnType<typeof memoryStore> } = {}) =>
    createReactionStore({ reducedMotion: () => !!opts.reduced, prefs: () => opts.store });

  it("plays one at a time: a second request while one plays is dropped, not queued", () => {
    const r = make();
    expect(r.play("card-done")).toBe(true);
    const first = r.current()!;
    expect(r.play("card-done")).toBe(false);
    expect(r.current()).toBe(first);
    r.finish(first.id);
    expect(r.current()).toBeUndefined(); // nothing was queued
    expect(r.play("card-done")).toBe(true);
  });

  it("plays nothing under reduced motion", () => {
    expect(make({ reduced: true }).play("card-done")).toBe(false);
  });

  it("plays nothing for a person who turned it off, and plays for another person on the same browser", () => {
    const store = memoryStore();
    setCelebrations(store, "u1", false);
    const r = make({ store });
    expect(r.play("card-done", { userId: "u1" })).toBe(false);
    expect(r.play("card-done", { userId: "u2" })).toBe(true);
  });

  it("a slot with no art yet plays nothing", () => {
    const r = make();
    for (const name of ["assigned-to-you", "comment-answered", "made-room", "made-board"] as const) expect(r.play(name)).toBe(false);
  });

  it("carries the registry's words, fuller words, or none when the page already says it", () => {
    const r = make();
    r.play("card-done");
    expect(r.current()!.words).toBe("Card moved to Done");
    r.finish(r.current()!.id);
    r.play("card-done", { words: "Card 4 moved to Shipped" });
    expect(r.current()!.words).toBe("Card 4 moved to Shipped");
    r.finish(r.current()!.id);
    r.play("card-done", { words: "Card 4 moved to Shipped", announce: false });
    expect(r.current()!.words).toBe("");
  });

  it("finishing an old play does not end the new one", () => {
    const r = make();
    r.play("card-done");
    const a = r.current()!.id;
    r.finish(a);
    r.play("card-done");
    r.finish(a);
    expect(r.current()).toBeDefined();
  });

  it("tells its listener when a play starts and ends", () => {
    const r = make();
    let calls = 0;
    const off = r.subscribe(() => calls++);
    r.play("card-done");
    r.finish(r.current()!.id);
    off();
    r.play("card-done");
    expect(calls).toBe(2);
  });
});

describe("the reaction's spot", () => {
  it("sits in the bottom right corner when nothing is there", () => {
    expect(placeReaction(120, 1440, 900, [])).toEqual({ right: 12, bottom: 12, size: 120 });
  });

  it("moves up past a comment box in the corner, and ignores the bell at the top", () => {
    const compose = { left: 300, right: 1440, top: 800, bottom: 900 };
    const bell = { left: 1380, right: 1420, top: 10, bottom: 50 };
    expect(placeReaction(120, 1440, 900, [compose, bell])).toEqual({ right: 12, bottom: 112, size: 120 });
  });

  it("does not play when there is no free spot", () => {
    expect(placeReaction(120, 390, 200, [{ left: 0, right: 390, top: 20, bottom: 200 }])).toBeUndefined();
  });
});
