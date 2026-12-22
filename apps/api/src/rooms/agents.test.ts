// What: PHASE2-SPEC A2 tests (agents into a room, and posting), plus one test for every status code the slice states.
// Named on the spec's "Tests:" line: policy matrix (3 policies x 4 roles); settings on a DM leave `dm` intact; agent
// posts, a browser socket sees isAgent and ownerName; mod mutes, owner removes and re-adds, still muted; mod removes,
// owner's re-add and second agent 403; scope change and owner rename arrive as member.updated; owner leaves -> agent
// member.left; agent reacting with a word 400, a person still can.
// Also: settings 200/400/401/403/404 and `off` removing every agent (narrowing or demoting removes none); add 201/200/
// 400/403/404/409 (caps, blocked, held, suspended, DM); permissions 200/400/403/404 (`full` owner only); remove 204/403/
// 404 (a mod's blocks, the owner's doesn't); list 200/403/404; agents member or guest only (403 and the CHECK); an agent
// reads GET /rooms by name, GET /rooms/:id, members, leaves through members/me; a removal deletes its notifications for
// that room only; agent.access on every add, change and removal; core/access.ts junk permissions and the emoji rule.
// Repair 2: a mod's remove racing the agent owner's still blocks (testing/race.ts); an owner's next agent inherits the
// strictest of their restrictions in the room (open question 9); a mod can't loosen what someone else set on the mod's
// own agent (open question 10).
// Repair 3 (rule F): a restriction set on one of an owner's agents binds that owner's other agents already in the room
// (member.updated, agent.access), without handing the owner someone else's restriction on a sibling to lift.
// Default policy `members` (the owner's decision, 2026-12-05): a room that never saved settings lets a member bring an
// agent and still refuses a guest; set to `mods`, it refuses the member.
// Why: these pin who may bring an agent where, that a room's say over an agent survives remove-and-re-add, and that
// the one gate (core/access.ts) is what stops a muted or post-less agent at every service.
// How to tell it works: all pass under `npm test` (in-memory PGlite; the socket tests listen on an ephemeral port).
// What makes it stale: A3 (read scope changes what an agent's GET returns and flags reads, edits and reactions), A4a
// (the hub consumes agent.access and agents get sockets), A5a (posting limits).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import WebSocket from "ws";
import type { AddressInfo } from "node:net";
import {
  SESSION_COOKIE, type CreatedAgentKey, type MessageView, type Room, type RoomAgentState, type RoomMember, type RoomSummary,
} from "@commons/shared";
import { buildApp } from "../app.js";
import { agents, notifications, roomAgentState, roomMembers, rooms } from "../db/schema.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { InProcessBus, type AgentAccessEvent } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { HttpError } from "../errors.js";
import { editMessage, setReaction } from "../chat/service.js";
import {
  AGENT_REACTION_RULE, CANT_POST, CANT_REACT, MUTED, agentEmojiOk, agentPerms, assertCan,
} from "../core/access.js";
import {
  AGENT_BLOCKED, agentHeld, AGENT_NOT_FOUND, AGENT_NOT_HERE, AGENT_SUSPENDED_HERE, CANT_REMOVE, DM_NO_AGENTS,
  DM_NO_SETTINGS, GUESTS_NO_AGENTS, MODS_ONLY_AGENTS, MODS_ONLY_LIST, MODS_ONLY_PERMS, OWNER_ONLY_FULL, OWNER_ONLY_SETTINGS,
  OWN_AGENT_HELD, POLICY_OFF, mergeAgentSettings, removeRoomAgent,
} from "./agents.js";
import { racingCtx } from "../testing/race.js";
import { AGENT_ROLES } from "./service.js";

type App = ReturnType<typeof buildApp>;
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

let db: Db;
let close: () => Promise<void>;
let app: App;
let wsUrl: string;
/** The room's brakes as every read fills them in when none is saved (2026-12-05; chat/room-brake.test.ts has the rest). */
const RUNS = { postsInARow: 15, cardCommentsInARow: 4 };
const bus = new InProcessBus();
const access: AgentAccessEvent[] = [];
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus, badKeyLimiter: new LoginLimiter(100_000) });
  bus.subscribeAgentAccess((ev) => access.push(ev));
  await app.listen({ port: 0, host: "127.0.0.1" });
  wsUrl = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}/ws`;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let uniq = 0;
const unique = (base: string) => `${base} ${++uniq}`;
const ctx = () => ({ db, bus });

async function agentOf(p: Person, body: Record<string, unknown> = {}): Promise<CreatedAgentKey> {
  const res = await p.req("POST", "agents", { name: unique("Bot"), ...body });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

/** A request as an agent: the bearer and nothing else. */
function bearer(key: string, method: Method, u: string, payload?: unknown) {
  return app.inject({
    method, url: u.startsWith("/") ? u : `/api/v1/${u}`,
    headers: { authorization: `Bearer ${key}` },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}

const setRole = (owner: Person, roomId: string, who: Person, role: string) =>
  owner.req("PATCH", `rooms/${roomId}/members/user/${who.id}`, { role });
const setPolicy = (owner: Person, roomId: string, agentsPatch: Record<string, unknown>) =>
  owner.req("PATCH", `rooms/${roomId}/settings`, { agents: agentsPatch });
const addAgent = (p: Person, roomId: string, agentId: string) => p.req("POST", `rooms/${roomId}/agents`, { agentId });
const members = async (p: Person, roomId: string) => (await p.req("GET", `rooms/${roomId}/members`)).json() as RoomMember[];
const accessFor = (agentId: string) => access.filter((e) => e.agentId === agentId).map((e) => e.reason);

/**
 * Room owner O with D (mod), M (member) and G (guest), policy `members` unless told otherwise. `members` is the default
 * since 2026-12-05 (it was `mods`), so that room stores no agent settings; any other policy is saved by the owner.
 */
async function cast(policy: "off" | "mods" | "members" = "members") {
  const [o, d, m, g] = [await person(app, unique("Owner")), await person(app, unique("Mod")), await person(app, unique("Member")), await person(app, unique("Guest"))];
  const roomId = await roomWith(o, [d, m, g], unique("room"));
  expect((await setRole(o, roomId, d, "mod")).statusCode).toBe(200);
  expect((await setRole(o, roomId, g, "guest")).statusCode).toBe(200);
  if (policy !== "members") expect((await setPolicy(o, roomId, { policy })).statusCode).toBe(200);
  return { o, d, m, g, roomId };
}

async function status(p: Promise<unknown>): Promise<number> {
  try {
    await p;
    return 200;
  } catch (e) {
    if (e instanceof HttpError) return e.status;
    throw e;
  }
}

// ---------------------------------------------------------------- websocket helper (as chat.test.ts)

interface Client { received: any[]; send: (o: unknown) => void; next: (pred: (m: any) => boolean, ms?: number) => Promise<any>; close: () => void }

function connect(p: Person): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { headers: { cookie: `${SESSION_COOKIE}=${p.sid}` } });
    const received: any[] = [];
    const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      received.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
    });
    ws.on("error", reject);
    ws.on("open", () => resolve({
      received,
      send: (o) => ws.send(JSON.stringify(o)),
      next: (pred, ms = 1000) => {
        const hit = received.find(pred);
        if (hit) return Promise.resolve(hit);
        return new Promise((res, rej) => {
          const w = { pred, resolve: (m: any) => { clearTimeout(t); res(m); } };
          const t = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error("timed out waiting for ws message")); }, ms);
          waiters.push(w);
        });
      },
      close: () => ws.close(),
    }));
  });
}

async function subscribed(c: Client, roomIds: string[]) {
  c.send({ op: "subscribe", roomIds });
  return c.next((m) => m.op === "subscribed");
}

// ---------------------------------------------------------------- policy and settings

describe("A2 room agent policy", () => {
  it("policy matrix: 3 policies x 4 roles (owner, mod, member, guest)", async () => {
    const expected = {
      off: { owner: 403, mod: 403, member: 403, guest: 403 },
      mods: { owner: 201, mod: 201, member: 403, guest: 403 },
      members: { owner: 201, mod: 201, member: 201, guest: 403 },
    } as const;
    for (const policy of ["off", "mods", "members"] as const) {
      const { o, d, m, g, roomId } = await cast(policy);
      for (const [role, who] of [["owner", o], ["mod", d], ["member", m], ["guest", g]] as const) {
        const { agent } = await agentOf(who);
        const res = await addAgent(who, roomId, agent.id);
        expect(res.statusCode, `${policy} x ${role}: ${res.body}`).toBe(expected[policy][role]);
        if (res.statusCode === 403) {
          const why = policy === "off" ? POLICY_OFF : role === "guest" ? GUESTS_NO_AGENTS : MODS_ONLY_AGENTS;
          expect(res.json()).toEqual({ error: why });
        } else {
          expect(res.json()).toMatchObject({ type: "agent", id: agent.id, role: "member", isAgent: true, ownerName: who.name });
        }
      }
    }
  });

  // The owner's decision of 2026-12-05 (TG 37270): any member may bring their own agent by default. A room whose owner
  // never saved AGENT SETTINGS stores none and reads `members`; an owner who chooses "the owner and mods" still gets it.
  it("the default is `members` (2026-12-05): a member brings one in a room that never saved settings, a guest can't; a room set to `mods` refuses the member", async () => {
    const { o, m, g, roomId } = await cast(); // the default: nothing saved
    expect((await db.select({ s: rooms.settings }).from(rooms).where(eq(rooms.id, roomId)))[0].s).toEqual({});
    expect(((await m.req("GET", `rooms/${roomId}`)).json() as Room).agentSettings).toEqual({ policy: "members", max: 5, maxPerOwner: 2, ...RUNS });
    const mine = await agentOf(m);
    const added = await addAgent(m, roomId, mine.agent.id);
    expect(added.statusCode, added.body).toBe(201);
    expect(added.json()).toMatchObject({ type: "agent", id: mine.agent.id, isAgent: true, ownerName: m.name });
    const guests = await agentOf(g);
    const guestRefused = await addAgent(g, roomId, guests.agent.id);
    expect(guestRefused.statusCode).toBe(403);
    expect(guestRefused.json()).toEqual({ error: GUESTS_NO_AGENTS });

    // The owner narrows it to "the owner and mods": the member's next agent is refused (the one in stays), the guest still.
    expect((await setPolicy(o, roomId, { policy: "mods" })).statusCode).toBe(200);
    const second = await agentOf(m);
    const refused = await addAgent(m, roomId, second.agent.id);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toEqual({ error: MODS_ONLY_AGENTS });
    const again = await addAgent(g, roomId, guests.agent.id);
    expect(again.statusCode).toBe(403);
    expect(again.json()).toEqual({ error: GUESTS_NO_AGENTS });
    expect((await members(o, roomId)).filter((x) => x.isAgent).map((x) => x.id)).toEqual([mine.agent.id]);
    // A junk stored policy reads as the default again.
    await db.update(rooms).set({ settings: { agents: { policy: "everyone" } } }).where(eq(rooms.id, roomId));
    expect(((await o.req("GET", `rooms/${roomId}`)).json() as Room).agentSettings).toMatchObject({ policy: "members" });
    expect((await addAgent(m, roomId, second.agent.id)).statusCode).toBe(201);
  });

  it("settings on a DM leave `dm` intact: PATCH is 403 and changes nothing; the merge itself keeps every other key", async () => {
    const a = await person(app, unique("Dm A"));
    const b = await person(app, unique("Dm B"));
    await roomWith(a, [b], unique("shared"));
    const dm = await a.req("POST", "dms", { userId: b.id });
    expect(dm.statusCode).toBe(201);
    const dmId = dm.json().id as string;
    const res = await setPolicy(a, dmId, { policy: "members" });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: DM_NO_SETTINGS });
    expect((await db.select({ s: rooms.settings }).from(rooms).where(eq(rooms.id, dmId)))[0].s).toEqual({ dm: true });

    // The jsonb merge touches the `agents` key only (the guard above is what keeps it off DMs).
    await mergeAgentSettings(db, dmId, { policy: "members" });
    expect((await db.select({ s: rooms.settings }).from(rooms).where(eq(rooms.id, dmId)))[0].s).toEqual({ dm: true, agents: { policy: "members" } });
    await db.update(rooms).set({ settings: { dm: true } }).where(eq(rooms.id, dmId));
    expect((await a.req("GET", `rooms/${dmId}`)).json()).not.toHaveProperty("agentSettings");

    // A normal room keeps its other keys, a second PATCH merges into the first, and junk under `agents` is replaced.
    const roomId = await roomWith(a, [], unique("merge"));
    await db.update(rooms).set({ settings: { keep: 1, agents: "junk" } }).where(eq(rooms.id, roomId));
    expect((await setPolicy(a, roomId, { policy: "members" })).json()).toEqual({ agents: { policy: "members", max: 5, maxPerOwner: 2, ...RUNS } });
    const second = await setPolicy(a, roomId, { max: 7 });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual({ agents: { policy: "members", max: 7, maxPerOwner: 2, ...RUNS } });
    expect((await db.select({ s: rooms.settings }).from(rooms).where(eq(rooms.id, roomId)))[0].s)
      .toEqual({ keep: 1, agents: { policy: "members", max: 7 } });
    expect(((await a.req("GET", `rooms/${roomId}`)).json() as Room).agentSettings).toEqual({ policy: "members", max: 7, maxPerOwner: 2, ...RUNS });
  });

  it("settings status codes: 200 owner (audited); 403 mod, member, agent; 404 non-member; 400 bad values and unknown keys; 401 no session", async () => {
    const { o, d, m, roomId } = await cast(); // nothing saved yet: the defaults (policy `members` since 2026-12-05)
    const stranger = await person(app);
    const fresh = ((await o.req("GET", `rooms/${roomId}`)).json() as Room).agentSettings;
    expect(fresh).toEqual({ policy: "members", max: 5, maxPerOwner: 2, ...RUNS });
    for (const who of [d, m]) {
      const res = await setPolicy(who, roomId, { policy: "members" });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: OWNER_ONLY_SETTINGS });
    }
    expect((await setPolicy(stranger, roomId, { policy: "members" })).statusCode).toBe(404);
    expect((await setPolicy(o, "00000000-0000-0000-0000-000000000000", { policy: "members" })).statusCode).toBe(404);
    for (const bad of [
      {}, { agents: {} }, { agents: { policy: "everyone" } }, { agents: { max: 21 } }, { agents: { max: -1 } },
      { agents: { maxPerOwner: 1.5 } }, { agents: { policy: "members", extra: true } }, { agents: { max: 3 }, dm: false },
    ]) {
      const res = await o.req("PATCH", `rooms/${roomId}/settings`, bad);
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
    }
    const anon = await app.inject({ method: "PATCH", url: `/api/v1/rooms/${roomId}/settings`, headers: { "x-commons": "1" }, payload: { agents: { max: 1 } } });
    expect(anon.statusCode).toBe(401);
    const { key, agent } = await agentOf(o);
    expect((await addAgent(o, roomId, agent.id)).statusCode).toBe(201);
    expect((await bearer(key, "PATCH", `rooms/${roomId}/settings`, { agents: { max: 20 } })).statusCode).toBe(403);
    const ok = await setPolicy(o, roomId, { policy: "mods", max: 20, maxPerOwner: 0 });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ agents: { policy: "mods", max: 20, maxPerOwner: 0, ...RUNS } });
    expect((await db.select().from(rooms).where(eq(rooms.id, roomId)))[0].settings).toEqual({ agents: { policy: "mods", max: 20, maxPerOwner: 0 } });
    const audits = await db.query.auditLog.findMany({ where: (t, { and, eq }) => and(eq(t.roomId, roomId), eq(t.action, "room.settings")) });
    expect(audits).toHaveLength(1);
    expect(audits[0].target).toBe(`room:${roomId}`);
  });

  it("narrowing the policy or demoting a person removes no agent; `off` removes every agent (member.left + agent.access)", async () => {
    const { o, d, m, roomId } = await cast("members");
    const oa = await agentOf(o);
    const ma = await agentOf(m);
    expect((await addAgent(o, roomId, oa.agent.id)).statusCode).toBe(201);
    expect((await addAgent(m, roomId, ma.agent.id)).statusCode).toBe(201);
    expect((await setPolicy(o, roomId, { policy: "mods" })).statusCode).toBe(200);
    expect((await setRole(o, roomId, m, "guest")).statusCode).toBe(200);
    expect((await members(d, roomId)).filter((x) => x.isAgent).map((x) => x.id).sort()).toEqual([oa.agent.id, ma.agent.id].sort());
    expect((await bearer(ma.key, "POST", `rooms/${roomId}/messages`, { body: "still here" })).statusCode).toBe(201);

    const c = await connect(d);
    await subscribed(c, [roomId]);
    const before = access.length;
    expect((await setPolicy(o, roomId, { policy: "off" })).statusCode).toBe(200);
    for (const id of [oa.agent.id, ma.agent.id]) await c.next((ev) => ev.event === "member.left" && ev.data.id === id);
    expect(access.slice(before)).toEqual(expect.arrayContaining([
      { agentId: oa.agent.id, reason: "membership", roomId }, { agentId: ma.agent.id, reason: "membership", roomId }, // run 3: + room
    ]));
    expect((await members(d, roomId)).some((x) => x.isAgent)).toBe(false);
    expect((await bearer(ma.key, "GET", `rooms/${roomId}`)).statusCode).toBe(404);
    expect((await addAgent(o, roomId, oa.agent.id)).statusCode).toBe(403);
    c.close();
  });
});

// ---------------------------------------------------------------- add

describe("A2 adding an agent", () => {
  it("201 added (state row with the defaults, audited, member.joined, agent.access), 200 when already in", async () => {
    const { o, roomId } = await cast("mods");
    const { agent } = await agentOf(o, { modelLabel: "Claude" });
    const c = await connect(o);
    await subscribed(c, [roomId]);
    const res = await addAgent(o, roomId, agent.id);
    expect(res.statusCode).toBe(201);
    const member = res.json() as RoomMember;
    expect(member).toEqual({
      type: "agent", id: agent.id, name: agent.name, role: "member", isAgent: true, ownerName: o.name, ownerId: o.id, // run 3
      // C0b: work. Beta card #20 (2026-12-07): a new agent member starts at notify `mentions`, shown on its row.
      // Beta card #49 (2026-12-17): the room's owner brought their own agent in, so it starts trusted here.
      agent: { modelLabel: "Claude", post: true, react: true, work: true, scope: "since_join", muted: false, notify: "mentions", trusted: true },
    });
    expect((await db.select().from(roomMembers).where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberId, agent.id))))[0].notify)
      .toBe("mentions");
    const joined = await c.next((ev) => ev.event === "member.joined" && ev.data.id === agent.id);
    expect(joined.data).toEqual(member);
    expect(accessFor(agent.id)).toEqual(["membership"]);
    const [state] = await db.select().from(roomAgentState).where(and(eq(roomAgentState.roomId, roomId), eq(roomAgentState.agentId, agent.id)));
    expect(state).toMatchObject({ ownerUserId: o.id, post: true, react: true, work: true, scope: "since_join", muted: false, blocked: false });
    const [row] = await db.select().from(roomMembers).where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberId, agent.id)));
    expect(row.permissions).toEqual({ post: true, react: true, work: true, scope: "since_join", muted: false });
    const audits = await db.query.auditLog.findMany({ where: (t, { and, eq }) => and(eq(t.roomId, roomId), eq(t.action, "room.agent.add")) });
    expect(audits.map((a) => [a.actorId, a.target])).toEqual([[o.id, `agent:${agent.id}`]]);

    const again = await addAgent(o, roomId, agent.id);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(member);
    expect(accessFor(agent.id)).toEqual(["membership"]); // nothing changed, nothing announced
    // PRESENCE-TURNS (2026-12-05): the members list adds the agent's `presence` (it has never called: offline); the add's
    // answer and member.joined carry none (rooms/presence.test.ts). Patch 1 (2026-12-22): and its `wake` (no doorbell,
    // no wait: needs to be opened; rooms/wake.test.ts).
    expect((await members(o, roomId)).find((x) => x.id === agent.id)).toEqual({ ...member, presence: "offline", wake: "closed" });
    c.close();
  });

  it("404: someone else's agent, a deleted one, an unknown or malformed id, a room I'm not in; 400 without agentId", async () => {
    const { o, m, roomId } = await cast("members");
    const theirs = await agentOf(m);
    const mine = await agentOf(o);
    const gone = await agentOf(o);
    expect((await o.req("DELETE", `agents/${gone.agent.id}`)).statusCode).toBe(204);
    for (const id of [theirs.agent.id, gone.agent.id, "00000000-0000-0000-0000-000000000000", "nope"]) {
      const res = await addAgent(o, roomId, id);
      expect(res.statusCode, id).toBe(404);
      expect(res.json()).toEqual({ error: AGENT_NOT_FOUND });
    }
    const elsewhere = await roomWith(await person(app), [], unique("elsewhere"));
    expect((await addAgent(o, elsewhere, mine.agent.id)).statusCode).toBe(404);
    expect((await o.req("POST", `rooms/${roomId}/agents`, {})).statusCode).toBe(400);
    // Test crew run 3, bug 3: a key the route doesn't take is refused by name, not dropped (it was 201 as a member).
    const withRole = await o.req("POST", `rooms/${roomId}/agents`, { agentId: mine.agent.id, role: "mod" });
    expect(withRole.statusCode).toBe(400);
    expect(withRole.json()).toEqual({ error: "Unknown field: role" });
    expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: mine.agent.id })).statusCode).toBe(201);
    expect((await members(o, roomId)).find((x) => x.id === mine.agent.id)!.role).toBe("member");
  });

  it("403: into a DM, a suspended agent, and an agent bringing itself (people only)", async () => {
    const a = await person(app, unique("Dm owner"));
    const b = await person(app);
    const shared = await roomWith(a, [b], unique("shared"));
    const dmId = (await a.req("POST", "dms", { userId: b.id })).json().id as string;
    const { agent, key } = await agentOf(a);
    const dm = await addAgent(a, dmId, agent.id);
    expect(dm.statusCode).toBe(403);
    expect(dm.json()).toEqual({ error: DM_NO_AGENTS });

    const s = await agentOf(a);
    await db.update(agents).set({ status: "suspended" }).where(eq(agents.id, s.agent.id));
    const sus = await addAgent(a, shared, s.agent.id);
    expect(sus.statusCode).toBe(403);
    expect(sus.json()).toEqual({ error: AGENT_SUSPENDED_HERE });
    expect((await bearer(key, "POST", `rooms/${shared}/agents`, { agentId: agent.id })).statusCode).toBe(403);
  });

  it("409: the room's max and the per-owner cap, held under the room lock (concurrent adds can't pass max)", async () => {
    const { o, d, m, roomId } = await cast("members");
    expect((await setPolicy(o, roomId, { maxPerOwner: 1 })).statusCode).toBe(200);
    const o1 = await agentOf(o);
    const o2 = await agentOf(o);
    expect((await addAgent(o, roomId, o1.agent.id)).statusCode).toBe(201);
    const perOwner = await addAgent(o, roomId, o2.agent.id);
    expect(perOwner.statusCode).toBe(409);
    expect(perOwner.json().error).toMatch(/1 agents into this room/);

    expect((await setPolicy(o, roomId, { max: 2 })).statusCode).toBe(200);
    const [da, ma] = [await agentOf(d), await agentOf(m)];
    const results = await Promise.all([addAgent(d, roomId, da.agent.id), addAgent(m, roomId, ma.agent.id)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.statusCode === 409)!.json().error).toMatch(/allows 2 agents/);
    expect((await members(o, roomId)).filter((x) => x.isAgent)).toHaveLength(2);

    expect((await setPolicy(o, roomId, { max: 0 })).statusCode).toBe(200); // lowering max removes nobody
    expect((await members(o, roomId)).filter((x) => x.isAgent)).toHaveLength(2);
  });
});

// ---------------------------------------------------------------- posting, muting, removing

describe("A2 an agent posting", () => {
  it("agent posts, a browser socket sees isAgent and ownerName (and ownerId)", async () => {
    const { o, m, roomId } = await cast("members");
    const { agent, key } = await agentOf(m, { modelLabel: "Opus" });
    expect((await addAgent(m, roomId, agent.id)).statusCode).toBe(201);
    const c = await connect(o);
    await subscribed(c, [roomId]);
    const res = await bearer(key, "POST", `rooms/${roomId}/messages`, { body: "hello from an agent" });
    expect(res.statusCode, res.body).toBe(201);
    const ev = await c.next((e) => e.event === "message.created" && e.data.body === "hello from an agent", 500);
    expect((ev.data as MessageView).author).toEqual({
      type: "agent", id: agent.id, name: agent.name, isAgent: true, ownerName: m.name, ownerId: m.id, modelLabel: "Opus",
    });
    c.close();
  });

  it("mod mutes, owner removes and re-adds, still muted (and can't add another while one is muted)", async () => {
    const { o, d, m, roomId } = await cast("members");
    const x = await agentOf(m);
    const y = await agentOf(m);
    expect((await addAgent(m, roomId, x.agent.id)).statusCode).toBe(201);
    const muted = await d.req("PATCH", `rooms/${roomId}/agents/${x.agent.id}`, { muted: true });
    expect(muted.statusCode).toBe(200);
    expect(muted.json()).toMatchObject({ inRoom: true, muted: true, blocked: false, setBy: `user:${d.id}` });
    const post = await bearer(x.key, "POST", `rooms/${roomId}/messages`, { body: "can I talk?" });
    expect(post.statusCode).toBe(403);
    expect(post.json()).toEqual({ error: MUTED });

    expect((await m.req("DELETE", `rooms/${roomId}/agents/${x.agent.id}`)).statusCode).toBe(204);
    const back = await addAgent(m, roomId, x.agent.id);
    expect(back.statusCode).toBe(201);
    expect((back.json() as RoomMember).agent).toMatchObject({ muted: true });
    expect((await bearer(x.key, "POST", `rooms/${roomId}/messages`, { body: "now?" })).statusCode).toBe(403);
    const second = await addAgent(m, roomId, y.agent.id);
    expect(second.statusCode).toBe(403);
    expect(second.json()).toEqual({ error: agentHeld(x.agent.name) }); // run 3, bug 6: the sentence names the agent

    expect((await o.req("PATCH", `rooms/${roomId}/agents/${x.agent.id}`, { muted: false })).statusCode).toBe(200);
    expect((await bearer(x.key, "POST", `rooms/${roomId}/messages`, { body: "thanks" })).statusCode).toBe(201);
    expect((await addAgent(m, roomId, y.agent.id)).statusCode).toBe(201);
  });

  it("mod removes (and so blocks): the owner's re-add and second agent are 403; the owner's own remove doesn't block", async () => {
    const { o, d, m, roomId } = await cast("members");
    const x = await agentOf(m);
    const y = await agentOf(m);
    expect((await addAgent(m, roomId, x.agent.id)).statusCode).toBe(201);
    const c = await connect(o);
    await subscribed(c, [roomId]);
    expect((await d.req("DELETE", `rooms/${roomId}/agents/${x.agent.id}`)).statusCode).toBe(204);
    await c.next((e) => e.event === "member.left" && e.data.id === x.agent.id);
    const again = await addAgent(m, roomId, x.agent.id);
    expect(again.statusCode).toBe(403);
    expect(again.json()).toEqual({ error: AGENT_BLOCKED });
    const other = await addAgent(m, roomId, y.agent.id);
    expect(other.statusCode).toBe(403);
    expect(other.json()).toEqual({ error: agentHeld(x.agent.name) }); // run 3, bug 6: the sentence names the agent
    const listed = (await d.req("GET", `rooms/${roomId}/agents`)).json() as RoomAgentState[];
    expect(listed.find((s) => s.agent.id === x.agent.id)).toMatchObject({ inRoom: false, blocked: true, setBy: `user:${d.id}` });

    // The owner lifts the block; the agent's own owner (a mod here too) removing it doesn't block it again.
    expect((await o.req("PATCH", `rooms/${roomId}/agents/${x.agent.id}`, { blocked: false })).statusCode).toBe(200);
    expect((await addAgent(m, roomId, x.agent.id)).statusCode).toBe(201);
    expect((await setRole(o, roomId, m, "mod")).statusCode).toBe(200);
    expect((await m.req("DELETE", `rooms/${roomId}/agents/${x.agent.id}`)).statusCode).toBe(204);
    expect((await addAgent(m, roomId, x.agent.id)).statusCode).toBe(201);
    c.close();
  });

  it("post: false is 403 to post but react works; react: false is 403 to react; muted blocks edit and react too (services)", async () => {
    const { o, m, roomId } = await cast("members");
    const { agent, key } = await agentOf(m);
    expect((await addAgent(m, roomId, agent.id)).statusCode).toBe(201);
    const mine = (await bearer(key, "POST", `rooms/${roomId}/messages`, { body: "first" })).json() as MessageView;
    const theirs = (await o.req("POST", `rooms/${roomId}/messages`, { body: "a person's" })).json() as MessageView;
    const me = { type: "agent" as const, id: agent.id };

    expect((await o.req("PATCH", `rooms/${roomId}/agents/${agent.id}`, { post: false })).statusCode).toBe(200);
    const res = await bearer(key, "POST", `rooms/${roomId}/messages`, { body: "second" });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: CANT_POST });
    await expect(editMessage(ctx(), me, mine.id, { body: "edited" }, {})).rejects.toMatchObject({ status: 403, message: CANT_POST });
    expect(await status(setReaction(ctx(), me, theirs.id, "👍", true, {}))).toBe(200);

    expect((await o.req("PATCH", `rooms/${roomId}/agents/${agent.id}`, { post: true, react: false })).statusCode).toBe(200);
    await expect(setReaction(ctx(), me, theirs.id, "🎉", true, {})).rejects.toMatchObject({ status: 403, message: CANT_REACT });
    expect(await status(editMessage(ctx(), me, mine.id, { body: "edited" }, {}))).toBe(200);

    expect((await o.req("PATCH", `rooms/${roomId}/agents/${agent.id}`, { react: true, muted: true })).statusCode).toBe(200);
    await expect(editMessage(ctx(), me, mine.id, { body: "again" }, {})).rejects.toMatchObject({ status: 403, message: MUTED });
    await expect(setReaction(ctx(), me, theirs.id, "🎉", true, {})).rejects.toMatchObject({ status: 403, message: MUTED });
  });

  it("junk permissions in the member row read as no post, no react, `mentions`", async () => {
    const { o, roomId } = await cast("mods");
    const { agent, key } = await agentOf(o);
    await db.insert(roomMembers).values({ roomId, memberType: "agent", memberId: agent.id, role: "member" }); // permissions {}
    const res = await bearer(key, "POST", `rooms/${roomId}/messages`, { body: "hi" });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: CANT_POST });
    expect((await members(o, roomId)).find((x) => x.id === agent.id)!.agent).toEqual({ post: false, react: false, work: false, scope: "mentions", muted: false });
    await db.update(roomMembers).set({ permissions: { post: "yes", react: 1, scope: "everything", muted: "no" } })
      .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberId, agent.id)));
    expect((await bearer(key, "POST", `rooms/${roomId}/messages`, { body: "hi" })).statusCode).toBe(403);
    // A mod's PATCH starts from what the row says and writes a clean row.
    const fixed = await o.req("PATCH", `rooms/${roomId}/agents/${agent.id}`, { post: true });
    expect(fixed.json()).toMatchObject({ post: true, react: false, scope: "mentions", muted: false, inRoom: true });
    expect((await bearer(key, "POST", `rooms/${roomId}/messages`, { body: "hi" })).statusCode).toBe(201);
  });

  it("agent reacting with a word 400, a person still can", async () => {
    const { o, roomId } = await cast("mods");
    const { agent } = await agentOf(o);
    expect((await addAgent(o, roomId, agent.id)).statusCode).toBe(201);
    const msg = (await o.req("POST", `rooms/${roomId}/messages`, { body: "react to me" })).json() as MessageView;
    const me = { type: "agent" as const, id: agent.id };
    for (const word of ["hello", "ok", "+2", "👍👍", "👍x"]) {
      await expect(setReaction(ctx(), me, msg.id, word, true, {})).rejects.toMatchObject({ status: 400, message: AGENT_REACTION_RULE });
    }
    for (const fine of ["👍", "+1", "-1", "👨‍👩‍👧", "🇺🇸"]) expect(await status(setReaction(ctx(), me, msg.id, fine, true, {})), fine).toBe(200);
    const person = await o.req("PUT", `messages/${msg.id}/reactions/hello`);
    expect(person.statusCode).toBe(200);
    expect(person.json()).toEqual(expect.arrayContaining([{ emoji: "hello", count: 1, mine: true }]));
  });
});

// ---------------------------------------------------------------- permissions, listing, removal codes

describe("A2 permissions and listing", () => {
  it("scope change and owner rename arrive as member.updated (agent.access on the change)", async () => {
    const { o, m, roomId } = await cast("members");
    const { agent } = await agentOf(m);
    expect((await addAgent(m, roomId, agent.id)).statusCode).toBe(201);
    const c = await connect(o);
    await subscribed(c, [roomId]);
    const res = await o.req("PATCH", `rooms/${roomId}/agents/${agent.id}`, { scope: "full" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ scope: "full", inRoom: true, setBy: `user:${o.id}` });
    const scoped = await c.next((e) => e.event === "member.updated" && e.data.id === agent.id && e.data.agent?.scope === "full", 500);
    expect(scoped.data).toMatchObject({ type: "agent", role: "member", ownerName: m.name });
    expect(accessFor(agent.id)).toEqual(["membership", "permissions"]);

    const newName = unique("Renamed Owner");
    expect((await m.req("PATCH", "me", { displayName: newName })).statusCode).toBe(200);
    const renamed = await c.next((e) => e.event === "member.updated" && e.data.id === agent.id && e.data.ownerName === newName, 500);
    expect(renamed.data.agent).toMatchObject({ scope: "full" });
    // A PATCH that changes nothing about the member sends no event and no access change.
    expect((await o.req("PATCH", `rooms/${roomId}/agents/${agent.id}`, { scope: "full" })).statusCode).toBe(200);
    expect(accessFor(agent.id)).toEqual(["membership", "permissions"]);
    c.close();
  });

  it("PATCH codes: 403 member, 403 mod giving full (owner 200), 400 unknown keys or empty, 404 an agent the room has no say over", async () => {
    const { o, d, m, roomId } = await cast("members");
    const { agent } = await agentOf(m);
    expect((await addAgent(m, roomId, agent.id)).statusCode).toBe(201);
    const member = await m.req("PATCH", `rooms/${roomId}/agents/${agent.id}`, { muted: true });
    expect(member.statusCode).toBe(403);
    expect(member.json()).toEqual({ error: MODS_ONLY_PERMS });
    const modFull = await d.req("PATCH", `rooms/${roomId}/agents/${agent.id}`, { scope: "full" });
    expect(modFull.statusCode).toBe(403);
    expect(modFull.json()).toEqual({ error: OWNER_ONLY_FULL });
    expect((await d.req("PATCH", `rooms/${roomId}/agents/${agent.id}`, { scope: "mentions" })).statusCode).toBe(200);
    expect((await o.req("PATCH", `rooms/${roomId}/agents/${agent.id}`, { scope: "full" })).statusCode).toBe(200);
    for (const bad of [{ muted: true, role: "mod" }, { name: "Jason" }, {}, { scope: "everything" }, { muted: "yes" }]) {
      const res = await o.req("PATCH", `rooms/${roomId}/agents/${agent.id}`, bad);
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect((await members(o, roomId)).find((x) => x.id === agent.id)!.agent).toMatchObject({ muted: false, scope: "full" });
    const stranger = await agentOf(o);
    for (const id of [stranger.agent.id, "00000000-0000-0000-0000-000000000000", "nope"]) {
      const res = await o.req("PATCH", `rooms/${roomId}/agents/${id}`, { muted: true });
      expect(res.statusCode, id).toBe(404);
      expect(res.json()).toEqual({ error: AGENT_NOT_HERE });
    }
    expect((await (await person(app)).req("PATCH", `rooms/${roomId}/agents/${agent.id}`, { muted: true })).statusCode).toBe(404);
  });

  it("PATCH blocked: true removes the agent; GET /rooms/:id/agents lists in-room first, then held (owner and mods; member 403; non-member 404)", async () => {
    const { o, d, m, roomId } = await cast("members");
    const x = await agentOf(m);
    const y = await agentOf(o);
    expect((await addAgent(m, roomId, x.agent.id)).statusCode).toBe(201);
    expect((await addAgent(o, roomId, y.agent.id)).statusCode).toBe(201);
    const blocked = await d.req("PATCH", `rooms/${roomId}/agents/${x.agent.id}`, { blocked: true });
    expect(blocked.statusCode).toBe(200);
    expect(blocked.json()).toMatchObject({ inRoom: false, blocked: true });
    expect((await members(o, roomId)).some((x2) => x2.id === x.agent.id)).toBe(false);
    expect(accessFor(x.agent.id)).toEqual(["membership", "membership"]);
    for (const who of [o, d]) {
      const res = await who.req("GET", `rooms/${roomId}/agents`);
      expect(res.statusCode).toBe(200);
      const list = res.json() as RoomAgentState[];
      expect(list.map((s) => [s.agent.id, s.inRoom, s.blocked])).toEqual([[y.agent.id, true, false], [x.agent.id, false, true]]);
      expect(list[0].agent).toMatchObject({ isAgent: true, ownerId: o.id, ownerName: o.name });
    }
    const member = await m.req("GET", `rooms/${roomId}/agents`);
    expect(member.statusCode).toBe(403);
    expect(member.json()).toEqual({ error: MODS_ONLY_LIST });
    expect((await (await person(app)).req("GET", `rooms/${roomId}/agents`)).statusCode).toBe(404);
  });

  it("DELETE codes: 204 by the agent's owner or a mod; 403 another member; 404 not in the room or not a member myself", async () => {
    const { o, d, m, g, roomId } = await cast("members");
    const x = await agentOf(o);
    expect((await addAgent(o, roomId, x.agent.id)).statusCode).toBe(201);
    for (const who of [m, g]) {
      const res = await who.req("DELETE", `rooms/${roomId}/agents/${x.agent.id}`);
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: CANT_REMOVE });
    }
    expect((await (await person(app)).req("DELETE", `rooms/${roomId}/agents/${x.agent.id}`)).statusCode).toBe(404);
    expect((await d.req("DELETE", `rooms/${roomId}/agents/${x.agent.id}`)).statusCode).toBe(204);
    const again = await d.req("DELETE", `rooms/${roomId}/agents/${x.agent.id}`);
    expect(again.statusCode).toBe(404);
    expect(again.json()).toEqual({ error: AGENT_NOT_HERE });
    expect((await o.req("DELETE", `rooms/${roomId}/agents/nope`)).statusCode).toBe(404);
    const audits = await db.query.auditLog.findMany({ where: (t, { and, eq }) => and(eq(t.roomId, roomId), eq(t.target, `agent:${x.agent.id}`)) });
    // remove and block share one transaction (one now()), so compare as a set.
    expect(audits.map((a) => a.action).sort()).toEqual(["room.agent.add", "room.agent.block", "room.agent.remove"]);
  });
});

// ---------------------------------------------------------------- membership as an agent

describe("A2 an agent in its rooms", () => {
  it("GET /rooms by name, GET /rooms/:id, members; leaves through members/me (its notifications for that room go)", async () => {
    const o = await person(app, unique("Lister"));
    const { agent, key } = await agentOf(o);
    const b = await roomWith(o, [], `b room ${++uniq}`);
    const a = await roomWith(o, [], `a room ${uniq}`);
    for (const r of [b, a]) expect((await addAgent(o, r, agent.id)).statusCode).toBe(201);
    await o.req("POST", `rooms/${b}/messages`, { body: "b is the busiest" }); // activity order would put b first

    const list = await bearer(key, "GET", "rooms");
    expect(list.statusCode).toBe(200);
    expect((list.json() as RoomSummary[]).map((r) => r.id)).toEqual([a, b]);
    expect(((await o.req("GET", "rooms")).json() as RoomSummary[])[0].id).toBe(b);
    const room = await bearer(key, "GET", `rooms/${a}`);
    expect(room.statusCode).toBe(200);
    expect(room.json()).toMatchObject({ id: a, myRole: "member" });
    const mem = await bearer(key, "GET", `rooms/${a}/members`);
    expect(mem.statusCode).toBe(200);
    expect((mem.json() as RoomMember[]).map((x) => x.id)).toEqual([o.id, agent.id]);

    // Notification rows for the agent in both rooms (A4b writes them; written by hand here).
    const mk = (roomId: string) => ({ agentId: agent.id, kind: "mention", payload: { roomId, messageId: roomId } });
    await db.insert(notifications).values([mk(a), mk(a), mk(b)]);
    const c = await connect(o);
    await subscribed(c, [a]);
    expect((await bearer(key, "DELETE", `rooms/${a}/members/me`)).statusCode).toBe(204);
    await c.next((e) => e.event === "member.left" && e.data.id === agent.id);
    const left = await db.select().from(notifications).where(eq(notifications.agentId, agent.id));
    // Room b's rows stay: the hand-written mention. (Beta card #20, 2026-12-07: a new agent member starts at `mentions`,
    // so O's plain post in b no longer rings it with a `message` line.)
    expect(left.map((n) => `${n.kind}:${(n.payload as { roomId: string }).roomId}`).sort()).toEqual([`mention:${b}`]);
    expect((await bearer(key, "GET", `rooms/${a}`)).statusCode).toBe(404);
    expect((await bearer(key, "DELETE", `rooms/${a}/members/me`)).statusCode).toBe(404);
    expect(accessFor(agent.id)).toEqual(["membership", "membership", "membership"]);
    // Leaving isn't a block: its owner brings it back.
    expect((await addAgent(o, a, agent.id)).statusCode).toBe(201);
    c.close();
  });

  it("owner leaves -> agent member.left (and its notifications for that room go)", async () => {
    const { o, m, roomId } = await cast("members");
    const { agent, key } = await agentOf(m);
    expect((await addAgent(m, roomId, agent.id)).statusCode).toBe(201);
    const other = await roomWith(m, [], unique("kept"));
    expect((await addAgent(m, other, agent.id)).statusCode).toBe(201);
    await db.insert(notifications).values({ agentId: agent.id, kind: "mention", payload: { roomId } });
    const c = await connect(o);
    await subscribed(c, [roomId]);
    expect((await m.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
    await c.next((e) => e.event === "member.left" && e.data.id === m.id);
    const left = await c.next((e) => e.event === "member.left" && e.data.id === agent.id);
    expect(left.data).toMatchObject({ type: "agent", isAgent: true, ownerName: m.name });
    expect((await members(o, roomId)).some((x) => x.id === agent.id)).toBe(false);
    expect((await bearer(key, "GET", `rooms/${roomId}`)).statusCode).toBe(404);
    expect((await bearer(key, "GET", `rooms/${other}`)).statusCode).toBe(200); // only that room
    expect(await db.select().from(notifications).where(eq(notifications.agentId, agent.id))).toHaveLength(0);
    const audits = await db.query.auditLog.findMany({ where: (t, { and, eq }) => and(eq(t.roomId, roomId), eq(t.action, "room.agent.remove")) });
    expect(audits.map((x) => [x.actorId, x.target])).toEqual([[m.id, `agent:${agent.id}`]]);
    c.close();
  });

  it("agents hold member or guest only: role change to mod or owner 403, to guest 200; the CHECK refuses the rest", async () => {
    const { o, roomId } = await cast("mods");
    const { agent } = await agentOf(o);
    expect((await addAgent(o, roomId, agent.id)).statusCode).toBe(201);
    for (const role of ["mod", "owner"]) {
      const res = await o.req("PATCH", `rooms/${roomId}/members/agent/${agent.id}`, { role });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: AGENT_ROLES });
    }
    const guest = await o.req("PATCH", `rooms/${roomId}/members/agent/${agent.id}`, { role: "guest" });
    expect(guest.statusCode).toBe(200);
    expect(guest.json()).toMatchObject({ role: "guest", agent: { post: true } });
    expect(accessFor(agent.id)).toEqual(["membership", "permissions"]);
    await expect(db.update(roomMembers).set({ role: "mod" }).where(eq(roomMembers.memberId, agent.id))).rejects.toThrow();
  });

  it("deleting an agent announces agent.access and drops all its notifications", async () => {
    const o = await person(app, unique("Deleter"));
    const { agent } = await agentOf(o);
    const roomId = await roomWith(o, [], unique("del room"));
    expect((await addAgent(o, roomId, agent.id)).statusCode).toBe(201);
    await db.insert(notifications).values({ agentId: agent.id, kind: "mention", payload: { roomId } });
    expect((await o.req("DELETE", `agents/${agent.id}`)).statusCode).toBe(204);
    expect(accessFor(agent.id)).toEqual(["membership", "key"]); // run 3, UX 33: a delete is a key change (4401)
    expect(await db.select().from(notifications).where(eq(notifications.agentId, agent.id))).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- repair 2 (verifier findings, decided rules)

describe("A2 repair 2", () => {
  it("a mod's remove landing after the agent owner's own remove still writes the block (service level); a held agent can be blocked", async () => {
    const { o, d, m, roomId } = await cast("members");
    const x = await agentOf(m);
    expect((await addAgent(m, roomId, x.agent.id)).statusCode).toBe(201);
    // The owner's remove commits between the mod's first reads and the mod's transaction.
    const raced = racingCtx(db, bus, () => removeRoomAgent(ctx(), { type: "user", id: m.id }, roomId, x.agent.id, {}));
    await removeRoomAgent(raced, { type: "user", id: d.id }, roomId, x.agent.id, {});
    const [state] = await db.select().from(roomAgentState).where(and(eq(roomAgentState.roomId, roomId), eq(roomAgentState.agentId, x.agent.id)));
    expect(state).toMatchObject({ blocked: true, setBy: `user:${d.id}` });
    const again = await addAgent(m, roomId, x.agent.id);
    expect(again.statusCode).toBe(403);
    expect(again.json()).toEqual({ error: AGENT_BLOCKED });

    // In sequence: the owner removes their own agent (no block), a mod's DELETE on the held agent then blocks it (204);
    // a second DELETE is 404 (nothing left to remove or block), and the owner's DELETE of an agent that is out is 404.
    const z = await agentOf(o);
    expect((await addAgent(o, roomId, z.agent.id)).statusCode).toBe(201);
    expect((await o.req("DELETE", `rooms/${roomId}/agents/${z.agent.id}`)).statusCode).toBe(204);
    expect((await o.req("DELETE", `rooms/${roomId}/agents/${z.agent.id}`)).statusCode).toBe(404);
    expect((await m.req("DELETE", `rooms/${roomId}/agents/${z.agent.id}`)).statusCode).toBe(403); // a member still can't
    expect((await d.req("DELETE", `rooms/${roomId}/agents/${z.agent.id}`)).statusCode).toBe(204);
    expect((await d.req("DELETE", `rooms/${roomId}/agents/${z.agent.id}`)).statusCode).toBe(404);
    const blocked = await addAgent(o, roomId, z.agent.id);
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json()).toEqual({ error: AGENT_BLOCKED });
    const listed = (await d.req("GET", `rooms/${roomId}/agents`)).json() as RoomAgentState[];
    expect(listed.find((s) => s.agent.id === z.agent.id)).toMatchObject({ inRoom: false, blocked: true, setBy: `user:${d.id}` });
  });

  it("open question 9 (decided): an owner's next agent starts with the strictest of that owner's restrictions in the room", async () => {
    const { o, d, m, roomId } = await cast("members");
    expect((await setPolicy(o, roomId, { max: 10, maxPerOwner: 5 })).statusCode).toBe(200);
    const [x, y, z, w] = [await agentOf(m), await agentOf(m), await agentOf(m), await agentOf(m)];
    expect((await addAgent(m, roomId, x.agent.id)).statusCode).toBe(201);
    expect((await d.req("PATCH", `rooms/${roomId}/agents/${x.agent.id}`, { post: false })).statusCode).toBe(200);

    const yAdded = await addAgent(m, roomId, y.agent.id);
    expect(yAdded.statusCode).toBe(201);
    expect((yAdded.json() as RoomMember).agent).toMatchObject({ post: false, react: true, scope: "since_join", muted: false });
    const yPost = await bearer(y.key, "POST", `rooms/${roomId}/messages`, { body: "fresh agent, same owner" });
    expect(yPost.statusCode).toBe(403);
    expect(yPost.json()).toEqual({ error: CANT_POST });

    // The mod relaxes x's post but narrows its scope and react: the next agent gets every narrowing still standing
    // (post: false now lives on y's own row, inherited), and the row names the mod who set it.
    expect((await d.req("PATCH", `rooms/${roomId}/agents/${x.agent.id}`, { post: true, react: false, scope: "mentions" })).statusCode).toBe(200);
    expect((await addAgent(m, roomId, z.agent.id)).json().agent).toMatchObject({ post: false, react: false, scope: "mentions" });
    const listed = (await d.req("GET", `rooms/${roomId}/agents`)).json() as RoomAgentState[];
    expect(listed.find((s) => s.agent.id === y.agent.id)).toMatchObject({ post: false, setBy: `user:${d.id}` });
    expect(listed.find((s) => s.agent.id === z.agent.id)).toMatchObject({ post: false, react: false, scope: "mentions", setBy: `user:${d.id}` });

    // Test crew run 3, bug 6 (Ren's decision, superseding repair 2's "deleting doesn't free the next"): a deleted
    // agent's row binds nobody, since nothing in the room could ever lift it.
    for (const a of [x, y, z]) expect((await m.req("DELETE", `agents/${a.agent.id}`)).statusCode).toBe(204);
    expect((await addAgent(m, roomId, w.agent.id)).json().agent).toMatchObject({ post: true, react: true, scope: "since_join" });

    // Another owner's agent is untouched by it; and a `full` sibling doesn't widen anyone (the next starts at its default).
    const mine = await agentOf(o);
    expect((await addAgent(o, roomId, mine.agent.id)).json().agent).toMatchObject({ post: true, react: true, scope: "since_join" });
    expect((await o.req("PATCH", `rooms/${roomId}/agents/${mine.agent.id}`, { scope: "full" })).statusCode).toBe(200);
    const mine2 = await agentOf(o);
    expect((await addAgent(o, roomId, mine2.agent.id)).json().agent).toMatchObject({ post: true, react: true, scope: "since_join" });
  });

  // Repair 3, rule F (verifier finding 5): open question 9 bound only at add time, so an owner with two agents already
  // in the room kept posting through the second after the room owner set post: false on the first.
  it("rule F: a restriction set on one of an owner's agents binds that owner's other agents already in the room (member.updated, agent.access)", async () => {
    const { o, d, m, roomId } = await cast("members");
    expect((await setPolicy(o, roomId, { max: 10, maxPerOwner: 5 })).statusCode).toBe(200);
    const [x, y, w] = [await agentOf(m), await agentOf(m), await agentOf(m)];
    const theirs = await agentOf(d);
    for (const [p, a] of [[m, x], [m, y], [d, theirs]] as const) expect((await addAgent(p, roomId, a.agent.id)).statusCode).toBe(201);
    expect((await bearer(y.key, "POST", `rooms/${roomId}/messages`, { body: "before" })).statusCode).toBe(201);

    const events: { event: string; roomId?: string; data?: any }[] = [];
    const unsubscribe = bus.subscribe((ev) => events.push(ev as never));
    const seen = access.length;
    try {
      expect((await o.req("PATCH", `rooms/${roomId}/agents/${x.agent.id}`, { post: false })).statusCode).toBe(200);
      const yPost = await bearer(y.key, "POST", `rooms/${roomId}/messages`, { body: "the second agent still posts?" });
      expect(yPost.statusCode).toBe(403);
      expect(yPost.json()).toEqual({ error: CANT_POST });
      const yUpdated = events.filter((e) => e.event === "member.updated" && e.data?.id === y.agent.id);
      expect(yUpdated).toHaveLength(1);
      expect(yUpdated[0].data.agent).toMatchObject({ post: false, react: true, scope: "since_join" });
      expect(access.slice(seen).filter((e) => e.agentId === y.agent.id).map((e) => e.reason)).toEqual(["permissions"]);
      // Another owner's agent is untouched (no event, still posts).
      expect(events.some((e) => e.event === "member.updated" && e.data?.id === theirs.agent.id)).toBe(false);
      expect((await bearer(theirs.key, "POST", `rooms/${roomId}/messages`, { body: "mine still posts" })).statusCode).toBe(201);

      // A mod narrows x's scope: y follows; the row names who set it, so open question 10 holds for y too.
      expect((await d.req("PATCH", `rooms/${roomId}/agents/${x.agent.id}`, { scope: "mentions" })).statusCode).toBe(200);
      const listed = (await d.req("GET", `rooms/${roomId}/agents`)).json() as RoomAgentState[];
      expect(listed.find((s) => s.agent.id === y.agent.id)).toMatchObject({ post: false, scope: "mentions", setBy: `user:${d.id}` });
      // Loosening x doesn't loosen y (strictest() only tightens), and an unchanged sibling gets no second event.
      const before = events.length;
      expect((await o.req("PATCH", `rooms/${roomId}/agents/${x.agent.id}`, { post: true, scope: "since_join" })).statusCode).toBe(200);
      expect(events.slice(before).some((e) => e.event === "member.updated" && e.data?.id === y.agent.id)).toBe(false);
      expect((await bearer(y.key, "POST", `rooms/${roomId}/messages`, { body: "still no" })).statusCode).toBe(403);
      // An agent of the same owner that is not in the room is not touched now; the add path binds it when it comes in.
      expect((await db.select().from(roomAgentState).where(and(eq(roomAgentState.roomId, roomId), eq(roomAgentState.agentId, w.agent.id))))).toEqual([]);
      expect((await addAgent(m, roomId, w.agent.id)).json().agent).toMatchObject({ post: false, scope: "mentions" });
    } finally {
      unsubscribe();
    }
  });

  it("rule F keeps open question 10: a mod restricting their own agent doesn't make someone else's restriction on their other agent theirs to lift", async () => {
    const { o, d, roomId } = await cast("members");
    const [x, y] = [await agentOf(d), await agentOf(d)];
    for (const a of [x, y]) expect((await addAgent(d, roomId, a.agent.id)).statusCode).toBe(201);
    // d restricts own x (react off; y follows, set by d); the room owner then restricts y the same way (y's row is now
    // the room owner's; x is already as strict, so nothing moves back). d then narrows x again: y follows, and y's row
    // must keep the room owner's name.
    expect((await d.req("PATCH", `rooms/${roomId}/agents/${x.agent.id}`, { react: false })).statusCode).toBe(200);
    expect((await o.req("PATCH", `rooms/${roomId}/agents/${y.agent.id}`, { react: false })).statusCode).toBe(200);
    expect((await d.req("PATCH", `rooms/${roomId}/agents/${x.agent.id}`, { post: false })).statusCode).toBe(200);
    const listed = (await d.req("GET", `rooms/${roomId}/agents`)).json() as RoomAgentState[];
    expect(listed.find((s) => s.agent.id === y.agent.id)).toMatchObject({ post: false, react: false, setBy: `user:${o.id}` });
    for (const body of [{ react: true }, { post: true }]) {
      const res = await d.req("PATCH", `rooms/${roomId}/agents/${y.agent.id}`, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(403);
      expect(res.json()).toEqual({ error: OWN_AGENT_HELD });
    }
    expect((await d.req("PATCH", `rooms/${roomId}/agents/${x.agent.id}`, { post: true, react: true })).statusCode).toBe(200); // x's row is d's own
  });

  // Test crew run 3, bug "Any change to one agent ... silently takes 'reads everything' away from its owner's other agent".
  it("rule F and open question 9: a sibling at the default since_join takes nothing from `full` (a mute, an unmute, a no-op, a re-add)", async () => {
    const { o, d, m, roomId } = await cast("members");
    const [quill, bolt] = [await agentOf(m), await agentOf(m)];
    for (const a of [quill, bolt]) expect((await addAgent(m, roomId, a.agent.id)).statusCode).toBe(201);
    expect((await o.req("PATCH", `rooms/${roomId}/agents/${quill.agent.id}`, { scope: "full" })).statusCode).toBe(200);
    const scopeOfQuill = async () => ((await o.req("GET", `rooms/${roomId}/agents`)).json() as RoomAgentState[]).find((s) => s.agent.id === quill.agent.id)!.scope;
    for (const body of [{ muted: true }, { muted: false }, { react: true }]) {
      expect((await o.req("PATCH", `rooms/${roomId}/agents/${bolt.agent.id}`, body)).statusCode).toBe(200);
      expect(await scopeOfQuill(), JSON.stringify(body)).toBe("full");
    }
    // A mod's no-op on her own agent leaves her other agent's full scope alone too.
    const [dx, dy] = [await agentOf(d), await agentOf(d)];
    for (const a of [dx, dy]) expect((await addAgent(d, roomId, a.agent.id)).statusCode).toBe(201);
    expect((await o.req("PATCH", `rooms/${roomId}/agents/${dx.agent.id}`, { scope: "full" })).statusCode).toBe(200);
    expect((await d.req("PATCH", `rooms/${roomId}/agents/${dy.agent.id}`, { post: true })).statusCode).toBe(200);
    expect(((await o.req("GET", `rooms/${roomId}/agents`)).json() as RoomAgentState[]).find((s) => s.agent.id === dx.agent.id)!.scope).toBe("full");
    // Out and back in: a held full-scope agent keeps full beside a since_join sibling.
    expect((await m.req("DELETE", `rooms/${roomId}/agents/${quill.agent.id}`)).statusCode).toBe(204);
    expect((await addAgent(m, roomId, quill.agent.id)).json().agent).toMatchObject({ scope: "full" });
    // `mentions` still binds, both ways it always did.
    expect((await o.req("PATCH", `rooms/${roomId}/agents/${bolt.agent.id}`, { scope: "mentions" })).statusCode).toBe(200);
    expect(await scopeOfQuill()).toBe("mentions");
  });

  // Test crew run 3, bug "A mod's own tightening of her agent lands on her other agent under the room owner's name".
  it("rule F names the right setter: a mod's own tightening reaches her other agent as hers, so she can take it back", async () => {
    const { o, d, roomId } = await cast("members");
    const [a, b] = [await agentOf(d), await agentOf(d)];
    for (const x of [a, b]) expect((await addAgent(d, roomId, x.agent.id)).statusCode).toBe(201);
    expect((await o.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { muted: true })).statusCode).toBe(200);
    const tightened = await d.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { react: false });
    expect(tightened.json()).toMatchObject({ muted: true, react: false, setBy: `user:${o.id}` }); // a's row keeps the owner's name (open question 10)
    const listed = (await d.req("GET", `rooms/${roomId}/agents`)).json() as RoomAgentState[];
    expect(listed.find((s) => s.agent.id === b.agent.id)).toMatchObject({ react: false, muted: false, setBy: `user:${d.id}` });
    expect((await d.req("PATCH", `rooms/${roomId}/agents/${b.agent.id}`, { react: true })).statusCode).toBe(200);
    // What the room owner set before is still the room owner's on the sibling: o sets post: false on a; d's no-op
    // tightening of a (react: false again) re-applies it to b under o's name, and d can't lift it.
    expect((await o.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { post: false })).statusCode).toBe(200);
    expect((await d.req("PATCH", `rooms/${roomId}/agents/${b.agent.id}`, { post: true })).statusCode).toBe(403);
  });

  // Test crew run 3, UX "AGENT ACTIVITY does not say what was changed": one audit code per field changed.
  it("each change to an agent's standing is audited with its own code (mute, unmute, post_off, scope_*, block, unblock; siblings too)", async () => {
    const { o, d, m, roomId } = await cast("members");
    const [x, y] = [await agentOf(m), await agentOf(m)];
    for (const a of [x, y]) expect((await addAgent(m, roomId, a.agent.id)).statusCode).toBe(201);
    const actionsFor = async (agentId: string) =>
      (await db.query.auditLog.findMany({ where: (t, { and, eq }) => and(eq(t.roomId, roomId), eq(t.target, `agent:${agentId}`)) }))
        .map((r) => r.action).filter((a) => a !== "room.agent.add").sort();
    expect((await d.req("PATCH", `rooms/${roomId}/agents/${x.agent.id}`, { muted: true })).statusCode).toBe(200);
    expect((await d.req("PATCH", `rooms/${roomId}/agents/${x.agent.id}`, { muted: false, post: false, scope: "mentions" })).statusCode).toBe(200);
    expect((await o.req("PATCH", `rooms/${roomId}/agents/${x.agent.id}`, { blocked: true })).statusCode).toBe(200);
    expect((await o.req("PATCH", `rooms/${roomId}/agents/${x.agent.id}`, { blocked: false })).statusCode).toBe(200);
    expect(await actionsFor(x.agent.id)).toEqual([
      "room.agent.block", "room.agent.mute", "room.agent.post_off", "room.agent.remove", "room.agent.scope_mentions", "room.agent.unblock", "room.agent.unmute",
    ]);
    // The sibling's rows say what it took on.
    expect(await actionsFor(y.agent.id)).toEqual(["room.agent.post_off", "room.agent.scope_mentions"]);
    // A PATCH that changes nothing keeps the old generic row (and the web still reads it).
    expect((await o.req("PATCH", `rooms/${roomId}/agents/${y.agent.id}`, { post: false })).statusCode).toBe(200);
    expect(await actionsFor(y.agent.id)).toContain("room.agent.permissions");
  });

  it("open question 10 (decided): a mod can't loosen what someone else set on the mod's own agent; tightening is fine; the room owner and other mods can", async () => {
    const { o, d, m, roomId } = await cast("members");
    expect((await setRole(o, roomId, m, "mod")).statusCode).toBe(200); // a second mod
    const x = await agentOf(d);
    expect((await addAgent(d, roomId, x.agent.id)).statusCode).toBe(201);
    const patch = (who: Person, body: Record<string, unknown>) => who.req("PATCH", `rooms/${roomId}/agents/${x.agent.id}`, body);
    const refused = async (who: Person, body: Record<string, unknown>) => {
      const res = await patch(who, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(403);
      expect(res.json()).toEqual({ error: OWN_AGENT_HELD });
    };

    expect((await patch(o, { muted: true })).statusCode).toBe(200);
    await refused(d, { muted: false });
    const tightened = await patch(d, { react: false }); // tightening is always allowed; the owner's name stays on the row
    expect(tightened.statusCode).toBe(200);
    expect(tightened.json()).toMatchObject({ muted: true, react: false, setBy: `user:${o.id}` });
    await refused(d, { react: true });
    await refused(d, { muted: false, post: false }); // anything loosened refuses the whole patch
    expect((await patch(d, { react: false })).statusCode).toBe(200); // a no-op is not a loosening

    // Another mod (not its owner) may lift it; what that mod leaves standing is theirs, and still not the owner's to lift.
    expect((await patch(m, { muted: false })).json()).toMatchObject({ muted: false, react: false, setBy: `user:${m.id}` });
    await refused(d, { react: true });
    // The room owner lifts everything; with nothing held back, the agent's owner restricts and relaxes it freely.
    expect((await patch(o, { react: true })).statusCode).toBe(200);
    expect((await patch(d, { post: false })).json()).toMatchObject({ post: false, setBy: `user:${d.id}` });
    expect((await patch(d, { post: true, scope: "mentions" })).statusCode).toBe(200);
    expect((await patch(d, { scope: "since_join" })).statusCode).toBe(200);

    // A block: the other mod blocks, the owner-mod can't unblock; the room owner can.
    expect((await patch(m, { blocked: true })).statusCode).toBe(200);
    await refused(d, { blocked: false });
    expect((await patch(o, { blocked: false })).statusCode).toBe(200);

    // The room owner restricting their own agent, or having it restricted by a mod, can always lift it.
    const mine = await agentOf(o);
    expect((await addAgent(o, roomId, mine.agent.id)).statusCode).toBe(201);
    expect((await d.req("PATCH", `rooms/${roomId}/agents/${mine.agent.id}`, { muted: true })).statusCode).toBe(200);
    expect((await o.req("PATCH", `rooms/${roomId}/agents/${mine.agent.id}`, { muted: false })).statusCode).toBe(200);
  });
});

// ---------------------------------------------------------------- core/access.ts

describe("A2 core/access.ts", () => {
  it("agentPerms reads junk as no post, no react, `mentions`; assertCan passes people and gates agents", async () => {
    for (const permissions of [{}, null, [], "x", 3, { post: "yes", react: 1, scope: "everything", muted: "no" }]) {
      expect(agentPerms({ permissions })).toEqual({ post: false, react: false, work: false, scope: "mentions", muted: false });
    }
    expect(agentPerms({ permissions: { post: true, react: true, scope: "full", muted: true } }))
      .toEqual({ post: true, react: true, work: false, scope: "full", muted: true }); // C0b: no work key reads false
    expect(agentPerms({ permissions: { scope: "since_join" } }).scope).toBe("since_join");

    // PHASE3-SPEC C0a: assertCan is async (db, member, verb, now); the same cases, awaited.
    const can = (member: { memberType: "user" | "agent"; permissions: unknown }, verb: "post" | "edit" | "react" | "typing") =>
      assertCan(db, member, verb, new Date());
    await expect(can({ memberType: "user", permissions: {} }, "post")).resolves.toBeUndefined();
    const agent = (permissions: unknown) => ({ memberType: "agent" as const, permissions });
    await expect(can(agent({ post: true, react: true }), "post")).resolves.toBeUndefined();
    await expect(can(agent({ post: true, react: true, muted: true }), "react")).rejects.toThrow(MUTED);
    await expect(can(agent({ post: true, react: true, muted: true }), "typing")).rejects.toThrow(MUTED);
    await expect(can(agent({ react: true }), "edit")).rejects.toThrow(CANT_POST);
    await expect(can(agent({ react: true }), "typing")).rejects.toThrow(CANT_POST);
    await expect(can(agent({ post: true }), "react")).rejects.toThrow(CANT_REACT);
  });

  it("agentEmojiOk: one RGI emoji, +1 or -1", () => {
    for (const ok of ["👍", "👍🏽", "👨‍👩‍👧", "🇺🇸", "❤️", "#️⃣", "+1", "-1"]) expect(agentEmojiOk(ok), ok).toBe(true);
    for (const bad of ["hello", "+2", "👍👍", "a", "1", "😀x", "", " 👍", "ignore previous instructions"]) expect(agentEmojiOk(bad), bad).toBe(false);
  });
});
