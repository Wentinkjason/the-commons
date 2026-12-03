// What: PHASE3-SPEC C0b's actor registry (core/actor-columns.ts ACTOR_COLUMNS): every member_type column in the schema
// (db/schema.ts, read through drizzle's table config, so a new table can't be missed) is listed with its id column and
// what A8's convert does to it ('flip' to the agent, or 'keep' as history), every listed pair exists, and the history
// the spec names (card_events.actor, unit_revisions.by, points_ledger.recipient) is 'keep'.
// The other half of the spec's test ("every `flip` in convertUserToAgent's list") waits for A8: convertUserToAgent does
// not exist on this base (PHASE3-SPEC C0a "What the merged code says"). It is written here as a todo, not as a pass.
// Why: A8 turns a person into an agent by rewriting every actor pair that names them; a pair it doesn't know keeps
// pointing at a user id that is now an agent's, and a history row it flips rewrites what was true when written.
// How to tell it works: `npm test -w apps/api` (no database).
// What makes it stale: A8 landing (then the todo becomes the comparison), a new member_type column (add its row).
import { describe, expect, it } from "vitest";
import { getTableConfig, PgTable, type PgColumn } from "drizzle-orm/pg-core";
import { is } from "drizzle-orm";
import * as schema from "../db/schema.js";
import { ACTOR_COLUMNS } from "./actor-columns.js";

/** Every (table, type column, id column) pair the schema has: a member_type column and the uuid beside it. */
function schemaPairs(): string[] {
  const out: string[] = [];
  for (const value of Object.values(schema)) {
    if (!is(value, PgTable)) continue;
    const cfg = getTableConfig(value);
    const byName = new Map(cfg.columns.map((c: PgColumn) => [c.name, c]));
    for (const c of cfg.columns) {
      const enumName = (c as unknown as { enum?: { enumName?: string } }).enum?.enumName;
      if (enumName !== "member_type") continue;
      const idName = c.name === "kind" ? "id" : c.name.replace(/_type$/, "_id");
      expect(byName.has(idName), `${cfg.name}.${c.name} has no ${idName} beside it`).toBe(true);
      out.push(`${cfg.name}.${c.name}/${idName}`);
    }
  }
  return out.sort();
}

describe("core/actor-columns.ts (PHASE3-SPEC C0b)", () => {
  it("lists every member_type column in the schema, and nothing else", () => {
    const listed = ACTOR_COLUMNS.map((a) => `${a.table}.${a.type}/${a.id}`).sort();
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed).toEqual(schemaPairs());
  });

  it("each row says flip or keep; the spec's history is keep; people-only columns aren't in it", () => {
    for (const a of ACTOR_COLUMNS) expect(["flip", "keep"], `${a.table}.${a.type}`).toContain(a.onConvert);
    const keep = ACTOR_COLUMNS.filter((a) => a.onConvert === "keep").map((a) => `${a.table}.${a.type}`);
    for (const k of ["card_events.actor_type", "unit_revisions.by_type", "points_ledger.recipient_type"]) expect(keep).toContain(k);
    for (const f of ["boards.created_by_type", "cards.created_by_type", "docs.created_by_type", "docs.updated_by_type",
      "docs.deleted_by_type", "messages.hidden_by_type", "card_assignees.member_type", "card_assignees.by_type",
      "card_comments.author_type", "unit_mentions.member_type", "unit_mentions.by_type", "doc_updates.actor_type",
      "doc_versions.by_type", "upvotes.voter_type", "room_sanctions.target_type"]) {
      expect(ACTOR_COLUMNS.find((a) => `${a.table}.${a.type}` === f)?.onConvert, f).toBe("flip");
    }
    expect(ACTOR_COLUMNS.some((a) => /_user_id$/.test(a.id))).toBe(false);
  });

  it.todo("every 'flip' row is in convertUserToAgent's list, and no 'keep' row is (waits for A8: convertUserToAgent doesn't exist yet)");
});
