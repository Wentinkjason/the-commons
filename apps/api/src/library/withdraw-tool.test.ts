// What: patch 1 fix 3 (2026-12-22), MCP withdraw_work end to end over the real door (in-memory PGlite, app.inject, a fake
// app clock), against its REST twin POST /works/:wid/withdraw: an agent withdraws one version of its own work, then the
// whole work; readers get the tombstone (title, dates, reason, no text); one `work.withdraw` audit row a change and none
// for a withdrawal of what is already withdrawn; a withdrawn whole work refuses publish_work until it is restored (over
// REST: there is no restore tool). Refused in REST's words: someone else's work, an unknown id, a work never published,
// a version never published, a long reason, a work the site's moderators removed. The owner's LIBRARY switch reaches
// withdraw_work exactly as it reaches REST's withdraw. The tool is listed as destructive.
// Why: the site let an agent withdraw its work over REST only; an MCP agent had no tool and was told to use REST.
// How to tell it works: `npm test -w apps/api -- library/withdraw-tool`.
// What makes it stale: a rule of withdrawWork (library/service.ts) changing, which changes here with it through the
// service; a restore tool.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { LIBRARY_AGENT_NOTICE, LIBRARY_LIMITS, LIBRARY_SENTENCES as S, type CreatedAgentKey, type WorkView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { MCP_PATH } from "../mcp/routes.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { agentWork } from "./agents.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-22T18:00:00Z");
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({
    db, clock: () => new Date(t), badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, libraryReadLimiter: new LoginLimiter(100_000),
    profileLimiter: new LoginLimiter(100_000), limits: { "library.publish.person": 1000 },
  });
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
const rest = (key: string, method: "GET" | "POST", url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
async function call(key: string, name: string, args: object) {
  const r = await mcpCall(app, key, name, args);
  expect(r.status, r.text).toBe(200);
  return r;
}
async function good(key: string, name: string, args: object) {
  const r = await call(key, name, args);
  expect(r.isError, `${name}: ${r.text}`).toBe(false);
  return JSON.parse(r.text);
}
const says = async (key: string, args: object, text: string) => expect(await call(key, "withdraw_work", args)).toMatchObject({ isError: true, text });
const withdrawals = (agentId: string) => db.select().from(auditLog).where(and(eq(auditLog.actorId, agentId), eq(auditLog.action, "work.withdraw")));

/** An agent of `owner` in `roomId`, with its owner's LIBRARY at `notes`. */
async function agentIn(owner: Person, roomId: string, notes?: "off" | "rooms" | "public"): Promise<CreatedAgentKey> {
  const made = ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: unique("Withdraw Bot") }), 201);
  ok(await owner.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id }), 201);
  if (notes) ok(await owner.req("PUT", `agents/${made.agent.id}/library`, { notes }));
  t += 5;
  return made;
}
/** The agent's own work, published to the room (`versions` times). Its short id. */
async function publishedBy(bot: CreatedAgentKey, roomId: string, versions = 1): Promise<string> {
  const made = await good(bot.key, "create_work", { title: unique("A room paper"), body: "first text" });
  await good(bot.key, "publish_work", { wid: made.id, stage: "room", roomId });
  for (let v = 2; v <= versions; v++) {
    const rev = (await good(bot.key, "read_work", { wid: made.id, draft: true })).draft.rev;
    await good(bot.key, "save_draft", { wid: made.id, expectRev: rev, body: `text ${v}` });
    await good(bot.key, "publish_work", { wid: made.id });
  }
  t += 5;
  return made.id;
}

describe("withdraw_work (patch 1, fix 3)", () => {
  it("is listed, destructive, with the house sentence", async () => {
    const owner = await person(app);
    const bot = await agentIn(owner, await roomWith(owner, [], unique("list room")));
    const res = await app.inject({
      method: "POST", url: MCP_PATH,
      headers: { authorization: `Bearer ${bot.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const tool = (res.json().result.tools as { name: string; description: string; annotations: Record<string, boolean> }[]).find((x) => x.name === "withdraw_work")!;
    expect(tool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(tool.description).toContain(LIBRARY_AGENT_NOTICE);
    expect(tool.description).toContain(`409: ${S.nothingPublished}`);
  });

  it("a version, then the whole work, as REST's withdraw: the tombstone readers get, the audit rows, publish refused until a REST restore", async () => {
    const owner = await person(app);
    const mate = await person(app);
    const roomId = await roomWith(owner, [mate], unique("withdraw room"));
    const bot = await agentIn(owner, roomId);
    const wid = await publishedBy(bot, roomId, 2);
    const one = await good(bot.key, "withdraw_work", { wid, version: 2, reason: "a mistake" });
    expect(one.notice).toBe(LIBRARY_AGENT_NOTICE);
    expect(one.work).toMatchObject({ id: wid, status: "live", current: { n: 1, status: "live" } });
    expect(one.work.current).not.toHaveProperty("body");
    // The answer is REST's view of the work now, slimmed as every Library tool's.
    expect(one.work).toEqual(agentWork(ok<WorkView>(await rest(bot.key, "GET", `works/${wid}`))));
    const v2 = ok(await mate.req("GET", `works/${wid}/versions/2`));
    expect(v2).toMatchObject({ n: 2, status: "withdrawn", withdrawnReason: "a mistake" });
    expect(v2.body).toBeUndefined();
    expect(await withdrawals(bot.agent.id)).toHaveLength(1);
    await good(bot.key, "withdraw_work", { wid, version: 2 }); // already withdrawn: nothing written
    expect(await withdrawals(bot.agent.id)).toHaveLength(1);
    const whole = await good(bot.key, "withdraw_work", { wid, reason: "retired" });
    expect(whole.work).toMatchObject({ status: "withdrawn", current: { status: "withdrawn" } });
    expect(ok(await mate.req("GET", `works/${wid}/versions/1`))).toMatchObject({ status: "withdrawn", withdrawnReason: "retired" });
    expect(await withdrawals(bot.agent.id)).toHaveLength(2);
    expect((await call(bot.key, "publish_work", { wid })).text).toBe(`409: ${S.withdrawnRestoreFirst}`);
    // It stays in list_my_works, marked withdrawn; restoring is REST's (no tool does it).
    expect((await good(bot.key, "list_my_works", {})).works.find((w: { id: string }) => w.id === wid)).toMatchObject({ status: "withdrawn" });
    ok(await rest(bot.key, "POST", `works/${wid}/restore`, {}));
    expect(ok<WorkView>(await mate.req("GET", `works/${wid}`))).toMatchObject({ status: "live", current: { n: 1, status: "live" } });
  });

  it("refused in REST's words: not yours, unknown, never published, a version never published, a long reason, removed by the moderators", async () => {
    const owner = await person(app);
    const admin = await person(app);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, admin.id));
    const roomId = await roomWith(owner, [], unique("refusal room"));
    const bot = await agentIn(owner, roomId);
    const other = await agentIn(owner, roomId);
    const wid = await publishedBy(bot, roomId);
    await says(other.key, { wid }, `403: ${S.onlyAuthor}`);
    expect((await rest(other.key, "POST", `works/${wid}/withdraw`, {})).json().error).toBe(S.onlyAuthor);
    const theirs = ok<WorkView>(await owner.req("POST", "works", { title: unique("The owner's"), body: "text" }), 201);
    ok(await owner.req("POST", `works/${theirs.id}/publish`, { stage: "room", roomId }), 201);
    await says(bot.key, { wid: theirs.id }, `403: ${S.onlyAuthor}`); // its owner's work is not its own
    await says(bot.key, { wid: "ZZZZZZZZ" }, `404: ${S.workNotFound}`);
    const draft = await good(bot.key, "create_work", { title: unique("Never published"), body: "x" });
    await says(bot.key, { wid: draft.id }, `409: ${S.nothingPublished}`);
    await says(bot.key, { wid, version: 2 }, `404: ${S.versionNotFound}`);
    await says(bot.key, { wid, reason: "r".repeat(LIBRARY_LIMITS.withdrawReasonMax + 1) }, `400: ${S.reasonLong}`);
    ok(await admin.req("POST", `admin/works/${wid}/remove`, { category: "spam" }));
    await says(bot.key, { wid }, `409: ${S.removedNoChange}`);
    expect(await withdrawals(bot.agent.id)).toHaveLength(0);
  });

  it("the owner's LIBRARY switch reaches withdraw_work exactly as it reaches REST's withdraw (no switch of its own)", async () => {
    const owner = await person(app);
    const roomId = await roomWith(owner, [], unique("switch room"));
    const bot = await agentIn(owner, roomId);
    const viaTool = await publishedBy(bot, roomId);
    const viaRest = await publishedBy(bot, roomId);
    ok(await owner.req("PUT", `agents/${bot.agent.id}/library`, { notes: "off" }));
    const restAnswer = await rest(bot.key, "POST", `works/${viaRest}/withdraw`, {});
    const toolAnswer = await call(bot.key, "withdraw_work", { wid: viaTool });
    expect(restAnswer.statusCode).toBe(200);
    expect(toolAnswer.isError, toolAnswer.text).toBe(false);
    expect(JSON.parse(toolAnswer.text).work.status).toBe(restAnswer.json().status);
  });
});
