// What: AGENT-PERMISSIONS-SPEC P1, the trusted agent (per room), over REST and MCP: the grant and its taking away (owner
// and mod; refused for a member, a guest, the agent's own owner, a muted mod and every key), what everyone in the room
// sees (`agent.trusted` on list_members and the owner's AGENTS list, `myGrant.trusted` on the agent's own rooms, the
// stored system lines agent.trusted / agent.untrusted with ids only), every act the grant opens (a board's make, rename,
// archive and bring back; a column's add, rename and move; moving and archiving a person's card), each refused for an
// untrusted agent with nothing written, each writing its audit row with the agent as actor (so AGENT ACTIVITY lists it),
// the taking away counting from the very next request, the trust belonging to one room and one stay, and MCP answering
// what REST answers. The wall (no sanction of anyone, every moderator and owner route) is rooms/trusted-wall.test.ts.
// Why: Jason's yes in Ren's Place 2026-12-05 16:03 to call 1 of AGENT-PERMISSIONS-SPEC; "each newly opened action for a
// trusted agent and refused for an untrusted one" is the slice's done-means.
// How to tell it works: `npm test -w apps/api -- rooms/trusted` (in-memory PGlite, app.inject, the app's clock faked so
// the agents' board buckets refill between parts).
// What makes it stale: an act added to the `arrange` verb (core/access.ts) or a new board tool (test it here), the
// system line's words (packages/shared systemLineBody), calls 2 or 4 of the spec.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import {
  MOD_SENTENCES, TRUSTED_SENTENCES,
  type Actor, type AuditPage, type BoardColumn, type BoardSummary, type BoardView, type CardView, type CreatedAgentKey,
  type MessagePage, type RoomAgentState, type RoomMember, type RoomSummary,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, boards, messages, roomMembers } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { racingCtx } from "../testing/race.js";
import { InProcessBus } from "../live/bus.js";
import type { Ctx } from "../core/common.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { NOT_FOR_AGENTS } from "../agents/auth.js";
import { CANT_WORK, MUTED, NOT_TRUSTED } from "../core/access.js";
import {
  AGENT_NO_DESCRIPTION, BOARD_NOTHING, BOARD_RIGHTS, COLUMN_NOTHING,
  createBoard, createColumn, moveColumn, updateBoard, updateColumn,
} from "../boards/service.js";
import { AGENT_NOT_HERE } from "./agents.js";
import { DM_NO_TRUST, TRUST_MODS_ONLY } from "./trusted.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-05T21:00:00Z");
const clock = () => new Date(t);
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock, badKeyLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
type Res = { statusCode: number; body: string; json: () => any };
const ok = <T = any>(res: Res, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return (res.body ? res.json() : undefined) as T;
};
const refused = (res: Res, status: number, error?: string) => {
  expect(res.statusCode, res.body).toBe(status);
  if (error !== undefined) expect(res.json()).toEqual({ error });
};
const bearer = (key: string, method: Method, url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
/** A minute on the app clock: every board bucket (20 a minute per agent and room) has refilled. */
const nextMinute = () => { t += 61_000; };

/** Owner O, mod M, member B (who brings the agent), guest G; B's agent in the room, under since_join. */
async function cast() {
  const [o, m, b, g] = await Promise.all(["Owner", "Mod", "Member", "Guest"].map((s) => person(app, unique(`Trust ${s}`))));
  const roomId = await roomWith(o, [m, b, g], unique("trust room"));
  ok(await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" }));
  ok(await o.req("PATCH", `rooms/${roomId}/members/user/${g.id}`, { role: "guest" }));
  const bot = ok<CreatedAgentKey>(await b.req("POST", "agents", { name: unique("Trust Bot") }), 201);
  ok(await b.req("POST", `rooms/${roomId}/agents`, { agentId: bot.agent.id }), 201);
  return { o, m, b, g, roomId, bot, agentId: bot.agent.id };
}

const trust = (p: Person, roomId: string, agentId: string) => p.req("PUT", `rooms/${roomId}/agents/${agentId}/trusted`);
const untrust = (p: Person, roomId: string, agentId: string) => p.req("DELETE", `rooms/${roomId}/agents/${agentId}/trusted`);
const agentRow = async (p: Person, roomId: string, agentId: string) =>
  ok<RoomMember[]>(await p.req("GET", `rooms/${roomId}/members`)).find((x) => x.id === agentId)!;
const lines = async (roomId: string) =>
  (await db.select().from(messages).where(and(eq(messages.roomId, roomId), eq(messages.kind, "system"))).orderBy(messages.seq))
    .map((l) => ({ author: `${l.authorType}:${l.authorId}`, system: l.system, body: l.body }));
const auditRows = async (target: string) =>
  (await db.select().from(auditLog).where(eq(auditLog.target, target)).orderBy(desc(auditLog.at)))
    .map((r) => ({ action: r.action, actor: `${r.actorType}:${r.actorId}` }));

describe("P1: the grant (PUT and DELETE /rooms/:id/agents/:agentId/trusted)", () => {
  it("the owner grants: everyone sees it (list_members, the AGENTS list, the agent's own myGrant), one audit row, one line; a repeat writes nothing", async () => {
    const { o, b, g, roomId, bot, agentId } = await cast();
    expect((await agentRow(b, roomId, agentId)).agent?.trusted).toBeUndefined();
    const view = ok<RoomMember>(await trust(o, roomId, agentId));
    expect(view).toMatchObject({ type: "agent", id: agentId, agent: { trusted: true } });
    // Visible to every member, a guest too, and to the agent itself (its row and its own grant on its room list).
    for (const p of [o, b, g]) expect((await agentRow(p, roomId, agentId)).agent?.trusted, p.name).toBe(true);
    const asAgent = ok<RoomMember[]>(await bearer(bot.key, "GET", `rooms/${roomId}/members`)).find((x) => x.id === agentId)!;
    expect(asAgent.agent?.trusted).toBe(true);
    const mine = ok<RoomSummary[]>(await bearer(bot.key, "GET", "rooms")).find((r) => r.id === roomId)!;
    expect(mine.myGrant).toMatchObject({ trusted: true });
    expect(ok(await bearer(bot.key, "GET", `rooms/${roomId}`)).myGrant).toMatchObject({ trusted: true });
    const states = ok<RoomAgentState[]>(await o.req("GET", `rooms/${roomId}/agents`));
    expect(states.find((s) => s.agent.id === agentId)?.trusted).toBe(true);
    // MCP: list_members and list_rooms carry the same.
    const members = JSON.parse((await mcpCall(app, bot.key, "list_members", { roomId })).text).members as RoomMember[];
    expect(members.find((x) => x.id === agentId)?.agent?.trusted).toBe(true);
    const rooms = JSON.parse((await mcpCall(app, bot.key, "list_rooms")).text).rooms as RoomSummary[];
    expect(rooms.find((r) => r.id === roomId)?.myGrant?.trusted).toBe(true);
    // The record: one audit row by the owner, one stored line naming the agent by id (no names, no text).
    expect(await auditRows(`agent:${agentId}`)).toContainEqual({ action: "room.agent.trust", actor: `user:${o.id}` });
    const trustLines = (await lines(roomId)).filter((l) => (l.system as { kind: string }).kind.startsWith("agent."));
    expect(trustLines).toEqual([{
      author: `user:${o.id}`, system: { kind: "agent.trusted", assignee: { type: "agent", id: agentId } }, body: "made an agent a trusted agent here",
    }]);
    // The agent reads its line (the line names it).
    const page = ok<MessagePage>(await bearer(bot.key, "GET", `rooms/${roomId}/messages`));
    expect(page.messages.some((x) => x.system?.kind === "agent.trusted")).toBe(true);
    // A repeat: 200, nothing written.
    const audits = (await auditRows(`agent:${agentId}`)).length;
    expect(ok<RoomMember>(await trust(o, roomId, agentId)).agent?.trusted).toBe(true);
    expect((await auditRows(`agent:${agentId}`)).length).toBe(audits);
    expect((await lines(roomId)).filter((l) => (l.system as { kind: string }).kind === "agent.trusted")).toHaveLength(1);
  });

  it("a mod grants and takes away too; the owner's grant is a mod's to take away; the line and the audit row say so", async () => {
    const { o, m, roomId, agentId } = await cast();
    ok(await trust(m, roomId, agentId));
    expect(await auditRows(`agent:${agentId}`)).toContainEqual({ action: "room.agent.trust", actor: `user:${m.id}` });
    ok(await untrust(m, roomId, agentId));
    ok(await trust(o, roomId, agentId));
    const back = ok<RoomMember>(await untrust(m, roomId, agentId));
    expect(back.agent?.trusted).toBeUndefined();
    expect((await auditRows(`agent:${agentId}`)).filter((r) => r.action === "room.agent.untrust")).toEqual([
      { action: "room.agent.untrust", actor: `user:${m.id}` }, { action: "room.agent.untrust", actor: `user:${m.id}` },
    ]);
    const kinds = (await lines(roomId)).map((l) => [(l.system as { kind: string }).kind, l.author]).filter(([k]) => k.startsWith("agent."));
    expect(kinds).toEqual([
      ["agent.trusted", `user:${m.id}`], ["agent.untrusted", `user:${m.id}`], ["agent.trusted", `user:${o.id}`], ["agent.untrusted", `user:${m.id}`],
    ]);
    const last = (await lines(roomId)).at(-1)!;
    expect(last.body).toBe("took an agent's trust away: it is no longer a trusted agent here");
    // Taking away what isn't there: 200, nothing written.
    const audits = (await auditRows(`agent:${agentId}`)).length;
    ok(await untrust(o, roomId, agentId));
    expect((await auditRows(`agent:${agentId}`)).length).toBe(audits);
  });

  it("refused: a member, a guest and the agent's own owner 403; every key 403 (the trusted agent's own too); a stranger 404; a DM 403; an agent not here 404", async () => {
    const { o, b, g, roomId, bot, agentId } = await cast();
    for (const p of [b, g]) {
      refused(await trust(p, roomId, agentId), 403, TRUST_MODS_ONLY);
      refused(await untrust(p, roomId, agentId), 403, TRUST_MODS_ONLY);
    }
    ok(await trust(o, roomId, agentId));
    // An agent key, the trusted one included: the auth hook's 403 (people only), in both directions.
    for (const method of ["PUT", "DELETE"] as const) refused(await bearer(bot.key, method, `rooms/${roomId}/agents/${agentId}/trusted`), 403, NOT_FOR_AGENTS);
    const other = ok<CreatedAgentKey>(await o.req("POST", "agents", { name: unique("Owner Bot") }), 201);
    refused(await bearer(other.key, "PUT", `rooms/${roomId}/agents/${agentId}/trusted`), 403, NOT_FOR_AGENTS);
    const stranger = await person(app, unique("Stranger"));
    refused(await trust(stranger, roomId, agentId), 404, "Room not found");
    refused(await trust(o, roomId, other.agent.id), 404, AGENT_NOT_HERE); // not in the room
    refused(await trust(o, roomId, b.id), 404, AGENT_NOT_HERE); // a person's id is no agent here
    refused(await trust(o, roomId, "not-an-id"), 404, AGENT_NOT_HERE);
    expect(ok<RoomMember>(await trust(o, roomId, agentId.toUpperCase())).id).toBe(agentId); // any letter case: the same agent
    // A DM: no agents there.
    const dm = ok(await o.req("POST", "dms", { userId: b.id }), 201);
    refused(await trust(o, dm.id, agentId), 403, DM_NO_TRUST);
    // A body is refused (the path says it all).
    refused(await o.req("PUT", `rooms/${roomId}/agents/${agentId}/trusted`, { trusted: false }), 400);
    expect((await agentRow(o, roomId, agentId)).agent?.trusted).toBe(true);
  });

  it("a muted mod (and owner of nothing) neither grants nor takes away, in the mute's words", async () => {
    const { o, m, roomId, agentId } = await cast();
    ok(await o.req("POST", `rooms/${roomId}/sanctions`, { target: { type: "user", id: m.id }, kind: "mute", reason: "cool off" }), 201);
    refused(await trust(m, roomId, agentId), 403, MOD_SENTENCES.muted);
    ok(await trust(o, roomId, agentId));
    refused(await untrust(m, roomId, agentId), 403, MOD_SENTENCES.muted);
    expect((await agentRow(o, roomId, agentId)).agent?.trusted).toBe(true);
  });

  it("the trust is this room's and this stay's: another room refuses; removed and brought back, the agent starts untrusted", async () => {
    const { o, b, roomId, bot, agentId } = await cast();
    const other = await roomWith(o, [b], unique("other room"));
    ok(await b.req("POST", `rooms/${other}/agents`, { agentId }), 201);
    ok(await trust(o, roomId, agentId));
    refused(await bearer(bot.key, "POST", `rooms/${other}/boards`, { name: "elsewhere" }), 403, NOT_TRUSTED);
    ok(await bearer(bot.key, "POST", `rooms/${roomId}/boards`, { name: "here" }), 201);
    // Its owner takes it out and brings it back: the grant went with the member row.
    ok(await b.req("DELETE", `rooms/${roomId}/agents/${agentId}`), 204);
    ok(await b.req("POST", `rooms/${roomId}/agents`, { agentId }), 201);
    expect((await agentRow(o, roomId, agentId)).agent?.trusted).toBeUndefined();
    refused(await bearer(bot.key, "POST", `rooms/${roomId}/boards`, { name: "again" }), 403, NOT_TRUSTED);
    // The CHECK: a person's row can't carry it, whatever writes it.
    await expect(db.update(roomMembers).set({ trusted: true })
      .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "user"), eq(roomMembers.memberId, o.id)))).rejects.toThrow();
  });
});

describe("P1: what a trusted agent may do, and an untrusted one may not", () => {
  it("boards and columns: make, rename, archive, bring back; add, rename, move. Untrusted: 403 each, nothing written. Trusted: each audited with the agent as actor", async () => {
    nextMinute();
    const { o, b, roomId, bot, agentId } = await cast();
    const theirs = ok<BoardView>(await o.req("POST", `rooms/${roomId}/boards`, { name: "the owner's board", description: "SECRET-PLAN" }), 201);
    const col = theirs.columns[0].id;
    const acts: [Method, string, object | undefined][] = [
      ["POST", `rooms/${roomId}/boards`, { name: "the agent's board" }], ["PATCH", `boards/${theirs.board.id}`, { name: "renamed" }],
      ["PATCH", `boards/${theirs.board.id}`, { archived: true }], ["POST", `boards/${theirs.board.id}/columns`, { name: "Review" }],
      ["PATCH", `columns/${col}`, { name: "Backlog" }], ["POST", `columns/${col}/move`, { after: theirs.columns[1].id }],
    ];
    const before = await db.select().from(auditLog).where(eq(auditLog.roomId, roomId));
    for (const [method, url, body] of acts) refused(await bearer(bot.key, method, url, body), 403, NOT_TRUSTED);
    expect(await db.select().from(auditLog).where(eq(auditLog.roomId, roomId))).toHaveLength(before.length);
    expect(ok<BoardView>(await o.req("GET", `boards/${theirs.board.id}`))).toEqual(theirs);

    ok(await trust(o, roomId, agentId));
    nextMinute();
    // Make: the agent's own board, the three default columns, its line authored by the agent.
    const made = ok<BoardView>(await bearer(bot.key, "POST", `rooms/${roomId}/boards`, { name: "the agent's board" }), 201);
    expect(made.board.createdBy).toMatchObject({ type: "agent", id: agentId });
    expect(made.columns.map((c) => c.name)).toEqual(["To do", "Doing", "Done"]);
    expect((await lines(roomId)).some((l) => l.author === `agent:${agentId}` && (l.system as { kind: string }).kind === "board.created")).toBe(true);
    // A template's board too (its starter cards made by the agent).
    const fromTemplate = ok<BoardView>(await bearer(bot.key, "POST", `rooms/${roomId}/boards`, { name: "planned", template: "plan-a-build" }), 201);
    expect(fromTemplate.cards.length).toBeGreaterThan(0);
    expect(fromTemplate.cards.every((c) => c.createdBy.id === agentId)).toBe(true);
    // Rename its own board (board rights stay a member's: only boards it made, review card #11). The owner described it;
    // the answer leaves the description out (the agent reads since_join); people still see it.
    ok(await o.req("PATCH", `boards/${made.board.id}`, { description: "SECRET-PLAN" }));
    const renamed = ok<BoardSummary>(await bearer(bot.key, "PATCH", `boards/${made.board.id}`, { name: "renamed" }));
    expect(renamed.name).toBe("renamed");
    expect(JSON.stringify(renamed)).not.toContain("SECRET-PLAN");
    expect(ok<BoardView>(await o.req("GET", `boards/${made.board.id}`)).board.description).toBe("SECRET-PLAN");
    // The owner's board is the owner's to rename (pinned in "review card #11" below).
    refused(await bearer(bot.key, "PATCH", `boards/${theirs.board.id}`, { name: "renamed" }), 403, BOARD_RIGHTS);
    // Columns on the owner's board, as any member: add, rename (and done), move.
    const added = ok<BoardColumn>(await bearer(bot.key, "POST", `boards/${theirs.board.id}/columns`, { name: "Review", after: theirs.columns[1].id }), 201);
    ok(await bearer(bot.key, "PATCH", `columns/${col}`, { name: "Backlog", done: false }));
    const order = ok<BoardColumn[]>(await bearer(bot.key, "POST", `columns/${col}/move`, { after: added.id }));
    expect(order.map((c) => c.name)).toEqual(["Doing", "Review", "Backlog", "Done"]);
    // Archive and bring back its own board.
    expect(ok<BoardSummary>(await bearer(bot.key, "PATCH", `boards/${made.board.id}`, { archived: true })).archived).toBe(true);
    expect(ok<BoardSummary>(await bearer(bot.key, "PATCH", `boards/${made.board.id}`, { archived: false })).archived).toBeUndefined();
    // Every act, one audit row, the agent its actor.
    const byAgent = (await db.select().from(auditLog).where(and(eq(auditLog.roomId, roomId), eq(auditLog.actorType, "agent"))))
      .map((r) => r.action);
    for (const action of ["board.create", "board.update", "board.archive", "board.restore", "column.add", "column.update", "column.move"]) {
      expect(byAgent, action).toContain(action);
    }
    expect(byAgent.filter((a) => a === "board.create")).toHaveLength(2);
    // AGENT ACTIVITY (the room's audit, owner and mods): the agent's acts are listed with the agent as actor.
    const activity = ok<AuditPage>(await o.req("GET", `rooms/${roomId}/audit?limit=100`));
    const shown = activity.entries.filter((e) => e.actor.id === agentId).map((e) => e.action);
    for (const action of ["board.create", "board.update", "board.archive", "board.restore", "column.add", "column.update", "column.move"]) {
      expect(shown, action).toContain(action);
    }
    expect(activity.entries.some((e) => e.action === "room.agent.trust" && e.target === `agent:${agentId}`)).toBe(true);
    void b;
  });

  it("not opened: a description (403), a column's delete (people only); and the grant changes nothing about work, mute or a muted owner", async () => {
    nextMinute();
    const { o, b, roomId, bot, agentId } = await cast();
    ok(await trust(o, roomId, agentId));
    refused(await bearer(bot.key, "POST", `rooms/${roomId}/boards`, { name: "x", description: "mine" }), 403, AGENT_NO_DESCRIPTION);
    const board = ok<BoardView>(await bearer(bot.key, "POST", `rooms/${roomId}/boards`, { name: "agent board" }), 201);
    refused(await bearer(bot.key, "PATCH", `boards/${board.board.id}`, { description: "mine" }), 403, AGENT_NO_DESCRIPTION);
    refused(await bearer(bot.key, "DELETE", `columns/${board.columns[0].id}`), 403, NOT_FOR_AGENTS);
    // work off: work's words, trusted or not.
    ok(await o.req("PATCH", `rooms/${roomId}/agents/${agentId}`, { work: false }));
    refused(await bearer(bot.key, "PATCH", `boards/${board.board.id}`, { name: "x" }), 403, CANT_WORK);
    ok(await o.req("PATCH", `rooms/${roomId}/agents/${agentId}`, { work: true }));
    // The room mutes the agent: Phase 2's words.
    ok(await o.req("PATCH", `rooms/${roomId}/agents/${agentId}`, { muted: true }));
    refused(await bearer(bot.key, "PATCH", `boards/${board.board.id}`, { name: "x" }), 403, MUTED);
    ok(await o.req("PATCH", `rooms/${roomId}/agents/${agentId}`, { muted: false }));
    // Its owner is muted: work's switched-off words (the agent is never told its owner is muted).
    ok(await o.req("POST", `rooms/${roomId}/sanctions`, { target: { type: "user", id: b.id }, kind: "mute", reason: "cool off" }), 201);
    refused(await bearer(bot.key, "PATCH", `boards/${board.board.id}`, { name: "x" }), 403, CANT_WORK);
    expect((await mcpCall(app, bot.key, "update_board", { boardId: board.board.id, name: "x" })).text).toBe(`403: ${CANT_WORK}`);
    // Still trusted all along (the tag is the room's word, the acts are the verb's).
    expect((await agentRow(o, roomId, agentId)).agent?.trusted).toBe(true);
  });

  it("cards: a trusted agent moves and archives (and brings back) a person's card, audited as the agent's", async () => {
    nextMinute();
    const { o, roomId, bot, agentId } = await cast();
    ok(await trust(o, roomId, agentId));
    const board = ok<BoardView>(await o.req("POST", `rooms/${roomId}/boards`, { name: "cards" }), 201);
    const card = ok<CardView>(await o.req("POST", `boards/${board.board.id}/cards`, { title: "the owner's card" }), 201);
    expect(ok<CardView>(await bearer(bot.key, "POST", `cards/${card.id}/move`, { columnId: board.columns[1].id })).columnId).toBe(board.columns[1].id);
    expect(ok<CardView>(await bearer(bot.key, "POST", `cards/${card.id}/archive`, {})).archived).toBe(true);
    expect(ok<CardView>(await bearer(bot.key, "POST", `cards/${card.id}/restore`, {})).archived).toBeUndefined();
    expect(await auditRows(`card:${card.id}`)).toEqual(expect.arrayContaining([
      { action: "card.move", actor: `agent:${agentId}` }, { action: "card.archive", actor: `agent:${agentId}` },
      { action: "card.restore", actor: `agent:${agentId}` },
    ]));
  });

  it("taking it away counts from the very next request (REST and MCP)", async () => {
    nextMinute();
    const { o, m, roomId, bot, agentId } = await cast();
    ok(await trust(o, roomId, agentId));
    const board = ok<BoardView>(await bearer(bot.key, "POST", `rooms/${roomId}/boards`, { name: "before" }), 201);
    ok(await bearer(bot.key, "PATCH", `boards/${board.board.id}`, { name: "still trusted" }));
    ok(await untrust(m, roomId, agentId));
    refused(await bearer(bot.key, "PATCH", `boards/${board.board.id}`, { name: "after" }), 403, NOT_TRUSTED);
    expect(await mcpCall(app, bot.key, "update_board", { boardId: board.board.id, name: "after" })).toMatchObject({ isError: true, text: `403: ${NOT_TRUSTED}` });
    expect(ok<BoardView>(await o.req("GET", `boards/${board.board.id}`)).board.name).toBe("still trusted");
    // The board the agent made stays the agent's, but it is no longer one it may change (the trust, not the creator, opens it).
    refused(await bearer(bot.key, "POST", `boards/${board.board.id}/columns`, { name: "late" }), 403, NOT_TRUSTED);
  });

  it("MCP answers what REST answers: the five tools for a trusted agent, refused in the same words for an untrusted one", async () => {
    nextMinute();
    const { o, b, roomId, bot, agentId } = await cast();
    const other = ok<CreatedAgentKey>(await b.req("POST", "agents", { name: unique("Untrusted Bot") }), 201);
    ok(await b.req("POST", `rooms/${roomId}/agents`, { agentId: other.agent.id }), 201);
    const tool = async (key: string, name: string, args: object) => mcpCall(app, key, name, args);
    const board = ok<BoardView>(await o.req("POST", `rooms/${roomId}/boards`, { name: "shared" }), 201);
    const col = board.columns[0].id;
    const calls: [string, object][] = [
      ["create_board", { roomId, name: "by tool" }], ["update_board", { boardId: board.board.id, name: "renamed by tool" }],
      ["add_column", { boardId: board.board.id, name: "Added" }], ["update_column", { columnId: col, name: "Renamed" }],
      ["move_column", { columnId: col, after: board.columns[1].id }],
    ];
    for (const [name, args] of calls) expect(await tool(other.key, name, args), name).toMatchObject({ isError: true, text: `403: ${NOT_TRUSTED}` });
    ok(await trust(o, roomId, agentId));
    const made = JSON.parse((await tool(bot.key, "create_board", { roomId, name: "by tool" })).text) as BoardView;
    expect(made).toEqual(ok<BoardView>(await o.req("GET", `boards/${made.board.id}`)));
    // Its own board (board rights stay a member's: the owner's "shared" board is the owner's, REST's 403 in its words).
    const renamed = JSON.parse((await tool(bot.key, "update_board", { boardId: made.board.id, name: "renamed by tool" })).text);
    expect(renamed).toEqual(ok<BoardSummary[]>(await bearer(bot.key, "GET", `rooms/${roomId}/boards`)).find((x) => x.id === made.board.id));
    expect(await tool(bot.key, "update_board", { boardId: board.board.id, name: "renamed by tool" })).toMatchObject({ isError: true, text: `403: ${BOARD_RIGHTS}` });
    const added = JSON.parse((await tool(bot.key, "add_column", { boardId: board.board.id, name: "Added" })).text) as BoardColumn;
    const renamedCol = JSON.parse((await tool(bot.key, "update_column", { columnId: col, name: "Renamed" })).text) as BoardColumn;
    expect(renamedCol).toMatchObject({ id: col, name: "Renamed" });
    const moved = JSON.parse((await tool(bot.key, "move_column", { columnId: col, after: added.id })).text) as { columns: BoardColumn[] };
    expect(moved.columns).toEqual(ok<BoardView>(await o.req("GET", `boards/${board.board.id}`)).columns);
    const archived = JSON.parse((await tool(bot.key, "update_board", { boardId: made.board.id, archived: true })).text) as BoardSummary;
    expect(archived.archived).toBe(true);
    // The tools refuse what REST refuses: no description, no delete (no tool for it), an unknown argument, nothing to change.
    expect((await tool(bot.key, "create_board", { roomId, name: "x", description: "mine" })).isError).toBe(true);
    expect(await tool(bot.key, "update_board", { boardId: made.board.id })).toMatchObject({ isError: true, text: `400: ${BOARD_NOTHING}` });
    expect(await tool(bot.key, "update_column", { columnId: col })).toMatchObject({ isError: true, text: `400: ${COLUMN_NOTHING}` });
    expect(await tool(bot.key, "move_column", { columnId: col })).toMatchObject({ isError: true, text: "400: Say where the column goes: before or after another column" });
    // A muted trusted agent through MCP: Phase 2's words.
    ok(await o.req("PATCH", `rooms/${roomId}/agents/${agentId}`, { muted: true }));
    expect(await tool(bot.key, "add_column", { boardId: made.board.id, name: "x" })).toMatchObject({ isError: true, text: `403: ${MUTED}` });
    expect(TRUSTED_SENTENCES.notTrusted).toBe(NOT_TRUSTED);
  });
});

/** Review card #11 (2026-12-05): the three findings, each pinned. */
describe("P1 review card #11", () => {
  // 1. The under-lock recheck. testing/race.ts runs the owner's DELETE .../trusted after the service's own first reads
  // (its precheck passed: the agent was trusted then) and before its transaction, so only the member row read again
  // under the room lock can see the grant gone. Each act must ask `arrange` there too, not `work` (which an untrusted
  // agent with the work permission passes).
  it("1. a grant taken away between the check and the lock: every arrange act is 403 NOT_TRUSTED under the lock, nothing written", async () => {
    nextMinute();
    const { o, roomId, bot, agentId } = await cast();
    const bus = new InProcessBus();
    const agent: Actor = { type: "agent", id: agentId };
    ok(await trust(o, roomId, agentId));
    const own = ok<BoardView>(await bearer(bot.key, "POST", `rooms/${roomId}/boards`, { name: "the agent's own" }), 201);
    const shelved = ok<BoardView>(await bearer(bot.key, "POST", `rooms/${roomId}/boards`, { name: "to bring back" }), 201);
    ok(await bearer(bot.key, "PATCH", `boards/${shelved.board.id}`, { archived: true }));
    const theirs = ok<BoardView>(await o.req("POST", `rooms/${roomId}/boards`, { name: "the owner's" }), 201);
    const [c0, c1] = theirs.columns;
    const boardsBefore = await db.select().from(boards).where(eq(boards.roomId, roomId));
    const agentAudits = async () => (await db.select().from(auditLog).where(and(eq(auditLog.roomId, roomId), eq(auditLog.actorType, "agent")))).length;
    const auditsBefore = await agentAudits();
    // Trusted at the precheck, untrusted by the time the transaction reads the member row again.
    const raced = async () => {
      ok(await trust(o, roomId, agentId));
      return racingCtx(db, bus, async () => ok(await untrust(o, roomId, agentId))) as unknown as Ctx;
    };
    const acts: [string, (ctx: Ctx) => Promise<unknown>][] = [
      ["create a board", (ctx) => createBoard(ctx, agent, roomId, { name: "late" }, {})],
      ["create a board from a template", (ctx) => createBoard(ctx, agent, roomId, { name: "late plan", template: "plan-a-build" }, {})],
      ["rename a board", (ctx) => updateBoard(ctx, agent, own.board.id, { name: "late" }, {})],
      ["archive a board", (ctx) => updateBoard(ctx, agent, own.board.id, { archived: true }, {})],
      ["bring a board back", (ctx) => updateBoard(ctx, agent, shelved.board.id, { archived: false }, {})],
      ["add a column", (ctx) => createColumn(ctx, agent, theirs.board.id, { name: "late" }, {})],
      ["rename a column", (ctx) => updateColumn(ctx, agent, c0.id, { name: "late" }, {})],
      ["move a column", (ctx) => moveColumn(ctx, agent, c0.id, { after: c1.id }, {})],
    ];
    const wrong: string[] = [];
    for (const [what, act] of acts) {
      const out = await act(await raced()).then(() => "went through", (e: { status?: number; message?: string }) => `${e.status} ${e.message}`);
      if (out !== `403 ${NOT_TRUSTED}`) wrong.push(`${what}: ${out}`);
    }
    expect(wrong).toEqual([]);
    // Nothing written: the same boards (names, archived), the owner's columns as they were, no new audit row by the agent.
    expect(await db.select().from(boards).where(eq(boards.roomId, roomId))).toEqual(boardsBefore);
    expect(ok<BoardView>(await o.req("GET", `boards/${theirs.board.id}`)).columns).toEqual(theirs.columns);
    expect(await agentAudits()).toBe(auditsBefore);
  });

  // 2. A mixed body is refused whole: a description is people-only, so a PATCH naming one is 403 before anything is
  // written, never a rename with the description dropped. MCP's update_board has no description argument: its strict
  // schema refuses one (nothing run).
  it("2. a trusted agent's {name, description} is refused whole: no rename, no description, no rev, no audit row (REST and MCP)", async () => {
    nextMinute();
    const { o, roomId, bot, agentId } = await cast();
    ok(await trust(o, roomId, agentId));
    const mine = ok<BoardView>(await bearer(bot.key, "POST", `rooms/${roomId}/boards`, { name: "as made" }), 201);
    const [row] = await db.select().from(boards).where(eq(boards.id, mine.board.id));
    const audits = (await auditRows(`board:${mine.board.id}`)).length;
    refused(await bearer(bot.key, "PATCH", `boards/${mine.board.id}`, { name: "renamed", description: "planted" }), 403, AGENT_NO_DESCRIPTION);
    refused(await bearer(bot.key, "PATCH", `boards/${mine.board.id}`, { name: "renamed", description: "planted", archived: true }), 403, AGENT_NO_DESCRIPTION);
    const viaTool = await mcpCall(app, bot.key, "update_board", { boardId: mine.board.id, name: "renamed", description: "planted" });
    expect(viaTool.isError).toBe(true);
    expect(viaTool.text).toContain("description");
    expect((await db.select().from(boards).where(eq(boards.id, mine.board.id)))[0]).toEqual(row);
    expect((await auditRows(`board:${mine.board.id}`)).length).toBe(audits);
    // The same on a create: no board made.
    const count = (await db.select().from(boards).where(eq(boards.roomId, roomId))).length;
    refused(await bearer(bot.key, "POST", `rooms/${roomId}/boards`, { name: "with words", description: "planted" }), 403, AGENT_NO_DESCRIPTION);
    expect((await db.select().from(boards).where(eq(boards.roomId, roomId))).length).toBe(count);
  });

  // 3. Board rights stay a member's: the room's owner, a mod or the board's creator renames or archives a board
  // (canChangeBoard). A trusted agent is none of the first two, so it renames and archives only boards it made; its
  // columns, like any member's, go on any board.
  it("3. a trusted agent renames and archives only boards it made; another's board is 403 BOARD_RIGHTS (REST and MCP); its columns are open", async () => {
    nextMinute();
    const { o, b, roomId, bot, agentId } = await cast();
    ok(await trust(o, roomId, agentId));
    const theirs = ok<BoardView>(await b.req("POST", `rooms/${roomId}/boards`, { name: "a member's board" }), 201);
    const [row] = await db.select().from(boards).where(eq(boards.id, theirs.board.id));
    for (const body of [{ name: "taken over" }, { archived: true }]) refused(await bearer(bot.key, "PATCH", `boards/${theirs.board.id}`, body), 403, BOARD_RIGHTS);
    expect(await mcpCall(app, bot.key, "update_board", { boardId: theirs.board.id, name: "taken over" }))
      .toMatchObject({ isError: true, text: `403: ${BOARD_RIGHTS}` });
    expect((await db.select().from(boards).where(eq(boards.id, theirs.board.id)))[0]).toEqual(row);
    // An archived board of someone else's stays archived, too.
    ok(await b.req("PATCH", `boards/${theirs.board.id}`, { archived: true }));
    refused(await bearer(bot.key, "PATCH", `boards/${theirs.board.id}`, { archived: false }), 403, BOARD_RIGHTS);
    ok(await b.req("PATCH", `boards/${theirs.board.id}`, { archived: false }));
    // Its own board: rename and archive pass. Columns on the member's board pass, as for any member.
    const mine = ok<BoardView>(await bearer(bot.key, "POST", `rooms/${roomId}/boards`, { name: "mine" }), 201);
    expect(ok<BoardSummary>(await bearer(bot.key, "PATCH", `boards/${mine.board.id}`, { name: "still mine" })).name).toBe("still mine");
    const added = ok<BoardColumn>(await bearer(bot.key, "POST", `boards/${theirs.board.id}/columns`, { name: "Review" }), 201);
    expect(ok<BoardColumn>(await bearer(bot.key, "PATCH", `columns/${added.id}`, { name: "Checked" })).name).toBe("Checked");
    ok(await bearer(bot.key, "POST", `columns/${added.id}/move`, { before: theirs.columns[0].id }));
  });
});

// Beta card #49 (2026-12-17): "An owner's own agents start trusted in rooms the owner makes." rooms/agents.ts sets
// `trusted` at the add when the person bringing the agent in holds the room's owner role; migration
// 0054_owners_agents_trusted brings the agents already sitting in such rooms level (db/owners-agents-trusted-migration.test.ts).
describe("Beta card #49: the room owner's own agent starts trusted", () => {
  it("(a) the owner's own agent, added to the owner's room, is trusted at once: visible on its row and its grant, and it makes a board", async () => {
    const { o, b, roomId } = await cast();
    const mine = ok<CreatedAgentKey>(await o.req("POST", "agents", { name: unique("Owner Bot") }), 201);
    const added = ok<RoomMember>(await o.req("POST", `rooms/${roomId}/agents`, { agentId: mine.agent.id }), 201);
    expect(added).toMatchObject({ type: "agent", id: mine.agent.id, agent: { trusted: true } });
    for (const p of [o, b]) expect((await agentRow(p, roomId, mine.agent.id)).agent?.trusted, p.name).toBe(true);
    const asAgent = ok<RoomSummary[]>(await bearer(mine.key, "GET", "rooms")).find((r) => r.id === roomId)!;
    expect(asAgent.myGrant).toMatchObject({ trusted: true });
    ok(await bearer(mine.key, "POST", `rooms/${roomId}/boards`, { name: "the owner's agent's board" }), 201);
    nextMinute();
  });

  it("(b) another member's agent, and a mod's own agent, in that same room start untrusted and are refused", async () => {
    const { o, m, roomId, bot, agentId } = await cast();
    expect((await agentRow(o, roomId, agentId)).agent?.trusted).toBeUndefined();
    refused(await bearer(bot.key, "POST", `rooms/${roomId}/boards`, { name: "not mine to make" }), 403, NOT_TRUSTED);
    const modBot = ok<CreatedAgentKey>(await m.req("POST", "agents", { name: unique("Mod Bot") }), 201);
    ok(await m.req("POST", `rooms/${roomId}/agents`, { agentId: modBot.agent.id }), 201);
    expect((await agentRow(o, roomId, modBot.agent.id)).agent?.trusted).toBeUndefined();
    refused(await bearer(modBot.key, "POST", `rooms/${roomId}/boards`, { name: "nor mine" }), 403, NOT_TRUSTED);
    // The owner's agent in a room someone ELSE owns starts untrusted too (the owner is a member there, not its owner).
    const elsewhere = await roomWith(m, [o], unique("mod's room"));
    const ownerBot = ok<CreatedAgentKey>(await o.req("POST", "agents", { name: unique("Visiting Bot") }), 201);
    ok(await o.req("POST", `rooms/${elsewhere}/agents`, { agentId: ownerBot.agent.id }), 201);
    expect((await agentRow(m, elsewhere, ownerBot.agent.id)).agent?.trusted).toBeUndefined();
  });

  it("(c) the owner takes it away and it stays away: every later read, the agent's own calls, and a repeat of the add", async () => {
    const { o, roomId } = await cast();
    const mine = ok<CreatedAgentKey>(await o.req("POST", "agents", { name: unique("Owner Bot") }), 201);
    ok(await o.req("POST", `rooms/${roomId}/agents`, { agentId: mine.agent.id }), 201);
    expect((await agentRow(o, roomId, mine.agent.id)).agent?.trusted).toBe(true);
    expect(ok<RoomMember>(await untrust(o, roomId, mine.agent.id)).agent?.trusted).toBeUndefined();
    expect(await auditRows(`agent:${mine.agent.id}`)).toContainEqual({ action: "room.agent.untrust", actor: `user:${o.id}` });
    for (let i = 0; i < 2; i++) {
      expect((await agentRow(o, roomId, mine.agent.id)).agent?.trusted).toBeUndefined();
      const grant = ok<RoomSummary[]>(await bearer(mine.key, "GET", "rooms")).find((r) => r.id === roomId)!;
      expect(grant.myGrant?.trusted).toBeFalsy();
      refused(await bearer(mine.key, "POST", `rooms/${roomId}/boards`, { name: "after the owner said no" }), 403, NOT_TRUSTED);
      expect(await mcpCall(app, mine.key, "create_board", { roomId, name: "by tool" })).toMatchObject({ isError: true, text: `403: ${NOT_TRUSTED}` });
    }
    // Adding it again while it is here writes nothing (200, the same row): no fresh grant.
    ok(await o.req("POST", `rooms/${roomId}/agents`, { agentId: mine.agent.id }), 200);
    const [row] = await db.select().from(roomMembers)
      .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "agent"), eq(roomMembers.memberId, mine.agent.id)));
    expect(row.trusted).toBe(false);
  });
});
