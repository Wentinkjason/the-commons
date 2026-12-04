// What: the model page's timeline reducer (model/timeline.ts): pages and events, late, reordered and duplicate events,
// a removed build, LIVE on and off with the "just arrived" bar, steps, and the selectors (final, latest, entries).
// Why: MODEL-DOCS-SPEC CAD1d's unit list names the reducer first; events arrive in any order and must never move a
// person's screen backwards or interrupt a scrub.
// How to tell it works: `npm test -w apps/web`. What makes it stale: the reducer's rules changing (CAD2 claims).
import { describe, expect, it } from "vitest";
import { emptyTimeline, entries, finalBuild, latestReady, removedBy, shownBuild, timelineReducer, type TimelineAction, type TimelineState } from "./timeline";
import { failed, item, jason, ready, removed, step, stepItem } from "./fixtures";

const ev = (event: string, data: unknown): TimelineAction => ({ type: "event", event, data });
const built = (b: ReturnType<typeof ready> | ReturnType<typeof failed>) => ev("model.build", { docId: b.docId, build: b });
const run = (s: TimelineState, ...a: TimelineAction[]) => a.reduce(timelineReducer, s);

describe("the model timeline (MODEL-DOCS-SPEC CAD1d)", () => {
  it("a page loads oldest to newest by number, steps by seq, newest on screen with LIVE on; uploading and other docs are left out", () => {
    const s = run(emptyTimeline("d1"), {
      type: "loaded",
      items: [item(ready(3)), stepItem(step("s1", 15)), item(ready(1)), item({ ...ready(4), state: "uploading" }), item(ready(2, {}, "other"))],
    });
    expect(s.builds.map((b) => b.number)).toEqual([1, 3]);
    expect(s.steps.map((x) => x.id)).toEqual(["s1"]);
    expect(s.shownId).toBe("b3");
    expect(s.live).toBe(true);
  });

  it("LIVE on: a new build goes on screen; a late older build does not take it; a repeat changes nothing", () => {
    let s = run(emptyTimeline("d1"), { type: "loaded", items: [item(ready(1))] });
    s = run(s, built(ready(3)));
    expect(s.shownId).toBe("b3");
    const late = run(s, built(ready(2)));
    expect(late.builds.map((b) => b.number)).toEqual([1, 2, 3]);
    expect(late.shownId).toBe("b3");
    expect(run(late, built(ready(2)))).toBe(late);
    expect(run(late, built(ready(3, { note: "a late copy with other words" })))).toBe(late);
  });

  it("LIVE off (scrubbing): the screen stays and the newest arrival is named for the bar; SHOW jumps to it and LIVE is on again", () => {
    let s = run(emptyTimeline("d1"), { type: "loaded", items: [item(ready(1)), item(ready(2))] });
    s = run(s, { type: "show", id: "b1" });
    expect(s.live).toBe(false);
    s = run(s, built(ready(3)));
    expect(s.shownId).toBe("b1");
    expect(s.arrivedId).toBe("b3");
    // An older build arriving late is not "just arrived".
    s = run(s, built(ready(0)));
    expect(s.arrivedId).toBe("b3");
    s = run(s, { type: "live", on: true });
    expect(s).toMatchObject({ shownId: "b3", live: true, arrivedId: undefined });
  });

  it("scrubbing to the arrived build clears the bar; LIVE off keeps the screen", () => {
    let s = run(emptyTimeline("d1"), { type: "loaded", items: [item(ready(1))] }, { type: "show", id: "b1" }, built(ready(2)));
    expect(s.arrivedId).toBe("b2");
    s = run(s, { type: "show", id: "b2" });
    expect(s.arrivedId).toBeUndefined();
    const off = run(s, { type: "live", on: false });
    expect(off).toBe(s); // already off
    expect(run(s, { type: "show", id: "nope" })).toBe(s);
  });

  it("a failed build goes on screen with LIVE on (the page dims the last mesh under its text)", () => {
    const s = run(emptyTimeline("d1"), { type: "loaded", items: [item(ready(1))] }, built(failed(2)));
    expect(shownBuild(s)?.state).toBe("failed");
    expect(latestReady(s)?.id).toBe("b1");
  });

  it("model.build.updated: a keep and a label apply; a removal is final (a late ready copy, a late keep or a re-read never bring it back)", () => {
    let s = run(emptyTimeline("d1"), { type: "loaded", items: [item(ready(1)), item(ready(2))] });
    s = run(s, ev("model.build.updated", { docId: "d1", build: ready(1, { kept: { at: "2026-12-03T12:01:00.000Z", by: jason, label: "v1" } }) }));
    expect(finalBuild(s)?.id).toBe("b1");
    s = run(s, ev("model.build.updated", { docId: "d1", build: removed(1) }));
    expect(s.builds[0].state).toBe("removed");
    expect(finalBuild(s)).toBeUndefined();
    expect(run(s, built(ready(1)))).toBe(s);
    expect(run(s, ev("model.build.updated", { docId: "d1", build: ready(1) }))).toBe(s);
    expect(run(s, { type: "loaded", items: [item(ready(1))] }).builds[0].state).toBe("removed");
    expect(removedBy("model.build.updated", { docId: "d1", build: removed(1) })).toBe("b1");
    expect(removedBy("model.build.updated", { docId: "d1", build: ready(1) })).toBeUndefined();
    expect(removedBy("model.build", { docId: "d1", build: removed(1) })).toBeUndefined();
  });

  it("an updated event that changes nothing is the same state; one for an unknown build adds it", () => {
    const s = run(emptyTimeline("d1"), { type: "loaded", items: [item(ready(1))] });
    expect(run(s, ev("model.build.updated", { docId: "d1", build: ready(1) }))).toBe(s);
    const added = run(s, ev("model.build.updated", { docId: "d1", build: ready(2, { kept: { at: "x", by: jason } }) }));
    expect(added.builds.map((b) => b.id)).toEqual(["b1", "b2"]);
    expect(added.shownId).toBe("b2");
  });

  it("the arrival bar goes when the arrived build is removed", () => {
    let s = run(emptyTimeline("d1"), { type: "loaded", items: [item(ready(1))] }, { type: "show", id: "b1" }, built(ready(2)));
    s = run(s, ev("model.build.updated", { docId: "d1", build: removed(2) }));
    expect(s.arrivedId).toBeUndefined();
  });

  it("steps: added once by id, in seq order, removed by model.step.removed; other docs' events change nothing", () => {
    let s = emptyTimeline("d1");
    s = run(s, ev("model.step", { docId: "d1", step: step("s2", 25) }), ev("model.step", { docId: "d1", step: step("s1", 15) }));
    expect(s.steps.map((x) => x.id)).toEqual(["s1", "s2"]);
    expect(run(s, ev("model.step", { docId: "d1", step: step("s1", 15) }))).toBe(s);
    expect(run(s, ev("model.step", { docId: "d2", step: step("s9", 5, "x", "d2") }))).toBe(s);
    expect(run(s, built(ready(1, {}, "d2")))).toBe(s);
    expect(run(s, ev("doc.updated", { id: "d1" }))).toBe(s);
    s = run(s, ev("model.step.removed", { docId: "d1", stepId: "s1" }));
    expect(s.steps.map((x) => x.id)).toEqual(["s2"]);
  });

  it("entries put builds and steps in one timeline order", () => {
    const s = run(emptyTimeline("d1"), { type: "loaded", items: [item(ready(2)), stepItem(step("s1", 15)), item(ready(1))] });
    expect(entries(s).map((e) => (e.type === "build" ? `b${e.build.number}` : e.step.id))).toEqual(["b1", "s1", "b2"]);
  });

  it("an uploading build in an event is never shown", () => {
    const s = emptyTimeline("d1");
    expect(run(s, built({ ...ready(1), state: "uploading" }))).toBe(s);
  });
});
