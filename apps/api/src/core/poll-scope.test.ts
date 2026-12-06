// What: POLLS' read-scope predicate (2026-12-05): pollVisibleSql(p, rm) equals its JavaScript twin isPollVisible(member,
// poll) over one fixture: three scopes plus `{}` and junk permissions; polls made before and after the agents joined;
// a poll made in the same millisecond as a join (Postgres keeps microseconds, a JS Date doesn't). Also each case's
// expected answer by name, so the twins can't agree on something wrong, and the value as selected is never NULL.
// Why: every poll read joins the predicate and votePoll asks the twin again under the poll lock; if the two disagree an
// agent could vote in a poll its reads hide (or the reverse).
// How to tell it works: `npm test -w apps/api -- poll-scope` (in-memory PGlite; rows inserted directly).
// What makes it stale: a new scope, or a way to address a poll to an agent (then it joins unitVisibleSql's rules).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { agents, polls, roomMembers, rooms, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { isPollVisible, pollVisibleSql } from "./access.js";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDb());
}, 60_000);
afterAll(async () => close?.());

const T0 = Date.UTC(2031, 2, 1, 12, 0, 10); // every agent joined here
const at = (offsetMs: number) => new Date(T0 + offsetMs);
const rowsOf = <T>(res: unknown): T[] => ((res as { rows?: T[] }).rows ?? (res as T[]));

describe("pollVisibleSql and isPollVisible (POLLS, 2026-12-05)", () => {
  it("agree over one fixture, and say what the rule says for each case", async () => {
    const [owner] = await db.insert(users).values({ email: "poll-scope@example.com", passwordHash: "x", displayName: "Poll Owner", createdAt: at(-60_000) }).returning();
    const [room] = await db.insert(rooms).values({ name: "polls", createdBy: owner.id, createdAt: at(-60_000) }).returning();
    const mk = async (name: string) =>
      (await db.insert(agents).values({ ownerUserId: owner.id, name, createdAt: at(-60_000) }).returning())[0].id;
    const A = { full: await mk("Full"), sinceJoin: await mk("Since"), mentions: await mk("Mentions"), empty: await mk("Empty"), junk: await mk("Junk") };
    const perms: Record<keyof typeof A, unknown> = {
      full: { post: true, react: true, work: true, scope: "full", muted: false },
      sinceJoin: { post: true, react: true, work: true, scope: "since_join", muted: false },
      mentions: { post: true, react: true, work: true, scope: "mentions", muted: false },
      empty: {},
      junk: "since_join", // not an object: reads as `mentions`
    };
    await db.insert(roomMembers).values({ roomId: room.id, memberType: "user", memberId: owner.id, role: "owner", joinedAt: at(60_000) });
    for (const k of Object.keys(A) as (keyof typeof A)[]) {
      await db.insert(roomMembers).values({ roomId: room.id, memberType: "agent", memberId: A[k], permissions: perms[k] as object, joinedAt: at(0) });
    }
    // The since_join agent joined at T0 + 0.9 ms: a poll made at T0 + 0.5 ms is "the same millisecond" (seen).
    await db.execute(sql`update room_members set joined_at = joined_at + interval '900 microseconds' where member_id = ${A.sinceJoin}`);
    const poll = async (time: Date) =>
      (await db.insert(polls).values({ roomId: room.id, question: "q", createdByType: "user", createdById: owner.id, createdAt: time }).returning())[0].id;
    const P = { before: await poll(at(-5000)), after: await poll(at(5000)), sameMs: await poll(at(0)) };
    await db.execute(sql`update polls set created_at = created_at + interval '500 microseconds' where id = ${P.sameMs}`);

    const members = await db.select().from(roomMembers).where(sql`${roomMembers.roomId} = ${room.id}`);
    const rows = rowsOf<{ id: string; created_at: string | Date }>(await db.execute(sql`select id, created_at from polls where room_id = ${room.id}`));
    const sqlPairs = rowsOf<{ mt: string; mid: string; pid: string }>(await db.execute(sql`
      select rm.member_type as mt, rm.member_id as mid, p.id as pid
      from polls p join room_members rm on rm.room_id = p.room_id
      where p.room_id = ${room.id} and ${pollVisibleSql("p", "rm")}`)).map((r) => `${r.mt}:${r.mid}|${r.pid}`).sort();
    const jsPairs: string[] = [];
    for (const p of rows) for (const m of members) if (isPollVisible(m, { createdAt: new Date(p.created_at) })) jsPairs.push(`${m.memberType}:${m.memberId}|${p.id}`);
    jsPairs.sort();
    expect(sqlPairs).toEqual(jsPairs);
    // As a selected value: exactly true or false for every pair, never NULL.
    const values = rowsOf<{ mt: string; mid: string; pid: string; v: unknown }>(await db.execute(sql`
      select rm.member_type as mt, rm.member_id as mid, p.id as pid, ${pollVisibleSql("p", "rm")} as v
      from polls p join room_members rm on rm.room_id = p.room_id where p.room_id = ${room.id}`));
    expect(values.length).toBe(rows.length * members.length);
    const want = new Set(jsPairs);
    expect(values.filter((r) => r.v !== want.has(`${r.mt}:${r.mid}|${r.pid}`))).toEqual([]);

    const seen = new Set(sqlPairs);
    const sees = (who: string, id: string) => seen.has(`agent:${who}|${id}`);
    // The person sees every poll, though it joined after all of them.
    for (const id of Object.values(P)) expect(seen.has(`user:${owner.id}|${id}`)).toBe(true);
    for (const id of Object.values(P)) expect(sees(A.full, id)).toBe(true);
    expect([sees(A.sinceJoin, P.before), sees(A.sinceJoin, P.sameMs), sees(A.sinceJoin, P.after)]).toEqual([false, true, true]);
    for (const who of [A.mentions, A.empty, A.junk]) for (const id of Object.values(P)) expect(sees(who, id)).toBe(false);
  }, 30_000);

  it("refuses aliases that aren't plain identifiers", () => {
    expect(() => pollVisibleSql("p; drop table polls", "rm")).toThrow();
    expect(() => pollVisibleSql("p", "RM")).toThrow();
  });
});
