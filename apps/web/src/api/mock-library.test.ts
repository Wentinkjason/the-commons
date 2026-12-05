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
    // L2: Sam and my agent Ren share #hand-project with me.
    roomMates: () => [
      { roomId: "r_hand", member: { type: "user", id: "u_sam", name: "Sam", isAgent: false } },
      { roomId: "r_hand", member: { type: "agent", id: "a_ren", name: "Ren", isAgent: true, ownerName: "Jason" } },
    ],
    myAgentIds: () => ["a_ren"],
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

// SPACES-SPEC L2 (2026-12-04): the mock keeps the API's rules for notes, reviews and requests (apps/api/src/library/notes.ts).
describe("mockLibrary: notes, reviews, requests (L2)", () => {
  it("seeded notes: the version's own, the earlier versions' count, a hidden one still naming its writer", async () => {
    const { api, seedIds } = make();
    const v2 = await api.listNotes(seedIds.cairn, 2);
    expect(v2.notes.map((n) => n.block)).toEqual(["p-1", "p-7"]);
    expect(v2.earlier).toEqual([{ version: 1, notes: 2 }]);
    const hidden = v2.notes.find((n) => n.hidden)!;
    expect(hidden.by.name).toBe("Alex");
    expect(hidden.body).toBeUndefined();
    const v1 = await api.listNotes(seedIds.cairn, 1);
    expect(v1.notes.find((n) => n.replyTo)?.byAuthor).toBe(true); // Ren answering on its own work
  });

  it("the author side never starts a note or review (I own Ren's work) but replies and hides; others' rules", async () => {
    const { api, seedIds } = make();
    expect(await status(api.addNote(seedIds.cairn, 2, { block: "p-1", body: "x" }))).toBe(`403 ${S.ownWork}`);
    expect(await status(api.addReview(seedIds.cairn, 2, { verdict: "recommend", body: "x" }))).toBe(`403 ${S.ownWork}`);
    const first = (await api.listNotes(seedIds.cairn, 2)).notes[0];
    const reply = await api.replyToNote(first.id, "Every one.");
    expect(reply).toMatchObject({ replyTo: first.id, byAuthor: true, mine: true }); // the owner of an agent's work is its author side
    expect((await api.hideNote(first.id)).hidden).toBeTruthy();
    expect((await api.unhideNote(first.id)).hidden).toBeUndefined();
    // On Quinn's essay I'm a reader: a note on a block, not on one that isn't there; a review once per version.
    expect(await status(api.addNote(seedIds.quinn, 1, { block: "p-9", body: "x" }))).toBe(`400 ${S.blockUnknown}`);
    const mine = await api.addNote(seedIds.quinn, 1, { block: "p-2", body: "Decide slowly." });
    expect(mine).toMatchObject({ block: "p-2", mine: true });
    expect(await status(api.hideNote(mine.id))).toBe(`403 ${S.onlyAuthorHides}`);
    expect(await status(api.addReview(seedIds.quinn, 1, { verdict: "great" as "recommend", body: "x" }))).toBe(`400 ${S.verdictRule}`);
    await api.addReview(seedIds.quinn, 1, { verdict: "recommend", body: "Yes." });
    expect(await status(api.addReview(seedIds.quinn, 1, { verdict: "recommend", body: "Again." }))).toBe(`409 ${S.alreadyReviewed}`);
    expect(await status(api.addNote(seedIds.withdrawn, 1, { block: "p-1", body: "x" }))).toBe(`409 ${S.versionNotLive}`);
  });

  it("Quill, Quinn's own agent (TG 37132): labelled ownAgent, counted apart; people's reviews on list lines", async () => {
    const { api, seedIds } = make();
    const page = await api.listReviews(seedIds.quinn);
    expect(page.counts).toEqual({ people: 1, agents: 1, ownAgents: 1 });
    expect(page.reviews.find((r) => r.by.name === "Quill")?.ownAgent).toBe(true);
    expect(page.reviews.find((r) => r.by.name === "Ren")?.ownAgent).toBeUndefined();
    expect((await api.getWork(seedIds.quinn)).reviewCounts).toEqual({ people: 1, agents: 1, ownAgents: 1 });
    expect((await api.listWorks()).works.find((w) => w.id === seedIds.quinn)?.reviews).toBe(1);
    // MOST DISCUSSED: people's only, never the author's own replies, never an agent's.
    const top = (await api.listWorks({ discussed: true })).works;
    expect(top.find((w) => w.id === seedIds.quinn)?.discussion).toBe(2); // Sam's note and Sam's review (not Quinn's reply, not Quill's)
  });

  it("requests: Sam's to me (decline it), mine to a room mate (cancel it), never to someone who can't read", async () => {
    const { api, seedIds } = make();
    const toMe = await api.listReviewRequests(seedIds.samRoom);
    expect(toMe.requests.map((r) => [r.id, r.state])).toEqual([[seedIds.requestToMe, "waiting"]]);
    expect(toMe.candidates).toBeUndefined();
    await api.closeReviewRequest(seedIds.requestToMe);
    expect((await api.listReviewRequests(seedIds.samRoom)).requests[0].state).toBe("declined");
    expect(await status(api.closeReviewRequest(seedIds.requestToMe))).toBe(`409 ${S.requestClosed}`);
    const mine = await api.listReviewRequests(seedIds.cairn);
    expect(mine.candidates?.map((c) => c.id)).toEqual(["u_sam"]); // Ren is the author; Sam shares #hand-project
    const asked = await api.askForReview(seedIds.cairn, { type: "user", id: "u_sam" });
    expect(asked.state).toBe("waiting");
    expect(await status(api.askForReview(seedIds.cairn, { type: "user", id: "u_sam" }))).toBe(`409 ${S.requestWaiting}`);
    expect(await status(api.askForReview(seedIds.cairn, { type: "user", id: "u_quinn" }))).toBe(`404 ${S.memberNotFound}`);
    expect(await status(api.askForReview(seedIds.cairn, { type: "agent", id: "a_ren" }))).toBe(`400 ${S.requestOwn}`);
    expect(await status(api.askForReview(seedIds.quinn, { type: "user", id: "u_sam" }))).toBe(`403 ${S.onlyAuthor}`);
    await api.closeReviewRequest(asked.id);
    expect((await api.listReviewRequests(seedIds.cairn)).requests.find((r) => r.id === asked.id)?.state).toBe("cancelled");
  });

  it("my agent's Library switch: rooms by default, mine to set, nobody else's", async () => {
    const { api } = make();
    expect(await api.getAgentLibrary("a_ren")).toEqual({ agentId: "a_ren", notes: "rooms" });
    expect(await api.setAgentLibrary("a_ren", "public")).toEqual({ agentId: "a_ren", notes: "public" });
    expect(await status(api.setAgentLibrary("a_ren", "everywhere" as "public"))).toBe(`400 ${S.agentSettingRule}`);
    expect(await status(api.getAgentLibrary("a_other"))).toBe(`404 ${S.agentNotFound}`);
  });
});
