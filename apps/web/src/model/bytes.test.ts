// What: the model page's byte cache and its one-at-a-time fetch (model/bytes.ts): the 48 MiB LRU (least recently used
// dropped, a read refreshes, a removed build's files dropped at once) and LatestFetch (a superseded fetch is aborted
// and never resolves as the current one).
// Why: MODEL-DOCS-SPEC CAD1d's unit list: "superseded fetches are aborted", "the LRU, and a removed build's files
// leaving it on model.build.updated".
// How to tell it works: `npm test -w apps/web`. What makes it stale: the cache budget or the fetch rule changing.
import { describe, expect, it } from "vitest";
import { ByteCache, LatestFetch, MODEL_CACHE_BYTES, Superseded } from "./bytes";
import { emptyTimeline, removedBy, timelineReducer } from "./timeline";
import { ready, removed } from "./fixtures";

const buf = (n: number) => new ArrayBuffer(n);

describe("ByteCache (48 MiB, least recently used dropped)", () => {
  it("is 48 MiB by default and drops the least recently used past it; a read refreshes", () => {
    expect(MODEL_CACHE_BYTES).toBe(48 * 1024 * 1024);
    const c = new ByteCache(100);
    c.set("b1", "stl", buf(40));
    c.set("b2", "stl", buf(40));
    expect(c.get("b1", "stl")?.byteLength).toBe(40); // b1 now the most recent
    c.set("b3", "stl", buf(40)); // 120 > 100: b2 goes
    expect(c.has("b2", "stl")).toBe(false);
    expect(c.has("b1", "stl")).toBe(true);
    expect(c.has("b3", "stl")).toBe(true);
    expect(c.bytes).toBe(80);
    c.set("b4", "stl", buf(200)); // over the budget alone: not kept, nothing else lost
    expect(c.has("b4", "stl")).toBe(false);
    expect(c.bytes).toBe(80);
    c.set("b1", "stl", buf(10)); // replacing counts once
    expect(c.bytes).toBe(50);
  });

  it("a removed build's files leave it at once on model.build.updated", () => {
    const c = new ByteCache();
    c.set("b1", "stl", buf(10));
    c.set("b1", "glb", buf(10));
    c.set("b12", "stl", buf(10));
    const data = { docId: "d1", build: removed(1) };
    const gone = removedBy("model.build.updated", data);
    if (gone) c.dropBuild(gone);
    expect(c.has("b1", "stl")).toBe(false);
    expect(c.has("b1", "glb")).toBe(false);
    expect(c.has("b12", "stl")).toBe(true); // b1's prefix is "b1/", never "b12"
    expect(c.bytes).toBe(10);
    // The timeline marks the stub the same way.
    const s = timelineReducer(timelineReducer(emptyTimeline("d1"), { type: "loaded", items: [{ type: "build", build: ready(1) }] }), { type: "event", event: "model.build.updated", data });
    expect(s.builds[0].state).toBe("removed");
  });
});

describe("LatestFetch (superseded fetches are aborted)", () => {
  it("starting a fetch aborts the one in flight, whose answer never resolves as the current one", async () => {
    const f = new LatestFetch();
    const signals: AbortSignal[] = [];
    let release1!: (v: string) => void;
    const first = f.run((signal) => { signals.push(signal); return new Promise<string>((r) => { release1 = r; }); });
    const second = f.run(async (signal) => { signals.push(signal); return "two"; });
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);
    release1("one"); // a fetcher that ignores its signal still can't win
    await expect(first).rejects.toBeInstanceOf(Superseded);
    await expect(second).resolves.toBe("two");
  });

  it("a real error of the current fetch is its own; stop() aborts and supersedes", async () => {
    const f = new LatestFetch();
    await expect(f.run(async () => { throw new Error("File not found"); })).rejects.toThrow("File not found");
    let sig!: AbortSignal;
    const p = f.run((signal) => { sig = signal; return new Promise((_r, rej) => signal.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")))); });
    f.stop();
    expect(sig.aborted).toBe(true);
    await expect(p).rejects.toBeInstanceOf(Superseded);
  });
});
