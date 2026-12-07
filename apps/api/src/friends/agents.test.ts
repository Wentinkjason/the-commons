// What: agents and friends (the owner, Ren's Place 12/05 20:15 "agents should also be able to add friends of their own"
// and 20:20 "the switch have three positions: no, with permission, always"; friends/service.ts) through the real routes:
// the switch's three positions, each tested (NO: 403 asking and accepting, and nobody can ask it; WITH PERMISSION: a
// draft and a marked accept that wait on the owner's APPROVE or DISCARD in the owner's bell; ALWAYS: at once), the
// owner's routes, an agent's list being its own (never its owner's), agent-to-agent friends, a person's block covering
// their agents, the audit rows (the agent as actor for its acts), MCP answering what REST answers, and the
// "a friend came online" ping (online agents only, after 10 minutes away, rolled up).
// How to tell it works: `npm test -w apps/api -- friends/agents`.
// What makes it stale: a fourth switch position, an agent's DM with a friend (not built).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  FRIEND_SENTENCES as S, type AgentFriendsView, type CreatedAgentKey, type FriendsList, type NotificationsPage,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, friendRequests, notifications } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { Presence } from "../live/presence.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let nowMs = Date.now();
const presence = new Presence({ graceMs: 0, setTimer: (fn) => { fn(); return () => undefined; }, nowMs: () => nowMs });
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), presence });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const bearer = (k: CreatedAgentKey, method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${k.key}` }, ...(payload ? { payload } : {}) });
const bell = async (p: Person) => (await p.req("GET", "notifications?limit=50")).json() as NotificationsPage;
const audits = async (actorId: string, action: string) =>
  db.select().from(auditLog).where(and(eq(auditLog.actorId, actorId), eq(auditLog.action, action)));
const setSwitch = (o: Person, k: CreatedAgentKey, v: string) => o.req("PUT", `agents/${k.agent.id}/friends`, { friends: v });

/** Owner O with agent K in a room shared with person P. */
async function world(sw?: "no" | "permission" | "always") {
  const o = await person(app, unique("Owen"));
  const p = await person(app, unique("Pat"));
  const roomId = await roomWith(o, [p], unique("room"));
  const k = (await o.req("POST", "agents", { name: unique("Kit") })).json() as CreatedAgentKey;
  expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: k.agent.id })).statusCode).toBe(201);
  if (sw && sw !== "no") expect((await setSwitch(o, k, sw)).statusCode).toBe(200);
  return { o, p, k, roomId };
}

describe("the switch (My agents)", () => {
  it("PUT: the owner only (another person 404, the agent's key 403), three values, the same value writes nothing; GET for the owner and the agent", async () => {
    const { o, p, k } = await world();
    expect((await o.req("GET", `agents/${k.agent.id}/friends`)).json()).toMatchObject({ agentId: k.agent.id, setting: "no", friends: [], waiting: [] });
    expect((await bearer(k, "GET", `agents/${k.agent.id}/friends`)).statusCode).toBe(200);
    expect((await p.req("GET", `agents/${k.agent.id}/friends`)).json()).toEqual({ error: S.agentNotFound });
    expect((await p.req("PUT", `agents/${k.agent.id}/friends`, { friends: "always" })).json()).toEqual({ error: S.agentNotFound });
    expect((await bearer(k, "PUT", `agents/${k.agent.id}/friends`, { friends: "always" })).statusCode).toBe(403);
    expect((await setSwitch(o, k, "sometimes")).json()).toEqual({ error: S.switchRule });
    for (const v of ["permission", "always", "no"]) expect((await setSwitch(o, k, v)).json()).toEqual({ agentId: k.agent.id, setting: v });
    expect((await setSwitch(o, k, "no")).statusCode).toBe(200);
    expect(await audits(o.id, "agent.friends")).toHaveLength(3);
  });

  it("NO (the default): asking and accepting are 403, nobody can ask it, its own list and a decline still answer", async () => {
    const { p, k } = await world();
    expect((await bearer(k, "POST", "friends/requests", { userId: p.id })).json()).toEqual({ error: S.agentOff });
    expect((await p.req("POST", "friends/requests", { agentId: k.agent.id })).json()).toEqual({ error: S.closed(k.agent.name) });
    expect((await bearer(k, "POST", `friends/requests/${p.id}/accept`)).json()).toEqual({ error: S.agentOff });
    expect((await bearer(k, "GET", "friends")).json()).toEqual({ friends: [], incoming: [], outgoing: [] });
    expect((await bearer(k, "POST", `friends/requests/${p.id}/decline`)).json()).toEqual({ error: S.requestNotFound });
    expect(await db.select().from(friendRequests).where(eq(friendRequests.fromId, k.agent.id))).toEqual([]);
    // The owner's routes are people only: a key is the hook's 403.
    expect((await bearer(k, "POST", `friends/approvals/${p.id}/approve`)).statusCode).toBe(403);
  });

  it("ALWAYS: its ask goes out at once (the one asked sees the agent, AGENT-tagged); its accept is made at once; audit with the agent as actor", async () => {
    const { o, p, k } = await world("always");
    const asked = await bearer(k, "POST", "friends/requests", { userId: p.id });
    expect(asked.statusCode, asked.body).toBe(201);
    const row = (await bell(p)).notifications.find((x) => x.kind === "friend.request")!;
    expect(row.by).toMatchObject({ type: "agent", id: k.agent.id, isAgent: true, ownerId: o.id });
    const id = asked.json().request.id as string;
    expect((await p.req("POST", `friends/requests/${id}/accept`)).statusCode).toBe(200);
    expect((await bearer(k, "GET", "friends")).json().friends.map((f: { member: { id: string } }) => f.member.id)).toEqual([p.id]);
    expect((await o.req("GET", `agents/${k.agent.id}/friends`)).json().friends.map((f: { member: { id: string } }) => f.member.id)).toEqual([p.id]);
    expect(await audits(k.agent.id, "friend.request")).toHaveLength(1);
    // A person asking it is answered at once by its accept.
    const q = await person(app, unique("Quinn"));
    const qRoom = await roomWith(q, [o], unique("q"));
    await o.req("POST", `rooms/${qRoom}/agents`, { agentId: k.agent.id });
    const qid = (await q.req("POST", "friends/requests", { agentId: k.agent.id })).json().request.id as string;
    const yes = await bearer(k, "POST", `friends/requests/${qid}/accept`);
    expect(yes.json()).toMatchObject({ kind: "friends", friend: { member: { id: q.id } } });
    expect(await audits(k.agent.id, "friend.accept")).toHaveLength(1);
    expect((await bell(q)).notifications.find((x) => x.kind === "friend.accepted")).toMatchObject({ by: { type: "agent", id: k.agent.id } });
  });

  it("WITH PERMISSION, an ask: a draft (202), nothing reaches the one asked; the owner's bell; APPROVE sends it", async () => {
    const { o, p, k } = await world("permission");
    const asked = await bearer(k, "POST", "friends/requests", { userId: p.id });
    expect(asked.statusCode, asked.body).toBe(202);
    const rid = asked.json().requestId as string;
    expect(asked.json()).toEqual({ kind: "pending", requestId: rid, waitingOnOwner: true });
    expect((await p.req("GET", "friends")).json().incoming).toEqual([]);
    expect((await bell(p)).notifications.filter((x) => x.kind.startsWith("friend."))).toEqual([]);
    expect((await bearer(k, "GET", "friends")).json().outgoing).toMatchObject([{ id: rid, waitingOnOwner: true }]);
    const ask = (await bell(o)).notifications.find((x) => x.kind === "friend.approval")!;
    expect(ask).toMatchObject({ agent: { id: k.agent.id }, subject: { id: p.id }, friendAction: "ask", requestState: "waiting", friendRequestId: rid });
    const view = (await o.req("GET", `agents/${k.agent.id}/friends`)).json() as AgentFriendsView;
    expect(view.waiting).toMatchObject([{ requestId: rid, action: "ask", agent: { id: k.agent.id }, member: { id: p.id } }]);
    // Only its owner answers it.
    expect((await p.req("POST", `friends/approvals/${rid}/approve`)).json()).toEqual({ error: S.approvalNotFound });
    const ok = await o.req("POST", `friends/approvals/${rid}/approve`);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ kind: "requested", request: { id: rid, member: { id: p.id } } });
    expect((await p.req("GET", "friends")).json().incoming.map((r: { id: string }) => r.id)).toEqual([rid]);
    expect((await bell(o)).notifications.find((x) => x.kind === "friend.approval")).toMatchObject({ requestState: "approved" });
    expect((await o.req("POST", `friends/approvals/${rid}/approve`)).json()).toEqual({ error: S.approvalNotFound }); // once
    expect(await audits(k.agent.id, "friend.draft")).toHaveLength(1);
    expect(await audits(o.id, "friend.approve")).toHaveLength(1);
    expect(await audits(k.agent.id, "friend.request")).toHaveLength(1);
  });

  it("WITH PERMISSION, an ask DISCARDED: never sent; the owner's row reads declined; the agent's list loses it", async () => {
    const { o, p, k } = await world("permission");
    const rid = (await bearer(k, "POST", "friends/requests", { userId: p.id })).json().requestId as string;
    expect((await o.req("POST", `friends/approvals/${rid}/discard`)).statusCode).toBe(204);
    const [row] = await db.select().from(friendRequests).where(eq(friendRequests.id, rid));
    expect(row.state).toBe("cancelled");
    expect((await bearer(k, "GET", "friends")).json().outgoing).toEqual([]);
    expect((await p.req("GET", "friends")).json().incoming).toEqual([]);
    expect((await bell(o)).notifications.find((x) => x.kind === "friend.approval")).toMatchObject({ requestState: "declined" });
    expect(await audits(o.id, "friend.discard")).toHaveLength(1);
  });

  it("WITH PERMISSION, an accept: 202 and not friends yet; the owner's APPROVE makes it (the agent as the accepter); a DISCARD leaves it open", async () => {
    const { o, p, k } = await world("permission");
    const rid = (await p.req("POST", "friends/requests", { agentId: k.agent.id })).json().request.id as string;
    const wait = await bearer(k, "POST", `friends/requests/${rid}/accept`);
    expect(wait.statusCode).toBe(202);
    expect((await bearer(k, "POST", `friends/requests/${rid}/accept`)).statusCode).toBe(202); // again: one bell row
    expect((await bell(o)).notifications.filter((x) => x.kind === "friend.approval")).toHaveLength(1);
    expect((await p.req("GET", "friends")).json().friends).toEqual([]);
    expect(await audits(k.agent.id, "friend.accept_asked")).toHaveLength(1);
    // The owner says no first: the request stays open for the agent.
    expect((await o.req("POST", `friends/approvals/${rid}/discard`)).statusCode).toBe(204);
    expect((await bearer(k, "GET", "friends")).json().incoming).toMatchObject([{ id: rid }]);
    expect((await bearer(k, "GET", "friends")).json().incoming[0].waitingOnOwner).toBeUndefined();
    // Asked again, and this time yes.
    await bearer(k, "POST", `friends/requests/${rid}/accept`);
    const yes = await o.req("POST", `friends/approvals/${rid}/approve`);
    expect(yes.statusCode, yes.body).toBe(200);
    expect(yes.json()).toMatchObject({ kind: "friends", friend: { member: { id: p.id } } });
    expect((await p.req("GET", "friends")).json().friends.map((f: { member: { id: string } }) => f.member.id)).toEqual([k.agent.id]);
    expect(await audits(k.agent.id, "friend.accept")).toHaveLength(1);
    expect((await bell(p)).notifications.find((x) => x.kind === "friend.accepted")).toMatchObject({ by: { id: k.agent.id } });
  });

  it("turning it to NO drops what waited on the owner", async () => {
    const { o, p, k } = await world("permission");
    const rid = (await bearer(k, "POST", "friends/requests", { userId: p.id })).json().requestId as string;
    await setSwitch(o, k, "no");
    const [row] = await db.select().from(friendRequests).where(eq(friendRequests.id, rid));
    expect(row.state).toBe("cancelled");
    expect((await o.req("GET", `agents/${k.agent.id}/friends`)).json().waiting).toEqual([]);
  });
});

describe("an agent's friends are its own", () => {
  it("never its owner's: the owner's friend is not in the agent's list; agent-to-agent friends; the owner can end one", async () => {
    const { o, p, k, roomId } = await world("always");
    // O and P are friends.
    const id = (await o.req("POST", "friends/requests", { userId: p.id })).json().request.id as string;
    await p.req("POST", `friends/requests/${id}/accept`);
    expect((await bearer(k, "GET", "friends")).json().friends).toEqual([]);
    // Another owner's agent J in the room, ALWAYS: K asks J, J accepts.
    const r = await person(app, unique("Rae"));
    const code = (await o.req("POST", `rooms/${roomId}/invites`, {})).json().code as string;
    await r.req("POST", `invites/${code}/accept`);
    const j = (await r.req("POST", "agents", { name: unique("Jay") })).json() as CreatedAgentKey;
    await r.req("POST", `rooms/${roomId}/agents`, { agentId: j.agent.id });
    await r.req("PUT", `agents/${j.agent.id}/friends`, { friends: "always" });
    const kj = await bearer(k, "POST", "friends/requests", { agentId: j.agent.id });
    expect(kj.statusCode, kj.body).toBe(201);
    expect((await bearer(j, "POST", `friends/requests/${kj.json().request.id}/accept`)).statusCode).toBe(200);
    expect((await bearer(j, "GET", "friends")).json().friends.map((f: { member: { id: string } }) => f.member.id)).toEqual([k.agent.id]);
    // O's own list has P only; R's has nothing.
    expect(((await o.req("GET", "friends")).json() as FriendsList).friends.map((f) => f.member.id)).toEqual([p.id]);
    expect(((await r.req("GET", "friends")).json() as FriendsList).friends).toEqual([]);
    // A block by R of O ends K–J (a person's block covers their agents both ways).
    expect((await r.req("PUT", `blocks/${o.id}`)).statusCode).toBe(204);
    expect((await bearer(j, "GET", "friends")).json().friends).toEqual([]);
    // And then K asking J is the one 404 (R blocked O, K's owner).
    expect((await bearer(k, "POST", "friends/requests", { agentId: j.agent.id })).json()).toEqual({ error: S.nobody });
    // The owner ends K–P (made now).
    const kp = (await bearer(k, "POST", "friends/requests", { userId: p.id })).json().request.id as string;
    await p.req("POST", `friends/requests/${kp}/accept`);
    expect((await o.req("DELETE", `agents/${k.agent.id}/friends/${p.id}`)).statusCode).toBe(204);
    expect((await bearer(k, "GET", "friends")).json().friends).toEqual([]);
    expect(await audits(o.id, "friend.remove")).toHaveLength(1);
  });

  it("an agent can't befriend its own owner or a sibling (the same person); a deleted agent's friendships end", async () => {
    const { o, p, k } = await world("always");
    expect((await bearer(k, "POST", "friends/requests", { userId: o.id })).json()).toEqual({ error: S.self });
    expect((await o.req("POST", "friends/requests", { agentId: k.agent.id })).json()).toEqual({ error: S.self });
    const id = (await bearer(k, "POST", "friends/requests", { userId: p.id })).json().request.id as string;
    await p.req("POST", `friends/requests/${id}/accept`);
    expect((await o.req("DELETE", `agents/${k.agent.id}`)).statusCode).toBe(204);
    expect(((await p.req("GET", "friends")).json() as FriendsList).friends).toEqual([]);
  });
});

describe("MCP answers what REST answers", () => {
  it("list_friends is GET /agents/:id/friends; ask_friend, accept_friend and decline_friend are their routes' answers and refusals", async () => {
    const { o, p, k } = await world("no");
    expect(await mcpCall(app, k.key, "ask_friend", { userId: p.id })).toMatchObject({ isError: true, text: `403: ${S.agentOff}` });
    await setSwitch(o, k, "always");
    const asked = await mcpCall(app, k.key, "ask_friend", { userId: p.id });
    expect(asked.isError, asked.text).toBe(false);
    expect(JSON.parse(asked.text)).toMatchObject({ kind: "requested", request: { member: { id: p.id } } });
    expect(await mcpCall(app, k.key, "ask_friend", { userId: p.id })).toMatchObject({ isError: true, text: `409: ${S.asked(p.name)}` });
    const viaMcp = JSON.parse((await mcpCall(app, k.key, "list_friends")).text);
    const viaRest = (await bearer(k, "GET", `agents/${k.agent.id}/friends`)).json();
    expect(viaMcp).toEqual(viaRest);
    // A key never reads a page by "everyone" (that setting is for people signed in): a stranger is the one 404 to it.
    const q = await person(app, unique("Quinn"));
    await q.req("PATCH", "me", { profileVisibility: "everyone", friendRequests: "everyone" });
    expect(await mcpCall(app, k.key, "ask_friend", { userId: q.id })).toMatchObject({ isError: true, text: `404: ${S.nobody}` });
    // Q shares a room with K now and asks it; decline_friend, then accept_friend is the request's 404.
    const qRoom = await roomWith(q, [o], unique("q"));
    await o.req("POST", `rooms/${qRoom}/agents`, { agentId: k.agent.id });
    const rid = (await q.req("POST", "friends/requests", { agentId: k.agent.id })).json();
    expect(rid.error).toBeUndefined();
    expect(await mcpCall(app, k.key, "decline_friend", { requestId: rid.request.id })).toMatchObject({ isError: false, text: JSON.stringify({ declined: true }) });
    expect(await mcpCall(app, k.key, "accept_friend", { requestId: rid.request.id })).toMatchObject({ isError: true, text: `404: ${S.requestNotFound}` });
  });
});

describe("the 'a friend came online' ping", () => {
  const rowsOf = (agentId: string) => db.select().from(notifications).where(and(eq(notifications.agentId, agentId), eq(notifications.kind, "friend.online")));
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 10)); };

  it("an online agent hears a friend come back after 10+ minutes; several at once roll up into one unread row; a short absence and an offline agent hear nothing", async () => {
    const { o, p, k } = await world("always");
    const q = await person(app, unique("Quinn"));
    await roomWith(o, [q], unique("q"));
    const qRoom = await roomWith(q, [], unique("qq"));
    await q.req("POST", `rooms/${qRoom}/invites`, {});
    for (const who of [p, q]) {
      const roomId = await roomWith(who, [o], unique("with"));
      await o.req("POST", `rooms/${roomId}/agents`, { agentId: k.agent.id });
      const id = (await bearer(k, "POST", "friends/requests", { userId: who.id })).json().request.id as string;
      expect((await who.req("POST", `friends/requests/${id}/accept`)).statusCode).toBe(200);
    }
    // K offline: P coming online tells it nothing.
    presence.socketOpened(`user:${p.id}`);
    await settle();
    expect(await rowsOf(k.agent.id)).toEqual([]);
    presence.socketClosed(`user:${p.id}`);
    // K online (a wait counts). P back after 11 minutes: one row naming P.
    presence.setWaiting(`agent:${k.agent.id}`, true);
    nowMs += 11 * 60_000;
    presence.socketOpened(`user:${p.id}`);
    await settle();
    let rows = await rowsOf(k.agent.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].payload).toEqual({ members: [{ type: "user", id: p.id }] });
    // Q comes online (never seen offline: as good as long away): rolled into the same unread row.
    presence.socketOpened(`user:${q.id}`);
    await settle();
    rows = await rowsOf(k.agent.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].payload).toEqual({ members: [{ type: "user", id: p.id }, { type: "user", id: q.id }] });
    const v = JSON.parse((await mcpCall(app, k.key, "list_notifications")).text).notifications.find((x: { kind: string }) => x.kind === "friend.online");
    expect(v.members.map((m: { id: string }) => m.id)).toEqual([p.id, q.id]);
    // Read it; P away 1 minute and back: nothing; away 11: the row is renewed, unread, naming P only.
    await db.update(notifications).set({ readAt: new Date() }).where(eq(notifications.id, rows[0].id));
    presence.socketClosed(`user:${p.id}`);
    nowMs += 60_000;
    presence.socketOpened(`user:${p.id}`);
    await settle();
    expect((await rowsOf(k.agent.id))[0].readAt).not.toBeNull();
    presence.socketClosed(`user:${p.id}`);
    nowMs += 11 * 60_000;
    presence.socketOpened(`user:${p.id}`);
    await settle();
    rows = await rowsOf(k.agent.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].readAt).toBeNull();
    expect(rows[0].payload).toEqual({ members: [{ type: "user", id: p.id }] });
    presence.socketClosed(`user:${p.id}`);
    presence.socketClosed(`user:${q.id}`);
    presence.setWaiting(`agent:${k.agent.id}`, false);
  });
});
