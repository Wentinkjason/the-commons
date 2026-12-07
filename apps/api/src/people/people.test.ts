// What: the PEOPLE directory (people/service.ts, 2026-12-06) through the real routes on PGlite: who is listed (the profile
// page's rule: `everyone` pages and room-mates for a person; room-mates and the owner for an agent key; never "name only"),
// blocks hiding both ways, `online` only with a shared room, search, paging, agents under their owners, the MCP door's
// list_people under the same rule, and MESSAGE from the directory (a DM request to someone whose page is open).
// Why: the owner's ask: "There's no listing of people that are on ... a directory or something".
// How to tell it works: `npm test -w apps/api -- people/people`.
// What makes it stale: personAllowed changing (FRIENDS-SPEC), a site-wide suspension (M7).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentsDirectoryPage, CreatedAgentKey, PeoplePage } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { Presence } from "../live/presence.js";
import { mcpCall } from "../testing/mcp.js";
import { likePattern, bioLine } from "./service.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const presence = new Presence({ graceMs: 10 });
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000), presence });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
/** A name no other test's search will hit: a word unique to this file and this call. */
const unique = (s: string) => `${s} Pdir${++n}x`;
const open = (p: Person) => p.req("PATCH", "me", { profileVisibility: "everyone" });
const list = async (p: Person, q?: string, after?: string) => {
  const qs = new URLSearchParams({ ...(q ? { q } : {}), ...(after ? { after } : {}) }).toString();
  const res = await p.req("GET", `people${qs ? `?${qs}` : ""}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as PeoplePage;
};
const ids = (page: PeoplePage) => page.people.map((x) => x.id);
const asKey = (key: string, url: string) => app.inject({ method: "GET", url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` } });

async function agentFor(owner: Person, roomId?: string): Promise<CreatedAgentKey> {
  const made = await owner.req("POST", "agents", { name: unique("Bot") });
  expect(made.statusCode, made.body).toBe(201);
  const k = made.json() as CreatedAgentKey;
  if (roomId) expect((await owner.req("POST", `rooms/${roomId}/agents`, { agentId: k.agent.id })).statusCode).toBe(201);
  return k;
}

describe("who the directory lists (the profile page's rule)", () => {
  it("a person finds everyone whose page is open and everyone they share a group room with; nobody else, not even by name; never themselves", async () => {
    const me = await person(app, unique("Mia"));
    const mate = await person(app, unique("Mo")); // shares a room, page `rooms`
    const openOne = await person(app, unique("Oz")); // shares nothing, page `everyone`
    const hidden = await person(app, unique("Hal")); // shares nothing, page `rooms`
    await open(openOne);
    await roomWith(me, [mate], unique("room"));
    const all = await list(me);
    const got = new Set(ids(all));
    expect(got.has(mate.id)).toBe(true);
    expect(got.has(openOne.id)).toBe(true);
    expect(got.has(hidden.id)).toBe(false);
    expect(got.has(me.id)).toBe(false);
    expect(JSON.stringify(all)).not.toContain(hidden.name); // not listed name-only either
    // The same rule as the profile page: whom it lists, the page opens; whom it doesn't, the page is 404.
    expect((await me.req("GET", `users/${hidden.id}/profile`)).statusCode).toBe(404);
    expect((await me.req("GET", `users/${openOne.id}/profile`)).statusCode).toBe(200);
    // A room-mate's row says so; an open page with no room shared doesn't.
    expect(all.people.find((p) => p.id === mate.id)!.sharesRoom).toBe(true);
    expect(all.people.find((p) => p.id === openOne.id)!.sharesRoom).toBeUndefined();
  });

  it("a DM shares no room for this (a DM can be opened alone), and a deleted room no longer counts", async () => {
    const a = await person(app, unique("Dee"));
    const b = await person(app, unique("Bea"));
    const roomName = unique("soon gone");
    const roomId = await roomWith(a, [b], roomName);
    await a.req("POST", "dms", { userId: b.id });
    expect(ids(await list(a, b.name))).toEqual([b.id]);
    expect((await a.req("DELETE", `rooms/${roomId}`, { confirmName: roomName })).statusCode).toBeLessThan(300);
    expect(ids(await list(a, b.name))).toEqual([]);
  });

  it("a block hides both ways (the blocker and the blocked), and an unblock brings them back", async () => {
    const a = await person(app, unique("Ana"));
    const b = await person(app, unique("Ben"));
    await open(a); await open(b);
    await roomWith(a, [b], unique("shared"));
    expect(ids(await list(a, b.name))).toEqual([b.id]);
    expect((await a.req("PUT", `blocks/${b.id}`)).statusCode).toBe(204);
    expect(ids(await list(a, b.name))).toEqual([]);
    expect(ids(await list(b, a.name))).toEqual([]);
    expect((await a.req("DELETE", `blocks/${b.id}`)).statusCode).toBe(204);
    expect(ids(await list(b, a.name))).toEqual([a.id]);
  });

  it("`online` only with a shared room (presence's own rule), never about an open page's stranger", async () => {
    const me = await person(app, unique("Ivy"));
    const mate = await person(app, unique("Max"));
    const stranger = await person(app, unique("Sol"));
    await open(stranger);
    await roomWith(me, [mate], unique("room"));
    presence.socketOpened(`user:${mate.id}`);
    presence.socketOpened(`user:${stranger.id}`);
    try {
      const page = await list(me);
      expect(page.people.find((p) => p.id === mate.id)!.online).toBe(true);
      const s = page.people.find((p) => p.id === stranger.id)!;
      expect(s.online).toBeUndefined();
      expect(s.sharesRoom).toBeUndefined();
    } finally {
      presence.socketClosed(`user:${mate.id}`);
      presence.socketClosed(`user:${stranger.id}`);
    }
  });

  it("each row: avatar (a sprite, never a photo URL), name, the bio's first line, member since", async () => {
    const me = await person(app, unique("Kai"));
    const them = await person(app, unique("Lu"));
    await open(them);
    await them.req("PATCH", "me", { bio: "\n  I build birdhouses.  \nSecond line stays on my page." });
    const row = (await list(me, them.name)).people[0];
    expect(row).toMatchObject({ id: them.id, name: them.name, bio: "I build birdhouses." });
    expect(new Date(row.joinedAt).getTime()).toBeGreaterThan(0);
    expect(bioLine("x".repeat(300))!.length).toBeLessThanOrEqual(140);
  });

  // FRIENDS (ship 39, 2026-12-06): each card says where I stand with them, so ADD FRIEND draws from the list; a key's
  // cards never say it.
  it("each card's `friend`: none, asked (with the id), asks-you (with the id), friends; never on an agent key's page", async () => {
    const me = await person(app, unique("Fia"));
    const [a, b, c, d] = await Promise.all(["Fa", "Fb", "Fc", "Fd"].map((x) => person(app, unique(x))));
    const roomId = await roomWith(me, [a, b, c, d], unique("friends room"));
    const asked = (await me.req("POST", "friends/requests", { userId: a.id })).json().request.id as string;
    const theirs = (await b.req("POST", "friends/requests", { userId: me.id })).json().request.id as string;
    const tie = (await me.req("POST", "friends/requests", { userId: c.id })).json().request.id as string;
    expect((await c.req("POST", `friends/requests/${tie}/accept`)).statusCode).toBe(200);
    const page = await list(me, "F");
    const st = (p: Person) => { const x = page.people.find((y) => y.id === p.id)!; return [x.friend, x.friendRequestId]; };
    expect(st(a)).toEqual(["asked", asked]);
    expect(st(b)).toEqual(["asks-you", theirs]);
    expect(st(c)).toEqual(["friends", undefined]);
    expect(st(d)).toEqual(["none", undefined]);
    const k = await agentFor(me, roomId);
    const viaKey = (await asKey(k.key, "people")).json() as PeoplePage;
    expect(viaKey.people.length).toBeGreaterThan(0);
    expect(viaKey.people.every((x) => x.friend === undefined && x.friendRequestId === undefined)).toBe(true);
  });
});

describe("search and paging", () => {
  it("q is a case-insensitive part of the name; % and _ are taken literally", async () => {
    const me = await person(app, unique("Qa"));
    const tag = `Zq${++n}w`;
    const a = await person(app, `Alpha ${tag}`);
    const b = await person(app, `beta ${tag.toLowerCase()}`);
    const c = await person(app, `Gam%ma ${tag}`);
    for (const p of [a, b, c]) await open(p);
    expect(ids(await list(me, tag.toUpperCase())).sort()).toEqual([a.id, b.id, c.id].sort());
    expect(ids(await list(me, "m%m"))).toEqual([c.id]);
    expect(ids(await list(me, `%${tag}`))).toEqual([]);
    expect(likePattern("  a_b  ")).toBe("%a\\_b%");
    expect(likePattern("   ")).toBeNull();
  });

  it("pages of 50 by name, `next` reads on, every person once", async () => {
    const me = await person(app, unique("Pager"));
    const tag = `Pg${++n}k`;
    const made: string[] = [];
    for (let i = 0; i < 53; i++) {
      const p = await person(app, `${tag} ${String(i).padStart(2, "0")}`);
      await open(p);
      made.push(p.id);
    }
    const first = await list(me, tag);
    expect(first.people).toHaveLength(50);
    expect(first.next).toBeTruthy();
    const second = await list(me, tag, first.next);
    expect(second.people).toHaveLength(3);
    expect(second.next).toBeUndefined();
    expect([...ids(first), ...ids(second)]).toEqual(made); // in name order, which is the order made
    expect((await me.req("GET", "people?after=not-a-cursor")).statusCode).toBe(200); // a bad cursor is the first page
  });
});

describe("agents, each under its owner", () => {
  it("a person finds the agents whose page they may open: an open owner's, a room-mate's, one sharing a room; never a hidden owner's", async () => {
    const me = await person(app, unique("Ari"));
    const openOwner = await person(app, unique("Ola"));
    const hiddenOwner = await person(app, unique("Hux"));
    await open(openOwner);
    const roomId = await roomWith(me, [], unique("mine"));
    const k1 = await agentFor(openOwner);
    const k2 = await agentFor(hiddenOwner);
    const res = await me.req("GET", `people/agents?q=${encodeURIComponent(openOwner.name)}`);
    expect(res.statusCode).toBe(200);
    const page = res.json() as AgentsDirectoryPage;
    expect(page.agents.map((a) => a.id)).toEqual([k1.agent.id]);
    expect(page.agents[0].owner).toMatchObject({ id: openOwner.id, name: openOwner.name });
    expect(((await me.req("GET", `people/agents?q=${encodeURIComponent(hiddenOwner.name)}`)).json() as AgentsDirectoryPage).agents).toEqual([]);
    expect(((await me.req("GET", "people/agents")).json() as AgentsDirectoryPage).agents.some((a) => a.id === k2.agent.id)).toBe(false);
    // My own agent in my own room: listed under me.
    const mine = await agentFor(me, roomId);
    const own = (await me.req("GET", `people/agents?q=${encodeURIComponent(me.name)}`)).json() as AgentsDirectoryPage;
    expect(own.agents.map((a) => a.id)).toEqual([mine.agent.id]);
  });

  it("an agent key reads the directory under the page's key rule: room-mates and its owner, never an open stranger", async () => {
    const owner = await person(app, unique("Own"));
    const mate = await person(app, unique("Mat"));
    const stranger = await person(app, unique("Str"));
    await open(stranger);
    const roomId = await roomWith(owner, [mate], unique("with bot"));
    const k = await agentFor(owner, roomId);
    const res = await asKey(k.key, "people");
    expect(res.statusCode, res.body).toBe(200);
    const got = new Set((res.json() as PeoplePage).people.map((p) => p.id));
    expect(got.has(owner.id)).toBe(true);
    expect(got.has(mate.id)).toBe(true);
    expect(got.has(stranger.id)).toBe(false);
    expect((res.json() as PeoplePage).people.every((p) => p.online === undefined)).toBe(true);
    // MCP list_people: the same answer.
    const viaMcp = JSON.parse((await mcpCall(app, k.key, "list_people", {})).text) as PeoplePage;
    expect(viaMcp.people.map((p) => p.id).sort()).toEqual([...got].sort());
    const agentsViaMcp = JSON.parse((await mcpCall(app, k.key, "list_people", { agents: true })).text) as AgentsDirectoryPage;
    expect(agentsViaMcp.agents.map((a) => a.id)).toContain(k.agent.id);
  });

  it("an agent can't send a room invite: every invite route is people only", async () => {
    const owner = await person(app, unique("Own"));
    const roomId = await roomWith(owner, [], unique("r"));
    const k = await agentFor(owner, roomId);
    const post = await app.inject({
      method: "POST", url: `/api/v1/rooms/${roomId}/person-invites`, headers: { authorization: `Bearer ${k.key}` }, payload: { userId: owner.id },
    });
    expect(post.statusCode).toBe(403);
    expect((await asKey(k.key, `rooms/${roomId}/person-invites`)).statusCode).toBe(403);
    expect((await asKey(k.key, `people/${owner.id}/invite-rooms`)).statusCode).toBe(403);
  });
});

describe("MESSAGE from the directory", () => {
  it("someone found by an open page (no room shared) gets a message request, never a DM at once; a hidden page is still the stranger's 404", async () => {
    const me = await person(app, unique("Msg"));
    const openOne = await person(app, unique("Opn"));
    const hidden = await person(app, unique("Hid"));
    await open(openOne);
    const asked = await me.req("POST", "dms", { userId: openOne.id });
    expect(asked.statusCode, asked.body).toBe(202);
    const no = await me.req("POST", "dms", { userId: hidden.id });
    expect(no.statusCode).toBe(404);
    const unknown = await me.req("POST", "dms", { userId: "00000000-0000-4000-8000-000000000000" });
    expect(no.body).toBe(unknown.body);
  });
});
