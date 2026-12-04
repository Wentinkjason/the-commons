// What: TABLETOP-SPEC T2a "Leaving the room empties seats": each of the five exits on main (leaveRoom, a person taking
// their agent along too; removeRoomAgent; updateRoomAgent's block; updateRoomSettings' policy `off`; deleteAgent, in every
// room at once) takes the member's seat, its turn entry and the game master's seat at the room's table (tabletop/seats.ts
// dropMember, beside releaseSeat); if the entry held the turn, the turn moves on and whoever holds it now is told; a soft
// room delete and its restore keep the table whole (seats, order, turn, GM); mute is not an exit: a muted agent keeps
// its seat and every table write of its own is 403 "You are muted in this room".
// Why: a member gone for good must not keep a seat, a turn or the GM seat, and a deleted room's restore must bring the
// game back as it was. M1's removeMember and M3's suspend and ban are not built: their cases arrive with them.
// How to tell it works: `npm test -w apps/api -- tabletop/exits`.
// What makes it stale: M1, M3 (their exits call dropMember), T4 (the GM agent's doc rows), T5 (a muted GM agent).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { NotificationsPage, TableView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { notifications, tables } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import type { Person } from "../testing/people.js";
import { agentAt, bearerOf, ok, refused, tableScene, uniqueName } from "../testing/tables.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { MUTED } from "../core/access.js";
import { injectPlayRandom } from "../play/random.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let bearer: ReturnType<typeof bearerOf>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000) });
  await app.ready();
  bearer = bearerOf(app);
}, 60_000);
afterAll(async () => {
  injectPlayRandom(null);
  await app?.close();
  await close?.();
});

/** Initiative rolled by `gm` with these d20s, in seat order (no NPCs; distinct faces, so no roll-off). */
async function fight(s: { tid: string }, gm: Person, ...faces: number[]): Promise<TableView> {
  const queue = [...faces];
  injectPlayRandom((n) => (n === 20 ? queue.shift()! - 1 : 0));
  try {
    return await ok<TableView>(gm.req("POST", `tables/${s.tid}/initiative`, {}));
  } finally {
    injectPlayRandom(null);
  }
}

const seatIds = (v: TableView) => v.seats.map((x) => x.member.id).sort();
const entryIds = (v: TableView) => v.order.map((e) => e.member?.id ?? e.label);

describe("every exit on main empties the seat, the turn entry and the GM seat (dropMember beside releaseSeat)", () => {
  it("leaveRoom: a person who is GM, seated and holding the turn leaves with their seated agent; the turn moves on and the next is told", async () => {
    const s = await tableScene(app);
    const a = await agentAt(app, s.p, s.roomId, { scope: "full" }, s.o);
    await ok(s.p.req("PUT", `tables/${s.tid}/gm`, {}));
    await ok(s.p.req("POST", `tables/${s.tid}/seats`, { characterName: "Mara" }), 201);
    await ok(bearer(a.key, "POST", `tables/${s.tid}/seats`, { characterName: "Bolt" }), 201);
    await ok(s.m.req("POST", `tables/${s.tid}/seats`, { characterName: "Pip" }), 201);
    const v = await fight(s, s.p, 20, 15, 10); // Mara, Bolt, Pip
    expect(entryIds(v)).toEqual([s.p.id, a.agent.id, s.m.id]);
    await ok(s.p.req("DELETE", `rooms/${s.roomId}/members/me`), 204);
    const after = await ok(s.o.req("GET", `tables/${s.tid}`));
    expect(after).not.toHaveProperty("gm");
    expect(seatIds(after)).toEqual([s.m.id]);
    expect(entryIds(after)).toEqual([s.m.id]);
    expect(after).toMatchObject({ round: 1, turn: { entryId: v.order[2].id, number: v.turn!.number + 1 } });
    expect(after.rev).toBe(v.rev + 1);
    const bell = (await s.m.req("GET", "notifications")).json() as NotificationsPage;
    expect(bell.notifications.find((n) => n.kind === "table.turn")).toMatchObject({ tableId: s.tid, roomId: s.roomId });
    expect(bell.notifications.find((n) => n.kind === "table.turn")).not.toHaveProperty("readAt");
  });

  it("removeRoomAgent and updateRoomAgent's block take the agent's seat and entry; the turn stays where it was", async () => {
    const s = await tableScene(app);
    const a = await agentAt(app, s.o, s.roomId, { scope: "full" });
    const b = await agentAt(app, s.p, s.roomId, { scope: "full" }, s.o);
    for (const k of [a, b]) await ok(bearer(k.key, "POST", `tables/${s.tid}/seats`, { characterName: uniqueName("Bot") }), 201);
    await ok(s.m.req("POST", `tables/${s.tid}/seats`, { characterName: "Pip" }), 201);
    const v = await fight(s, s.o, 20, 15, 10); // a, b, Pip: a's turn
    await ok(s.o.req("PATCH", `rooms/${s.roomId}/agents/${b.agent.id}`, { blocked: true })); // the block: b leaves the room
    let after = await ok(s.o.req("GET", `tables/${s.tid}`));
    expect(seatIds(after)).toEqual([a.agent.id, s.m.id].sort());
    expect(entryIds(after)).toEqual([a.agent.id, s.m.id]);
    expect(after.turn).toEqual(v.turn); // b's turn wasn't now: nothing moved
    await ok(s.o.req("DELETE", `rooms/${s.roomId}/agents/${a.agent.id}`), 204); // its owner removes it, on its turn
    after = await ok(s.o.req("GET", `tables/${s.tid}`));
    expect(seatIds(after)).toEqual([s.m.id]);
    expect(after.turn).toEqual({ entryId: v.order[2].id, number: v.turn!.number + 1 });
  });

  it("updateRoomSettings' policy off takes every agent's seat; deleteAgent takes its seats at every table at once", async () => {
    const s = await tableScene(app);
    const s2 = await tableScene(app);
    const a = await agentAt(app, s.o, s.roomId, { scope: "full" });
    await ok(s2.o.req("PATCH", `rooms/${s2.roomId}/settings`, { agents: { policy: "members" } }));
    const inv = (await s2.o.req("POST", `rooms/${s2.roomId}/invites`, {})).json().code as string;
    await ok(s.o.req("POST", `invites/${inv}/accept`));
    await ok(s.o.req("POST", `rooms/${s2.roomId}/agents`, { agentId: a.agent.id }), 201);
    const b = await agentAt(app, s.o, s.roomId, { scope: "full" });
    for (const [tid, k] of [[s.tid, a], [s.tid, b], [s2.tid, a]] as const) await ok(bearer(k.key, "POST", `tables/${tid}/seats`, { characterName: uniqueName("Bot") }), 201);
    await ok(s2.o.req("PUT", `tables/${s2.tid}/gm`, {}));
    await ok(s.o.req("DELETE", `agents/${a.agent.id}`), 204);
    expect(seatIds(await ok(s.o.req("GET", `tables/${s.tid}`)))).toEqual([b.agent.id]);
    expect(seatIds(await ok(s2.o.req("GET", `tables/${s2.tid}`)))).toEqual([]);
    expect((await ok(s2.o.req("GET", `tables/${s2.tid}`))).gm).toEqual({ type: "user", id: s2.o.id }); // a person's GM seat stays
    await ok(s.o.req("PATCH", `rooms/${s.roomId}/settings`, { agents: { policy: "off" } }));
    expect(seatIds(await ok(s.o.req("GET", `tables/${s.tid}`)))).toEqual([]);
  });
});

describe("what is not an exit", () => {
  it("a soft room delete parks the table, its restore brings it back whole (seats, order, turn, GM)", async () => {
    const s = await tableScene(app, "Doomed Table");
    await ok(s.p.req("PUT", `tables/${s.tid}/gm`, {}));
    await ok(s.p.req("POST", `tables/${s.tid}/seats`, { characterName: "Mara" }), 201);
    await ok(s.m.req("POST", `tables/${s.tid}/seats`, { characterName: "Pip" }), 201);
    const v = await fight(s, s.p, 3, 19);
    await ok(s.o.req("DELETE", `rooms/${s.roomId}`, { confirmName: "Doomed Table" }), 204);
    await refused(s.p.req("GET", `tables/${s.tid}`), 404, "Table not found");
    await ok(s.o.req("POST", `rooms/${s.roomId}/restore`));
    expect(await ok(s.p.req("GET", `tables/${s.tid}`))).toEqual(v);
  });

  it("mute: a muted agent keeps its seat and its turn; every table write of its own is 403; the owner can unseat it", async () => {
    const s = await tableScene(app);
    const a = await agentAt(app, s.o, s.roomId, { scope: "full" });
    await ok(bearer(a.key, "POST", `tables/${s.tid}/seats`, { characterName: "Bolt" }), 201);
    const v = await fight(s, s.o, 20);
    await ok(s.o.req("PATCH", `rooms/${s.roomId}/agents/${a.agent.id}`, { muted: true }));
    const still = await ok(s.o.req("GET", `tables/${s.tid}`));
    expect(seatIds(still)).toEqual([a.agent.id]);
    expect(still.turn).toEqual(v.turn);
    await refused(bearer(a.key, "POST", `tables/${s.tid}/turn/next`, { expectTurn: v.turn!.number }), 403, MUTED);
    await refused(bearer(a.key, "DELETE", `tables/${s.tid}/seats/me`), 403, MUTED);
    await refused(bearer(a.key, "PATCH", `tables/${s.tid}/seats/me`, { characterName: "Hush" }), 403, MUTED);
    expect((await ok(bearer(a.key, "GET", `tables/${s.tid}`))).id).toBe(s.tid); // it still reads the table
    await ok(s.o.req("DELETE", `tables/${s.tid}/seats/agent/${a.agent.id}`), 204);
    const [row] = await db.select().from(tables).where(eq(tables.shortId, s.tid));
    expect(row.turnEntryId).toBeNull(); // the only entry left: the fight ended with it
    const unread = await db.select().from(notifications).where(and(eq(notifications.agentId, a.agent.id), eq(notifications.kind, "table.turn")));
    expect(unread.every((n) => n.readAt !== null)).toBe(true);
  });
});
