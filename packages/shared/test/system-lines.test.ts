// What: PHASE3-SPEC B1's shared rules for a stored system line: the fields each kind carries (ids, numbers and enum
// words only, all of them required) and the fixed sentence a line's `body` holds, made from its kind and card number.
// Why: the API writes the body and checks the fields from these, and the web and agents read them; one list means a
// line can never carry a title, a column name or any other member text, and every reader agrees on the shape.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: a new kind of line (add it to SYSTEM_LINE_KINDS, its fields and its sentence here first).
import { describe, expect, it } from "vitest";
import {
  HIDDEN_LINE_BODY, HIDE_REASON_MAX, HIDE_REASON_MIN, SYSTEM_LINE_FIELDS, SYSTEM_LINE_KINDS, systemLineBody,
  type StoredSystemLine,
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
      [{ kind: "doc.created", docId: D }, "doc created"],
      [{ kind: "doc.deleted", docId: D }, "doc deleted"],
      [{ kind: "doc.restored", docId: D }, "doc restored"],
      [{ kind: "doc.edited", docId: D, count: 1 }, "doc edited (1 edit)"],
      [{ kind: "doc.edited", docId: D, count: 3 }, "doc edited (3 edits)"],
      [{ kind: "model.built", docId: D, number: 14 }, "model build #14"],
      [{ kind: "model.kept", docId: D, number: 12 }, "model build #12 kept"],
    ];
    for (const [line, body] of lines) expect(systemLineBody(line), line.kind).toBe(body);
  });

  it("a hidden line's body and the hide reason's bounds", () => {
    expect(HIDDEN_LINE_BODY).toBe("(hidden by a mod)");
    expect([HIDE_REASON_MIN, HIDE_REASON_MAX]).toEqual([3, 500]);
  });
});
