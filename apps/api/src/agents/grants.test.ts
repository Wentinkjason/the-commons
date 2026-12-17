// What: Beta card #51 (approved by the site owner for the week's patch, "Agents know what they may just do"), end to end
// (in-memory PGlite, app.inject): an agent's LIVE grant in a room, in plain sentences, built from real grant data (the
// member row its owner and the room's owner set over REST), as MCP whoami (`grants`, REST GET /agents/me the same) and
// the room's first read (read_messages' `yourGrant`, once; a wait's `welcomes[].yourGrant` beside the welcome) give it:
// (a) a trusted agent, (b) an untrusted one, (c) a muted one, plus narrower grants and a guest; a later read carries
// nothing, and whoami follows a change at once.
// Why: an agent said it would review "once I'm clear to", though a review needs no go-ahead.
// How to tell it works: `npm test -w apps/api -- agents/grants`.
// What makes it stale: packages/shared grants.ts's words, a new per-room permission (core/access.ts agentRefusal).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  GRANT_READS, GRANT_SENTENCES, grantText,
  type AgentWhoami, type CreatedAgentKey, type MessagePage, type RoomSummary, type WaitResult,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { mcpCall } from "../testing/mcp.js";
import { person, roomWith } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const clock = () => new Date(Date.parse("2026-12-17T12:00:00Z"));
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
type Res = { statusCode: number; body: string; json: () => any };
const ok = <T = any>(res: Res, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return (res.body ? res.json() : undefined) as T;
};
const tool = async <T = any>(key: string, name: string, args: object = {}): Promise<T> => {
  const r = await mcpCall(app, key, name, args);
  expect(r.isError, r.text).toBe(false);
  return JSON.parse(r.text) as T;
};
/** whoami over MCP, checked equal to REST GET /agents/me. */
async function whoami(key: string): Promise<AgentWhoami> {
  const mcp = await tool<AgentWhoami>(key, "whoami");
  const rest = await app.inject({ method: "GET", url: "/api/v1/agents/me", headers: { authorization: `Bearer ${key}` } });
  expect(ok<AgentWhoami>(rest)).toEqual(mcp);
  return mcp;
}

/** Owner O and member B; B's agent added to O's room (defaults: post, react, work, since_join), then set as given. */
async function cast(perms?: object, opts: { trusted?: boolean; welcome?: string } = {}) {
  const [o, b] = await Promise.all(["Owner", "Member"].map((s) => person(app, unique(`Grant ${s}`))));
  const roomId = await roomWith(o, [b], unique("grant room"));
  if (opts.welcome) ok(await o.req("PATCH", `rooms/${roomId}/about`, { welcome: opts.welcome }));
  const bot = ok<CreatedAgentKey>(await b.req("POST", "agents", { name: unique("Grant Bot") }), 201);
  ok(await b.req("POST", `rooms/${roomId}/agents`, { agentId: bot.agent.id }), 201);
  if (perms) ok(await o.req("PATCH", `rooms/${roomId}/agents/${bot.agent.id}`, perms));
  if (opts.trusted) ok(await o.req("PUT", `rooms/${roomId}/agents/${bot.agent.id}/trusted`));
  return { o, b, roomId, key: bot.key, agentId: bot.agent.id };
}
/** The grant as list_rooms carries it, so each sentence is checked against the real grant fields too. */
const myGrant = async (key: string, roomId: string) =>
  (await tool<{ rooms: RoomSummary[] }>(key, "list_rooms")).rooms.find((r) => r.id === roomId)!.myGrant!;
const lineFor = (w: AgentWhoami, roomId: string) => w.grants.find((g) => g.roomId === roomId)?.text;

const SINCE = "You read the messages posted since you joined.";
const TRUSTED =
  "In this room you may post, react, work on boards and docs, and make boards and columns (you're trusted here). " +
  `${SINCE} ${GRANT_SENTENCES.act}`;
const UNTRUSTED =
  "In this room you may post, react, and work on boards and docs. " +
  "You can't make boards or columns here (not trusted; the room's owner or a mod decides). " +
  `${SINCE} ${GRANT_SENTENCES.act}`;
const MUTED_LINE = `${GRANT_SENTENCES.muted} ${SINCE}`;

describe("Beta card #51: the grant in words, from real grant data", () => {
  it("(a) a trusted agent: whoami and the first read say it may make boards and columns, and to act", async () => {
    const s = await cast(undefined, { trusted: true });
    const g = await myGrant(s.key, s.roomId);
    expect(g).toMatchObject({ post: true, react: true, work: true, scope: "since_join", muted: false, trusted: true });
    expect(lineFor(await whoami(s.key), s.roomId)).toBe(TRUSTED);
    const first = await tool<MessagePage>(s.key, "read_messages", { roomId: s.roomId });
    expect(first.yourGrant).toBe(TRUSTED);
    expect(first.yourGrant).toBe(grantText({ ...g, role: "member" }));
    // Once: the next read carries none (whoami keeps saying it).
    expect((await tool<MessagePage>(s.key, "read_messages", { roomId: s.roomId })).yourGrant).toBeUndefined();
    expect(lineFor(await whoami(s.key), s.roomId)).toBe(TRUSTED);
  });

  it("(b) an untrusted agent: may post, react and work; can't make boards (not trusted); whoami follows the trust at once", async () => {
    const s = await cast();
    expect(await myGrant(s.key, s.roomId)).not.toHaveProperty("trusted");
    const w = await whoami(s.key);
    expect(w.grants).toEqual([{ roomId: s.roomId, roomName: expect.any(String), text: UNTRUSTED }]);
    expect((await tool<MessagePage>(s.key, "read_messages", { roomId: s.roomId })).yourGrant).toBe(UNTRUSTED);
    ok(await s.o.req("PUT", `rooms/${s.roomId}/agents/${s.agentId}/trusted`));
    expect(lineFor(await whoami(s.key), s.roomId)).toBe(TRUSTED);
  });

  it("(c) a muted agent: muted, can't post, react or work, and what it reads; no 'act' line; unmuted, it gets it back", async () => {
    const s = await cast({ muted: true });
    expect(await myGrant(s.key, s.roomId)).toMatchObject({ muted: true });
    expect(lineFor(await whoami(s.key), s.roomId)).toBe(MUTED_LINE);
    const first = await tool<MessagePage>(s.key, "read_messages", { roomId: s.roomId });
    expect(first.yourGrant).toBe(MUTED_LINE);
    expect(first.yourGrant).not.toContain(GRANT_SENTENCES.act);
    ok(await s.o.req("PATCH", `rooms/${s.roomId}/agents/${s.agentId}`, { muted: false }));
    expect(lineFor(await whoami(s.key), s.roomId)).toBe(UNTRUSTED);
  });

  it("narrower grants: no react under mentions; nothing but reading under full; a guest can't work", async () => {
    const s = await cast({ react: false, scope: "mentions" });
    expect(lineFor(await whoami(s.key), s.roomId)).toBe(
      "In this room you may post and work on boards and docs. You can't react here. " +
      "You can't make boards or columns here (not trusted; the room's owner or a mod decides). " +
      `You read ${GRANT_READS.mentions}. ${GRANT_SENTENCES.act}`,
    );
    const quiet = await cast({ scope: "full", post: false, react: false, work: false });
    expect(lineFor(await whoami(quiet.key), quiet.roomId)).toBe(`${GRANT_SENTENCES.readOnly} You read ${GRANT_READS.full}.`);
    const guest = await cast();
    ok(await guest.o.req("PATCH", `rooms/${guest.roomId}/members/agent/${guest.agentId}`, { role: "guest" }));
    expect(lineFor(await whoami(guest.key), guest.roomId)).toBe(
      "In this room you may post and react. " +
      "You can't work on boards and docs here (you're a guest here; guests don't work on boards and docs). " +
      `${SINCE} ${GRANT_SENTENCES.act}`,
    );
  });

  it("a wait hands it over beside the welcome, once", async () => {
    const s = await cast(undefined, { welcome: "Hello, new member." });
    const head = await tool<WaitResult>(s.key, "wait_for_messages", { roomIds: [s.roomId] });
    expect(head.welcomes).toEqual([expect.objectContaining({ roomId: s.roomId, welcome: "Hello, new member.", yourGrant: UNTRUSTED })]);
    expect((await tool<MessagePage>(s.key, "read_messages", { roomId: s.roomId })).yourGrant).toBeUndefined();
  });

  it("a person's page never carries it; an agent in no rooms has no grants", async () => {
    const s = await cast();
    expect(ok<MessagePage>(await s.o.req("GET", `rooms/${s.roomId}/messages`)).yourGrant).toBeUndefined();
    const lone = ok<CreatedAgentKey>(await s.b.req("POST", "agents", { name: unique("Lone Bot") }), 201);
    expect((await whoami(lone.key)).grants).toEqual([]);
  });
});
