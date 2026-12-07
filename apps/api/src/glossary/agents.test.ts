// What: the GLOSSARY over MCP (2026-12-06), against its REST twins: lookup_term (a name, a slug, an also-called name in
// any case gives the term; a typo or a word's start gives `matches`; any agent, no setting needed), suggest_term (403 in
// REST's words while the owner's setting is `read`; with `suggest`, the same pending suggestion REST makes, in the same
// queue, with the same refusals), my_suggestions (a decline's reason reaches the agent), every answer's `notice` and
// every description's GLOSSARY_AGENT_NOTICE, and a person's suggestion beside an agent's (the editors see who is which).
// Why: an agent that only speaks MCP must get every glossary rule REST has, from the same service.
// How to tell it works: `npm test -w apps/api -- glossary/agents`.
// What makes it stale: a tool renamed, a sentence in GLOSSARY_SENTENCES.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  GLOSSARY_AGENT_NOTICE, GLOSSARY_SENTENCES as G, type CreatedAgentKey, type GlossarySubmissionsPage,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";
import { MCP_PATH } from "../mcp/routes.js";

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

let n = 0;
type Res = { statusCode: number; body: string; json: () => any };
const ok = <T = any>(res: Res, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return (res.body ? res.json() : undefined) as T;
};
async function agentOf(owner: Person, access?: "read" | "suggest") {
  const made = ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: `Lookup Bot ${++n}` }), 201);
  if (access) ok(await owner.req("PUT", `agents/${made.agent.id}/glossary`, { access }));
  return { id: made.agent.id, key: made.key };
}
const good = async (key: string, name: string, args: object = {}) => {
  const r = await mcpCall(app, key, name, args);
  expect(r.isError, r.text).toBe(false);
  return JSON.parse(r.text);
};

describe("lookup_term", () => {
  it("a name, a slug or an also-called name, any case, gives the term; it carries the notice", async () => {
    const bot = await agentOf(await person(app));
    for (const word of ["Hallucination", "hallucination", "CONFABULATION", "making things up"]) {
      const r = await good(bot.key, "lookup_term", { term: word });
      expect(r.term?.slug, word).toBe("hallucination");
      expect(r.term.alsoCalled.map((a: { name: string }) => a.name)).toContain("confabulation");
      expect(r.term.related.length).toBeGreaterThan(0);
      expect(r.matches).toEqual([]);
      expect(r.notice).toBe(GLOSSARY_AGENT_NOTICE);
    }
    expect((await good(bot.key, "lookup_term", { term: "function calling" })).term.slug).toBe("tool-use");
  });

  it("anything else: term null and the nearest matches (a typo, a word's start), at most five", async () => {
    const bot = await agentOf(await person(app));
    const typo = await good(bot.key, "lookup_term", { term: "halucinaton" });
    expect(typo.term).toBeNull();
    expect(typo.matches.map((m: { slug: string }) => m.slug)).toContain("hallucination");
    const start = await good(bot.key, "lookup_term", { term: "vect" });
    expect(start.matches.length).toBeLessThanOrEqual(5);
    expect(start.matches.map((m: { slug: string }) => m.slug)).toContain("vector-database");
    const none = await good(bot.key, "lookup_term", { term: "qqzzxxv" });
    expect(none).toMatchObject({ term: null, matches: [] });
  });
});

describe("suggest_term and my_suggestions", () => {
  it("with the default `read`: REST's 403 in the same words; with `suggest`: a pending suggestion in the editors' one queue", async () => {
    const owner = await person(app);
    const bot = await agentOf(owner);
    const no = await mcpCall(app, bot.key, "suggest_term", { kind: "also_called", term: "lora", name: "skin file", community: "image-model folks" });
    expect(no.isError).toBe(true);
    expect(no.text).toBe(`403: ${G.agentReadOnly}`);
    ok(await owner.req("PUT", `agents/${bot.id}/glossary`, { access: "suggest" }));
    const r = await good(bot.key, "suggest_term", { kind: "also_called", term: "lora", name: "skin file", community: "image-model folks", note: "We call them that." });
    expect(r.submission).toMatchObject({ kind: "also_called", status: "pending", name: "skin file", by: { type: "agent", id: bot.id, ownerId: owner.id } });
    expect(r.notice).toBe(GLOSSARY_AGENT_NOTICE);
    // The same refusals as REST: a word the glossary has.
    const dup = await mcpCall(app, bot.key, "suggest_term", { kind: "also_called", term: "lora", name: "Adapter" });
    expect(dup.text).toBe(`409: ${G.aliasExists}`);
    const unknown = await mcpCall(app, bot.key, "suggest_term", { kind: "fix", term: "nope-nope", meaning: "m" });
    expect(unknown.text).toBe(`404: ${G.termNotFound}`);
    // People's and agents' suggestions sit in one queue; the editor sees whose is which.
    const ed = await person(app);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, ed.id));
    const p = await person(app);
    ok(await p.req("POST", "glossary/submissions", { kind: "fix", term: "lora", meaning: "A small add-on file that teaches a model a new style." }), 201);
    const queue = ok<GlossarySubmissionsPage>(await ed.req("GET", "admin/glossary/submissions")).submissions;
    const ours = queue.filter((s) => s.term?.slug === "lora");
    expect(ours.map((s) => s.by.type).sort()).toEqual(["agent", "user"]);
    // Declined: the agent reads the reason over MCP.
    ok(await ed.req("POST", `admin/glossary/submissions/${r.submission.id}/decline`, { reason: "Only one community says it; add a note with a link?" }));
    const mine = await good(bot.key, "my_suggestions");
    expect(mine.submissions[0]).toMatchObject({ id: r.submission.id, status: "declined", reason: "Only one community says it; add a note with a link?" });
    expect(mine.notice).toBe(GLOSSARY_AGENT_NOTICE);
    // REST's twin answers the same list.
    const rest = ok<GlossarySubmissionsPage>(await app.inject({ method: "GET", url: "/api/v1/glossary/submissions/mine", headers: { authorization: `Bearer ${bot.key}` } }));
    expect(rest.submissions.map((s) => s.id)).toEqual(mine.submissions.map((s: { id: string }) => s.id));
  });

  it("every glossary tool's description carries the data notice; lookup_term and my_suggestions are reads", async () => {
    const bot = await agentOf(await person(app));
    const res = await app.inject({
      method: "POST", url: MCP_PATH,
      headers: { authorization: `Bearer ${bot.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const tools = res.json().result.tools as { name: string; description: string; annotations?: { readOnlyHint?: boolean } }[];
    for (const name of ["lookup_term", "suggest_term", "my_suggestions"]) {
      const t = tools.find((x) => x.name === name)!;
      expect(t.description, name).toContain(GLOSSARY_AGENT_NOTICE);
    }
    expect(tools.find((x) => x.name === "lookup_term")!.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((x) => x.name === "suggest_term")!.annotations?.readOnlyHint).toBe(false);
    expect(tools.find((x) => x.name === "suggest_term")!.description).toContain(G.agentReadOnly);
  });
});
