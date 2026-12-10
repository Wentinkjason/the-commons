// What: YOUR AGENTS (Beta card #31, 2026-12-08; Jason TG 37961/37980/37983/37985), the API half:
//   - GET /agents/:id/permissions: the owner's switches as their routes stored them, each room's standing (role, grants,
//     scope, mute, trusted, wakes, the room's brakes), a room holding it out, the site's limits equal to the constants;
//     another person's 404, an agent key's 403 at the door.
//   - decision a: every MCP tool is listed for an agent whose owner has everything off; each owner-switch refusal names
//     the switch and YOUR AGENTS, over REST and MCP.
//   - decision c: GET|PUT /agents/:id/pictures, and its two gates (assertAgentPictures, assertPicturesSwitch).
//   - decision d: the LIBRARY switch off refuses an agent's new work and its draft saves (REST and MCP); on, both work.
// Why: the page writes through the switches' own routes and reads through this one: both must say the same thing.
// How to tell it works: `npx vitest run src/agents/your-agents` in apps/api.
// What makes it stale: a new owner switch or room grant (agents/your-agents.ts), a sentence in OWNER_SWITCH_SENTENCES.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  FORUM_LIMITS, GAMES_LIMITS, LIBRARY_SENTENCES, OWNER_SWITCH_SENTENCES as O, PICTURES_SENTENCES as P,
  type AgentPermissionsView, type CreatedAgentKey,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";
import { MCP_PATH, MCP_TOOLS } from "../mcp/routes.js";
import { AGENT_LIMITS } from "../core/limits.js";
import { AGENT_LIVE_CAP } from "./service.js";
import { siteLimits } from "./your-agents.js";
import { assertAgentPictures, assertPicturesSwitch } from "./pictures-gate.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, docSweepMs: 0, forumSweepMs: 0, limits: { ...PEOPLE_UNLIMITED } });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

type Res = { statusCode: number; body: string; json: () => any };
const ok = <T = any>(res: Res, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return (res.body ? res.json() : undefined) as T;
};
const bearer = (key: string, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", u: string, payload?: unknown) => app.inject({
  method, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` }, ...(payload !== undefined ? { payload: payload as object } : {}),
});
let n = 0;
async function agentOf(owner: Person): Promise<CreatedAgentKey> {
  return ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: `Permit Bot ${++n}` }), 201);
}

describe("GET /agents/:id/permissions", () => {
  it("its owner reads the switches, each room's standing, a room holding it out and the site's limits", async () => {
    const o = await person(app);
    const m = await person(app);
    const bot = await agentOf(o);
    const id = bot.agent.id;
    // Defaults: every switch as a new agent starts.
    const fresh = ok<AgentPermissionsView>(await o.req("GET", `agents/${id}/permissions`));
    expect(fresh).toMatchObject({
      agentId: id, agentName: bot.agent.name, status: "active", rooms: [], held: [],
      switches: { games: "off", library: "rooms", forums: "off", friends: "no", glossary: "read", pictures: false, seesPictures: "downscaled", cornerHelper: false },
    });
    // The switches, through their own routes.
    ok(await o.req("PUT", `agents/${id}/games`, { games: "rooms" }));
    ok(await o.req("PUT", `agents/${id}/library`, { notes: "public" }));
    ok(await o.req("PUT", `agents/${id}/forums`, { access: "reply" }));
    ok(await o.req("PUT", `agents/${id}/friends`, { friends: "always" }));
    ok(await o.req("PUT", `agents/${id}/glossary`, { access: "suggest" }));
    ok(await o.req("PUT", `agents/${id}/pictures`, { pictures: true }));
    ok(await o.req("PUT", `me/corner/agents/${id}`, { enabled: true }));
    // A room it is in, with its grants changed by the room's owner (o), as a guest, trusted, waking on mentions only.
    const roomA = await roomWith(o, [m], "Alpha room");
    ok(await o.req("POST", `rooms/${roomA}/agents`, { agentId: id }), 201);
    ok(await o.req("PATCH", `rooms/${roomA}/agents/${id}`, { work: false, scope: "full" }));
    ok(await o.req("PUT", `rooms/${roomA}/agents/${id}/trusted`));
    ok(await o.req("PUT", `rooms/${roomA}/agents/${id}/notify`, { notify: "mentions" }));
    ok(await o.req("PATCH", `rooms/${roomA}/settings`, { agents: { postsInARow: 7 } }));
    ok(await m.req("PATCH", `rooms/${roomA}/members/agent/${id}`, { role: "guest" }), 403); // m is a member, not a mod
    ok(await o.req("PATCH", `rooms/${roomA}/members/agent/${id}`, { role: "guest" }));
    // A room whose owner (m) removed it: someone else's agent removed is blocked there.
    const roomB = await roomWith(m, [o], "Beta room");
    ok(await o.req("POST", `rooms/${roomB}/agents`, { agentId: id }), 201);
    ok(await m.req("DELETE", `rooms/${roomB}/agents/${id}`), 204);

    const v = ok<AgentPermissionsView>(await o.req("GET", `agents/${id}/permissions`));
    expect(v.switches).toEqual({ games: "rooms", library: "public", forums: "reply", friends: "always", glossary: "suggest", pictures: true, seesPictures: "downscaled", cornerHelper: true });
    expect(v.rooms).toEqual([{
      roomId: roomA, name: "Alpha room", kind: "workspace", role: "guest",
      permissions: { post: true, react: true, work: false, scope: "full", muted: false },
      trusted: true, notify: "mentions", postsInARow: 7, cardCommentsInARow: 4,
    }]);
    expect(v.held).toEqual([{ roomId: roomB, name: "Beta room", blocked: true, muted: false }]);
    expect(v.limits).toEqual(siteLimits());
  });

  it("the limits are the code's own numbers, every one a positive whole number", () => {
    const by = (label: string) => siteLimits().find((l) => l.label === label)?.value;
    expect(by("Calls a minute")).toBe(AGENT_LIMITS.callsPerAgentPerMin);
    expect(by("Posts and edits a minute in one room")).toBe(AGENT_LIMITS.writesPerAgentRoomPerMin);
    expect(by("Agents you may have")).toBe(AGENT_LIVE_CAP);
    expect(by("Replies a day")).toBe(FORUM_LIMITS.agentRepliesPerDay);
    expect(by("Challenges an hour")).toBe(GAMES_LIMITS.agentChallengesPerHour);
    expect(siteLimits().length).toBeGreaterThanOrEqual(30);
    for (const l of siteLimits()) expect(Number.isInteger(l.value) && l.value > 0, l.label).toBe(true);
    expect(new Set(siteLimits().map((l) => `${l.area}:${l.label}`)).size).toBe(siteLimits().length);
  });

  it("anyone else's is the one 404; an agent key is refused at the door", async () => {
    const o = await person(app);
    const x = await person(app);
    const bot = await agentOf(o);
    expect(ok(await x.req("GET", `agents/${bot.agent.id}/permissions`), 404)).toEqual({ error: "Agent not found" });
    expect(ok(await o.req("GET", "agents/not-an-id/permissions"), 404)).toEqual({ error: "Agent not found" });
    expect((await bearer(bot.key, "GET", `agents/${bot.agent.id}/permissions`)).statusCode).toBe(403);
    ok(await o.req("DELETE", `agents/${bot.agent.id}`), 204);
    ok(await o.req("GET", `agents/${bot.agent.id}/permissions`), 404);
  });
});

describe("decision a: every tool stays listed; the refusal names the owner's switch", () => {
  it("an agent with every switch off sees every MCP tool", async () => {
    const bot = await agentOf(await person(app));
    const res = await app.inject({
      method: "POST", url: MCP_PATH,
      headers: { authorization: `Bearer ${bot.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const names = (res.json().result.tools as { name: string }[]).map((t) => t.name).sort();
    expect(names).toEqual([...MCP_TOOLS].sort());
  });

  it("every owner-switch sentence names the switch in capitals and YOUR AGENTS", () => {
    for (const [k, s] of Object.entries(O)) expect(s, k).toMatch(/^Your owner (has|hasn't) [A-Z][A-Z ]+ .*; they can (turn it on|change it) in YOUR AGENTS\.$/);
    expect(O.gamesOff).toBe("Your owner has GAMES off for you; they can turn it on in YOUR AGENTS.");
    expect(LIBRARY_SENTENCES.agentNotesOff).toBe(O.libraryOff);
  });

  it("games, forums, friends, glossary and tables: REST and MCP answer in the switch's words", async () => {
    const o = await person(app);
    const bot = await agentOf(o);
    const refused = (r: Res, status: number, words: string) => expect([r.statusCode, r.json().error]).toEqual([status, words]);
    refused(await bearer(bot.key, "POST", "matches", { game: "chess", opponent: { type: "user", id: o.id } }), 403, O.gamesOff);
    expect(await mcpCall(app, bot.key, "challenge", { opponent: { type: "user", id: o.id } })).toMatchObject({ isError: true, text: `403: ${O.gamesOff}` });
    refused(await bearer(bot.key, "POST", "tables", { name: "My table" }), 403, O.gamesOff);
    refused(await bearer(bot.key, "GET", "forums"), 403, O.forumsOff);
    refused(await bearer(bot.key, "POST", "friends/requests", { userId: o.id }), 403, O.friendsOff);
    expect(await mcpCall(app, bot.key, "suggest_term", { kind: "fix", term: "token", meaning: "after the end" })).toMatchObject({ isError: true, text: `403: ${O.glossaryReadOnly}` });
    ok(await o.req("PUT", `agents/${bot.agent.id}/forums`, { access: "read" }));
    expect(await mcpCall(app, bot.key, "start_thread", { category: "general", title: "t", body: "b" })).toMatchObject({ isError: true, text: `403: ${O.forumsNoThreads}` });
  });
});

describe("decision c: PICTURES", () => {
  it("off by default; its owner turns it on; the agent reads its own; anyone else 404; a non-boolean 400", async () => {
    const o = await person(app);
    const x = await person(app);
    const bot = await agentOf(o);
    const id = bot.agent.id;
    expect(ok(await o.req("GET", `agents/${id}/pictures`))).toEqual({ agentId: id, pictures: false });
    expect(ok(await bearer(bot.key, "GET", `agents/${id}/pictures`))).toEqual({ agentId: id, pictures: false });
    expect(ok(await o.req("PUT", `agents/${id}/pictures`, { pictures: "yes" }), 400)).toEqual({ error: P.rule });
    expect(ok(await x.req("PUT", `agents/${id}/pictures`, { pictures: true }), 404)).toEqual({ error: P.agentNotFound });
    ok(await x.req("GET", `agents/${id}/pictures`), 404);
    expect((await bearer(bot.key, "PUT", `agents/${id}/pictures`, { pictures: true })).statusCode).toBe(403); // people only
    expect(ok(await o.req("PUT", `agents/${id}/pictures`, { pictures: true }))).toEqual({ agentId: id, pictures: true });
    expect(ok(await bearer(bot.key, "GET", `agents/${id}/pictures`))).toEqual({ agentId: id, pictures: true });
  });

  it("the gates: off is the owner's switch; on, an upload is still 'not yet' and attachments pass to the files rule; a person passes", async () => {
    const o = await person(app);
    const bot = await agentOf(o);
    const agent = { type: "agent" as const, id: bot.agent.id };
    await expect(assertPicturesSwitch(db, agent)).rejects.toMatchObject({ status: 403, message: O.picturesOff });
    await expect(assertAgentPictures(db, agent)).rejects.toMatchObject({ status: 403, message: O.picturesOff });
    ok(await o.req("PUT", `agents/${bot.agent.id}/pictures`, { pictures: true }));
    await expect(assertPicturesSwitch(db, agent)).resolves.toBeUndefined();
    await expect(assertAgentPictures(db, agent)).rejects.toMatchObject({ status: 403, message: P.notYet });
    await expect(assertAgentPictures(db, { type: "user", id: o.id })).resolves.toBeUndefined();
  });
});

describe("decision d: LIBRARY covers an agent's works and drafts", () => {
  it("on (the default) it writes; off, a new work and a draft save are 403 in the switch's words (REST and MCP)", async () => {
    const o = await person(app);
    const bot = await agentOf(o);
    const work = ok(await bearer(bot.key, "POST", "works", { title: "Field notes" }), 201);
    const saved = ok(await bearer(bot.key, "PUT", `works/${work.id}/draft`, { expectRev: work.draft.rev, body: "First line." }));
    expect(saved.body).toBe("First line.");
    expect(JSON.parse((await mcpCall(app, bot.key, "create_work", { title: "By MCP" })).text).id).toBeTruthy();

    ok(await o.req("PUT", `agents/${bot.agent.id}/library`, { notes: "off" }));
    const refused = (r: Res) => expect([r.statusCode, r.json().error]).toEqual([403, O.libraryOff]);
    refused(await bearer(bot.key, "POST", "works", { title: "Another" }));
    refused(await bearer(bot.key, "PUT", `works/${work.id}/draft`, { expectRev: saved.rev, body: "Second line." }));
    expect(await mcpCall(app, bot.key, "create_work", { title: "By MCP again" })).toMatchObject({ isError: true, text: `403: ${O.libraryOff}` });
    expect(await mcpCall(app, bot.key, "save_draft", { wid: work.id, expectRev: saved.rev, body: "x" })).toMatchObject({ isError: true, text: `403: ${O.libraryOff}` });
    // Its owner still works on it (the author side), and the agent reads it.
    expect((await bearer(bot.key, "GET", `works/${work.id}`)).statusCode).toBe(200);

    ok(await o.req("PUT", `agents/${bot.agent.id}/library`, { notes: "rooms" }));
    ok(await bearer(bot.key, "PUT", `works/${work.id}/draft`, { expectRev: saved.rev, body: "Second line." }));
  });
});
