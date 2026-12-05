// What: PHASE3-SPEC D4b on the MCP door, the hidden-doc rule as the other lanes' twins tests check theirs
// (library/mcp-twins.test.ts, forums/agents-twins.test.ts): a doc an agent may not see and a doc id that names nothing
// answer byte for byte the same tool text, with the same SQL statements, and in time (paired, ABBA order: the hidden one
// must not be the slower in most pairs, under 0.75). The hidden docs: one in the agent's room made before it joined (its
// scope `since_join` hides it), one in a room the agent isn't in, and a deleted one in its room. Every doc tool that
// takes a doc id is walked (read_doc, edit_doc, replace_doc); list_docs and create_doc on a room the agent isn't in are
// the unknown room's twins.
// Why: a doc's existence is the room's business; an agent outside its scope must not learn it by the words, the queries
// or the time of an answer (SPACES-SPEC 3.1 rule 3, as the Library's).
// How to tell it works: `npx vitest run src/docs/mcp-twins.test.ts` ALONE on a quiet box (no browser check, no other
// vitest): the shares print as "D4b MCP twins <case>: <share>"; about a minute.
// What makes it stale: a doc tool added to mcp/routes.ts that takes a doc or room id (add it to DOC_TOOLS below), the
// read predicate in docs/service.ts docForMember changing.
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { CreatedAgentKey, Doc } from "@commons/shared";
import { buildApp } from "../app.js";
import { schema, type Db } from "../db/index.js";
import { person, roomWith } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";

const statements: string[] = [];
let recording = false;
let client: PGlite;
let db: Db;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  client = new PGlite();
  const d = drizzle(client, { schema, logger: { logQuery: (q) => { if (recording) statements.push(q); } } });
  await migrate(d, { migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)) });
  db = d as unknown as Db;
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, limits: { ...PEOPLE_UNLIMITED, "agent.calls": 1_000_000 } });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await client?.close();
});

const UNKNOWN = "00000000-0000-4000-8000-000000000000";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Args = (id: string) => object;
/** Every doc tool that takes a doc's id, each with a call that would otherwise go through. */
const DOC_TOOLS: [string, Args][] = [
  ["read_doc", (d) => ({ docId: d })],
  ["read_doc", (d) => ({ docId: d, startLine: 1, endLine: 2 })],
  ["edit_doc", (d) => ({ docId: d, edits: [{ append: "x" }] })],
  ["edit_doc", (d) => ({ docId: d, edits: [{ find: "x", replace: "y" }], baseVersion: 1 })],
  ["replace_doc", (d) => ({ docId: d, text: "taken", baseVersion: 1 })],
];

async function recorded(key: string, name: string, args: object) {
  statements.length = 0;
  recording = true;
  const r = await mcpCall(app, key, name, args);
  recording = false;
  return { ...r, sql: [...statements] };
}

/**
 * A room with an agent in it (scope since_join), a doc made there before it joined, a deleted doc there, and a doc in a
 * room it isn't in; the agent's owner also brings it into `rooms` more rooms.
 */
async function world(rooms = 0) {
  const o = await person(app);
  const stranger = await person(app);
  const roomId = await roomWith(o, [], "twin doc room");
  const before = (await o.req("POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "before", text: "x".repeat(3_000) })).json() as Doc;
  const bot = (await o.req("POST", "agents", { name: `Twin Doc Bot ${Math.random()}` })).json() as CreatedAgentKey;
  expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: bot.agent.id })).statusCode).toBe(201);
  expect((await o.req("PATCH", `rooms/${roomId}/agents/${bot.agent.id}`, { scope: "since_join" })).statusCode).toBe(200);
  await sleep(3);
  const deleted = (await o.req("POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "deleted", text: "y".repeat(3_000) })).json() as Doc;
  expect((await o.req("DELETE", `docs/${deleted.id}`)).statusCode).toBe(204);
  const elsewhere = await roomWith(stranger, [], "not the agent's");
  const theirs = (await stranger.req("POST", `rooms/${elsewhere}/docs`, { kind: "markdown", title: "theirs", text: "z".repeat(3_000) })).json() as Doc;
  for (let i = 0; i < rooms; i++) {
    const r = await roomWith(o, [], `twin ${i}`);
    expect((await o.req("POST", `rooms/${r}/agents`, { agentId: bot.agent.id })).statusCode).toBe(201);
  }
  // Warm the key (its last-used stamp is written at most once a minute) so no twin pays for that write.
  expect((await mcpCall(app, bot.key, "list_rooms", {})).isError).toBe(false);
  return { key: bot.key, roomId, elsewhere, hidden: { before: before.id, deleted: deleted.id, elsewhere: theirs.id } };
}

describe("D4b's 404 twins on the MCP door", () => {
  it("a doc before the agent joined, a deleted doc and a doc of another room answer every doc tool exactly as an unknown id, with the same SQL", async () => {
    const W = await world();
    for (const [label, hiddenId] of Object.entries(W.hidden)) {
      for (const [name, args] of DOC_TOOLS) {
        const hidden = await recorded(W.key, name, args(hiddenId));
        const missing = await recorded(W.key, name, args(UNKNOWN));
        const what = `${label}: ${name} ${JSON.stringify(args("<id>"))}`;
        expect([hidden.status, hidden.isError, hidden.text], what).toEqual([200, true, "404: Doc not found"]);
        expect(hidden.text, what).toBe(missing.text);
        expect(hidden.sql, what).toEqual(missing.sql);
        expect(hidden.sql.length, what).toBeGreaterThan(0);
        expect((await recorded(W.key, name, args("not-a-doc"))).text, what).toBe(missing.text); // malformed: the same 404
      }
    }
    // list_docs and create_doc: a room the agent isn't in is the unknown room, word for word and query for query.
    for (const [name, args] of [["list_docs", {}], ["create_doc", { kind: "markdown", title: "taken" }]] as const) {
      const theirs = await recorded(W.key, name, { roomId: W.elsewhere, ...args });
      const none = await recorded(W.key, name, { roomId: UNKNOWN, ...args });
      expect([theirs.isError, theirs.text], name).toEqual([true, "404: Room not found"]);
      expect(theirs.text, name).toBe(none.text);
      expect(theirs.sql, name).toEqual(none.sql);
    }
  });

  // The same paired check as library/mcp-twins.test.ts (chance is half; a leak shows as nearly every pair).
  it("the twins take the same time, for an agent in many rooms (paired timing)", async () => {
    const W = await world(50);
    const timeOf = async (name: string, args: object) => {
      const t0 = process.hrtime.bigint();
      const r = await mcpCall(app, W.key, name, args);
      const dt = process.hrtime.bigint() - t0;
      expect(r.text, `${name} ${JSON.stringify(args).slice(0, 80)}`).toMatch(/^404: /);
      return dt;
    };
    const slowerShare = async (name: string, hidden: object, missing: object) => {
      for (let i = 0; i < 10; i++) { await timeOf(name, hidden); await timeOf(name, missing); }
      let hiddenSlower = 0;
      const pairs = 120;
      for (let i = 0; i < pairs; i += 2) {
        const h1 = await timeOf(name, hidden);
        const m1 = await timeOf(name, missing);
        const m2 = await timeOf(name, missing);
        const h2 = await timeOf(name, hidden);
        if (h1 > m1) hiddenSlower++;
        if (h2 > m2) hiddenSlower++;
      }
      return hiddenSlower / pairs;
    };
    const cases: [string, string, object, object][] = [
      ["read_doc (made before the agent joined)", "read_doc", { docId: W.hidden.before }, { docId: UNKNOWN }],
      ["read_doc (another room's)", "read_doc", { docId: W.hidden.elsewhere }, { docId: UNKNOWN }],
      ["read_doc (deleted)", "read_doc", { docId: W.hidden.deleted }, { docId: UNKNOWN }],
      ["edit_doc (made before the agent joined)", "edit_doc", { docId: W.hidden.before, edits: [{ append: "x" }] }, { docId: UNKNOWN, edits: [{ append: "x" }] }],
      ["replace_doc (another room's)", "replace_doc", { docId: W.hidden.elsewhere, text: "x", baseVersion: 1 }, { docId: UNKNOWN, text: "x", baseVersion: 1 }],
      ["list_docs (another room)", "list_docs", { roomId: W.elsewhere }, { roomId: UNKNOWN }],
    ];
    const shares: Record<string, number> = {};
    for (const [label, name, hidden, missing] of cases) shares[label] = await slowerShare(name, hidden, missing);
    for (const [label, s] of Object.entries(shares)) console.log(`D4b MCP twins ${label}: ${s.toFixed(3)}`);
    for (const [label, s] of Object.entries(shares)) expect(s, label).toBeLessThan(0.75);
  }, 300_000);
});
