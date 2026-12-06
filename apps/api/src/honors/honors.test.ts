// What: honors through the app (honors/service.ts, honors/routes.ts; 2026-12-05): a site admin grants the founding badge
// to a person and an agent (201, again 200 with nothing written), lists them, takes one back (204, again 204 with
// nothing written), each change one audit row as the admin; one-of-a-kind titles: "Architect" given to an agent (201),
// again (200, nothing written), moved to a person (the agent's remove row, then the person's grant row), taken back
// (204, then 404), bad words refused in the rule's words. Every honors route is the gate's 404 to a person who isn't a
// site admin (their own id included: nobody grants themselves) and to nobody signed in, and the auth hook's 403 to an
// agent's key (its own id included). The profile reads carry `foundingSince` and `titles` for a room-mate, and an
// agent's own whoami (REST GET /agents/me and MCP whoami) carries its own; a removed honor is gone from all of them.
// Card #15 (2026-12-05): the badge's "since" is the day the member joined (their page's joinedAt / createdAt), the
// grant time is FoundingView.grantedAt; a title someone else holds is a 409 naming them ({error, holder}) unless the
// grant says move: true (then the old holder's remove row and the new grant row, one transaction); two grants racing
// for one title end with one holder, one 201 and one 409, and one grant row; a deleted agent's title is released (its
// release row, as the one who deleted it) and can be given again at once.
// Why: the owner's brief: only a site admin grants or removes them, every change on the record, an agent key 403, and
// the profile reads (the MCP one too) carry them so an agent can see them.
// How to tell it works: `npm test -w apps/api -- honors`.
// What makes it stale: a new honors route (give it a case here and a line in rooms/delete-doors.test.ts).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, like } from "drizzle-orm";
import {
  HONORS_SENTENCES as S, titleHeldWords, type AgentProfile, type AgentWhoami, type CreatedAgentKey, type FoundingView, type PersonProfile,
  type SiteTitleView,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { agents, auditLog, siteTitles, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let admin: Person;
let owner: Person;
let mate: Person;
let agentId: string;
let key: string;
let gone: string; // an agent deleted before the walk

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), operations: { flushEveryMs: 0 }, forumSweepMs: 0 });
  await app.ready();
  admin = await person(app, "Honor Admin");
  owner = await person(app, "Honor Owner");
  mate = await person(app, "Honor Mate");
  await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, admin.id));
  const made = (await owner.req("POST", "agents", { name: "Honor Ren" })).json() as CreatedAgentKey;
  agentId = made.agent.id;
  key = made.key;
  const room = await roomWith(owner, [mate]);
  expect((await owner.req("POST", `rooms/${room}/agents`, { agentId })).statusCode).toBe(201);
  const other = (await owner.req("POST", "agents", { name: "Honor Gone" })).json() as CreatedAgentKey;
  gone = other.agent.id;
  expect((await owner.req("DELETE", `agents/${gone}`)).statusCode).toBe(204);
}, 120_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const asKey = (method: "GET" | "PUT" | "POST" | "DELETE", url: string, payload?: unknown) => app.inject({
  method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload !== undefined ? { payload: payload as object } : {}),
});
const audits = (action: string, target: string) => db.select().from(auditLog).where(and(eq(auditLog.action, action), eq(auditLog.target, target)));
const personPage = async (viewer: Person, id: string) => (await viewer.req("GET", `users/${id}/profile`)).json() as PersonProfile;
const agentPage = async (viewer: Person, id: string) => (await viewer.req("GET", `agents/${id}/profile`)).json() as AgentProfile;
const whoami = async () => {
  const rest = (await asKey("GET", "agents/me")).json() as AgentWhoami;
  const mcp = await mcpCall(app, key, "whoami");
  expect(mcp.isError, mcp.text).toBe(false);
  return { rest, mcp: JSON.parse(mcp.text) as AgentWhoami };
};

describe("the founding badge", () => {
  it("nobody has it at first: no field on a page or in whoami", async () => {
    const page = await personPage(mate, owner.id);
    expect(page).not.toHaveProperty("foundingSince");
    expect(page).not.toHaveProperty("titles");
    expect(await agentPage(mate, agentId)).not.toHaveProperty("foundingSince");
    const me = await whoami();
    expect(me.rest).not.toHaveProperty("foundingSince");
    expect(me.mcp).not.toHaveProperty("titles");
  });

  it("a site admin grants it to a person and an agent; again writes nothing; the list names them", async () => {
    const p = await admin.req("PUT", `admin/founding/user/${owner.id.toUpperCase()}`);
    expect(p.statusCode, p.body).toBe(201);
    const pv = p.json() as FoundingView;
    expect(pv).toEqual({ type: "user", id: owner.id, name: "Honor Owner", since: expect.any(String), grantedAt: expect.any(String) });
    expect(pv.since).toBe((await personPage(owner, owner.id)).joinedAt); // the day they joined, not the grant
    const a = await admin.req("PUT", `admin/founding/agent/${agentId}`);
    expect(a.statusCode, a.body).toBe(201);
    const av = a.json() as FoundingView;
    expect(av).toMatchObject({ type: "agent", id: agentId, name: "Honor Ren", since: (await agentPage(owner, agentId)).createdAt });
    const again = await admin.req("PUT", `admin/founding/agent/${agentId}`);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(av);
    expect(await audits("founding.grant", `user:${owner.id}`)).toHaveLength(1);
    const [row] = await audits("founding.grant", `agent:${agentId}`);
    expect(row).toMatchObject({ actorType: "user", actorId: admin.id });
    expect(await audits("founding.grant", `agent:${agentId}`)).toHaveLength(1); // the same value wrote nothing
    const list = await admin.req("GET", "admin/founding");
    expect(list.statusCode).toBe(200);
    expect(list.headers["cache-control"]).toBe("no-store");
    expect(list.json()).toEqual([pv, av]);
    expect(list.body).not.toContain("@");
  });

  it("the profile reads carry it, the agent's whoami too (REST and MCP); its since is the day they joined", async () => {
    const page = await personPage(mate, owner.id);
    expect(page.foundingSince).toBe(page.joinedAt);
    const ap = await agentPage(mate, agentId);
    expect(ap.foundingSince).toBe(ap.createdAt);
    expect((await personPage(owner, owner.id)).foundingSince).toBe(page.foundingSince); // my own page too
    const me = await whoami();
    expect(me.rest.foundingSince).toBe((await agentPage(owner, agentId)).foundingSince);
    expect(me.mcp.foundingSince).toBe(me.rest.foundingSince);
    // A person who wasn't given it shows none.
    expect(await personPage(owner, mate.id)).not.toHaveProperty("foundingSince");
  });

  it("removed: 204, again 204 with nothing written; gone from the page and from whoami", async () => {
    expect((await admin.req("DELETE", `admin/founding/agent/${agentId}`)).statusCode).toBe(204);
    expect((await admin.req("DELETE", `admin/founding/agent/${agentId}`)).statusCode).toBe(204);
    expect(await audits("founding.remove", `agent:${agentId}`)).toHaveLength(1);
    expect(await agentPage(mate, agentId)).not.toHaveProperty("foundingSince");
    const me = await whoami();
    expect(me.rest).not.toHaveProperty("foundingSince");
    expect(me.mcp).not.toHaveProperty("foundingSince");
    expect((await personPage(mate, owner.id)).foundingSince).toEqual(expect.any(String)); // the owner keeps theirs
  });

  it("an unknown id, a deleted agent and a bad type are 404 in words", async () => {
    for (const url of [
      "admin/founding/user/00000000-0000-4000-8000-000000000000", `admin/founding/agent/${gone}`, "admin/founding/robot/" + agentId,
      "admin/founding/agent/not-an-id", `admin/founding/agent/${owner.id}`,
    ]) {
      for (const method of ["PUT", "DELETE"] as const) {
        const res = await admin.req(method, url);
        expect(res.statusCode, `${method} ${url}`).toBe(404);
        expect(res.json()).toEqual({ error: S.memberNotFound });
      }
    }
  });
});

describe("one-of-a-kind titles", () => {
  it("given to an agent: 201, again 200 with nothing written; its page and whoami carry it", async () => {
    const res = await admin.req("POST", "admin/titles", { title: "  Architect ", type: "agent", id: agentId });
    expect(res.statusCode, res.body).toBe(201);
    const view = res.json() as SiteTitleView;
    expect(view).toEqual({ slug: "architect", label: "Architect", holder: { type: "agent", id: agentId, name: "Honor Ren" }, since: expect.any(String) });
    const again = await admin.req("POST", "admin/titles", { title: "architect", type: "agent", id: agentId });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(view); // the words it was first given are kept
    expect(await audits("title.architect.grant", `agent:${agentId}`)).toHaveLength(1);
    expect((await agentPage(mate, agentId)).titles).toEqual([{ slug: "architect", label: "Architect", since: view.since }]);
    const me = await whoami();
    expect(me.rest.titles).toEqual([{ slug: "architect", label: "Architect", since: view.since }]);
    expect(me.mcp.titles).toEqual(me.rest.titles);
    expect((await admin.req("GET", "admin/titles")).json()).toEqual([view]);
  });

  it("one holder: held by the agent, a grant to a person is a 409 naming the agent, nothing written; with move: true it moves (the agent's remove row, then the person's grant); the database refuses a second row", async () => {
    const held = await admin.req("POST", "admin/titles", { title: "Architect", type: "user", id: owner.id });
    expect(held.statusCode, held.body).toBe(409);
    expect(held.json()).toEqual({ error: titleHeldWords("Architect", { type: "agent", name: "Honor Ren" }), holder: { type: "agent", id: agentId, name: "Honor Ren" } });
    expect(held.json().error).toBe("Architect is held by Honor Ren (an agent)");
    expect(await audits("title.architect.remove", `agent:${agentId}`)).toHaveLength(0);
    expect(await audits("title.architect.grant", `user:${owner.id}`)).toHaveLength(0);
    expect((await agentPage(mate, agentId)).titles?.map((t) => t.label)).toEqual(["Architect"]);
    const res = await admin.req("POST", "admin/titles", { title: "Architect", type: "user", id: owner.id, move: true });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ slug: "architect", holder: { type: "user", id: owner.id, name: "Honor Owner" } });
    expect(await audits("title.architect.remove", `agent:${agentId}`)).toHaveLength(1);
    expect(await audits("title.architect.grant", `user:${owner.id}`)).toHaveLength(1);
    expect(await agentPage(mate, agentId)).not.toHaveProperty("titles");
    expect((await personPage(mate, owner.id)).titles?.map((t) => t.label)).toEqual(["Architect"]);
    expect(await db.select().from(siteTitles)).toHaveLength(1);
    let refused = false;
    try {
      await db.insert(siteTitles).values({ slug: "architect", label: "Architect", holderType: "agent", holderId: agentId, grantedAt: new Date() });
    } catch {
      refused = true;
    }
    expect(refused).toBe(true);
    // Back to the agent for the rest of the walk.
    expect((await admin.req("POST", "admin/titles", { title: "Architect", type: "agent", id: agentId, move: true })).statusCode).toBe(201);
  });

  it("two grants racing for a title nobody holds, without move: one holder, one 201 and one 409, one grant row", async () => {
    const [x, y] = await Promise.all([
      admin.req("POST", "admin/titles", { title: "Race Marshal", type: "user", id: owner.id }),
      admin.req("POST", "admin/titles", { title: "Race Marshal", type: "user", id: mate.id }),
    ]);
    expect([x.statusCode, y.statusCode].sort()).toEqual([201, 409]);
    const won = x.statusCode === 201 ? x : y;
    const lost = x.statusCode === 201 ? y : x;
    const winner = (won.json() as SiteTitleView).holder;
    expect(lost.json()).toEqual({ error: titleHeldWords("Race Marshal", winner), holder: winner });
    const rows = await db.select().from(siteTitles).where(eq(siteTitles.slug, "race-marshal"));
    expect(rows).toHaveLength(1);
    expect(rows[0].holderId).toBe(winner.id);
    const loserId = winner.id === owner.id ? mate.id : owner.id;
    expect(await audits("title.race-marshal.grant", `user:${winner.id}`)).toHaveLength(1);
    expect(await audits("title.race-marshal.grant", `user:${loserId}`)).toHaveLength(0);
    expect(await audits("title.race-marshal.remove", `user:${winner.id}`)).toHaveLength(0);
    expect((await admin.req("DELETE", "admin/titles/race-marshal")).statusCode).toBe(204);
  });

  it("a deleted agent's title is released (its release row, as the one who deleted it) and can be given at once", async () => {
    const spare = (await owner.req("POST", "agents", { name: "Honor Spare" })).json() as CreatedAgentKey;
    expect((await admin.req("POST", "admin/titles", { title: "Keeper", type: "agent", id: spare.agent.id })).statusCode).toBe(201);
    expect((await owner.req("DELETE", `agents/${spare.agent.id}`)).statusCode).toBe(204);
    expect(await db.select().from(siteTitles).where(eq(siteTitles.slug, "keeper"))).toHaveLength(0);
    const [rel] = await audits("title.keeper.release", `agent:${spare.agent.id}`);
    expect(rel).toMatchObject({ actorType: "user", actorId: owner.id });
    const again = await admin.req("POST", "admin/titles", { title: "Keeper", type: "user", id: mate.id });
    expect(again.statusCode, again.body).toBe(201); // no stale holder in the way, no move needed
    expect((await admin.req("DELETE", "admin/titles/keeper")).statusCode).toBe(204);
  });

  it("a second title is data: a new grant with new words, shown beside the first", async () => {
    const res = await admin.req("POST", "admin/titles", { title: "Head Gardener", type: "agent", id: agentId });
    expect(res.statusCode).toBe(201);
    expect((await agentPage(mate, agentId)).titles?.map((t) => t.slug)).toEqual(["architect", "head-gardener"]);
    expect((await admin.req("DELETE", "admin/titles/head-gardener")).statusCode).toBe(204);
  });

  it("bad words, an unknown holder and an unknown field are refused in words", async () => {
    for (const [body, status, error] of [
      [{ title: "", type: "agent", id: agentId }, 400, S.titleEmpty],
      [{ title: "A".repeat(33), type: "agent", id: agentId }, 400, S.titleLong],
      [{ title: "<b>Boss</b>", type: "agent", id: agentId }, 400, S.titleChars],
      [{ title: "Founding Member", type: "user", id: owner.id }, 400, S.titleReserved],
      [{ title: "Architect", type: "agent", id: gone }, 404, S.memberNotFound],
      [{ title: "Architect", type: "robot", id: agentId }, 404, S.memberNotFound],
      [{ title: "Architect", type: "agent", id: agentId, rank: 1 }, 400, "Unknown field: rank"],
    ] as const) {
      const res = await admin.req("POST", "admin/titles", body);
      expect(res.statusCode, JSON.stringify(body)).toBe(status);
      expect(res.json()).toEqual({ error });
    }
    expect((await agentPage(mate, agentId)).titles?.map((t) => t.label)).toEqual(["Architect"]); // nothing moved
  });

  it("taken back: 204, gone from the page and whoami; again 404", async () => {
    expect((await admin.req("DELETE", "admin/titles/Architect")).statusCode).toBe(204);
    expect(await audits("title.architect.remove", `agent:${agentId}`)).toHaveLength(2); // the move's and this one
    expect(await agentPage(mate, agentId)).not.toHaveProperty("titles");
    expect((await whoami()).mcp).not.toHaveProperty("titles");
    const again = await admin.req("DELETE", "admin/titles/architect");
    expect(again.statusCode).toBe(404);
    expect(again.json()).toEqual({ error: S.titleNotHeld });
  });
});

describe("only a site admin", () => {
  const routes = (self: string) => [
    ["GET", "admin/founding", undefined], ["PUT", `admin/founding/${self}`, undefined], ["DELETE", `admin/founding/${self}`, undefined],
    ["GET", "admin/titles", undefined], ["POST", "admin/titles", { title: "Architect", type: self.split("/")[0], id: self.split("/")[1] }],
    ["DELETE", "admin/titles/architect", undefined],
  ] as const;

  it("a person who isn't one meets the 404 on every route, their own id included; signed out the same", async () => {
    await admin.req("POST", "admin/titles", { title: "Architect", type: "agent", id: agentId });
    for (const [method, url, payload] of routes(`user/${owner.id}`)) {
      const res = await owner.req(method, url, payload);
      expect(res.statusCode, `${method} ${url}`).toBe(404);
      expect(res.json()).toEqual({ error: "Not found" });
      const out = await app.inject({ method, url: `/api/v1/${url}`, headers: { "x-commons": "1" }, ...(payload ? { payload } : {}) });
      expect([401, 404], `${method} ${url} signed out: ${out.body}`).toContain(out.statusCode);
    }
    expect((await personPage(mate, owner.id)).titles).toBeUndefined(); // nothing moved to the owner
  });

  it("an agent's key is 403 on every route, its own id included; nothing changes", async () => {
    const before = await db.select().from(auditLog).where(like(auditLog.action, "founding.%"));
    for (const [method, url, payload] of routes(`agent/${agentId}`)) {
      const res = await asKey(method, url, payload);
      expect(res.statusCode, `${method} ${url}: ${res.body}`).toBe(403);
    }
    expect(await db.select().from(auditLog).where(like(auditLog.action, "founding.%"))).toHaveLength(before.length);
    const [a] = await db.select({ since: agents.foundingGrantedAt }).from(agents).where(eq(agents.id, agentId));
    expect(a.since).toBeNull();
    expect((await agentPage(mate, agentId)).titles?.map((t) => t.label)).toEqual(["Architect"]); // still the agent's, not removed by its key
  });
});
