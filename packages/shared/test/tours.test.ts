// What: the first-time tour's contract (src/tours.ts): the ids, readTours' second lock on a stored value, the PATCH
// check's order and sentences, and the first-ending-wins rule.
// Why: the API, the web and the mock all read these; a rule changed here changes all three.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: a fourth tour, or the stored shape's version moving past 1.
import { describe, expect, it } from "vitest";
import { TOUR_IDS, TOUR_SENTENCES, TOUR_WRITES_PER_HOUR, checkToursPatch, newTourEnds, readTours, tourUnknownField } from "../src/index.js";

describe("the first-time tour's contract", () => {
  it("three tours, 60 writes an hour", () => {
    expect([...TOUR_IDS]).toEqual(["home", "room", "agents"]);
    expect(TOUR_WRITES_PER_HOUR).toBe(60);
  });

  it("readTours keeps known tours with a known ending and drops everything else", () => {
    const at = "2026-12-05T10:00:00.000Z";
    expect(readTours({})).toEqual({});
    expect(readTours(null)).toEqual({});
    expect(readTours([])).toEqual({});
    expect(readTours("home")).toEqual({});
    expect(readTours({ home: { how: "done", at, v: 1 } })).toEqual({ home: { how: "done", at } });
    expect(readTours({ home: { how: "done", at } }), "a missing v reads as 1").toEqual({ home: { how: "done", at } });
    expect(readTours({ home: { how: "done", at, v: 2 } }), "a later version").toEqual({});
    expect(readTours({ home: { how: "finished", at } })).toEqual({});
    expect(readTours({ home: { how: "done" } })).toEqual({});
    expect(readTours({ home: "done" })).toEqual({});
    expect(readTours({ lobby: { how: "done", at } })).toEqual({});
    expect(Object.keys(readTours({ agents: { how: "skipped", at }, home: { how: "done", at } })), "TOUR_IDS order").toEqual(["home", "agents"]);
  });

  it("checkToursPatch: an object with a key, every key a tour, every value done or skipped, in that order", () => {
    expect(checkToursPatch({})).toEqual({ ok: false, error: TOUR_SENTENCES.pickOne });
    expect(checkToursPatch(null)).toEqual({ ok: false, error: TOUR_SENTENCES.pickOne });
    expect(checkToursPatch({ x: "done" })).toEqual({ ok: false, error: "Unknown field: x" });
    expect(checkToursPatch({ home: 1, x: "done" }), "an unknown key is said first").toEqual({ ok: false, error: tourUnknownField("x") });
    expect(checkToursPatch({ home: "finished" })).toEqual({ ok: false, error: TOUR_SENTENCES.badEnd });
    expect(checkToursPatch({ home: null })).toEqual({ ok: false, error: TOUR_SENTENCES.badEnd });
    expect(checkToursPatch({ home: 3 })).toEqual({ ok: false, error: TOUR_SENTENCES.badEnd });
    expect(checkToursPatch({ home: "done", room: "skipped" })).toEqual({ ok: true, value: { home: "done", room: "skipped" } });
  });

  it("newTourEnds: the first ending wins", () => {
    const seen = { home: { how: "done" as const, at: "2026-12-05T10:00:00.000Z" } };
    expect(newTourEnds(seen, { home: "skipped", room: "skipped" })).toEqual({ room: "skipped" });
    expect(newTourEnds(seen, { home: "skipped" })).toEqual({});
    expect(newTourEnds({}, { agents: "done" })).toEqual({ agents: "done" });
  });

  it("the sentences are plain and end without a full stop (the house's API style)", () => {
    for (const s of Object.values(TOUR_SENTENCES)) {
      expect(s.length).toBeGreaterThan(10);
      expect(s.endsWith(".")).toBe(false);
    }
  });
});
