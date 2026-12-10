// What: PHASE3-SPEC B1 on the web (live/system-lines.ts): what a stored system line says, drawn from its kind and ids
// only, with a name filled in only when the reader can load it (the member list today; boards, cards, columns and docs
// once their slices give the page a way to read them), "a card" / "a doc" otherwise; a hidden line; which lines are
// the feed's own (drawn) and which the server's (stored); and that a stored line never adds to a room's unread count.
// Why: the API stores ids and fixed words only (never a title or a column name), so the page must name things itself
// from what this reader may see, and must not count a line as something new to read.
// How to tell it works: `npm test -w apps/web`.
// Stale when: a new stored kind (SYSTEM_LINE_KINDS), or B2b-D3 handing the page board, card or doc names.
import { describe, expect, it } from "vitest";
import type { MessageView, StoredSystemLine } from "@commons/shared";
import { bumpUnread } from "./room-list-live";
import { countsAsUnread, isClientLine, isStoredLine, storedLineWords, type LineNames } from "./system-lines";

const O = { type: "user" as const, id: "u-o", name: "Owner", isAgent: false };
const B = "b-1";
const C = "c-1";
const card = { boardId: B, cardId: C, cardNumber: 12 };
const line = (system: StoredSystemLine | { kind: "hidden" }, extra: Partial<MessageView> = {}): MessageView => ({
  id: "s1", roomId: "r1", author: O, body: "fixed body", createdAt: "2026-12-02T10:00:00.000Z", system, ...extra,
});
const names: LineNames = {
  board: (id) => (id === B ? "Roadmap" : undefined),
  card: (id) => (id === C ? "Fix the hinge" : undefined),
  column: (id) => (id === "col-done" ? "Done" : undefined),
  doc: (id) => (id === "d-1" ? "Plan" : undefined),
  member: (ref) => (ref.id === "a-ren" ? "Ren" : undefined),
};

describe("stored system lines on the web (B1)", () => {
  it("each kind from its ids alone: 'a card' / 'a doc' when the reader can load no name", () => {
    const cases: [StoredSystemLine, string][] = [
      [{ kind: "board.created", boardId: B }, "made a Kanban board"],
      [{ kind: "card.created", ...card }, "added card #12"],
      [{ kind: "card.moved", ...card, fromColumnId: "col-todo", toColumnId: "col-done" }, "moved card #12"],
      [{ kind: "card.assigned", ...card, assignee: { type: "agent", id: "a-ren" } }, "assigned card #12 to a member"],
      [{ kind: "card.archived", ...card }, "archived card #12"],
      [{ kind: "card.edited", ...card }, "edited card #12"], // beta card #8 (2026-12-10)
      [{ kind: "card.commented", ...card }, "commented on card #12"],
      [{ kind: "doc.created", docId: "d-1" }, "made a doc"],
      [{ kind: "doc.deleted", docId: "d-1" }, "deleted a doc"],
      [{ kind: "doc.restored", docId: "d-1" }, "restored a doc"],
      [{ kind: "doc.edited", docId: "d-1", count: 3 }, "edited a doc (3 edits)"],
      [{ kind: "doc.edited", docId: "d-1", count: 1 }, "edited a doc (1 edit)"],
    ];
    for (const [s, words] of cases) expect(storedLineWords(line(s)), s.kind).toBe(words);
    // A card with no number reads "a card".
    expect(storedLineWords(line({ kind: "card.archived", boardId: B, cardId: C } as StoredSystemLine))).toBe("archived a card");
  });

  it("with the names this reader may load", () => {
    const cases: [StoredSystemLine, string][] = [
      [{ kind: "board.created", boardId: B }, 'made the Kanban board "Roadmap"'],
      [{ kind: "card.created", ...card }, 'added card #12 "Fix the hinge"'],
      [{ kind: "card.moved", ...card, fromColumnId: "col-todo", toColumnId: "col-done" }, 'moved card #12 "Fix the hinge" to Done'],
      [{ kind: "card.assigned", ...card, assignee: { type: "agent", id: "a-ren" } }, 'assigned card #12 "Fix the hinge" to Ren'],
      [{ kind: "doc.created", docId: "d-1" }, 'made the doc "Plan"'],
      [{ kind: "doc.edited", docId: "d-1", count: 2 }, 'edited the doc "Plan" (2 edits)'],
      [{ kind: "doc.created", docId: "d-2" }, "made a doc"], // a doc this reader can't load stays unnamed
      // Beta card #8 (2026-12-10): an edit and a comment name the card, never the text.
      [{ kind: "card.edited", ...card }, 'edited card #12 "Fix the hinge"'],
      [{ kind: "card.commented", ...card }, 'commented on card #12 "Fix the hinge"'],
      [{ kind: "card.archived", ...card }, 'archived card #12 "Fix the hinge"'],
    ];
    for (const [s, words] of cases) expect(storedLineWords(line(s), names), s.kind).toBe(words);
  });

  it("AGENT-PERMISSIONS-SPEC P1 (2026-12-05): a trust line names the agent from the member list, or says 'an agent'", () => {
    const ren = { type: "agent" as const, id: "a-ren" };
    expect(storedLineWords(line({ kind: "agent.trusted", assignee: ren }), names)).toBe("made Ren a trusted agent here");
    expect(storedLineWords(line({ kind: "agent.untrusted", assignee: ren }), names)).toBe("took the trust away: Ren is no longer a trusted agent here");
    // An agent this reader can't name (it left since): the line still reads, naming nobody.
    expect(storedLineWords(line({ kind: "agent.trusted", assignee: { type: "agent", id: "a-gone" } }), names)).toBe("made an agent a trusted agent here");
    expect(storedLineWords(line({ kind: "agent.untrusted", assignee: { type: "agent", id: "a-gone" } }))).toBe("took the trust away: the agent is no longer a trusted agent here");
  });

  it("a hidden line, and a kind this page doesn't know yet (its fixed body)", () => {
    expect(storedLineWords(line({ kind: "hidden" }, { hidden: true, body: "(hidden by a mod)" }), names)).toBe("(hidden by a mod)");
    expect(storedLineWords(line({ kind: "card.renamed" } as unknown as StoredSystemLine))).toBe("fixed body");
  });

  it("drawn lines are the feed's own; stored and hidden lines are the server's; only chat counts as unread", () => {
    const joined = line({ kind: "member.joined", actor: O } as never);
    const stored = line({ kind: "card.created", ...card });
    const hidden = line({ kind: "hidden" }, { hidden: true });
    const chat: MessageView = { id: "m1", roomId: "r1", author: O, body: "hi", createdAt: "2026-12-02T10:00:01.000Z" };
    expect([joined, stored, hidden, chat].map(isClientLine)).toEqual([true, false, false, false]);
    expect([joined, stored, hidden, chat].map(isStoredLine)).toEqual([false, true, true, false]);
    expect([joined, stored, hidden, chat].map(countsAsUnread)).toEqual([false, false, false, true]);
  });

  it("the room list's live unread: a chat message elsewhere adds one; a stored line or the open room adds none", () => {
    const rooms = [{ id: "r1", unread: 0 }, { id: "r2", unread: 2 }];
    const chat: MessageView = { id: "m1", roomId: "r2", author: O, body: "hi", createdAt: "2026-12-02T10:00:01.000Z" };
    expect(bumpUnread(rooms, "r2", chat, "r1")).toEqual([{ id: "r1", unread: 0 }, { id: "r2", unread: 3 }]);
    expect(bumpUnread(rooms, "r2", { ...line({ kind: "card.created", ...card }), roomId: "r2" }, "r1")).toBe(rooms);
    expect(bumpUnread(rooms, "r2", line({ kind: "hidden" }, { hidden: true, roomId: "r2" }), "r1")).toBe(rooms);
    expect(bumpUnread(rooms, "r1", { ...chat, roomId: "r1" }, "r1")).toBe(rooms);
    expect(bumpUnread(rooms, "r9", { ...chat, roomId: "r9" }, "r1")).toBe(rooms);
    expect(bumpUnread(undefined, "r2", chat, "r1")).toBeUndefined();
  });
});
