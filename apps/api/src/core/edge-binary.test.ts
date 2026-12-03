// What: findUnstorable (core/edge.ts) skips binary values (Buffer, typed arrays) instead of walking them key by key.
// Why: uploads spec F0 measured Object.entries on a 512 KiB Buffer at 511 ms and 75 MB of heap; once any route hands
// the edge a Buffer (uploads, F1), the text walk would otherwise stall every such request.
// Works when: both binary values are skipped in under 5 ms, and a NUL string beside one is still found.
// Stale when: a binary value can carry text the database stores (then it needs its own check), or the walk changes shape.
import { describe, expect, it } from "vitest";
import { findUnstorable } from "./edge.js";

const NUL_REASON = "Text can't contain the NUL character (U+0000)";

describe("findUnstorable and binary values (uploads F0)", () => {
  it("skips a 512 KiB Buffer in under 5 ms", () => {
    const buf = Buffer.alloc(512 * 1024, 0); // all NUL bytes: would be found if read as text
    findUnstorable({ warm: "up" });
    const t0 = performance.now();
    expect(findUnstorable({ file: buf })).toBeNull();
    expect(performance.now() - t0).toBeLessThan(5);
  });

  it("skips a 512 KiB Uint8Array in under 5 ms", () => {
    const bytes = new Uint8Array(512 * 1024);
    const t0 = performance.now();
    expect(findUnstorable([bytes])).toBeNull();
    expect(performance.now() - t0).toBeLessThan(5);
  });

  it("still finds a NUL in a string next to a Buffer or a Uint8Array", () => {
    const buf = Buffer.alloc(512 * 1024);
    expect(findUnstorable({ file: buf, name: "a\u0000b" })).toBe(NUL_REASON);
    expect(findUnstorable([new Uint8Array(16), "x\u0000"])).toBe(NUL_REASON);
    expect(findUnstorable({ ["k\u0000"]: new Uint8Array(4) })).toBe(NUL_REASON);
  });
});
