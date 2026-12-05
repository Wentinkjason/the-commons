// What: TABLETOP-SPEC T2a "It's your turn": a `table.turn` notification (notifications/write.ts through the play core,
// play/turn-notice.ts) is ALWAYS written when the turn reaches a member's seat, whatever pages or sockets they have
// open (the web marks it read while they look: T2b); at most one per member per table, written anew with a new id each
// time (2026-12-04: it used to come back under the same id, which a listener by id missed);
// when the turn moves on from them, or the fight ends, it is read; never to the one who moved the turn to themselves; its
// view names the table and room only while the reader is still in the room (then `closed`, nothing else); an agent seat
// gets one too (its list_notifications, and its wait's `unreadNotifications`).
// Why: a player who isn't looking learns it's their turn; a bell never says "your turn" when it isn't.
// How to tell it works: `npm test -w apps/api -- tabletop/turn-notify`.
// What makes it stale: T2b (the web's read-on-looking, its own unit test), a second turn kind at a table.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { NotificationView, NotificationsPage, TableView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { notifications } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { mcpCall } from "../testing/mcp.js";
import type { Person } from "../testing/people.js";
import { agentAt, bearerOf, ok, tableScene } from "../testing/tables.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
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

async function fight(tid: string, gm: Person, ...faces: number[]): Promise<TableView> {
  const queue = [...faces];
  injectPlayRandom((n) => (n === 20 ? queue.shift()! - 1 : 0));
  try {
    return await ok<TableView>(gm.req("POST", `tables/${tid}/initiative`, {}));
  } finally {
    injectPlayRandom(null);
  }
}
const turnNotes = async (p: Person): Promise<{ list: NotificationView[]; unread: number }> => {
  const page = (await p.req("GET", "notifications")).json() as NotificationsPage;
  return { list: page.notifications.filter((n) => n.kind === "table.turn"), unread: page.unread };
};

describe("table.turn notifications", () => {
  it("written when the turn reaches a person; one per table, a new id each time; read when the turn moves on", async () => {
    const s = await tableScene(app);
    await ok(s.o.req("PUT", `tables/${s.tid}/gm`, {}));
    await ok(s.p.req("POST", `tables/${s.tid}/seats`, { characterName: "Mara" }), 201);
    await ok(s.m.req("POST", `tables/${s.tid}/seats`, { characterName: "Pip" }), 201);
    let v = await fight(s.tid, s.o, 20, 10); // Mara, then Pip
    let p = await turnNotes(s.p);
    expect(p.list).toHaveLength(1);
    expect(p.list[0]).toEqual({
      id: expect.any(String), kind: "table.turn", createdAt: expect.any(String), roomId: s.roomId, roomName: expect.any(String), tableId: s.tid,
      turn: v.turn!.number, // 2026-12-04: the turn number it is for (what end_turn's expectTurn takes)
    });
    const firstId = p.list[0].id;
    expect((await turnNotes(s.m)).list).toEqual([]);
    v = await ok(s.p.req("POST", `tables/${s.tid}/turn/next`, { expectTurn: v.turn!.number })); // Mara ends: Pip's turn
    p = await turnNotes(s.p);
    expect(p.list[0].readAt).toEqual(expect.any(String)); // the turn moved on from Mara: her notice is read
    const m = await turnNotes(s.m);
    expect(m.list).toHaveLength(1);
    expect(m.list[0]).not.toHaveProperty("readAt");
    v = await ok(s.m.req("POST", `tables/${s.tid}/turn/next`, { expectTurn: v.turn!.number })); // round 2: Mara again
    p = await turnNotes(s.p);
    // Turn notices (2026-12-04): a NEW row with a new id, unread, replacing the earlier one (gone): still one a table.
    expect(p.list).toHaveLength(1);
    expect(p.list[0]).not.toHaveProperty("readAt");
    expect(p.list[0].id).not.toBe(firstId);
    expect(p.list[0]).toMatchObject({ replaces: firstId, turn: v.turn!.number });
    const rows = await db.select().from(notifications).where(and(eq(notifications.userId, s.p.id), eq(notifications.kind, "table.turn")));
    expect(rows).toHaveLength(1);
    await ok(s.o.req("POST", `tables/${s.tid}/turn/clear`)); // END FIGHT: every unread one at the table is read
    expect((await turnNotes(s.p)).list[0].readAt).toEqual(expect.any(String));
    expect((await turnNotes(s.m)).list.every((n) => n.readAt)).toBe(true);
  });

  it("never to the member who moved the turn to themselves (the GM, seated, rolls and goes first)", async () => {
    const s = await tableScene(app);
    await ok(s.o.req("PUT", `tables/${s.tid}/gm`, {}));
    await ok(s.o.req("POST", `tables/${s.tid}/seats`, { characterName: "The GM's own" }), 201);
    await fight(s.tid, s.o, 20); // the GM's seat is first: rolled by the GM
    expect((await turnNotes(s.o)).list).toEqual([]);
  });

  it("closed, with no table or room named, once the reader has left the room", async () => {
    const s = await tableScene(app);
    await ok(s.o.req("PUT", `tables/${s.tid}/gm`, {}));
    await ok(s.p.req("POST", `tables/${s.tid}/seats`, { characterName: "Mara" }), 201);
    await fight(s.tid, s.o, 20);
    expect((await turnNotes(s.p)).list[0]).toMatchObject({ tableId: s.tid, roomId: s.roomId });
    await ok(s.p.req("DELETE", `rooms/${s.roomId}/members/me`), 204);
    const [after] = (await turnNotes(s.p)).list;
    expect(after).toMatchObject({ kind: "table.turn", closed: true });
    for (const k of ["tableId", "roomId", "roomName"]) expect(after).not.toHaveProperty(k);
  });

  it("an agent seat gets one too: list_notifications shows it, and the wait says it is unread", async () => {
    const s = await tableScene(app);
    await ok(s.o.req("PUT", `tables/${s.tid}/gm`, {}));
    const a = await agentAt(app, s.o, s.roomId, { scope: "mentions" });
    await ok(s.o.req("POST", `tables/${s.tid}/seats`, { characterName: "Bolt", member: { type: "agent", id: a.agent.id } }), 201);
    await fight(s.tid, s.o, 20);
    const listed = await mcpCall(app, a.key, "list_notifications", {});
    expect(listed.isError, listed.text).toBe(false);
    const page = JSON.parse(listed.text) as NotificationsPage;
    expect(page.notifications.find((n) => n.kind === "table.turn")).toMatchObject({ tableId: s.tid, roomId: s.roomId });
    const wait = await bearer(a.key, "GET", "messages/wait?cursor=0&timeout=0");
    expect(wait.statusCode, wait.body).toBe(200);
    expect(wait.json().unreadNotifications).toBeGreaterThanOrEqual(1);
  });
});
