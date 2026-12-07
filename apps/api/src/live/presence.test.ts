// What: who is online (PHASE1-SPEC "Home page", 2026-12-02), the whole who-may-learn-what matrix with real ws clients:
// a person who shares a room with me sees me online (the list and the live event), a stranger never does (not in the
// list, no event, not even that I exist); after the shared room is left or deleted it stops at once; a DM alone is no
// shared room (repair 2026-12-02: it can't be left, so it would be a window for good); two tabs stay one
// "online" until the last closes, and a reload inside the grace says nothing; an agent is online with a socket or an
// open wait, in its own list with the AGENT facts and no email; an agent key is 403 and an agent socket never gets the
// event; the list is capped at PRESENCE_LIST_MAX with the rest counted in `more`.
// Why: Jason asked for "who's online" on the home page (2026-12-02); a presence that leaked a stranger would be worse
// than none, so every edge of the rule has a test here.
// How to tell it works: `npm test -w apps/api` (in-memory PGlite, ephemeral port, a 300 ms grace instead of 5 s).
// What makes it stale: a second API process (Presence is per process), a presence state beyond online/offline, or a new
// way to share a room (a "friends" list would be one: it would need its own rule here).
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { PRESENCE_LIST_MAX, SESSION_COOKIE, type CreatedAgentKey, type PresenceList } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { roomMembers, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { Presence } from "./presence.js";

const GRACE = 300;
let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let port: number;
const presence = new Presence({ graceMs: GRACE });

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000), presence });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const unique = (s: string) => `${s} ${++n}`;

interface Client {
  received: any[];
  next: (p: (m: any) => boolean, ms?: number) => Promise<any>;
  close: () => Promise<void>;
}
function connect(headers: Record<string, string>): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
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
      close: () => new Promise<void>((done) => { ws.once("close", () => done()); ws.close(); }),
      next: (pred, ms = 3000) => {
        const hit = received.find(pred);
        if (hit) return Promise.resolve(hit);
        return new Promise((res, rej) => {
          const w = { pred, resolve: (m: any) => { clearTimeout(t); res(m); } };
          const t = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error("timed out waiting for ws message")); }, ms);
          waiters.push(w);
        });
      },
    }));
  });
}
const sockOf = (p: Person) => connect({ cookie: `${SESSION_COOKIE}=${p.sid}` });
const agentSock = (key: string) => connect({ authorization: `Bearer ${key}` });
/** A presence event about member `id` (online or offline). */
const about = (id: string, online?: boolean) => (m: any) =>
  m.event === "presence" && m.data?.member?.id === id && (online === undefined || m.data.online === online);
const presenceOf = (c: Client) => c.received.filter((m) => m.event === "presence");
/** Every presence event this client got, as "<name> on|off". */
const said = (c: Client) => presenceOf(c).map((m) => `${m.data.member.name} ${m.data.online ? "on" : "off"}`);
async function listOf(p: Person): Promise<PresenceList> {
  const res = await p.req("GET", "presence");
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as PresenceList;
}
const ids = (l: PresenceList) => [...l.people, ...l.agents].map((m) => m.id);
/** Let in-flight edges and their database reads finish. */
const settle = () => sleep(150);

describe("GET /presence and the presence event: who may learn what", () => {
  it("a person who shares a room sees me online (list and event); a stranger gets neither, and isn't listed to me", async () => {
    const a = await person(app, unique("Ana"));
    const b = await person(app, unique("Ben"));
    const stranger = await person(app, unique("Stranger"));
    await roomWith(a, [b], unique("shared"));
    await roomWith(stranger, [], unique("alone"));
    const sb = await sockOf(b);
    const ss = await sockOf(stranger);
    await settle();
    const sa = await sockOf(a);
    const ev = await sb.next(about(a.id, true));
    // FRIENDS (2026-12-06): each event says why it reached me (a shared room, a friendship).
    expect(ev).toEqual({ event: "presence", roomId: "", data: { member: { type: "user", id: a.id, name: a.name, isAgent: false }, online: true, room: true, friend: false }, at: expect.any(String) });
    await settle();
    // The stranger heard nothing about Ana or Ben (not that they exist), and Ana's own socket isn't told about herself.
    expect(presenceOf(ss)).toEqual([]);
    expect(presenceOf(sa).filter((m) => m.data.member.id === a.id)).toEqual([]);
    expect(ids(await listOf(b))).toEqual([a.id]);
    expect(ids(await listOf(a))).toEqual([b.id]); // Ben, online since before; never the stranger, never herself
    expect(ids(await listOf(stranger))).toEqual([]);
    const body = (await b.req("GET", "presence")).body;
    expect(body).not.toContain("@example.com"); // no email in a view
    for (const c of [sa, sb, ss]) await c.close();
  });

  it("after the shared room is left, nothing more: not listed, no event when they come or go", async () => {
    const a = await person(app, unique("Ari"));
    const b = await person(app, unique("Bo"));
    const roomId = await roomWith(a, [b], unique("left room"));
    const sb = await sockOf(b);
    const sa = await sockOf(a);
    await sb.next(about(a.id, true));
    expect((await b.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
    expect(ids(await listOf(b))).toEqual([]);
    expect(ids(await listOf(a))).toEqual([]);
    const before = presenceOf(sb).length;
    await sa.close();
    await sleep(GRACE + 200); // past the grace: the offline edge has fired
    const sa2 = await sockOf(a);
    await settle();
    expect(presenceOf(sb).length).toBe(before); // neither the offline nor the new online reached Bo
    for (const c of [sa2, sb]) await c.close();
  });

  it("a deleted room is no shared room: its members drop out of each other's lists and events stop", async () => {
    const a = await person(app, unique("Dee"));
    const d = await person(app, unique("Dan"));
    const name = unique("doomed");
    const roomId = await roomWith(a, [d], name);
    const sd = await sockOf(d);
    const sa = await sockOf(a);
    await sd.next(about(a.id, true));
    expect(ids(await listOf(d))).toEqual([a.id]);
    expect((await a.req("DELETE", `rooms/${roomId}`, { confirmName: name })).statusCode).toBe(204);
    expect(ids(await listOf(d))).toEqual([]);
    expect(ids(await listOf(a))).toEqual([]);
    const before = presenceOf(sd).length;
    await sa.close();
    await sleep(GRACE + 200);
    expect(presenceOf(sd).length).toBe(before);
    await sd.close();
  });

  // Repair (2026-12-02, reviewers): a DM is opened by one side alone and can be neither left nor deleted, so if it
  // counted as a shared room anyone could DM every member of a public room, leave it, and watch them for good. Only
  // group rooms count; a DM on its own shares nothing for presence.
  it("a DM is no shared room: after the shared group room is left, a DM alone gives neither the list nor the events", async () => {
    const a = await person(app, unique("Avery"));
    const b = await person(app, unique("Blake"));
    const roomId = await roomWith(a, [b], unique("group"));
    const dm = await b.req("POST", "dms", { userId: a.id });
    expect(dm.statusCode, dm.body).toBe(201);
    const dmId = dm.json().id as string;
    expect((await b.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
    const sb = await sockOf(b);
    await settle();
    const sa = await sockOf(a);
    await settle();
    expect(ids(await listOf(b))).toEqual([]);
    expect(ids(await listOf(a))).toEqual([]);
    await sa.close();
    await sleep(GRACE + 200);
    expect(presenceOf(sb)).toEqual([]); // neither Avery's online nor her offline
    expect(presenceOf(sa).filter((m) => m.data.member.id === b.id)).toEqual([]);
    // The DM still works as a DM (and still can't be left): it just isn't a window on who is online.
    expect((await a.req("DELETE", `rooms/${dmId}/members/me`)).statusCode).toBe(409);
    // A DM beside a shared group room changes nothing: the group room is what counts.
    await roomWith(a, [b], unique("group again"));
    const sa2 = await sockOf(a);
    await sb.next(about(a.id, true));
    expect(ids(await listOf(b))).toEqual([a.id]);
    for (const c of [sa2, sb]) await c.close();
  });

  it("two tabs are one online until the last closes; then the grace, then offline; a reload inside the grace says nothing", async () => {
    const a = await person(app, unique("Tab"));
    const b = await person(app, unique("Watcher"));
    await roomWith(a, [b], unique("tabs"));
    const sb = await sockOf(b);
    const t1 = await sockOf(a);
    const t2 = await sockOf(a);
    await sb.next(about(a.id, true));
    await settle();
    expect(said(sb)).toEqual([`${a.name} on`]); // the second tab is no second "online"
    await t1.close();
    await sleep(GRACE + 200);
    expect(said(sb)).toEqual([`${a.name} on`]); // one tab still open: still online
    expect(ids(await listOf(b))).toEqual([a.id]);
    // A reload: the last tab closes and a new one opens inside the grace. Nothing is said, the list never drops her.
    await t2.close();
    await sleep(GRACE / 3);
    expect(ids(await listOf(b))).toEqual([a.id]); // in the grace she is still online
    const t3 = await sockOf(a);
    await sleep(GRACE + 200);
    expect(said(sb)).toEqual([`${a.name} on`]);
    // The real end: past the grace, one offline.
    await t3.close();
    await sb.next(about(a.id, false), GRACE + 2000);
    expect(said(sb)).toEqual([`${a.name} on`, `${a.name} off`]);
    expect(ids(await listOf(b))).toEqual([]);
    await sb.close();
  });

  it("an agent is online with a socket or an open wait, in its own list with the AGENT facts; its socket never gets presence; its key is 403", async () => {
    const owner = await person(app, unique("Owner"));
    const b = await person(app, unique("Member"));
    const stranger = await person(app, unique("Outsider"));
    const roomId = await roomWith(owner, [b], unique("agent room"));
    const made = (await owner.req("POST", "agents", { name: unique("Helper Bot"), modelLabel: "Test Model" })).json() as CreatedAgentKey;
    expect((await owner.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id })).statusCode).toBe(201);
    const sb = await sockOf(b);
    const ss = await sockOf(stranger);
    await settle();
    const ag = await agentSock(made.key);
    const ev = await sb.next(about(made.agent.id, true));
    expect(ev.data.member).toEqual({
      type: "agent", id: made.agent.id, name: made.agent.name, isAgent: true, ownerName: owner.name, ownerId: owner.id, modelLabel: "Test Model",
    });
    const l = await listOf(b);
    expect(l.agents.map((x) => x.id)).toEqual([made.agent.id]);
    expect(l.people.map((x) => x.id)).not.toContain(made.agent.id);
    expect(JSON.stringify(l)).not.toMatch(/@example\.com|ip|cidr/i);
    // An agent key: 403 on the list (people only).
    const res = await app.inject({ method: "GET", url: "/api/v1/presence", headers: { authorization: `Bearer ${made.key}` } });
    expect(res.statusCode).toBe(403);
    // Its socket is never sent a presence event, even when a person in its room comes online.
    const sOwner = await sockOf(owner);
    await sb.next(about(owner.id, true));
    await settle();
    expect(presenceOf(ag)).toEqual([]);
    expect(presenceOf(ss)).toEqual([]); // and the stranger heard of none of them
    await ag.close();
    await sb.next(about(made.agent.id, false), GRACE + 2000);
    // An open wait makes it online too, and its end (after the grace) offline.
    const wait = app.inject({ method: "GET", url: "/api/v1/messages/wait?cursor=0&timeout=1", headers: { authorization: `Bearer ${made.key}` } });
    await sb.next((m) => about(made.agent.id, true)(m) && presenceOf(sb).filter(about(made.agent.id, true)).length === 2, 3000);
    expect((await wait).statusCode).toBe(200);
    await sb.next((m) => about(made.agent.id, false)(m) && presenceOf(sb).filter(about(made.agent.id, false)).length === 2, GRACE + 3000);
    expect(presenceOf(ss)).toEqual([]);
    for (const c of [sb, ss, sOwner]) await c.close();
  });

  it("the list is capped at PRESENCE_LIST_MAX people, by name, and `more` counts the rest", async () => {
    const me = await person(app, unique("Crowd Owner"));
    const roomId = await roomWith(me, [], unique("crowd"));
    const extra = 3;
    const rows = Array.from({ length: PRESENCE_LIST_MAX + extra }, (_, i) => ({
      email: `crowd-${Date.now()}-${i}@example.com`, passwordHash: "x", displayName: `Crowd ${String(i).padStart(4, "0")}`,
    }));
    const made = await db.insert(users).values(rows).returning({ id: users.id });
    await db.insert(roomMembers).values(made.map((u) => ({ roomId, memberType: "user" as const, memberId: u.id })));
    for (const u of made) presence.socketOpened(`user:${u.id}`); // online without a socket each: the list reads Presence
    try {
      const l = await listOf(me);
      expect(l.people.length).toBe(PRESENCE_LIST_MAX);
      expect(l.more).toEqual({ people: extra, agents: 0 });
      expect(l.people[0].name).toBe("Crowd 0000");
      expect(l.people.at(-1)!.name).toBe(`Crowd ${String(PRESENCE_LIST_MAX - 1).padStart(4, "0")}`);
    } finally {
      for (const u of made) presence.socketClosed(`user:${u.id}`);
    }
  });
});
