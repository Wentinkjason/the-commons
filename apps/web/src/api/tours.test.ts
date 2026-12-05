// What: the web's tour calls (api/tours.ts): the real half's paths and methods, and the mock's rules (api/mock-tours.ts)
// with the API's sentences: the first ending is kept, a reset forgets them all, the endings outlive a reload of the mock
// (kept in this browser), 60 writes an hour then 429, nothing without a session.
// How to tell it works: `npm test -w apps/web -- api/tours`.
// What makes it stale: a route of the API's changing (apps/api accounts/tours.ts).
import { describe, expect, it } from "vitest";
import { TOUR_SENTENCES, TOUR_WRITES_PER_HOUR } from "@commons/shared";
import { httpTours } from "./tours";
import { MOCK_TOURS_KEY, mockTours } from "./mock-tours";
import { ApiRequestError } from "./errors";

const memoryStore = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); }, m };
};

describe("httpTours", () => {
  it("PATCH and DELETE /me/tours, answering the tours", async () => {
    const calls: unknown[][] = [];
    const t = httpTours(async <T,>(method: string, path: string, body?: unknown) => {
      calls.push([method, path, body]);
      return { tours: { home: { how: "done", at: "x" } } } as T;
    });
    expect(await t.markTours({ home: "done" })).toEqual({ home: { how: "done", at: "x" } });
    await t.resetTours();
    expect(calls).toEqual([["PATCH", "/me/tours", { home: "done" }], ["DELETE", "/me/tours", undefined]]);
  });
});

describe("mockTours (the API's rules)", () => {
  const make = (store = memoryStore(), now = () => Date.parse("2026-12-05T10:00:00Z"), signedIn = true) =>
    ({ store, t: mockTours({ store, now, wait: async () => {}, requireSession: () => { if (!signedIn) throw new ApiRequestError(401, "Sign in first."); } }) });

  it("the first ending is kept; a reset forgets them all", async () => {
    const { t } = make();
    expect(await t.markTours({ home: "done" })).toEqual({ home: { how: "done", at: "2026-12-05T10:00:00.000Z" } });
    expect((await t.markTours({ home: "skipped", room: "skipped" })).home?.how).toBe("done");
    expect(Object.keys(t.seen())).toEqual(["home", "room"]);
    expect(await t.resetTours()).toEqual({});
    expect(t.seen()).toEqual({});
  });

  it("the endings outlive a reload (a new mock on the same browser store)", async () => {
    const { store, t } = make();
    await t.markTours({ agents: "skipped" });
    expect(store.m.has(MOCK_TOURS_KEY)).toBe(true);
    expect(make(store).t.seen()).toEqual({ agents: { how: "skipped", at: "2026-12-05T10:00:00.000Z" } });
    await t.resetTours();
    expect(store.m.has(MOCK_TOURS_KEY)).toBe(false);
  });

  it("the API's refusals, in its words", async () => {
    const { t } = make();
    const said = async (body: unknown) => {
      try { await t.markTours(body as never); return "no refusal"; } catch (e) { return (e as ApiRequestError).message; }
    };
    expect(await said({})).toBe(TOUR_SENTENCES.pickOne);
    expect(await said({ lobby: "done" })).toBe("Unknown field: lobby");
    expect(await said({ home: "finished" })).toBe(TOUR_SENTENCES.badEnd);
    const out = make(memoryStore(), undefined, false).t;
    await expect(out.markTours({ home: "done" })).rejects.toMatchObject({ status: 401 });
  });

  it("60 writes an hour, then 429; the next hour works", async () => {
    let clock = Date.parse("2026-12-05T10:00:00Z");
    const { t } = make(memoryStore(), () => clock);
    for (let i = 0; i < TOUR_WRITES_PER_HOUR; i++) await (i % 2 ? t.resetTours() : t.markTours({ home: "done" }));
    await expect(t.markTours({ room: "done" })).rejects.toMatchObject({ status: 429, message: TOUR_SENTENCES.tooFast });
    clock += 60 * 60 * 1000 + 1;
    expect((await t.markTours({ room: "done" })).room?.how).toBe("done");
  });
});
