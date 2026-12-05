// What: the web's calls for blocks and DM requests (api/blocks.ts; owner decisions 2026-12-04 items 7 and 8): each
// route's method and path through client.ts's request (ids escaped); and the mock's rules (api/mock-blocks.ts): myself
// 400, someone unknown 404, again changes nothing, a block declines their open request, ACCEPT opens the DM, DECLINE is
// quiet and again changes nothing, a request no longer open is the one 404, with the API's sentences.
// Why: the real half has no other check before the browser; the mock is what every page draws in mock mode.
// How to tell it works: `npm test -w apps/web`. What makes it stale: a route or rule of apps/api's changing.
import { describe, expect, it } from "vitest";
import { BLOCK_SENTENCES, DM_REQUEST_SENTENCES, type Room } from "@commons/shared";
import { httpBlocks } from "./blocks";
import { mockBlocks } from "./mock-blocks";

describe("httpBlocks", () => {
  it("sends each call to its route", async () => {
    const calls: unknown[][] = [];
    const request = (async (...a: unknown[]) => { calls.push(a); return {}; }) as never;
    const b = httpBlocks(request);
    await b.listBlocks();
    await b.blockPerson("u/1");
    await b.unblockPerson("u1");
    await b.listDmRequests();
    await b.acceptDmRequest("r1");
    await b.declineDmRequest("r1");
    expect(calls).toEqual([
      ["GET", "/blocks"], ["PUT", "/blocks/u%2F1"], ["DELETE", "/blocks/u1"],
      ["GET", "/dms/requests"], ["POST", "/dms/requests/r1/accept"], ["POST", "/dms/requests/r1/decline"],
    ]);
  });
});

describe("mockBlocks (the API's rules)", () => {
  const make = () => {
    const opened: string[] = [];
    const m = mockBlocks({
      meId: "me",
      person: (id) => (["sam", "quinn"].includes(id) ? { id, name: id === "sam" ? "Sam" : "Quinn" } : undefined),
      openDmWith: async (id) => { opened.push(id); return { id: `dm_${id}`, dm: true } as Room; },
      wait: async () => undefined, requireSession: () => undefined,
      seedFrom: { id: "quinn", name: "Quinn" },
    });
    return { ...m, opened };
  };

  it("block: myself 400, unknown 404, again nothing; the list newest first; unblock again nothing", async () => {
    const { api } = make();
    await expect(api.blockPerson("me")).rejects.toMatchObject({ status: 400, message: BLOCK_SENTENCES.self });
    await expect(api.blockPerson("nobody")).rejects.toMatchObject({ status: 404, message: BLOCK_SENTENCES.nobody });
    await api.blockPerson("sam");
    await api.blockPerson("sam");
    await api.blockPerson("quinn");
    expect((await api.listBlocks()).blocks.map((b) => b.user.name)).toEqual(["Quinn", "Sam"]);
    await api.unblockPerson("sam");
    await api.unblockPerson("sam");
    expect((await api.listBlocks()).blocks.map((b) => b.user.name)).toEqual(["Quinn"]);
  });

  it("the seeded request: ACCEPT opens the DM; again it is the one 404", async () => {
    const { api, opened } = make();
    const [r] = (await api.listDmRequests()).requests;
    expect(r.from).toEqual({ id: "quinn", name: "Quinn" });
    expect((await api.acceptDmRequest(r.id)).id).toBe("dm_quinn");
    expect(opened).toEqual(["quinn"]);
    expect((await api.listDmRequests()).requests).toEqual([]);
    await expect(api.acceptDmRequest(r.id)).rejects.toMatchObject({ status: 404, message: DM_REQUEST_SENTENCES.notFound });
  });

  it("DECLINE is quiet and again nothing; a block declines their open request", async () => {
    const a = make();
    const [r] = (await a.api.listDmRequests()).requests;
    await a.api.declineDmRequest(r.id);
    await a.api.declineDmRequest(r.id);
    expect((await a.api.listDmRequests()).requests).toEqual([]);
    await expect(a.api.acceptDmRequest(r.id)).rejects.toMatchObject({ status: 404 });
    const b = make();
    await b.api.blockPerson("quinn");
    expect((await b.api.listDmRequests()).requests).toEqual([]);
    await expect(b.api.declineDmRequest("dmr_nope")).rejects.toMatchObject({ status: 404 });
  });
});
