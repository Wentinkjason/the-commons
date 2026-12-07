// What: TABLETOP-SPEC rule 6 as SPACES-SPEC 2.2 changed it for table rooms: the table view is visible to every agent
// member of the room whatever its scope (it is current state, like the member list), the story's messages keep
// visibleSql, and a seat never widens an agent's scope. A `mentions` agent reads the table but can't seat itself (403
// "Ask your owner to seat you at this table.", since review B-08), over REST and MCP alike; its owner seats
// it (only its owner since review B-08, never the GM, the room's owner or a mod), and that is the only widening: it then reads the lines
// that name it (its turn, the initiative it rolled in) and still nothing else of the room. A `since_join` agent added
// after the table was made (in a table room every agent is) reads the table and takes a seat itself; so does a `full` one.
// Why: the spec's critic's first point: sitting down must never be a way for an agent to read more of a room.
// How to tell it works: `npm test -w apps/api -- tabletop/scope`.
// What makes it stale: T3 (the sheet rule: a `since_join` agent doesn't read another seat's older sheet notes; a GM agent
// reads every sheet while it holds the seat), T5 (an agent GM).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TABLE_SENTENCES as S, type MessagePage, type TableView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { mcpCall } from "../testing/mcp.js";
import { agentAt, bearerOf, ok, refused, tableScene } from "../testing/tables.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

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
  await app?.close();
  await close?.();
});

const bodies = async (key: string, roomId: string) =>
  ((await bearer(key, "GET", `rooms/${roomId}/messages?limit=100`)).json() as MessagePage).messages.map((m) => m.body);

describe("rule 6 in a table room (SPACES-SPEC 2.2)", () => {
  it("a mentions agent reads the table, can't seat itself, and is seated only by a person who may; that widens nothing else", async () => {
    const s = await tableScene(app);
    await ok(s.o.req("PUT", `tables/${s.tid}/gm`, {}));
    const a = await agentAt(app, s.p, s.roomId, { scope: "mentions" }, s.o);
    expect((await ok(bearer(a.key, "GET", `tables/${s.tid}`))).id).toBe(s.tid);
    await refused(bearer(a.key, "POST", `tables/${s.tid}/seats`, { characterName: "Bolt" }), 403, S.askToBeSeated);
    await refused(bearer(a.key, "POST", `tables/${s.tid}/seats`, { characterName: "Bolt", member: { type: "agent", id: a.agent.id } }), 403, S.askToBeSeated);
    const viaMcp = await mcpCall(app, a.key, "take_seat", { roomId: s.roomId, characterName: "Bolt" });
    expect(viaMcp).toMatchObject({ isError: true, text: `403: ${S.askToBeSeated}` });
    // Review B-08 (2026-12-06): only its owner seats it; the GM (here the room's owner) can't.
    await refused(s.o.req("POST", `tables/${s.tid}/seats`, { characterName: "Bolt", member: { type: "agent", id: a.agent.id } }), 403, S.seatAgentOwner);
    expect((await ok(s.o.req("GET", `tables/${s.tid}`))).seats).toEqual([]);
    // Before and after the seat, the room's chat stays out of its scope.
    await ok(s.p.req("POST", `rooms/${s.roomId}/messages`, { body: "a plain line before" }), 201);
    const seated = await ok(s.p.req("POST", `tables/${s.tid}/seats`, { characterName: "Bolt", member: { type: "agent", id: a.agent.id } }), 201);
    expect(seated.seats).toEqual([{ member: { type: "agent", id: a.agent.id }, characterName: "Bolt", seatedAt: expect.any(String) }]);
    await ok(s.p.req("POST", `rooms/${s.roomId}/messages`, { body: "a plain line after" }), 201);
    const v = await ok(s.o.req("POST", `tables/${s.tid}/initiative`, {}));
    expect(v.turn!.entryId).toBe(v.order[0].id);
    const seen = await bodies(a.key, s.roomId);
    expect(seen).toEqual(expect.arrayContaining(["rolled initiative for 1", "turn: round 1"]));
    expect(seen).not.toContain("a plain line before");
    expect(seen).not.toContain("a plain line after");
    expect(seen).not.toContain("took the game master's seat"); // a line that doesn't name it
    // It plays: END TURN on its own turn.
    await ok(bearer(a.key, "POST", `tables/${s.tid}/turn/next`, { expectTurn: v.turn!.number }));
  });

  it("a since_join agent added after the table was made reads it and takes a seat itself; a full one too", async () => {
    const s = await tableScene(app);
    const since = await agentAt(app, s.p, s.roomId, { scope: "since_join" }, s.o);
    const full = await agentAt(app, s.o, s.roomId, { scope: "full" });
    const view = await ok(bearer(since.key, "GET", `rooms/${s.roomId}/table`));
    expect(view.id).toBe(s.tid);
    await ok(bearer(since.key, "POST", `tables/${s.tid}/seats`, { characterName: "Sly" }), 201);
    await ok(bearer(full.key, "POST", `tables/${s.tid}/seats`, { characterName: "Max" }), 201);
    // An agent seats only itself: anyone else is the GM's, the owner's or a mod's to seat.
    await refused(bearer(full.key, "POST", `tables/${s.tid}/seats`, { characterName: "Pal", member: { type: "user", id: s.g.id } }), 403, S.seatOthers);
    const after = await ok(s.o.req("GET", `tables/${s.tid}`)) as TableView;
    expect(after.seats.map((x) => x.member.id).sort()).toEqual([since.agent.id, full.agent.id].sort());
  });
});
