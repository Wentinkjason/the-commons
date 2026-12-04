// What: test crew run 3 (docs/testlab/2026-12-02-run3.json) bugs 5, 6 and 7, and UX 27: how one owner's agents in a
// room bind each other (rule F and open question 9, rooms/agents.ts strictest() and bindSiblings).
//  - bug 5: any PATCH on one agent (a mute, an unmute, a no-op) took "reads everything" from its owner's other agent.
//  - bug 6: a restriction on a deleted agent's row came back onto its owner's other agents at every re-add, and a muted
//    deleted agent refused every add by its owner for good, with a sentence naming no agent.
//  - bug 7: a mod's own tightening landed on her other agent under the room owner's name, and she could not undo it.
//  - UX 27: the PATCH answer names every other agent it changed.
// Why: strictest() counted the default since_join as a restriction beating full, bindSiblings compared the whole saved
// row on every PATCH and copied its kept setter, and the add path read deleted agents' rows.
// Works when: these pass. Stale when: open questions 9 or 10 are decided differently (PHASE2-SPEC).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CreatedAgentKey, RoomAgentState, RoomMember } from "@commons/shared";
import { and, eq } from "drizzle-orm";
import { roomAgentState, roomMembers } from "../db/schema.js";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { AGENT_HELD } from "./agents.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
async function agent(o: Person, name = `Sib ${++n}`): Promise<string> {
  const res = await o.req("POST", "agents", { name });
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as CreatedAgentKey).agent.id;
}
async function add(o: Person, roomId: string, agentId: string) {
  return o.req("POST", `rooms/${roomId}/agents`, { agentId });
}
async function patch(p: Person, roomId: string, agentId: string, body: object) {
  return p.req("PATCH", `rooms/${roomId}/agents/${agentId}`, body);
}
async function standing(p: Person, roomId: string, agentId: string): Promise<RoomAgentState> {
  const list = (await p.req("GET", `rooms/${roomId}/agents`)).json() as RoomAgentState[];
  return list.find((s) => s.agent.id === agentId)!;
}

describe("test crew run 3: one owner's agents bind each other only by actual restrictions", () => {
  it("bug 5: a mute, an unmute or a no-op on one agent leaves 'reads everything' on the other", async () => {
    const o = await person(app);
    const roomId = await roomWith(o, [], `sib ${++n}`);
    const quill = await agent(o);
    const bolt = await agent(o);
    expect((await add(o, roomId, quill)).statusCode).toBe(201);
    expect((await add(o, roomId, bolt)).statusCode).toBe(201);
    expect((await patch(o, roomId, quill, { scope: "full" })).statusCode).toBe(200);
    for (const body of [{ muted: true }, { muted: false }, { post: true }, { scope: "since_join" }]) {
      const res = await patch(o, roomId, bolt, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(200);
      expect(res.json().alsoChanged).toBeUndefined();
      expect((await standing(o, roomId, quill)).scope, JSON.stringify(body)).toBe("full");
    }
    // Removed and re-added, a held full-scope agent stays full (Bolt's since_join is no restriction).
    expect((await o.req("DELETE", `rooms/${roomId}/agents/${quill}`)).statusCode).toBe(204);
    expect((await add(o, roomId, quill)).statusCode).toBe(201);
    expect((await standing(o, roomId, quill)).scope).toBe("full");
    // An actual restriction still binds, and the answer names the other agent it changed (UX 27).
    const narrowed = await patch(o, roomId, bolt, { react: false });
    expect(narrowed.json().alsoChanged.map((s: RoomAgentState) => [s.agent.id, s.react, s.scope])).toEqual([[quill, false, "full"]]);
    const cut = await patch(o, roomId, bolt, { scope: "mentions" });
    expect(cut.json().alsoChanged.map((s: RoomAgentState) => [s.agent.id, s.scope])).toEqual([[quill, "mentions"]]);
    // A same-value write carries nothing again.
    expect((await patch(o, roomId, bolt, { scope: "mentions" })).json().alsoChanged).toBeUndefined();
  });

  it("bug 7: a mod's own tightening reaches her other agent under her name, and she can undo it", async () => {
    const r = await person(app);
    const mod = await person(app);
    const roomId = await roomWith(r, [mod], `mods ${++n}`);
    expect((await r.req("PATCH", `rooms/${roomId}/members/user/${mod.id}`, { role: "mod" })).statusCode).toBe(200);
    const a = await agent(mod);
    const b = await agent(mod);
    expect((await add(mod, roomId, a)).statusCode).toBe(201);
    expect((await add(mod, roomId, b)).statusCode).toBe(201);
    expect((await patch(r, roomId, a, { muted: true })).statusCode).toBe(200);
    const tight = await patch(mod, roomId, a, { react: false });
    expect(tight.statusCode).toBe(200);
    expect(tight.json().setBy).toBe(`user:${r.id}`); // A keeps the room owner's name (open question 10)
    const sib = await standing(mod, roomId, b);
    expect([sib.react, sib.setBy]).toEqual([false, `user:${mod.id}`]);
    const undo = await patch(mod, roomId, b, { react: true });
    expect(undo.statusCode, undo.body).toBe(200);
    expect((await standing(mod, roomId, b)).react).toBe(true);
    // The room owner's restriction on A is still the room owner's to lift.
    expect((await patch(mod, roomId, a, { muted: false })).statusCode).toBe(403);
  });

  it("bug 6: a deleted agent's row binds nobody; the muted-or-blocked refusal names the live agent", async () => {
    const r = await person(app);
    const o = await person(app);
    const roomId = await roomWith(r, [o], `held ${++n}`);
    expect((await r.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    const atl = await agent(o, `Atl ${++n}`);
    const tmp = await agent(o, `Tmp ${++n}`);
    expect((await add(o, roomId, atl)).statusCode).toBe(201);
    expect((await add(o, roomId, tmp)).statusCode).toBe(201);
    // react off on Atl reaches Tmp (rule F); then the room owner mutes Tmp and its owner deletes it.
    expect((await patch(r, roomId, atl, { react: false })).json().alsoChanged).toHaveLength(1);
    expect((await patch(r, roomId, tmp, { muted: true })).statusCode).toBe(200);
    expect((await o.req("DELETE", `agents/${tmp}`)).statusCode).toBe(204);
    // The room owner lifts react on the living agent; remove and re-add keeps it lifted.
    expect((await patch(r, roomId, atl, { react: true })).statusCode).toBe(200);
    expect((await o.req("DELETE", `rooms/${roomId}/agents/${atl}`)).statusCode).toBe(204);
    const back = await add(o, roomId, atl);
    expect(back.statusCode, back.body).toBe(201);
    expect(back.json().agent.react).toBe(true);
    // The muted deleted agent no longer shuts its owner out.
    const neo = await agent(o);
    expect((await add(o, roomId, neo)).statusCode).toBe(201);
    // A live muted agent still refuses the next add, and the sentence names it.
    expect((await patch(r, roomId, atl, { muted: true })).statusCode).toBe(200);
    expect((await o.req("DELETE", `rooms/${roomId}/agents/${neo}`)).statusCode).toBe(204);
    const refused = await add(o, roomId, await agent(o));
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toBe(`${AGENT_HELD}: Atl ${n - 3}`);
  });
});

// Models CAD1d (2026-12-03): the browser check gave Avery two full agents, raised the per-owner cap and added a third at
// `mentions`; the rail then read "Reads only when mentioned" on all three. That is rule F, not a leak or a label slip:
// the PATCH that narrowed the third narrowed its owner's other two in the database too, and every view says so.
describe("CAD1d: an owner's third agent set to `mentions` narrows the other two (rule F), in every view", () => {
  it("the stored scope, GET members, GET agents and the PATCH answer agree, before and after", async () => {
    const o = await person(app);
    const roomId = await roomWith(o, [], `cad1d ${++n}`);
    const a = await agent(o);
    const b = await agent(o);
    for (const id of [a, b]) {
      expect((await add(o, roomId, id)).statusCode).toBe(201);
      expect((await patch(o, roomId, id, { scope: "full" })).statusCode).toBe(200);
    }
    const stored = async (id: string) => {
      const [s] = await db.select().from(roomAgentState).where(and(eq(roomAgentState.roomId, roomId), eq(roomAgentState.agentId, id)));
      const [m] = await db.select().from(roomMembers).where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberId, id)));
      const members = (await o.req("GET", `rooms/${roomId}/members`)).json() as RoomMember[];
      return [s.scope, (m.permissions as { scope?: string }).scope, members.find((x) => x.id === id)!.agent!.scope, (await standing(o, roomId, id)).scope];
    };
    expect(await stored(a)).toEqual(["full", "full", "full", "full"]);
    expect(await stored(b)).toEqual(["full", "full", "full", "full"]);
    expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { maxPerOwner: 3 } })).statusCode).toBe(200);
    const c = await agent(o);
    expect((await add(o, roomId, c)).statusCode).toBe(201);
    expect(await stored(a)).toEqual(["full", "full", "full", "full"]); // adding the third changes nobody
    const cut = await patch(o, roomId, c, { scope: "mentions" });
    expect(cut.statusCode).toBe(200);
    expect(cut.json().alsoChanged.map((s: RoomAgentState) => [s.agent.id, s.scope]).sort()).toEqual([[a, "mentions"], [b, "mentions"]].sort());
    for (const id of [a, b, c]) expect(await stored(id)).toEqual(["mentions", "mentions", "mentions", "mentions"]);
    // The owner can give the first two their full scope back without touching the third (nothing loosens a sibling).
    expect((await patch(o, roomId, a, { scope: "full" })).statusCode).toBe(200);
    expect(await stored(a)).toEqual(["full", "full", "full", "full"]);
    expect(await stored(b)).toEqual(["mentions", "mentions", "mentions", "mentions"]);
    expect(await stored(c)).toEqual(["mentions", "mentions", "mentions", "mentions"]);
  }, 60_000);
});
