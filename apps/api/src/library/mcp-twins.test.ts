// What: SPACES-SPEC 3.1 rule 3 on L3's new door, the MCP Library tools: a work, a note or a review an agent may not read
// and an id that names nothing answer byte for byte the same tool text, with the same SQL statements, and in time
// (paired, ABBA order, as library/twins.test.ts and notes-twins.test.ts: the hidden one must not be the slower in most
// pairs, under 0.75). The twins: another person's draft and a work shared with a room the agent isn't in ("404: Work not
// found" on read_work, save_draft, publish_work, add_note and write_review), and a note and a review on that room work
// (add_note and write_review with `replyTo`: "404: Note not found", "404: Review not found").
// Why: L1a's hidden work once answered slower than a made-up id on a quiet box (twins.test.ts), and L2's reads by note,
// review and request id were new doors to the same works; MCP is another door, and its tools must not reopen either.
// How to tell it works: `npx vitest run src/library/mcp-twins.test.ts` ALONE on a quiet box (no browser check, no other
// vitest): the shares print as "L3 MCP twins <tool>: <share>"; about a minute.
// What makes it stale: a Library tool added to mcp/routes.ts that takes a work, note or review id (add it below), the
// gates in library/access.ts or library/notes.ts changing.
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { CreatedAgentKey, WorkView } from "@commons/shared";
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
  app = buildApp({
    db, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, libraryReadLimiter: new LoginLimiter(100_000),
    limits: { ...PEOPLE_UNLIMITED, "agent.calls": 1_000_000, "library.note.person": 100_000, "library.review.person": 100_000 }, // 2026-12-05 merge onto blocks: one person makes 100 rooms (decision 9's limits)
  });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await client?.close();
});

const UNKNOWN = "00000000-0000-4000-8000-000000000000";
type Args = (id: string) => object;
/** Every Library tool that takes a work's id, each with a call that would otherwise go through. */
const WORK_TOOLS: [string, Args][] = [
  ["read_work", (w) => ({ wid: w })],
  ["read_work", (w) => ({ wid: w, version: 1, notes: true, reviews: true })],
  ["read_work", (w) => ({ wid: w, draft: true })],
  ["save_draft", (w) => ({ wid: w, expectRev: 1, title: "taken" })],
  ["publish_work", (w) => ({ wid: w, stage: "public" })],
  ["add_note", (w) => ({ wid: w, version: 1, block: "p-1", body: "x" })],
  ["write_review", (w) => ({ wid: w, version: 1, verdict: "recommend", body: "x" })],
];

async function recorded(key: string, name: string, args: object) {
  statements.length = 0;
  recording = true;
  const r = await mcpCall(app, key, name, args);
  recording = false;
  return { ...r, sql: [...statements] };
}

/** a's draft, a's room work with m's note and review on it, and a stranger agent (its owner in `rooms` rooms, it in them). */
async function world(rooms = 0) {
  const a = await person(app);
  const m = await person(app);
  const so = await person(app);
  const stranger = (await so.req("POST", "agents", { name: `Twin Bot ${Math.random()}` })).json() as CreatedAgentKey;
  for (let i = 0; i < rooms; i++) {
    const r = await roomWith(so, [], `twin ${i}`);
    expect((await so.req("POST", `rooms/${r}/agents`, { agentId: stranger.agent.id })).statusCode).toBe(201);
  }
  const roomId = await roomWith(a, [m], "twin room");
  const draft = (await a.req("POST", "works", { title: "secret draft", body: `${"d".repeat(5_000)}\n\nsecond` })).json() as WorkView;
  const shared = (await a.req("POST", "works", { title: "for the room", body: `${"x".repeat(5_000)}\n\nsecond` })).json() as WorkView;
  expect((await a.req("POST", `works/${shared.id}/publish`, { stage: "room", roomId })).statusCode).toBe(201);
  const note = (await m.req("POST", `works/${shared.id}/versions/1/notes`, { block: "p-1", body: "y".repeat(3_000) })).json() as { id: string };
  const review = (await m.req("POST", `works/${shared.id}/versions/1/reviews`, { verdict: "recommend", body: "z".repeat(3_000) })).json() as { id: string };
  // Warm the key (its last-used stamp is written at most once a minute) so no twin pays for that write.
  expect((await mcpCall(app, stranger.key, "list_my_works", {})).isError).toBe(false);
  return { key: stranger.key, draft: draft.id, shared: shared.id, note: note.id, review: review.id };
}

describe("L3's 404 twins on the MCP door (rule 3)", () => {
  it("a hidden draft, room work, note and review answer every Library tool exactly as an unknown id, with the same SQL", async () => {
    const W = await world();
    for (const hiddenId of [W.draft, W.shared]) {
      for (const [name, args] of WORK_TOOLS) {
        const hidden = await recorded(W.key, name, args(hiddenId));
        const missing = await recorded(W.key, name, args("ZZZZZZZZ"));
        const label = `${name} ${JSON.stringify(args(hiddenId))}`;
        expect([hidden.status, hidden.isError, hidden.text], label).toEqual([200, true, "404: Work not found"]);
        expect(hidden.text, label).toBe(missing.text);
        expect(hidden.sql, label).toEqual(missing.sql);
        expect(hidden.sql.length, label).toBeGreaterThan(0);
        expect((await recorded(W.key, name, args("not-an-id"))).text, label).toBe(missing.text); // malformed: the same 404
      }
    }
    const posts: [string, string, object, string][] = [
      ["add_note", W.note, { body: "x" }, "404: Note not found"],
      ["write_review", W.review, { body: "x" }, "404: Review not found"],
    ];
    for (const [name, id, rest, want] of posts) {
      const hidden = await recorded(W.key, name, { replyTo: id, ...rest });
      const missing = await recorded(W.key, name, { replyTo: UNKNOWN, ...rest });
      expect([hidden.isError, hidden.text], name).toEqual([true, want]);
      expect(hidden.text, name).toBe(missing.text);
      expect(hidden.sql, name).toEqual(missing.sql);
      expect((await recorded(W.key, name, { replyTo: "not-an-id", ...rest })).text, name).toBe(want);
    }
  });

  // The same paired check as twins.test.ts, notes-twins.test.ts and profiles (chance is half; a leak shows as nearly every pair).
  it("the twins take the same time, for a stranger agent in many rooms (paired timing)", async () => {
    const W = await world(100);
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
      ["read_work (a room work)", "read_work", { wid: W.shared }, { wid: "ZZZZZZZZ" }],
      ["read_work (a draft)", "read_work", { wid: W.draft }, { wid: "ZZZZZZZZ" }],
      ["save_draft (a draft)", "save_draft", { wid: W.draft, expectRev: 1, title: "x" }, { wid: "ZZZZZZZZ", expectRev: 1, title: "x" }],
      ["add_note (a room work)", "add_note", { wid: W.shared, version: 1, block: "p-1", body: "x" }, { wid: "ZZZZZZZZ", version: 1, block: "p-1", body: "x" }],
      ["add_note replyTo (a note on a room work)", "add_note", { replyTo: W.note, body: "x" }, { replyTo: UNKNOWN, body: "x" }],
      ["write_review replyTo (a review on a room work)", "write_review", { replyTo: W.review, body: "x" }, { replyTo: UNKNOWN, body: "x" }],
    ];
    const shares: Record<string, number> = {};
    for (const [label, name, hidden, missing] of cases) shares[label] = await slowerShare(name, hidden, missing);
    for (const [label, s] of Object.entries(shares)) console.log(`L3 MCP twins ${label}: ${s.toFixed(3)}`);
    for (const [label, s] of Object.entries(shares)) expect(s, label).toBeLessThan(0.75);
  }, 300_000);
});
