// What: PHASE3-SPEC C0b's agent `work` permission through Phase 2's agent routes: a new agent gets work: true beside post
// and react (its RoomMember, the room's agent list, room_agent_state, room_members.permissions); PATCH
// /rooms/:id/agents/:agentId takes `work` (a boolean; anything else 400, unknown keys still 400) and writes both places,
// announcing member.updated and agent.access like post and react; the room's say outlives membership (removed and
// re-added, still no work); a work restriction binds the owner's other agents in the room (rule F, as post and react);
// role_cap reads back absent (M1 writes it). Nothing here calls the `work` verb from a route yet: no route needs it.
// Why: the work permission is what every board, card, doc and canvas write of an agent will ask (core/access.ts), so it
// must be stored, shown and changed exactly as post and react are before any of those routes exist.
// How to tell it works: `npm test -w apps/api` (in-memory PGlite, app.inject).
// What makes it stale: M1 (role_cap written by a demotion), M2b (mute). The web shows work since the C0b repair
// (room-agents.ts: the row sentence, the WORK switch, the line); a same-value PATCH is a no-op (no audit, no event).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { AgentAccessEvent } from "../live/bus.js";
import type { CreatedAgentKey, RoomAgentState, RoomMember } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, roomAgentState, roomMembers } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { InProcessBus } from "../live/bus.js";
import { agentPerms, assertCan } from "../core/access.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();
const access: AgentAccessEvent[] = [];
const updates: RoomMember[] = [];
beforeAll(async () => {
  ({ db, close } = await testDb());
  bus.subscribeAgentAccess((ev) => access.push(ev));
  bus.subscribe((ev) => { if (ev.event === "member.updated") updates.push(ev.data as RoomMember); });
  app = buildApp({ db, bus });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
async function agentIn(owner: Person, roomId: string): Promise<string> {
  const a = await owner.req("POST", "agents", { name: `Worker ${++n}` });
  expect(a.statusCode, a.body).toBe(201);
  const id = (a.json() as CreatedAgentKey).agent.id;
  const add = await owner.req("POST", `rooms/${roomId}/agents`, { agentId: id });
  expect(add.statusCode, add.body).toBe(201);
  return id;
}
const memberRow = async (roomId: string, agentId: string) =>
  (await db.select().from(roomMembers).where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "agent"), eq(roomMembers.memberId, agentId))))[0];
const stateRow = async (roomId: string, agentId: string) =>
  (await db.select().from(roomAgentState).where(and(eq(roomAgentState.roomId, roomId), eq(roomAgentState.agentId, agentId))))[0];

describe("the agent work permission (PHASE3-SPEC C0b)", () => {
  it("a new agent can work: shown beside post and react, stored in both places", async () => {
    const owner = await person(app, "Work Owner");
    const roomId = await roomWith(owner);
    const agentId = await agentIn(owner, roomId);
    const members = (await owner.req("GET", `rooms/${roomId}/members`)).json() as RoomMember[];
    expect(members.find((m) => m.id === agentId)?.agent).toMatchObject({ post: true, react: true, work: true });
    const list = (await owner.req("GET", `rooms/${roomId}/agents`)).json() as RoomAgentState[];
    const row = list.find((s) => s.agent.id === agentId)!;
    expect(row).toMatchObject({ post: true, react: true, work: true });
    expect(row.roleCap).toBeUndefined();
    expect((await stateRow(roomId, agentId)).work).toBe(true);
    const m = await memberRow(roomId, agentId);
    expect(m.permissions).toMatchObject({ work: true });
    await expect(assertCan(db, m, "work", new Date())).resolves.toBeUndefined();
  });

  it("PATCH takes work: both places change, member.updated and agent.access go out, the verb refuses; junk is 400", async () => {
    const owner = await person(app, "Patch Owner");
    const roomId = await roomWith(owner);
    const agentId = await agentIn(owner, roomId);
    access.length = 0;
    updates.length = 0;
    const res = await owner.req("PATCH", `rooms/${roomId}/agents/${agentId}`, { work: false });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ work: false, post: true, react: true });
    expect((await stateRow(roomId, agentId)).work).toBe(false);
    const m = await memberRow(roomId, agentId);
    expect(agentPerms(m)).toMatchObject({ work: false, post: true });
    await expect(assertCan(db, m, "work", new Date())).rejects.toMatchObject({ status: 403 });
    await expect(assertCan(db, m, "post", new Date())).resolves.toBeUndefined();
    expect(updates.find((u) => u.id === agentId)?.agent).toMatchObject({ work: false });
    expect(access).toContainEqual({ agentId, reason: "permissions", roomId }); // main's run 3 (UX 32): the room rides along
    // Joined with run 3's per-field audit codes (2026-12-02): `work` has no code of its own, so its change is the generic
    // row, never silent.
    const actions = (await db.select({ a: auditLog.action }).from(auditLog)
      .where(and(eq(auditLog.roomId, roomId), eq(auditLog.target, `agent:${agentId}`)))).map((r) => r.a);
    expect(actions).toContain("room.agent.permissions");

    expect((await owner.req("PATCH", `rooms/${roomId}/agents/${agentId}`, { work: "no" })).statusCode).toBe(400);
    expect((await owner.req("PATCH", `rooms/${roomId}/agents/${agentId}`, { work: false, wrok: true })).statusCode).toBe(400);
    const empty = await owner.req("PATCH", `rooms/${roomId}/agents/${agentId}`, {});
    expect(empty.statusCode).toBe(400);

    // The room's say outlives membership: removed and re-added, it still can't work.
    expect((await owner.req("DELETE", `rooms/${roomId}/agents/${agentId}`)).statusCode).toBe(204);
    expect((await owner.req("POST", `rooms/${roomId}/agents`, { agentId })).statusCode).toBe(201);
    expect(agentPerms(await memberRow(roomId, agentId)).work).toBe(false);
    expect((await owner.req("PATCH", `rooms/${roomId}/agents/${agentId}`, { work: true })).json()).toMatchObject({ work: true });
    expect(agentPerms(await memberRow(roomId, agentId)).work).toBe(true);
  });

  // C0b repair (checker finding 3): the house rule, a same-value write is no event and no audit row.
  it("a same-value PATCH (work, post, or all of them) writes nothing: no audit row, no new stamp, no event", async () => {
    const owner = await person(app, "Same Owner");
    const mod = await person(app, "Same Mod");
    const roomId = await roomWith(owner, [mod]);
    expect((await owner.req("PATCH", `rooms/${roomId}/members/user/${mod.id}`, { role: "mod" })).statusCode).toBe(200);
    const agentId = await agentIn(owner, roomId);
    expect((await owner.req("PATCH", `rooms/${roomId}/agents/${agentId}`, { work: false })).statusCode).toBe(200);
    const audits = async () => (await db.select().from(auditLog).where(and(eq(auditLog.roomId, roomId), eq(auditLog.target, `agent:${agentId}`)))).length;
    const a0 = await audits();
    const s0 = await stateRow(roomId, agentId);
    access.length = 0;
    updates.length = 0;
    for (const patch of [{ work: false }, { post: true }, { post: true, react: true, work: false, scope: "since_join", muted: false, blocked: false }]) {
      const res = await owner.req("PATCH", `rooms/${roomId}/agents/${agentId}`, patch);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toMatchObject({ work: false, post: true, react: true, setBy: `user:${owner.id}`, at: s0.at.toISOString() });
    }
    expect(await audits()).toBe(a0);
    expect((await stateRow(roomId, agentId)).at.toISOString()).toBe(s0.at.toISOString());
    expect(updates.filter((u) => u.id === agentId)).toEqual([]);
    expect(access.filter((e) => e.agentId === agentId)).toEqual([]);
    // Not a no-op: the same values from someone else move who holds the restriction (set_by), so that one writes.
    const res = await mod.req("PATCH", `rooms/${roomId}/agents/${agentId}`, { work: false });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ work: false, setBy: `user:${mod.id}` });
    expect(await audits()).toBe(a0 + 1);
    // And a real change still writes as before.
    expect((await owner.req("PATCH", `rooms/${roomId}/agents/${agentId}`, { work: true })).json()).toMatchObject({ work: true });
    expect(await audits()).toBe(a0 + 2);
  });

  it("a member can't PATCH work (owner and mods only, as post and react)", async () => {
    const owner = await person(app, "Mod Rule Owner");
    const member = await person(app, "Mod Rule Member");
    const roomId = await roomWith(owner, [member]);
    const agentId = await agentIn(owner, roomId);
    expect((await member.req("PATCH", `rooms/${roomId}/agents/${agentId}`, { work: false })).statusCode).toBe(403);
  });

  it("rule F: work taken from one of an owner's agents binds its siblings in the room; a new one starts without it", async () => {
    const owner = await person(app, "Sibling Owner");
    const roomId = await roomWith(owner);
    const settings = await owner.req("PATCH", `rooms/${roomId}/settings`, { agents: { maxPerOwner: 5 } });
    expect(settings.statusCode, settings.body).toBe(200);
    const a1 = await agentIn(owner, roomId);
    const a2 = await agentIn(owner, roomId);
    expect((await owner.req("PATCH", `rooms/${roomId}/agents/${a1}`, { work: false })).statusCode).toBe(200);
    expect(agentPerms(await memberRow(roomId, a2)).work).toBe(false);
    expect((await stateRow(roomId, a2)).work).toBe(false);
    const a3 = await agentIn(owner, roomId);
    expect(agentPerms(await memberRow(roomId, a3)).work).toBe(false);
    expect(agentPerms(await memberRow(roomId, a3)).post).toBe(true);
  });
});
