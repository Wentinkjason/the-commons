// What: unit tests for the composer's sends (composer-sends.ts): sends go out one after another in order, a failed send
// and the ones behind it come back into the box in front of what was typed since, picks moved with their text.
// Why: test crew run 3, bug 1: the composer wiped what was typed during a send and dropped a quick second Enter.
// How to tell it works: `npm test -w apps/web` passes. The browser half is e2e/room-page.mjs step 1.
// What makes it stale: composer-sends.ts changes shape, or the composer stops using it.
import { describe, expect, it } from "vitest";
import { mentionsToSend, type Picked } from "./mention-picks";
import { putBack, sendQueue, type Outgoing } from "./composer-sends";

const hal: Picked = { type: "agent", id: "a1", spans: [{ at: 3, name: "Hal" }] };
const out = (text: string, picked: Picked[] = []): Outgoing => ({ text, picked, body: text.trim() });

describe("putBack", () => {
  it("puts unsent sends back in order, each on its own line, before what was typed since, with no character lost", () => {
    const r = putBack([out(" first "), out("second")], { text: "now typing", picked: [] });
    expect(r.text).toBe(" first \nsecond\nnow typing");
  });

  it("moves each pick with its text, so the @Name still goes out as a mention", () => {
    const box: Picked = { type: "agent", id: "a1", spans: [{ at: 0, name: "Hal" }] };
    const r = putBack([out("hi @Hal there", [hal])], { text: "@Hal again", picked: [box] });
    expect(r.text).toBe("hi @Hal there\n@Hal again");
    expect(r.picked).toEqual([{ type: "agent", id: "a1", spans: [{ at: 3, name: "Hal" }, { at: 14, name: "Hal" }] }]);
    expect(mentionsToSend(r.text, r.picked, [{ type: "agent", id: "a1", name: "Hal" }])).toEqual([{ type: "agent", id: "a1" }]);
  });

  it("an empty box adds no trailing line", () => {
    expect(putBack([out("only")], { text: "", picked: [] }).text).toBe("only");
  });
});

describe("sendQueue", () => {
  const held = () => {
    const calls: { o: Outgoing; resolve: () => void; reject: (e: unknown) => void }[] = [];
    const run = (o: Outgoing) => new Promise<void>((resolve, reject) => { calls.push({ o, resolve, reject }); });
    return { calls, run };
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it("a second send waits for the first and then goes out, in order", async () => {
    const h = held();
    const q = sendQueue(h.run, () => { throw new Error("no failure expected"); });
    q.push(out("one"));
    q.push(out("two"));
    await tick();
    expect(h.calls.map((c) => c.o.body)).toEqual(["one"]);
    expect(q.pending).toBe(2);
    h.calls[0].resolve();
    await tick();
    expect(h.calls.map((c) => c.o.body)).toEqual(["one", "two"]);
    h.calls[1].resolve();
    await tick();
    expect(q.pending).toBe(0);
  });

  it("a failure hands back the failed send and every one behind it, and the queue goes on afterwards", async () => {
    const h = held();
    const failed: string[][] = [];
    const q = sendQueue(h.run, (unsent) => failed.push(unsent.map((u) => u.body)));
    q.push(out("one"));
    q.push(out("two"));
    q.push(out("three"));
    await tick();
    h.calls[0].reject(new Error("Slow down"));
    await tick();
    expect(failed).toEqual([["one", "two", "three"]]);
    expect(h.calls).toHaveLength(1); // two and three never went out
    q.push(out("four"));
    await tick();
    expect(h.calls.map((c) => c.o.body)).toEqual(["one", "four"]);
  });
});
