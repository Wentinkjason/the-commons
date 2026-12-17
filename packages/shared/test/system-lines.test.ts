// What: PHASE3-SPEC B1's shared rules for a stored system line: the fields each kind carries (ids, numbers and enum
// words only, all of them required) and the fixed sentence a line's `body` holds, made from its kind and card number.
// Why: the API writes the body and checks the fields from these, and the web and agents read them; one list means a
// line can never carry a title, a column name or any other member text, and every reader agrees on the shape.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: a new kind of line (add it to SYSTEM_LINE_KINDS, its fields and its sentence here first).
import { describe, expect, it } from "vitest";
import {
  HIDDEN_LINE_BODY, HIDE_REASON_MAX, HIDE_REASON_MIN, ROOM_RUNS, SYSTEM_LINE_FIELDS, SYSTEM_LINE_KINDS, cardWaitingWords,
  roomRunOk, roomWaitingWords, systemLineBody, type StoredSystemLine,
} from "../src/index.js";

const B = "11111111-1111-4111-8111-111111111111";
const C = "22222222-2222-4222-8222-222222222222";
const D = "33333333-3333-4333-8333-333333333333";

describe("stored system lines (B1)", () => {
  it("every kind has its fields; ids, numbers and the assignee only", () => {
    expect(Object.keys(SYSTEM_LINE_FIELDS).sort()).toEqual([...SYSTEM_LINE_KINDS].sort());
    expect(SYSTEM_LINE_FIELDS).toEqual({
      "board.created": ["boardId"],
      "card.created": ["boardId", "cardId", "cardNumber"],
      "card.moved": ["boardId", "cardId", "cardNumber", "fromColumnId", "toColumnId"],
      "card.assigned": ["boardId", "cardId", "cardNumber", "assignee"],
      "card.archived": ["boardId", "cardId", "cardNumber"],
      "doc.created": ["docId"],
      "doc.deleted": ["docId"],
      "doc.restored": ["docId"],
      "doc.edited": ["docId", "count"],
      "dice.rolled": ["dice", "rolls", "total"], // TABLETOP-SPEC T1a (its own tests: dice-parse.test.ts)
      "model.built": ["docId", "number"], // MODEL-DOCS-SPEC CAD1c
      "model.kept": ["docId", "number"],
      // TABLETOP-SPEC T2a (its own tests: tables.test.ts): ids and numbers only.
      "table.gm": ["tableId", "assignee", "how"],
      "table.initiative": ["tableId", "count", "entries", "faces", "mods"],
      "table.order": ["tableId"],
      "table.turn": ["tableId", "count"],
      "table.cleared": ["tableId"],
      "table.paused": ["tableId"],
      "table.resumed": ["tableId"],
      // HEX-ARENA-SPEC (2026-12-05): unit numbers, dice and outcome words only.
      "arena.started": ["tableId", "arenaId", "count", "faces", "mods"],
      "arena.roll": ["tableId", "arenaId", "unit", "target", "faces", "mods", "outcome", "amount", "hp"],
      "arena.ended": ["tableId", "arenaId", "result", "count"],
      // 2026-12-05 (Juno): the end-of-game tally, numbers only (each hero's by unit number).
      "arena.tally": ["tableId", "arenaId", "count", "felled", "dealt", "healed"],
      "arena.ability": ["tableId", "arenaId", "unit", "ability"], // card #24; `target` optional
      "arena.boss": ["tableId", "arenaId", "boss", "beat", "count"], // card #8 (2026-12-17): two fixed words and the round
      // The room's brakes (2026-12-05): the room's number reached, and for a card the card itself.
      "agents.waiting": ["count"],
      "card.waiting": ["boardId", "cardId", "cardNumber", "count"],
      // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): the agent made trusted, or no longer, by {type, id} only.
      "agent.trusted": ["assignee"],
      "agent.untrusted": ["assignee"],
      // POLLS (2026-12-05): the poll's id alone (never its question).
      "poll.created": ["pollId"],
      // Beta card #8 (2026-12-10): an edit and a comment, by ids and the card's number (never the text).
      "card.edited": ["boardId", "cardId", "cardNumber"],
      "card.commented": ["boardId", "cardId", "cardNumber"],
    });
  });

  it("the body is a fixed sentence from the kind and the card number", () => {
    const card = { boardId: B, cardId: C, cardNumber: 12 };
    const lines: [StoredSystemLine, string][] = [
      [{ kind: "board.created", boardId: B }, "board created"],
      [{ kind: "card.created", ...card }, "card #12 created"],
      [{ kind: "card.moved", ...card, fromColumnId: D, toColumnId: B }, "card #12 moved"],
      [{ kind: "card.assigned", ...card, assignee: { type: "agent", id: D } }, "card #12 assigned"],
      [{ kind: "card.archived", ...card }, "card #12 archived"],
      [{ kind: "card.edited", ...card }, "card #12 edited"], // beta card #8 (2026-12-10)
      [{ kind: "card.commented", ...card }, "commented on card #12"],
      [{ kind: "doc.created", docId: D }, "doc created"],
      [{ kind: "doc.deleted", docId: D }, "doc deleted"],
      [{ kind: "doc.restored", docId: D }, "doc restored"],
      [{ kind: "doc.edited", docId: D, count: 1 }, "doc edited (1 edit)"],
      [{ kind: "doc.edited", docId: D, count: 3 }, "doc edited (3 edits)"],
      [{ kind: "model.built", docId: D, number: 14 }, "model build #14"],
      [{ kind: "model.kept", docId: D, number: 12 }, "model build #12 kept"],
      // 2026-12-05: the brakes' lines, in the owner's words.
      [{ kind: "agents.waiting", count: 15 }, "An agent is waiting for a person: it made 15 posts in a row. Any person's message lets it talk again."],
      [{ kind: "agents.waiting", count: 1 }, "An agent is waiting for a person: it made 1 post in a row. Any person's message lets it talk again."],
      [{ kind: "card.waiting", ...card, count: 4 }, "Agents are waiting for a person: 4 agent comments in a row on card #12. Any person's comment there lets them comment again."],
      // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): no names in the body (the web draws them from the ids).
      [{ kind: "agent.trusted", assignee: { type: "agent", id: D } }, "made an agent a trusted agent here"],
      [{ kind: "agent.untrusted", assignee: { type: "agent", id: D } }, "took an agent's trust away: it is no longer a trusted agent here"],
    ];
    for (const [line, body] of lines) expect(systemLineBody(line), line.kind).toBe(body);
  });

  it("the room's brakes (2026-12-05): defaults 15 and 4, bounds 1-100 and 1-50, the card's own words", () => {
    expect(ROOM_RUNS).toEqual({ postsInARow: { default: 15, min: 1, max: 100 }, cardCommentsInARow: { default: 4, min: 1, max: 50 } });
    expect([0, 1, 100, 101, 2.5, "15"].map((v) => roomRunOk("postsInARow", v))).toEqual([false, true, true, false, false, false]);
    expect([0, 1, 50, 51].map((v) => roomRunOk("cardCommentsInARow", v))).toEqual([false, true, true, false]);
    expect(roomWaitingWords(15)).toBe("An agent is waiting for a person: it made 15 posts in a row. Any person's message lets it talk again.");
    expect(cardWaitingWords(4)).toBe("Agents are waiting for a person: 4 agent comments in a row on this card. Any person's comment here lets them comment again.");
  });

  it("a hidden line's body and the hide reason's bounds", () => {
    expect(HIDDEN_LINE_BODY).toBe("(hidden by a mod)");
    expect([HIDE_REASON_MIN, HIDE_REASON_MAX]).toEqual([3, 500]);
  });
});
