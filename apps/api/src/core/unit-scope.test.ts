// What: PHASE3-SPEC C0b's read-scope predicate for cards and docs: unitVisibleSql(unitType, u, rm) equals its JavaScript
// twin isUnitVisible(member, meta) over one fixture: three scopes plus `{}` and junk permissions; units made before and
// after the agent joined; assigned (cards), mentioned (unit_mentions), made by the agent in this stay and in a first
// stay; a unit made in the same millisecond as the join (Postgres keeps microseconds, a JS Date doesn't). Also each
// case's expected answer by name, so the twins can't agree on something wrong.
// Why: D1a and B3a join this predicate on every card and doc read and the hub applies the twin to every card.* and
// doc.* event an agent socket might get; if the two disagree an agent sees over a socket what REST hides (or the reverse).
// How to tell it works: `npm test -w apps/api` (in-memory PGlite; rows inserted directly, no routes exist yet).
// What makes it stale: a new way to address a unit (a new unit_mentions `via`, a new assignment kind), a new scope.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Db } from "../db/index.js";
import {
  agents, boardColumns, boards, cardAssignees, cards, docs, roomMembers, rooms, unitMentions, users,
} from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { isUnitVisible, unitVisibleSql, type UnitType, type UnitVisibilityMeta } from "./access.js";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDb());
}, 60_000);
afterAll(async () => close?.());

const T0 = Date.UTC(2031, 2, 1, 12, 0, 10); // every agent joined here
const at = (offsetMs: number) => new Date(T0 + offsetMs);
const rowsOf = <T>(res: unknown): T[] => ((res as { rows?: T[] }).rows ?? (res as T[]));

describe("unitVisibleSql and isUnitVisible (PHASE3-SPEC C0b)", () => {
  it("agree over one fixture, and say what the spec says for each case", async () => {
    const [owner] = await db.insert(users).values({ email: "unit-scope@example.com", passwordHash: "x", displayName: "Unit Owner", createdAt: at(-60_000) }).returning();
    const [room] = await db.insert(rooms).values({ name: "units", createdBy: owner.id, createdAt: at(-60_000) }).returning();
    const mk = async (name: string) =>
      (await db.insert(agents).values({ ownerUserId: owner.id, name, createdAt: at(-60_000) }).returning())[0].id;
    const A = {
      full: await mk("Full"), sinceJoin: await mk("Since"), mentions: await mk("Mentions"), empty: await mk("Empty"), junk: await mk("Junk"),
    };
    const perms: Record<keyof typeof A, unknown> = {
      full: { post: true, react: true, work: true, scope: "full", muted: false },
      sinceJoin: { post: true, react: true, work: true, scope: "since_join", muted: false },
      mentions: { post: true, react: true, work: true, scope: "mentions", muted: false },
      empty: {},
      junk: "since_join", // not an object: reads as `mentions`
    };
    await db.insert(roomMembers).values({ roomId: room.id, memberType: "user", memberId: owner.id, role: "owner", joinedAt: at(-60_000) });
    for (const k of Object.keys(A) as (keyof typeof A)[]) {
      await db.insert(roomMembers).values({ roomId: room.id, memberType: "agent", memberId: A[k], permissions: perms[k] as object, joinedAt: at(0) });
    }
    // One agent joined at T0 + 0.9 ms (microseconds Postgres keeps): a unit made at T0 + 0.5 ms is "the same millisecond".
    await db.execute(sql`update room_members set joined_at = joined_at + interval '900 microseconds' where member_id = ${A.sinceJoin}`);

    const [board] = await db.insert(boards).values({ roomId: room.id, name: "B", createdByType: "user", createdById: owner.id, createdAt: at(-50_000) }).returning();
    const [col] = await db.insert(boardColumns).values({ boardId: board.id, name: "To do", position: "a0", createdAt: at(-50_000) }).returning();
    let n = 0;
    const card = async (by: { type: "user" | "agent"; id: string }, t: Date) =>
      (await db.insert(cards).values({
        boardId: board.id, roomId: room.id, columnId: col.id, number: ++n, title: `c${n}`, position: `a${n}`, rev: n,
        createdByType: by.type, createdById: by.id, createdAt: t, updatedAt: t,
      }).returning())[0].id;
    const doc = async (by: { type: "user" | "agent"; id: string }, t: Date) =>
      (await db.insert(docs).values({
        roomId: room.id, kind: "markdown", title: "d", createdByType: by.type, createdById: by.id, createdAt: t,
        updatedByType: by.type, updatedById: by.id, updatedAt: t,
      }).returning())[0].id;
    const U = { type: "user" as const, id: owner.id };
    const ag = (id: string) => ({ type: "agent" as const, id });

    const C = {
      before: await card(U, at(-5000)),
      after: await card(U, at(5000)),
      sameMs: await card(U, at(0)), // stamped to T0 + 0.5 ms below
      assignedBefore: await card(U, at(-4000)),
      mentionedBefore: await card(U, at(-3000)),
      selfThisStay: await card(ag(A.mentions), at(6000)),
      selfFirstStay: await card(ag(A.mentions), at(-6000)),
      byOtherAgentAfter: await card(ag(A.full), at(7000)),
    };
    await db.execute(sql`update cards set created_at = created_at + interval '500 microseconds' where id = ${C.sameMs}`);
    const D = {
      before: await doc(U, at(-5000)),
      after: await doc(U, at(5000)),
      sharedBefore: await doc(U, at(-2000)),
      selfThisStay: await doc(ag(A.mentions), at(6000)),
      selfFirstStay: await doc(ag(A.mentions), at(-6000)),
    };
    for (const k of ["mentions", "empty", "junk"] as const) {
      await db.insert(cardAssignees).values({ cardId: C.assignedBefore, roomId: room.id, memberType: "agent", memberId: A[k], byType: "user", byId: owner.id, at: at(1000) });
    }
    const mention = (unitType: UnitType, unitId: string, agentId: string, via: "comment" | "message" | "share") =>
      db.insert(unitMentions).values({
        unitType, unitId, roomId: room.id, memberType: "agent", memberId: agentId, via, sourceId: unitId, byType: "user", byId: owner.id, at: at(1000),
      });
    await mention("card", C.mentionedBefore, A.mentions, "comment");
    await mention("card", C.mentionedBefore, A.sinceJoin, "message");
    await mention("doc", D.sharedBefore, A.mentions, "share");
    await mention("doc", D.sharedBefore, A.junk, "message");

    const members = await db.select().from(roomMembers).where(sql`${roomMembers.roomId} = ${room.id}`);
    const addressed = async (unitType: UnitType, unitId: string): Promise<string[]> => {
      const out: string[] = [];
      if (unitType === "card") {
        const r = rowsOf<{ t: string; id: string }>(await db.execute(sql`select member_type as t, member_id as id from card_assignees where card_id = ${unitId}`));
        out.push(...r.map((x) => `${x.t}:${x.id}`));
      }
      const m = rowsOf<{ t: string; id: string }>(await db.execute(sql`select member_type as t, member_id as id from unit_mentions where unit_type = ${unitType} and unit_id = ${unitId}`));
      out.push(...m.map((x) => `${x.t}:${x.id}`));
      return out;
    };

    const check = async (unitType: UnitType, table: "cards" | "docs") => {
      const units = rowsOf<{ id: string; created_at: string | Date; t: string; by: string }>(await db.execute(
        sql`select id, created_at, created_by_type as t, created_by_id as by from ${sql.raw(table)} where room_id = ${room.id}`,
      ));
      const sqlPairs = rowsOf<{ mt: string; mid: string; uid: string }>(await db.execute(sql`
        select rm.member_type as mt, rm.member_id as mid, u.id as uid
        from ${sql.raw(table)} u join room_members rm on rm.room_id = u.room_id
        where u.room_id = ${room.id} and ${unitVisibleSql(unitType, "u", "rm")}`)).map((r) => `${r.mt}:${r.mid}|${r.uid}`).sort();
      const jsPairs: string[] = [];
      for (const u of units) {
        const meta: UnitVisibilityMeta = { createdAt: new Date(u.created_at), creatorKey: `${u.t}:${u.by}`, addressed: await addressed(unitType, u.id) };
        for (const m of members) if (isUnitVisible(m, meta)) jsPairs.push(`${m.memberType}:${m.memberId}|${u.id}`);
      }
      jsPairs.sort();
      expect(sqlPairs).toEqual(jsPairs);
      // C0b repair (checker finding 2): the predicate as a selected value is exactly true or false for every pair, never
      // NULL, so `NOT unitVisibleSql(...)`, `= false` or a selected column reads the same as the WHERE above.
      const values = rowsOf<{ mt: string; mid: string; uid: string; v: unknown }>(await db.execute(sql`
        select rm.member_type as mt, rm.member_id as mid, u.id as uid, ${unitVisibleSql(unitType, "u", "rm")} as v
        from ${sql.raw(table)} u join room_members rm on rm.room_id = u.room_id
        where u.room_id = ${room.id}`));
      expect(values.length).toBe(units.length * members.length);
      const want = new Set(jsPairs);
      const wrong = values.filter((r) => r.v !== want.has(`${r.mt}:${r.mid}|${r.uid}`));
      expect(wrong.map((r) => `${r.mt}:${r.mid}|${r.uid}=${String(r.v)}`)).toEqual([]);
      return new Set(sqlPairs);
    };

    const cardSeen = await check("card", "cards");
    const docSeen = await check("doc", "docs");
    const sees = (set: Set<string>, who: string, unit: string) => set.has(`agent:${who}|${unit}`);
    // The person sees everything.
    for (const id of [...Object.values(C)]) expect(cardSeen.has(`user:${owner.id}|${id}`)).toBe(true);
    for (const id of [...Object.values(D)]) expect(docSeen.has(`user:${owner.id}|${id}`)).toBe(true);
    // full: everything.
    for (const id of Object.values(C)) expect(sees(cardSeen, A.full, id)).toBe(true);
    // since_join: made at or after its joined_at (the same millisecond counts), or addressed.
    expect(sees(cardSeen, A.sinceJoin, C.after)).toBe(true);
    expect(sees(cardSeen, A.sinceJoin, C.sameMs)).toBe(true);
    expect(sees(cardSeen, A.sinceJoin, C.before)).toBe(false);
    expect(sees(cardSeen, A.sinceJoin, C.mentionedBefore)).toBe(true);
    expect(sees(cardSeen, A.sinceJoin, C.selfFirstStay)).toBe(false);
    expect(sees(docSeen, A.sinceJoin, D.after)).toBe(true);
    expect(sees(docSeen, A.sinceJoin, D.before)).toBe(false);
    // mentions (and {} and junk, which read as mentions): addressed only.
    for (const who of [A.mentions, A.empty, A.junk]) {
      expect(sees(cardSeen, who, C.after)).toBe(false);
      expect(sees(cardSeen, who, C.assignedBefore)).toBe(true);
      expect(sees(cardSeen, who, C.byOtherAgentAfter)).toBe(false);
    }
    expect(sees(cardSeen, A.mentions, C.mentionedBefore)).toBe(true);
    expect(sees(cardSeen, A.empty, C.mentionedBefore)).toBe(false);
    expect(sees(cardSeen, A.mentions, C.selfThisStay)).toBe(true); // made by it in this stay
    expect(sees(cardSeen, A.mentions, C.selfFirstStay)).toBe(false); // a re-added agent starts clean
    expect(sees(docSeen, A.mentions, D.sharedBefore)).toBe(true);
    expect(sees(docSeen, A.junk, D.sharedBefore)).toBe(true);
    expect(sees(docSeen, A.empty, D.sharedBefore)).toBe(false);
    expect(sees(docSeen, A.mentions, D.selfThisStay)).toBe(true);
    expect(sees(docSeen, A.mentions, D.selfFirstStay)).toBe(false);
    expect(sees(docSeen, A.mentions, D.after)).toBe(false);
  }, 30_000);

  it("refuses aliases that aren't plain identifiers, and unit types it doesn't know", () => {
    expect(() => unitVisibleSql("card", "u; drop table cards", "rm")).toThrow();
    expect(() => unitVisibleSql("card", "u", "RM")).toThrow();
    expect(() => unitVisibleSql("canvas" as UnitType, "u", "rm")).toThrow();
  });
});
