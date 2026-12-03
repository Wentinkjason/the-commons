// What: unit tests for the open room's pure merge rules (live/messages.ts): fold a page into the feed (no duplicates,
// server order, restart drops what sits before the page), reconcile a page with our copy (a delete sticks, the later
// edit keeps its text, newer live reactions stay), apply live edits / deletes / reactions, insert in (createdAt, id)
// order.
// Why: rounds 1-2 of the reconnect repair (2026-12-01) put contiguity guesses in here; round 3 moved WHEN a page joins
// or restarts the feed to live/room-feed.ts (room-feed.test.ts, room-feed.walk.test.ts) and kept only these rules.
// How to tell it works: `npm test -w apps/web` passes. Stale when: the merge rules in messages.ts change.
import { describe, expect, it } from "vitest";
import type { MessageView } from "@commons/shared";
import { applyEdit, applyReactions, foldPage, insertSorted, reconcile } from "./messages";

const author = { type: "user" as const, id: "u-a", name: "A", isAgent: false };
let clock = 0;
function msg(id: string, extra: Partial<MessageView> = {}): MessageView {
  clock += 1;
  return { id, roomId: "r1", author, body: `body ${id}`, createdAt: new Date(Date.UTC(2026, 11, 1, 0, 0, clock)).toISOString(), reactions: [], ...extra };
}
const ids = (ms: MessageView[]) => ms.map((m) => m.id);
const never = () => false;

describe("foldPage", () => {
  it("adds what the page has, in server order, with no duplicates", () => {
    const [m1, m2, m3, m4] = [msg("m1"), msg("m2"), msg("m3"), msg("m4")];
    expect(ids(foldPage([m1, m2], [m2, m3, m4], false, never))).toEqual(["m1", "m2", "m3", "m4"]);
  });

  it("keeps older history, join/leave lines and a message newer than the page", () => {
    const [m0, m1] = [msg("m0"), msg("m1")];
    const sys = msg("sys:member.joined:user:u-b:x", { body: "", system: { kind: "member.joined", actor: author } });
    const [m2, m3] = [msg("m2"), msg("m3")];
    expect(ids(foldPage([m0, m1, sys, m3], [m1, m2], false, never))).toEqual(["m0", "m1", sys.id, "m2", "m3"]);
  });

  it("a restart drops what sits before the page and keeps what came after it", () => {
    const [o1, o2, n1, n2, live] = [msg("o1"), msg("o2"), msg("n1"), msg("n2"), msg("live")];
    expect(ids(foldPage([o1, o2, live], [n1, n2], true, never))).toEqual(["n1", "n2", "live"]);
  });

  it("an empty page without a restart changes nothing", () => {
    const ours = [msg("m1")];
    expect(foldPage(ours, [], false, never)).toBe(ours);
  });

  it("takes the server's edits, deletes and reactions for messages it already had", () => {
    const m1 = msg("m1");
    const m2 = msg("m2");
    const m3 = msg("m3", { reactions: [{ emoji: "👍", count: 1, mine: false }] });
    const out = foldPage([m1, m2, m3], [
      { ...m1, body: "fixed typo", editedAt: "2026-12-01T01:00:00.000Z" },
      { ...m2, body: "", deleted: true, reactions: [] },
      { ...m3, reactions: [{ emoji: "👍", count: 2, mine: true }] },
    ], false, never);
    expect(out[0]).toMatchObject({ id: "m1", body: "fixed typo", editedAt: "2026-12-01T01:00:00.000Z" });
    expect(out[1]).toMatchObject({ id: "m2", body: "", deleted: true });
    expect(out[2].reactions).toEqual([{ emoji: "👍", count: 2, mine: true }]);
  });
});

describe("reconcile", () => {
  it("never undoes a delete or rolls back a newer edit", () => {
    const m1 = msg("m1");
    const m2 = msg("m2");
    expect(reconcile(m1, { ...m1, body: "", deleted: true }, false)).toMatchObject({ body: "", deleted: true, reactions: [] });
    const newer = { ...m2, body: "newest", editedAt: "2026-12-01T02:00:00.000Z" };
    expect(reconcile({ ...m2, body: "older", editedAt: "2026-12-01T01:00:00.000Z" }, newer, false))
      .toMatchObject({ body: "newest", editedAt: "2026-12-01T02:00:00.000Z" });
  });

  it("keeps our reactions only when the caller says they are newer than the page", () => {
    const ours = msg("m1", { reactions: [{ emoji: "🎉", count: 3, mine: true }] });
    const page = { ...ours, reactions: [{ emoji: "🎉", count: 2, mine: false }] };
    expect(reconcile(page, ours, true).reactions).toEqual([{ emoji: "🎉", count: 3, mine: true }]);
    expect(reconcile(page, ours, false).reactions).toEqual([{ emoji: "🎉", count: 2, mine: false }]);
  });
});

describe("live updates", () => {
  it("an edit applies unless ours is newer or deleted; a delete sticks", () => {
    const m = msg("m1");
    const edited = applyEdit(m, { ...m, body: "v2", editedAt: "2026-12-01T02:00:00.000Z" }, false);
    expect(edited).toMatchObject({ body: "v2", editedAt: "2026-12-01T02:00:00.000Z" });
    expect(applyEdit(edited, { ...m, body: "v1", editedAt: "2026-12-01T01:00:00.000Z" }, false).body).toBe("v2");
    const gone = applyEdit(edited, { ...m, body: "", deleted: true }, true);
    expect(gone).toMatchObject({ body: "", deleted: true, reactions: [] });
    expect(gone.editedAt).toBeUndefined();
    expect(applyEdit(gone, { ...m, body: "v3", editedAt: "2026-12-01T03:00:00.000Z" }, false)).toBe(gone);
    expect(applyReactions(gone, [{ emoji: "👍", count: 1, mine: true }])).toBe(gone);
  });

  it("PHASE3-SPEC B1: a hide (message.edited with `hidden`) takes the hidden view; a page from before never un-hides it", () => {
    const line = msg("s1", {
      body: "card #2 created", agentMentions: ["a-1"],
      system: { kind: "card.created", boardId: "b", cardId: "c", cardNumber: 2 },
    });
    const hiddenView: MessageView = { ...line, body: "(hidden by a mod)", system: { kind: "hidden" }, hidden: true };
    delete hiddenView.agentMentions;
    const hidden = applyEdit(line, hiddenView, false);
    expect(hidden).toEqual(hiddenView);
    expect(applyEdit(hidden, line, false)).toBe(hidden); // nothing un-hides it live
    expect(reconcile(line, hidden, false)).toEqual(hiddenView); // an older page still showing it
    expect(reconcile(hiddenView, line, false)).toEqual(hiddenView); // a page that says hidden wins
  });

  it("insertSorted puts a message at its (createdAt, id) place, once", () => {
    const [a, b, c] = [msg("a"), msg("b"), msg("c")];
    expect(ids(insertSorted([a, c], b))).toEqual(["a", "b", "c"]);
    const feed = [a, b];
    expect(insertSorted(feed, b)).toBe(feed);
    const tie = { ...b, id: "b2" };
    expect(ids(insertSorted([a, b, c], tie))).toEqual(["a", "b", "b2", "c"]);
  });
});
