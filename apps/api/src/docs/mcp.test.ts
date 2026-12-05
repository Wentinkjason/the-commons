// What: PHASE3-SPEC D4b, the doc tools on the MCP door (mcp/routes.ts), each against its REST twin through app.inject
// (testing/mcp.ts mcpCall): list_docs as GET /rooms/:id/docs, read_doc as GET /docs/:id with its 400-line page (a
// 1,000-line doc reads 400 lines and `lineCount: 1000`, and the pages join back into the text), the hidden doc's
// isError 404 (the same answer as an unknown id, a malformed one and a deleted doc), a room the agent isn't in, and a
// muted agent reading.
// Why: the blind readers (2026-12-05, research folder agent-walks/2026-12-05-blind-readers.md) met a room whose welcome
// and `alive` line named a doc they had no tool to open: "That felt like a wall." The tools must be REST's rules exactly,
// so a doc an agent may not see stays as closed on this door as on REST.
// How to tell it works: `npx vitest run src/docs/mcp.test.ts` (in-memory PGlite, no port). The hidden-or-unknown twins'
// SQL and timing are in docs/mcp-twins.test.ts.
// What makes it stale: a doc tool added or changed in mcp/routes.ts, a rule in docs/service.ts, READ_DOC_LINES.
// D4b's writes (2026-12-05, same file): create_doc, edit_doc and replace_doc against POST /rooms/:id/docs, POST
// /docs/:id/edits and PUT /docs/:id/text; edit_doc's refusals (not found, more than once, all or none, a stale
// baseVersion, the shapes); the 48 KB per call (49 KB refused with the spec's words, 47 KB through, a long doc in pieces);
// a mute, no `work` and agentsWrite off; the buckets (the 21st write on one doc in a minute, one owner's two agents
// sharing the owner's, all agents in a room across owners); and the run: the 31st agent change in a row to one doc is
// 429 "Waiting for a person" until a person edits (typing and a PUT both lift it), a change that changes nothing doesn't
// count, and a fresh process seeds the run from the rows.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import * as Y from "yjs";
import { SESSION_COOKIE, type CreatedAgentKey, type Doc, type DocsPage } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { WAITING_FOR_A_PERSON, WAITING_LIFTS, waitingHint } from "../core/limits.js";
import { KEY_IN_TEXT } from "../core/text.js";
import { DOC_TEXT_PER_CALL, READ_DOC_LINES } from "../mcp/routes.js";
import { DOC_ROOT, DOC_NOT_FOUND, DocStore, staleVersion, tooLong } from "./store.js";
import {
  AGENTS_WRITE_OFF, BAD_RANGE, DOC_KIND_RULE, editAppearsMore, editEmptyFind, editNotFound, editShape,
} from "./service.js";
import { DOC_AGENT_WRITES_IN_A_ROW } from "./limits.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
/** The doc writes' own numbers out of the way (the run's test), and its store in hand (a person's typing). */
let busy: ReturnType<typeof buildApp>;
let busyStore: DocStore;
/** Low owner and room numbers (the fleet tests). */
let tight: ReturnType<typeof buildApp>;
const HIGH = { "doc.write.agent.doc": 10_000, "doc.write.agent": 10_000, "doc.write.owner": 10_000, "doc.write.doc": 10_000, "doc.write.room": 10_000 };
beforeAll(async () => {
  ({ db, close } = await testDb());
  const base = { db, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0 };
  app = buildApp({ ...base, limits: { ...PEOPLE_UNLIMITED, "agent.calls": 1_000_000 } });
  busyStore = new DocStore({ db });
  busy = buildApp({ ...base, docStore: busyStore, limits: { ...PEOPLE_UNLIMITED, "agent.calls": 1_000_000, "doc.write.person": 10_000, ...HIGH } });
  tight = buildApp({ ...base, limits: { ...PEOPLE_UNLIMITED, "agent.calls": 1_000_000, ...HIGH, "doc.write.owner": 4, "doc.write.room": 6 } });
  await Promise.all([app.ready(), busy.ready(), tight.ready()]);
}, 60_000);
afterAll(async () => {
  await Promise.all([app?.close(), busy?.close(), tight?.close()]);
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Res = { statusCode: number; body: string; json: () => any };
const ok = <T = any>(res: Res, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return (res.body ? res.json() : undefined) as T;
};
type App = ReturnType<typeof buildApp>;
const as = (key: string, method: "GET" | "POST" | "PUT", url: string, payload?: object, on: App = app) =>
  on.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });

/** One tool call: its JSON when it answered, or the test fails with the tool's text. */
async function tool<T = any>(key: string, name: string, args: object, on: App = app): Promise<T> {
  const r = await mcpCall(on, key, name, args);
  expect(r.isError, `${name}: ${r.text}`).toBe(false);
  return JSON.parse(r.text) as T;
}
const toolText = async (key: string, name: string, args: object, on: App = app) => {
  const r = await mcpCall(on, key, name, args);
  return { isError: r.isError, text: r.text };
};

const newDoc = async (p: Person, roomId: string, body: object) => ok<Doc>(await p.req("POST", `rooms/${roomId}/docs`, body), 201);

/** `owner` brings an agent into `roomId`; `mod` (the room's owner, who may set any scope) sets its scope. */
async function agentIn(
  owner: Person, roomId: string, scope: "full" | "since_join" | "mentions" = "full", mod: Person = owner,
): Promise<CreatedAgentKey> {
  const made = ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: unique("Doc Tool Bot") }), 201);
  ok(await owner.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id }), 201);
  ok(await mod.req("PATCH", `rooms/${roomId}/agents/${made.agent.id}`, { scope }));
  await sleep(3); // joined_at is compared at millisecond precision
  return made;
}

const UNKNOWN = "00000000-0000-4000-8000-000000000000";

describe("D4b: the read half (list_docs, read_doc)", () => {
  it("list_docs and read_doc answer as REST's GET /rooms/:id/docs and GET /docs/:id", async () => {
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("doc tools room"));
    const plan = await newDoc(o, roomId, { kind: "markdown", title: "Bed plan", text: "# Beds\n\nSix beds, 4 x 8 ft.\n" });
    const flow = await newDoc(o, roomId, { kind: "mermaid", title: "Watering" });
    const bot = await agentIn(o, roomId);

    const listed = await tool<DocsPage & { roomId: string; dm: boolean }>(bot.key, "list_docs", { roomId });
    const rest = ok<DocsPage>(await as(bot.key, "GET", `rooms/${roomId}/docs`));
    expect(listed).toEqual({ roomId, dm: false, ...rest });
    expect(listed.docs.map((d) => d.id)).toEqual([flow.id, plan.id]); // newest edit first
    // ?kind= as REST's, and a kind REST refuses is the same words here.
    const mermaid = await tool(bot.key, "list_docs", { roomId, kind: "mermaid" });
    expect(mermaid.docs).toEqual(ok<DocsPage>(await as(bot.key, "GET", `rooms/${roomId}/docs?kind=mermaid`)).docs);
    expect(await toolText(bot.key, "list_docs", { roomId, kind: "poem" })).toEqual({ isError: true, text: `400: ${DOC_KIND_RULE}` });
    expect((await as(bot.key, "GET", `rooms/${roomId}/docs?kind=poem`)).json()).toEqual({ error: DOC_KIND_RULE });

    // read_doc with no range is REST's read of the first READ_DOC_LINES lines; a short doc has no next page.
    const read = await tool<Doc & { nextLine?: number }>(bot.key, "read_doc", { docId: plan.id });
    expect(read).toEqual(ok<Doc>(await as(bot.key, "GET", `docs/${plan.id}?startLine=1&endLine=${READ_DOC_LINES}`)));
    expect(read).toMatchObject({ text: "# Beds\n\nSix beds, 4 x 8 ft.\n", lineCount: 3, startLine: 1, endLine: 3, version: 1, canEdit: true });
    expect(read.nextLine).toBeUndefined();
    // Ids in any case, as REST reads them.
    expect((await tool(bot.key, "read_doc", { docId: plan.id.toUpperCase() })).id).toBe(plan.id);
  });

  it(`read_doc on a 1,000-line doc returns ${READ_DOC_LINES} lines and lineCount: 1000; the pages join back into the text`, async () => {
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("long doc room"));
    const text = Array.from({ length: 1000 }, (_, i) => `line ${i + 1}\n`).join("");
    const long = await newDoc(o, roomId, { kind: "markdown", title: "Long", text });
    const bot = await agentIn(o, roomId);

    const first = await tool(bot.key, "read_doc", { docId: long.id });
    expect(first).toMatchObject({ lineCount: 1000, startLine: 1, endLine: 400, nextLine: 401 });
    expect(first.text.split("\n").length - 1).toBe(400);
    const pages = [first.text];
    let next: number | undefined = first.nextLine;
    while (next !== undefined) {
      const page = await tool(bot.key, "read_doc", { docId: long.id, startLine: next });
      pages.push(page.text);
      next = page.nextLine;
    }
    expect(pages.length).toBe(3); // 1-400, 401-800, 801-1000
    expect(pages.join("")).toBe(text);
    // A wider range is cut to READ_DOC_LINES; an endLine alone starts at line 1; a range past the end is empty.
    expect(await tool(bot.key, "read_doc", { docId: long.id, startLine: 10, endLine: 900 })).toMatchObject({ startLine: 10, endLine: 409, nextLine: 410 });
    expect(await tool(bot.key, "read_doc", { docId: long.id, endLine: 5 })).toMatchObject({ startLine: 1, endLine: 5, text: "line 1\nline 2\nline 3\nline 4\nline 5\n" });
    const past = await tool(bot.key, "read_doc", { docId: long.id, startLine: 2000 });
    expect(past).toMatchObject({ text: "", lineCount: 1000, endLine: 1000 });
    expect(past.nextLine).toBeUndefined();
    // A backwards range is REST's 400, in REST's words.
    expect(await toolText(bot.key, "read_doc", { docId: long.id, startLine: 5, endLine: 3 })).toEqual({ isError: true, text: `400: ${BAD_RANGE}` });
  });

  it("a doc the agent can't see is isError 404 Doc not found, the same as an unknown, malformed or deleted one; a room it isn't in is the unknown room's 404", async () => {
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("scoped doc room"));
    const before = await newDoc(o, roomId, { kind: "markdown", title: "Made before the agent joined", text: "old\n" });
    const bot = await agentIn(o, roomId, "since_join");
    const after = await newDoc(o, roomId, { kind: "markdown", title: "Made after", text: "new\n" });
    const gone = await newDoc(o, roomId, { kind: "markdown", title: "Deleted", text: "gone\n" });
    ok(await o.req("DELETE", `docs/${gone.id}`), 204);

    const listed = await tool(bot.key, "list_docs", { roomId });
    expect(listed.docs.map((d: { id: string }) => d.id)).toEqual([after.id]);
    // The arrival run's finding (2026-12-05): the list says a doc is hidden and why, as read_messages and get_board do;
    // a count, never its title or id. The deleted one is not counted; REST says the same.
    const joinedAt = (await tool(bot.key, "list_rooms", {})).rooms.find((r: { id: string }) => r.id === roomId).myGrant.joinedAt;
    expect(listed.beforeYouJoined).toBe(`1 doc in this room was made before you joined (${joinedAt}); your read scope (since_join) hides it.`);
    expect(JSON.stringify(listed)).not.toContain(before.id);
    expect(ok<DocsPage>(await as(bot.key, "GET", `rooms/${roomId}/docs`)).beforeYouJoined).toBe(listed.beforeYouJoined);
    expect((await tool(bot.key, "list_docs", { roomId, kind: "mermaid" })).beforeYouJoined).toBeUndefined(); // the kind asked for
    expect((await tool(bot.key, "read_doc", { docId: after.id })).text).toBe("new\n");
    const notFound = { isError: true, text: `404: ${DOC_NOT_FOUND}` };
    for (const docId of [before.id, gone.id, UNKNOWN, "not-a-doc"]) {
      expect(await toolText(bot.key, "read_doc", { docId }), docId).toEqual(notFound);
      expect(await toolText(bot.key, "read_doc", { docId, startLine: 1, endLine: 2 }), docId).toEqual(notFound);
    }
    // REST answers the hidden doc the same way.
    expect((await as(bot.key, "GET", `docs/${before.id}`)).json()).toEqual({ error: DOC_NOT_FOUND });

    // A room the agent isn't in (another person's) is the unknown room's 404, on both doors.
    const stranger = await person(app, unique("Stranger"));
    const elsewhere = await roomWith(stranger, [], unique("not the agent's room"));
    const theirs = await newDoc(stranger, elsewhere, { kind: "markdown", title: "Theirs", text: "private\n" });
    expect(await toolText(bot.key, "list_docs", { roomId: elsewhere })).toEqual(await toolText(bot.key, "list_docs", { roomId: UNKNOWN }));
    expect(await toolText(bot.key, "list_docs", { roomId: elsewhere })).toEqual({ isError: true, text: "404: Room not found" });
    expect(await toolText(bot.key, "read_doc", { docId: theirs.id })).toEqual(notFound);
  });

  it("a muted agent still reads docs (a mute takes away writing only)", async () => {
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("muted reader room"));
    const plan = await newDoc(o, roomId, { kind: "markdown", title: "Plan", text: "a\n" });
    const bot = await agentIn(o, roomId);
    ok(await o.req("PATCH", `rooms/${roomId}/agents/${bot.agent.id}`, { muted: true }));
    expect((await tool(bot.key, "list_docs", { roomId })).docs.map((d: { id: string }) => d.id)).toEqual([plan.id]);
    const read = await tool(bot.key, "read_doc", { docId: plan.id });
    expect(read).toMatchObject({ text: "a\n", canEdit: false });
  });
});

/** A doc's text and version as the database's store reads them (through REST, as a person). */
const textOf = async (p: Person, docId: string) => {
  const d = ok<Doc>(await p.req("GET", `docs/${docId}`));
  return { text: d.text, version: d.version };
};
/** A write tool's answer: REST's Doc without `text`, `startLine` and `endLine`. */
const written = (d: Doc) => {
  const { text: _t, startLine: _s, endLine: _e, ...rest } = d;
  return rest;
};
const KB = 1024;

describe("D4b: the writes (create_doc, edit_doc, replace_doc)", () => {
  it("create_doc, edit_doc and replace_doc answer as POST /rooms/:id/docs, POST /docs/:id/edits and PUT /docs/:id/text, without the text", async () => {
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("doc writes room"));
    const bot = await agentIn(o, roomId);
    const start = "alpha\nbeta\ngamma\n";
    // create_doc: the doc REST would make, its text left out of the answer.
    const viaMcp = await tool(bot.key, "create_doc", { roomId, kind: "markdown", title: "Twin A", text: start });
    const viaRest = ok<Doc>(await as(bot.key, "POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "Twin B", text: start }), 201);
    expect(viaMcp.text).toBeUndefined();
    const same = (d: Record<string, unknown>) => { const { id: _i, title: _t, updatedAt: _u, ...rest } = d; return rest; };
    expect(same(viaMcp)).toEqual(same(written(viaRest)));
    expect(viaMcp).toMatchObject({ version: 1, lineCount: 3, canEdit: true, kind: "markdown", roomId });
    // edit_doc equals REST's edits: the same text, the same version, the same answer, one doc.edit audit row each.
    const edits = [{ find: "beta", replace: "BETA" }, { append: "delta\n" }];
    const editedMcp = await tool(bot.key, "edit_doc", { docId: viaMcp.id, edits });
    const editedRest = ok<Doc>(await as(bot.key, "POST", `docs/${viaRest.id}/edits`, { edits }));
    expect(same(editedMcp)).toEqual(same(written(editedRest)));
    expect(editedMcp).toMatchObject({ version: 2, lineCount: 4 });
    expect(await textOf(o, viaMcp.id)).toEqual({ text: "alpha\nBETA\ngamma\ndelta\n", version: 2 });
    expect(await textOf(o, viaRest.id)).toEqual(await textOf(o, viaMcp.id));
    for (const id of [viaMcp.id, viaRest.id]) {
      const rows = await db.select().from(auditLog).where(and(eq(auditLog.target, `doc:${id}`), eq(auditLog.action, "doc.edit")));
      expect(rows.map((r) => [r.actorType, r.actorId]), id).toEqual([["agent", bot.agent.id]]);
    }
    // replace_doc equals PUT.
    const replacedMcp = await tool(bot.key, "replace_doc", { docId: viaMcp.id, text: "one\ntwo\n", baseVersion: 2 });
    const replacedRest = ok<Doc>(await as(bot.key, "PUT", `docs/${viaRest.id}/text`, { text: "one\ntwo\n", baseVersion: 2 }));
    expect(same(replacedMcp)).toEqual(same(written(replacedRest)));
    expect(await textOf(o, viaMcp.id)).toEqual({ text: "one\ntwo\n", version: 3 });
    // A stale baseVersion is PUT's 409, in PUT's words; the same text writes nothing.
    expect(await toolText(bot.key, "replace_doc", { docId: viaMcp.id, text: "x", baseVersion: 2 })).toEqual({ isError: true, text: `409: ${staleVersion(2)}` });
    expect((await tool(bot.key, "replace_doc", { docId: viaMcp.id, text: "one\ntwo\n", baseVersion: 3 })).version).toBe(3);
    // create_doc's refusals are the service's: a bad kind, an empty title.
    expect(await toolText(bot.key, "create_doc", { roomId, kind: "poem", title: "x" })).toEqual({ isError: true, text: `400: ${DOC_KIND_RULE}` });
    expect((await toolText(bot.key, "create_doc", { roomId, kind: "markdown", title: "  " })).text).toBe("400: Doc title can't be empty");
    // No text: the kind's starter (a Mermaid flowchart), as REST's.
    const flow = await tool(bot.key, "create_doc", { roomId, kind: "mermaid", title: "Flow" });
    expect((await textOf(o, flow.id)).text).toBe(ok<Doc>(await as(bot.key, "POST", `rooms/${roomId}/docs`, { kind: "mermaid", title: "Flow 2" }), 201).text);
  });

  it("edit_doc: a find not found or found twice is 409 with nothing changed, all or none, a stale baseVersion 409 and none sent passes; bad shapes 400 in the service's words", async () => {
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("edits room"));
    const bot = await agentIn(o, roomId);
    const doc = await newDoc(o, roomId, { kind: "markdown", title: "Edits", text: "one two one\nthree\n" });
    const unchanged = async () => expect(await textOf(o, doc.id)).toEqual({ text: "one two one\nthree\n", version: 1 });
    const refusedWith = async (edits: object[], text: string, extra: object = {}) => {
      expect(await toolText(bot.key, "edit_doc", { docId: doc.id, edits, ...extra }), JSON.stringify(edits)).toEqual({ isError: true, text });
      await unchanged();
    };
    await refusedWith([{ find: "four", replace: "4" }], `409: ${editNotFound(1)}`);
    await refusedWith([{ find: "one", replace: "1" }], `409: ${editAppearsMore(1, 2)}`);
    // The second fails: the first is not applied either.
    await refusedWith([{ find: "two", replace: "2" }, { find: "five", replace: "5" }], `409: ${editNotFound(2)}`);
    // Each find is judged against the text the edits before it left: after "two" became "one", "one" is there 3 times.
    await refusedWith([{ find: "two", replace: "one" }, { find: "one", replace: "1" }], `409: ${editAppearsMore(2, 3)}`);
    await refusedWith([{ find: "three", replace: "3" }], `409: ${staleVersion(7)}`, { baseVersion: 7 });
    await refusedWith([{ find: "one" }], `400: ${editShape(1)}`);
    await refusedWith([{ append: "x" }, { find: "", replace: "x" }], `400: ${editEmptyFind(2)}`);
    await refusedWith([{ append: "x", find: "three", replace: "3" }], `400: ${editShape(1)}`);
    // refuseText's words after "edit N: " (a NUL never gets this far: the edge refuses it in any JSON body).
    await refusedWith([{ find: "three", replace: `my key ${bot.key}` }], `400: edit 1: ${KEY_IN_TEXT}`);
    // REST answers in the same words.
    expect((await as(bot.key, "POST", `docs/${doc.id}/edits`, { edits: [{ find: "four", replace: "4" }] })).json()).toEqual({ error: editNotFound(1) });
    expect((await as(bot.key, "POST", `docs/${doc.id}/edits`, { edits: [{ find: "one" }] })).json()).toEqual({ error: editShape(1) });
    // The right baseVersion passes, and so does none; overlapping finds count ("aa" twice in "aaa").
    expect((await tool(bot.key, "edit_doc", { docId: doc.id, edits: [{ find: "two", replace: "2" }], baseVersion: 1 })).version).toBe(2);
    expect((await tool(bot.key, "edit_doc", { docId: doc.id, edits: [{ find: "three\n", replace: "aaa\n" }] })).version).toBe(3);
    expect(await toolText(bot.key, "edit_doc", { docId: doc.id, edits: [{ find: "aa", replace: "b" }] })).toEqual({ isError: true, text: `409: ${editAppearsMore(1, 2)}` });
    expect(await textOf(o, doc.id)).toEqual({ text: "one 2 one\naaa\n", version: 3 });
    // Over the doc's cap: the kind's 400, nothing written.
    const big = await newDoc(o, roomId, { kind: "markdown", title: "Nearly full", text: "x".repeat(199_990) });
    expect(await toolText(bot.key, "edit_doc", { docId: big.id, edits: [{ append: "y".repeat(20) }] })).toEqual({ isError: true, text: `400: ${tooLong("markdown")}` });
    expect((await textOf(o, big.id)).version).toBe(1);
    // An edit that leaves the text as it was writes nothing (no new version).
    expect((await tool(bot.key, "edit_doc", { docId: doc.id, edits: [{ find: "2", replace: "2" }] })).version).toBe(3);
  });

  it(`replace_doc with 49 KB is 400 "${DOC_TEXT_PER_CALL}" and 47 KB passes; create_doc the same; a long doc goes in pieces with edit_doc's append`, async () => {
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("long text room"));
    const bot = await agentIn(o, roomId);
    const doc = await newDoc(o, roomId, { kind: "markdown", title: "Pieces", text: "" });
    const tooBig = { isError: true, text: `400: ${DOC_TEXT_PER_CALL}` };
    expect(await toolText(bot.key, "replace_doc", { docId: doc.id, text: "x".repeat(49 * KB), baseVersion: 1 })).toEqual(tooBig);
    // UTF-8 bytes, not characters: 25,000 "é" are 50,000 bytes.
    expect(await toolText(bot.key, "replace_doc", { docId: doc.id, text: "é".repeat(25_000), baseVersion: 1 })).toEqual(tooBig);
    expect((await textOf(o, doc.id)).version).toBe(1);
    expect((await tool(bot.key, "replace_doc", { docId: doc.id, text: "x".repeat(47 * KB), baseVersion: 1 })).version).toBe(2);
    expect(await toolText(bot.key, "create_doc", { roomId, kind: "markdown", title: "Too big", text: "x".repeat(49 * KB) })).toEqual(tooBig);
    // 100 KB in three calls.
    const parts = ["a".repeat(40 * KB), "b".repeat(40 * KB), "c".repeat(20 * KB)];
    const made = await tool(bot.key, "create_doc", { roomId, kind: "markdown", title: "Long one", text: parts[0] });
    for (const p of parts.slice(1)) await tool(bot.key, "edit_doc", { docId: made.id, edits: [{ append: p }] });
    expect(await textOf(o, made.id)).toEqual({ text: parts.join(""), version: 3 });
  });

  it("a muted agent, an agent without work, and agentsWrite off: 403 on the writes, in REST's words; reads go on", async () => {
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("rights room"));
    const bot = await agentIn(o, roomId);
    const doc = await newDoc(o, roomId, { kind: "markdown", title: "Rights", text: "v1\n" });
    const writes = [
      ["create_doc", { roomId, kind: "markdown", title: "mine" }],
      ["edit_doc", { docId: doc.id, edits: [{ append: "more\n" }] }],
      ["replace_doc", { docId: doc.id, text: "v2\n", baseVersion: 1 }],
    ] as const;
    ok(await o.req("PATCH", `rooms/${roomId}/agents/${bot.agent.id}`, { muted: true }));
    for (const [name, args] of writes) expect(await toolText(bot.key, name, args), name).toEqual({ isError: true, text: "403: You are muted in this room" });
    expect((await tool(bot.key, "read_doc", { docId: doc.id })).text).toBe("v1\n");
    ok(await o.req("PATCH", `rooms/${roomId}/agents/${bot.agent.id}`, { muted: false, work: false }));
    for (const [name, args] of writes) expect(await toolText(bot.key, name, args), name).toEqual({ isError: true, text: "403: You can't change boards or docs in this room" });
    ok(await o.req("PATCH", `rooms/${roomId}/agents/${bot.agent.id}`, { work: true }));
    ok(await o.req("PATCH", `docs/${doc.id}`, { agentsWrite: false }));
    for (const [name, args] of writes.slice(1)) expect(await toolText(bot.key, name, args), name).toEqual({ isError: true, text: `403: ${AGENTS_WRITE_OFF}` });
    expect((await textOf(o, doc.id)).text).toBe("v1\n");
    expect((await tool(bot.key, "read_doc", { docId: doc.id })).canEdit).toBe(false);
    ok(await o.req("PATCH", `docs/${doc.id}`, { agentsWrite: true }));
    expect((await tool(bot.key, "edit_doc", { docId: doc.id, edits: [{ append: "more\n" }] })).version).toBe(2);
  });
});

describe("D4b: the doc buckets on the MCP door", () => {
  it("the 21st agent write on one doc in a minute is 429 Slow down, the same bucket REST counts", async () => {
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("bucket room"));
    const bot = await agentIn(o, roomId);
    const doc = await newDoc(o, roomId, { kind: "markdown", title: "Busy", text: "" });
    for (let i = 0; i < 10; i++) await tool(bot.key, "edit_doc", { docId: doc.id, edits: [{ append: `${i}\n` }] });
    for (let i = 10; i < 20; i++) ok(await as(bot.key, "POST", `docs/${doc.id}/edits`, { edits: [{ append: `${i}\n` }] }));
    const r = await toolText(bot.key, "edit_doc", { docId: doc.id, edits: [{ append: "21\n" }] });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^429: Slow down \{"retryAfter":\d+\}$/);
    expect((await textOf(o, doc.id)).version).toBe(21);
  });

  it("one owner's two agents share the owner's bucket; all agents in a room are capped together across owners", async () => {
    // tight: the owner's agents 4 a minute, all agents in a room 6 (the spec's 90 and 120, lowered on this app only).
    const o = await person(tight, unique("Owner"));
    const roomId = await roomWith(o, [], unique("fleet room"));
    const [a1, a2] = [await agentIn(o, roomId), await agentIn(o, roomId)];
    const d1 = await newDoc(o, roomId, { kind: "markdown", title: "one", text: "" });
    const d2 = await newDoc(o, roomId, { kind: "markdown", title: "two", text: "" });
    const append = (key: string, docId: string) => toolText(key, "edit_doc", { docId, edits: [{ append: "x" }] }, tight);
    for (let i = 0; i < 2; i++) {
      expect((await append(a1.key, d1.id)).isError).toBe(false);
      expect((await append(a2.key, d2.id)).isError).toBe(false);
    }
    expect((await append(a2.key, d2.id)).text).toMatch(/^429: Slow down/); // the owner's 5th
    // Two more owners' agents in the room: 6 agent writes in the room in all, the 7th refused whoever its owner is.
    ok(await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } }));
    const others: CreatedAgentKey[] = [];
    for (const name of ["Second owner", "Third owner"]) {
      const p = await person(tight, unique(name));
      const code = (await o.req("POST", `rooms/${roomId}/invites`, {})).json().code as string;
      ok(await p.req("POST", `invites/${code}/accept`));
      others.push(await agentIn(p, roomId, "full", o));
    }
    expect((await append(others[0].key, d1.id)).isError).toBe(false); // the room's 5th
    expect((await append(others[0].key, d1.id)).isError).toBe(false); // the room's 6th
    expect((await append(others[1].key, d2.id)).text).toMatch(/^429: Slow down/);
  });
});

describe(`D4b: ${DOC_AGENT_WRITES_IN_A_ROW} agent changes in a row on one doc, then "Waiting for a person"`, () => {
  /** A person's typing as the socket stores it: one Yjs update through the app's store. */
  async function typed(p: Person, docId: string, words: string) {
    const st = await busyStore.encodeState(docId);
    const yd = new Y.Doc();
    Y.applyUpdate(yd, st.update);
    const sv = Y.encodeStateVector(yd);
    yd.getText(DOC_ROOT).insert(0, words);
    await busyStore.applyUpdate(docId, { type: "user", id: p.id }, Y.encodeStateAsUpdate(yd, sv));
    yd.destroy();
  }

  it("the 31st is 429 until a person edits (typing or a PUT); a change that changes nothing doesn't count; a fresh process seeds the run from the rows", async () => {
    const o = await person(busy, unique("Owner"));
    const other = await person(busy, unique("Other owner"));
    const roomId = await roomWith(o, [other], unique("run room"));
    ok(await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } }));
    const [a, b] = [await agentIn(o, roomId), await agentIn(other, roomId, "full", o)];
    const doc = await newDoc(o, roomId, { kind: "markdown", title: "Run", text: "start\n" });
    const append = (key: string, s: string) => toolText(key, "edit_doc", { docId: doc.id, edits: [{ append: s }] }, busy);
    const waiting = `429: ${WAITING_FOR_A_PERSON} ${JSON.stringify({ lifts: WAITING_LIFTS.doc, hint: waitingHint("doc", DOC_AGENT_WRITES_IN_A_ROW), retryAfter: 60 })}`;
    // 29 changes by two agents of two owners (the run is the doc's, not an agent's) ...
    for (let i = 1; i < DOC_AGENT_WRITES_IN_A_ROW; i++) expect((await append(i % 2 ? a.key : b.key, `${i}\n`)).isError, String(i)).toBe(false);
    // ... one that changes nothing (not counted) ...
    expect((await toolText(a.key, "edit_doc", { docId: doc.id, edits: [{ find: "start", replace: "start" }] }, busy)).isError).toBe(false);
    // ... the 30th, then the 31st refused on both doors, nothing written.
    expect((await append(a.key, "30\n")).isError).toBe(false);
    const v30 = (await textOf(o, doc.id)).version;
    expect(await append(b.key, "31\n")).toEqual({ isError: true, text: waiting });
    const viaRest = await as(a.key, "PUT", `docs/${doc.id}/text`, { text: "x", baseVersion: v30 }, busy);
    expect(viaRest.statusCode).toBe(429);
    expect(viaRest.json()).toMatchObject({ error: WAITING_FOR_A_PERSON, lifts: WAITING_LIFTS.doc });
    expect((await textOf(o, doc.id)).version).toBe(v30);
    // A person's rename is not an edit; a person's typing is.
    ok(await o.req("PATCH", `docs/${doc.id}`, { title: "Run, renamed" }));
    expect(await append(a.key, "still waiting\n")).toEqual({ isError: true, text: waiting });
    await typed(o, doc.id, "typed by a person ");
    expect((await append(b.key, "31\n")).isError).toBe(false);
    // 29 more agent changes reach 30 again; then a person's PUT lifts it.
    for (let i = 2; i <= DOC_AGENT_WRITES_IN_A_ROW; i++) expect((await append(a.key, `${i}\n`)).isError, String(i)).toBe(false);
    expect(await append(b.key, "over\n")).toEqual({ isError: true, text: waiting });
    const now = await textOf(o, doc.id);
    ok(await o.req("PUT", `docs/${doc.id}/text`, { text: `${now.text}a person's line\n`, baseVersion: now.version }));
    for (let i = 1; i <= DOC_AGENT_WRITES_IN_A_ROW; i++) expect((await append(i % 2 ? a.key : b.key, `again ${i}\n`)).isError, String(i)).toBe(false);
    expect(await append(a.key, "over again\n")).toEqual({ isError: true, text: waiting });

    // A fresh process (a new app on the same database: no counter in memory) reads the run from the rows.
    const fresh = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, limits: { ...PEOPLE_UNLIMITED, "agent.calls": 1_000_000, ...HIGH } });
    await fresh.ready();
    try {
      expect(await toolText(a.key, "edit_doc", { docId: doc.id, edits: [{ append: "after a restart\n" }] }, fresh)).toEqual({ isError: true, text: waiting });
      // A person's change lifts it there too.
      const latest = await textOf(o, doc.id);
      const put = await fresh.inject({
        method: "PUT", url: `/api/v1/docs/${doc.id}/text`, payload: { text: `${latest.text}!\n`, baseVersion: latest.version },
        headers: { "x-commons": "1" }, cookies: { [SESSION_COOKIE]: o.sid },
      });
      expect(put.statusCode, put.body).toBe(200);
      expect((await toolText(a.key, "edit_doc", { docId: doc.id, edits: [{ append: "and on\n" }] }, fresh)).isError).toBe(false);
    } finally {
      await fresh.close();
    }
  }, 120_000);
});
