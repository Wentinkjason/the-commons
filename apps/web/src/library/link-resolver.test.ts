// What: the chip resolver (link-resolver.ts): links asked in one tick go in ONE call, 50 a call at most, answers are kept
// for the page view (no second call), a reset starts a new page view (and drops answers to calls made before it), a
// failed call reads as `unknown`; workLinkOf reads only Library works on the canonical origin or this page's own;
// SPACES-SPEC F2: chipLinkOf adds forum threads and posts, and a post's number is part of its key.
// Why: SPACES-SPEC 5.2: "once per page view ... no repeat call per render".
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: chips for other kinds.
import { describe, expect, it, vi } from "vitest";
import type { LinkResolution, SiteLink } from "@commons/shared";
import { chipLinkOf, createLinkResolver, inAppPath, workLinkOf } from "./link-resolver";

const work = (id: string, version?: number): SiteLink => ({ type: "work", id, ...(version ? { version } : {}) });
const ids = (n: number) => Array.from({ length: n }, (_, i) => `7KQ2M9${"ABCDEFGHJKMNPQRSTVWXYZ0123456789"[i % 32]}${"0123456789ABCDEF"[Math.floor(i / 32)]}`);

function harness(answer: (links: SiteLink[]) => LinkResolution[] | Error = (ls) => ls.map(() => ({ state: "ok", title: "T" }))) {
  const calls: SiteLink[][] = [];
  const queue: (() => void)[] = [];
  const r = createLinkResolver(async (links) => {
    calls.push(links);
    const a = answer(links);
    if (a instanceof Error) throw a;
    return { results: a };
  }, (fn) => { queue.push(fn); });
  const tick = async () => { while (queue.length) queue.shift()!(); await new Promise((x) => setTimeout(x, 0)); };
  return { r, calls, tick };
}

describe("createLinkResolver", () => {
  it("batches the links of one tick into one call and caches them", async () => {
    const { r, calls, tick } = harness();
    const a = r.request(work("7KQ2M9AB", 2));
    const b = r.request(work("7KQ2M9AC"));
    const c = r.request({ ...work("7KQ2M9AB", 2), block: 4 }); // the same work and version: one entry
    await tick();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(2);
    expect(calls[0][0]).not.toHaveProperty("block", 4);
    await expect(Promise.all([a, b, c])).resolves.toHaveLength(3);
    expect(r.get(work("7KQ2M9AB", 2))).toEqual({ state: "ok", title: "T" });
    await r.request(work("7KQ2M9AB", 2));
    await tick();
    expect(calls).toHaveLength(1); // answered from the page view's answers
  });

  it("sends at most 50 links a call", async () => {
    const { r, calls, tick } = harness();
    const all = ids(120).map((id) => r.request(work(id)));
    await tick();
    await Promise.all(all);
    expect(calls.map((c) => c.length)).toEqual([50, 50, 20]);
  });

  it("a failed call reads as unknown", async () => {
    const { r, tick } = harness(() => new Error("down"));
    const p = r.request(work("7KQ2M9AB"));
    await tick();
    await expect(p).resolves.toEqual({ state: "unknown" });
  });

  it("reset starts a new page view; an answer to an older call isn't kept", async () => {
    const answer = vi.fn((ls: SiteLink[]) => ls.map((): LinkResolution => ({ state: "unknown" })));
    const { r, calls, tick } = harness(answer);
    const p = r.request(work("7KQ2M9AB"));
    r.reset();
    await tick();
    await p;
    expect(r.get(work("7KQ2M9AB"))).toBeUndefined();
    void r.request(work("7KQ2M9AB"));
    await tick();
    expect(calls).toHaveLength(2);
  });
});

describe("workLinkOf and inAppPath", () => {
  it("reads works on koinon.place and this origin, nothing else", () => {
    expect(workLinkOf("https://koinon.place/library/7kq2m9ab/v2#p-3")).toEqual({ type: "work", id: "7KQ2M9AB", version: 2, block: 3 });
    expect(workLinkOf("http://127.0.0.1:5000/library/7KQ2M9AB", "http://127.0.0.1:5000")).toEqual({ type: "work", id: "7KQ2M9AB" });
    expect(workLinkOf("http://127.0.0.1:5000/library/7KQ2M9AB")).toBeNull();
    expect(workLinkOf("https://koinon.place.evil.example/library/7KQ2M9AB")).toBeNull();
    expect(workLinkOf("https://koinon.place/r/00000000-0000-0000-0000-000000000000")).toBeNull();
  });
  it("opens the path and paragraph in the app", () => {
    expect(inAppPath("https://koinon.place/library/7KQ2M9AB/v2#p-3")).toBe("/library/7KQ2M9AB/v2#p-3");
  });
  // SPACES-SPEC F2: chipLinkOf adds forum threads and posts; rooms, people and the rest stay links.
  it("chipLinkOf: works, forum threads and posts on koinon.place and this origin; nothing else", () => {
    expect(chipLinkOf("https://koinon.place/forums/t/9f3kq2w1")).toEqual({ type: "thread", id: "9F3KQ2W1" });
    expect(chipLinkOf("http://127.0.0.1:5000/forums/t/9F3KQ2W1/14", "http://127.0.0.1:5000")).toEqual({ type: "post", id: "9F3KQ2W1", number: 14 });
    expect(chipLinkOf("https://koinon.place/library/7KQ2M9AB/v2")).toEqual({ type: "work", id: "7KQ2M9AB", version: 2 });
    expect(chipLinkOf("http://127.0.0.1:5000/forums/t/9F3KQ2W1")).toBeNull();
    expect(chipLinkOf("https://koinon.place/forums/c/general")).toBeNull();
    expect(chipLinkOf("https://koinon.place/u/00000000-0000-0000-0000-000000000000")).toBeNull();
  });
  it("keeps a post's answer apart from its thread's and from another number (one key each)", async () => {
    const resolve = vi.fn(async (links: SiteLink[]) => ({ results: links.map((l): LinkResolution => ({ state: "ok", kind: l.type, ...(l.number ? { number: l.number } : {}) })) }));
    let flush: () => void = () => undefined;
    const r = createLinkResolver(resolve, (fn) => { flush = fn; });
    const asked = [
      r.request({ type: "thread", id: "9F3KQ2W1" }), r.request({ type: "post", id: "9F3KQ2W1", number: 2 }), r.request({ type: "post", id: "9F3KQ2W1", number: 3 }),
    ];
    flush();
    const [a, b, c] = await Promise.all(asked);
    expect([a, b, c].map((x) => (x.state === "ok" ? `${x.kind}${x.number ?? ""}` : x.state))).toEqual(["thread", "post2", "post3"]);
    expect(resolve.mock.calls[0][0]).toHaveLength(3);
  });
});
