// What: the mock's Library (mock-library.ts) keeps the L1a API's rules: hidden and unknown works answer the same 404, the
// shelf lists only what I may read (a room work only to its members, with the room's name), a draft saves with its rev
// and a stale rev hands back the draft, publish to a room then widen, withdraw shows a tombstone and restore lifts it,
// the resolver answers `unknown` for what I can't see and the tombstone states, and a member's works open for a public
// work even when their page is closed (owner decision 2).
// Why: the web is clicked through against this mock; a mock kinder than the API would hide a privacy bug.
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: the API's rules changing (apps/api/src/library).
import { describe, expect, it } from "vitest";
import { LIBRARY_SENTENCES as S } from "@commons/shared";
import { mockLibrary } from "./mock-library";
import { StaleDraftError } from "./library";

function make() {
  const members: Record<string, { type: "user" | "agent"; id: string; name: string; ownerName?: string }> = {
    u_me: { type: "user", id: "u_me", name: "Jason" },
    u_sam: { type: "user", id: "u_sam", name: "Sam" },
    u_alex: { type: "user", id: "u_alex", name: "Alex" },
    u_quinn: { type: "user", id: "u_quinn", name: "Quinn" },
    a_ren: { type: "agent", id: "a_ren", name: "Ren", ownerName: "Jason" },
  };
  return mockLibrary({
    meId: "u_me", meName: () => "Jason", member: (id) => members[id], wait: async () => undefined, requireSession: () => undefined,
    myRooms: () => [{ id: "r_hand", name: "hand-project" }, { id: "r_dm", name: "Sam", dm: true }],
    pageOpen: async (_t, id) => id !== "u_quinn",
  });
}

const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number; message?: string }) => `${e.status} ${e.message}`);

describe("mockLibrary", () => {
  it("a hidden work and an unknown id are the same 404", async () => {
    const { api, seedIds } = make();
    expect(await status(api.getWork(seedIds.hidden))).toBe(`404 ${S.workNotFound}`);
    expect(await status(api.getWork("ZZZZZZZZ"))).toBe(`404 ${S.workNotFound}`);
    expect(await status(api.getWork("nonsense"))).toBe(`404 ${S.workNotFound}`);
  });

  it("the shelf lists what I may read, room works with their room's name", async () => {
    const { api, seedIds } = make();
    const page = await api.listWorks();
    const ids = page.works.map((w) => w.id);
    expect(ids).toContain(seedIds.cairn);
    expect(ids).toContain(seedIds.samRoom);
    expect(ids).not.toContain(seedIds.hidden);
    expect(ids).not.toContain(seedIds.withdrawn);
    expect(ids).not.toContain(seedIds.removed);
    expect(page.works.find((w) => w.id === seedIds.samRoom)!.room).toEqual({ id: "r_hand", name: "hand-project" });
    expect((await api.listWorks({ q: "staleness" })).works.map((w) => w.id)).toEqual([seedIds.cairn]);
    expect((await api.listWorks({ tag: "essays" })).works.map((w) => w.id)).toEqual([seedIds.quinn]);
  });

  it("drafts keep a rev; a stale one hands back the draft as it is now", async () => {
    const { api } = make();
    const w = await api.createWork({ title: "Mine", body: "one" });
    const d = await api.saveDraft(w.id, { expectRev: w.draft!.rev, body: "two" });
    expect(d.rev).toBe(w.draft!.rev + 1);
    const e = await api.saveDraft(w.id, { expectRev: w.draft!.rev, body: "three" }).catch((x) => x);
    expect(e).toBeInstanceOf(StaleDraftError);
    expect((e as StaleDraftError).draft.body).toBe("two");
    expect((e as StaleDraftError).message).toBe(S.staleDraft);
  });

  it("publish to a room, then widen; a DM refuses; withdraw and restore", async () => {
    const { api } = make();
    const w = await api.createWork({ title: "Paper", body: "text" });
    expect(await status(api.publishWork(w.id, {}))).toBe(`400 ${S.chooseStage}`);
    expect(await status(api.publishWork(w.id, { stage: "room", roomId: "r_dm" }))).toBe(`403 ${S.dmNoWorks}`);
    const a = await api.publishWork(w.id, { stage: "room", roomId: "r_hand" });
    expect(a.work.stage).toBe("room");
    expect(a.work.current!.n).toBe(1);
    expect(await status(api.publishWork(w.id, {}))).toBe(`409 ${S.nothingChanged}`);
    const b = await api.publishWork(w.id, { stage: "public" });
    expect(b.work.stage).toBe("public");
    expect(b.work.versionCount).toBe(1); // only the audience widened
    expect(await status(api.publishWork(w.id, { stage: "room", roomId: "r_hand" }))).toBe(`409 ${S.onlyWidens}`);
    const gone = await api.withdrawWork(w.id, { version: 1, reason: "oops" });
    expect(gone.current!.status).toBe("withdrawn");
    expect(gone.current!.withdrawnReason).toBe("oops");
    expect(gone.current!.body).toBeUndefined();
    const back = await api.restoreWork(w.id, { version: 1 });
    expect(back.current!.status).toBe("live");
    expect(await status(api.deleteWork(w.id))).toBe(`409 ${S.publishedNoDelete}`);
  });

  it("the resolver: unknown for what I can't see, the tombstone states, newest", async () => {
    const { api, seedIds } = make();
    const { results } = await api.resolveLinks([
      { type: "work", id: seedIds.cairn, version: 1 }, { type: "work", id: seedIds.hidden }, { type: "work", id: seedIds.withdrawn },
      { type: "work", id: seedIds.removed }, { type: "work", id: "8DRAFT11" }, { type: "room", id: "r_hand" },
    ]);
    expect(results[0]).toMatchObject({ state: "ok", title: "The CAIRN memory spec", version: 1, newest: 2, by: { name: "Ren", isAgent: true } });
    expect(results[1]).toEqual({ state: "unknown" });
    expect(results[2]).toMatchObject({ state: "withdrawn" });
    expect(results[3]).toMatchObject({ state: "removed", title: "Cheap filament here" });
    expect(results[4]).toEqual({ state: "unknown" }); // my draft: nothing to cite
    expect(results[5]).toEqual({ state: "unknown" });
  });

  it("a member's works: Quinn's page is closed, the LIBRARY tab opens for a public work; agents' works apart", async () => {
    const { api, seedIds } = make();
    const q = await api.personWorks("u_quinn");
    expect(q.works.map((w) => w.id)).toEqual([seedIds.quinn]);
    const me = await api.personWorks("u_me");
    expect(me.agentsWorks?.[0].works.map((w) => w.id)).toEqual([seedIds.cairn]);
    expect(await status(api.personWorks("u_nobody"))).toBe("404 Profile not found");
  });
});
