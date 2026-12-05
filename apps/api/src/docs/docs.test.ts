// What: PHASE3-SPEC D1b, docs over REST: every test in D1b's Tests line by name (create then get; the chart starter
// against D7's rules; PUT bumps, stale 409, unchanged; two racing PUTs; 200,001 characters and a NUL 400; the 201st doc;
// the 51st agent-made doc; DM 403; non-member 404 everywhere; guest reads and can't write; state?sv= returns the gap;
// three scopes x (before join, after join, own); agentsWrite:false; the 31st person PUT; no audit row or line carries
// text), plus: the hidden-doc 404 on every route for an agent under each scope, a non-member and a removed member (a
// person who left, an agent taken out); a muted agent reads and can't write; rename, the switch, delete and restore with
// their rights, the 30-day window and the caps; the room lines; line ranges; the buckets against the spec's table.
// Live events on real sockets are in docs/docs-live.test.ts.
// Why: docs are member text agents read and write; a doc an agent may not see must not open through any route, and a
// doc's text and title must never ride an event, a line or an audit row where the spec says they don't.
// How to tell it works: `npm test -w apps/api` (in-memory PGlite, app.inject, a fake app clock, no port).
// What makes it stale: D7's checkChart (then the chart starter test calls it instead of the stand-in below), D4a's
// edits and versions, D5a's grants (a unit_mentions row via a message), a number in docs/limits.ts or packages/shared.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import * as Y from "yjs";
import {
  DOC_TEXT_MAX, MAX_AGENT_DOCS_PER_ROOM, MAX_DOCS_PER_ROOM, MERMAID_TEXT_MAX,
  type CreatedAgentKey, type Doc, type DocsPage,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, docs, docUpdates, messages, roomMembers } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { NOT_FOR_AGENTS } from "../agents/auth.js";
import { registeredBuckets } from "../core/limits.js";
import { ROUTE_TABLE } from "../core/route-table.js";
import { DOC_TEXT_PER_CALL, READ_DOC_LINES } from "../mcp/routes.js";
import { DOC_AGENT_WRITES_IN_A_ROW } from "./limits.js";
import { editNotFound } from "./service.js";
import { isModelRoute } from "../models/routes.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { InProcessBus } from "../live/bus.js";
import { HttpError } from "../errors.js";
import type { Ctx } from "../core/common.js";
import { AGENTS_DOCS_FULL, DOC_NOT_FOUND, DocStore, TOO_MANY_DOCS, staleVersion, tooLong } from "./store.js";
import {
  AGENTS_WRITE_MODS_ONLY, AGENTS_WRITE_OFF, BAD_RANGE, DM_NO_DOCS, DOC_DELETE_RIGHTS, DOC_KIND_RULE, DOC_RESTORE_MS,
  DOC_STARTERS, DOC_TITLE_EMPTY, DOC_TITLE_LONG, NOTHING_TO_UPDATE, createDoc, linesOf, putDocText,
} from "./service.js";
import {
  DOC_CREATE_AGENT, DOC_CREATE_OWNER, DOC_CREATE_PERSON, DOC_CREATE_ROOM, DOC_LINES_ROOM, DOC_WRITE_AGENT,
  DOC_WRITE_AGENT_DOC, DOC_WRITE_DOC, DOC_WRITE_OWNER, DOC_WRITE_PERSON, DOC_WRITE_ROOM,
} from "./limits.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-03T12:00:00Z");
const clock = () => new Date(t);
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0 });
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
const refused = (res: Res, status: number, error?: string) => {
  expect(res.statusCode, res.body).toBe(status);
  if (error !== undefined) expect(res.json()).toEqual({ error });
};
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
const as = (key: string, method: Method, url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });

const newDoc = async (p: Person, roomId: string, body: object = { kind: "markdown", title: unique("Doc"), text: "hello\n" }) =>
  ok<Doc>(await p.req("POST", `rooms/${roomId}/docs`, body), 201);

/** Owner O, mod M, members A and B, guest G, one room; agents may be brought by members. */
async function cast() {
  const [o, m, a, b, g] = await Promise.all(["Owner", "Mod", "Member", "Other", "Guest"].map((s) => person(app, unique(s))));
  const roomId = await roomWith(o, [m, a, b, g], unique("doc room"));
  ok(await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" }));
  ok(await o.req("PATCH", `rooms/${roomId}/members/user/${g.id}`, { role: "guest" }));
  ok(await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } }));
  return { o, m, a, b, g, roomId };
}

/** `owner` brings an agent; `mod` (the room owner, who may set any scope) sets its scope. */
async function agentIn(owner: Person, roomId: string, scope: "full" | "since_join" | "mentions", mod = owner): Promise<CreatedAgentKey> {
  const made = ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: unique("Doc Bot") }), 201);
  ok(await owner.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id }), 201);
  ok(await mod.req("PATCH", `rooms/${roomId}/agents/${made.agent.id}`, { scope }));
  return made;
}

/** A doc row straight into the table (the caps' fill), as the store stores a new doc but with no state (it builds one). */
async function insertDoc(roomId: string, by: { type: "user" | "agent"; id: string }, kind = "markdown") {
  const at = new Date(t);
  await db.insert(docs).values({
    roomId, kind, title: "filler", createdByType: by.type, createdById: by.id, createdAt: at,
    updatedByType: by.type, updatedById: by.id, updatedAt: at, seq: 1, text: "", stateSeq: 1,
  });
}

/**
 * D7's checkChart is not built yet (it lands with D7, in @commons/shared). This stand-in checks D7's rules as its
 * section words them, so the starter is known to pass them today; when checkChart exists the test calls it instead.
 */
function d7Problems(text: string): string[] {
  const out: string[] = [];
  let spec: unknown;
  try {
    spec = JSON.parse(text);
  } catch {
    return ["Chart text is not JSON"];
  }
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) return ["A chart is a JSON object"];
  const walk = (v: unknown, depth: number) => {
    if (!v || typeof v !== "object") return;
    if (depth > 4 + 6) out.push("Too many views");
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (k === "url") out.push("Charts carry their data inline (data.values); url data is not loaded");
      if (k === "sequence" || k === "graticule" || k === "sphere") out.push("Generated data is not drawn");
      if (k === "mark" && (x === "image" || (x && typeof x === "object" && (x as { type?: unknown }).type === "image"))) out.push("Image marks are not drawn");
      if (Array.isArray(x) && (k === "layer" || k === "concat" || k === "hconcat" || k === "vconcat") && x.length > 20) out.push("Too many views");
      if (k === "values" && Array.isArray(x) && x.length > 5000) out.push("Too many rows (5,000 max)");
      walk(x, depth + 1);
    }
  };
  walk(spec, 0);
  const data = (spec as { data?: { values?: unknown } }).data;
  if (!data || !Array.isArray(data.values)) out.push("Charts carry their data inline (data.values); url data is not loaded");
  return out;
}

describe("D1b: create and read", () => {
  it("create then get, version 1", async () => {
    const { o, a, roomId } = await cast();
    t += 1000;
    const made = await newDoc(a, roomId, { kind: "markdown", title: "  Plan  ", text: "one\ntwo\n" });
    expect(made).toMatchObject({
      roomId, kind: "markdown", title: "Plan", text: "one\ntwo\n", version: 1, epoch: 1, lineCount: 2, startLine: 1, endLine: 2,
      canEdit: true, agentsWrite: true, updatedAt: new Date(t).toISOString(),
    });
    expect(made.createdBy.id).toBe(a.id);
    expect(made.updatedBy.id).toBe(a.id);
    const got = ok<Doc>(await o.req("GET", `docs/${made.id}`));
    expect(got).toEqual({ ...made, canEdit: true });
    // Uppercase ids reach the same doc.
    expect(ok<Doc>(await o.req("GET", `docs/${made.id.toUpperCase()}`)).id).toBe(made.id);
    const list = ok<DocsPage>(await o.req("GET", `rooms/${roomId}/docs`));
    expect(list.docs.map((d) => d.id)).toEqual([made.id]);
    expect(list.docs[0]).toEqual({
      id: made.id, roomId, kind: "markdown", title: "Plan", version: 1, createdBy: made.createdBy, updatedBy: made.updatedBy,
      updatedAt: made.updatedAt, metaRev: 0,
    });
  });

  it("each kind's starter: empty Markdown, a two-node flowchart, and a chart created with no text passes D7's check", async () => {
    const { a, roomId } = await cast();
    const md = await newDoc(a, roomId, { kind: "markdown", title: "empty" });
    expect(md.text).toBe("");
    expect(md.lineCount).toBe(0);
    const mm = await newDoc(a, roomId, { kind: "mermaid", title: "diagram" });
    expect(mm.text).toBe(DOC_STARTERS.mermaid);
    expect(mm.text.startsWith("flowchart TD\n")).toBe(true);
    expect(new Set(mm.text.match(/\b[A-Z]\[/g))).toEqual(new Set(["A[", "B["]));
    const chart = await newDoc(a, roomId, { kind: "chart", title: "bars" });
    expect(chart.text).toBe(DOC_STARTERS.chart);
    expect(d7Problems(chart.text)).toEqual([]);
    const spec = JSON.parse(chart.text);
    expect(spec.mark).toBe("bar");
    expect(spec.data.values).toHaveLength(1);
    // The stand-in does refuse what D7 refuses (so passing it means something).
    expect(d7Problems("{")).toEqual(["Chart text is not JSON"]);
    expect(d7Problems(JSON.stringify({ data: { url: "https://example.com/x.csv" }, mark: "bar" }))).toContain("Charts carry their data inline (data.values); url data is not loaded");
    expect(d7Problems(JSON.stringify({ data: { values: [] }, mark: "image" }))).toContain("Image marks are not drawn");
  });

  it("refuses a bad kind, title or text with the service's words; canvas is not built yet", async () => {
    const { a, roomId } = await cast();
    const post = (body: object) => a.req("POST", `rooms/${roomId}/docs`, body);
    refused(await post({ kind: "slides", title: "x" }), 400, DOC_KIND_RULE);
    refused(await post({ kind: "canvas", title: "x" }), 400, "Canvas docs are not built yet");
    refused(await post({ kind: "markdown", title: "   " }), 400, DOC_TITLE_EMPTY);
    refused(await post({ kind: "markdown", title: "x".repeat(121) }), 400, DOC_TITLE_LONG);
    refused(await post({ kind: "markdown", title: "two\nlines" }), 400);
    refused(await post({ kind: "markdown", title: "x", nope: 1 }), 400, "Unknown field: nope");
    refused(await post({ kind: "mermaid", title: "x", text: "a".repeat(MERMAID_TEXT_MAX + 1) }), 400, tooLong("mermaid"));
    expect(ok<DocsPage>(await a.req("GET", `rooms/${roomId}/docs`)).docs).toEqual([]);
  });

  it("200,001 chars 400; a NUL 400; an agent key in the text 400", async () => {
    const { a, roomId } = await cast();
    refused(await a.req("POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "big", text: "a".repeat(DOC_TEXT_MAX + 1) }), 400, tooLong("markdown"));
    refused(await a.req("POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "nul", text: "a\u0000b" }), 400);
    const doc = await newDoc(a, roomId);
    refused(await a.req("PUT", `docs/${doc.id}/text`, { text: "a".repeat(DOC_TEXT_MAX + 1), baseVersion: 1 }), 400, tooLong("markdown"));
    refused(await a.req("PUT", `docs/${doc.id}/text`, { text: "x\u0000", baseVersion: 1 }), 400);
    refused(await a.req("PUT", `docs/${doc.id}/text`, { text: "ok \ud800 broken", baseVersion: 1 }), 400);
    // Exactly the cap is fine.
    expect(ok<Doc>(await a.req("PUT", `docs/${doc.id}/text`, { text: "a".repeat(DOC_TEXT_MAX), baseVersion: 1 })).version).toBe(2);
  });

  it("GET with a line range: whole lines, each with its break, joining back into the text; a range past the end is empty", async () => {
    const { a, roomId } = await cast();
    const text = "l1\nl2\n\nl4\nl5";
    const doc = await newDoc(a, roomId, { kind: "markdown", title: "lines", text });
    const range = async (q: string) => ok<Doc>(await a.req("GET", `docs/${doc.id}?${q}`));
    expect(await range("startLine=2&endLine=3")).toMatchObject({ text: "l2\n\n", startLine: 2, endLine: 3, lineCount: 5 });
    expect(await range("startLine=4")).toMatchObject({ text: "l4\nl5", startLine: 4, endLine: 5 });
    expect(await range("endLine=1")).toMatchObject({ text: "l1\n", startLine: 1, endLine: 1 });
    expect(await range("startLine=9")).toMatchObject({ text: "", startLine: 9, endLine: 5 });
    refused(await a.req("GET", `docs/${doc.id}?startLine=3&endLine=2`), 400, BAD_RANGE);
    refused(await a.req("GET", `docs/${doc.id}?startLine=0`), 400);
    const pieces = [linesOf(text, 1, 2).text, linesOf(text, 3, 3).text, linesOf(text, 4).text];
    expect(pieces.join("")).toBe(text);
    expect(linesOf("a\n").lineCount).toBe(1);
    expect(linesOf("\n").lineCount).toBe(1);
    expect(linesOf("").lineCount).toBe(0);
  });
});

describe("D1b: PUT /docs/:id/text", () => {
  it("PUT current version bumps, stale 409 and unchanged", async () => {
    const { o, a, roomId } = await cast();
    const doc = await newDoc(a, roomId, { kind: "markdown", title: "put", text: "first" });
    t += 1000;
    const second = ok<Doc>(await o.req("PUT", `docs/${doc.id}/text`, { text: "first and second", baseVersion: 1 }));
    expect(second).toMatchObject({ text: "first and second", version: 2, updatedAt: new Date(t).toISOString() });
    expect(second.updatedBy.id).toBe(o.id);
    refused(await a.req("PUT", `docs/${doc.id}/text`, { text: "late", baseVersion: 1 }), 409, staleVersion(1));
    expect(staleVersion(1)).toBe("The doc changed since version 1, read it again");
    // The same text at the current version: 200, nothing written, the version stays.
    const rowsBefore = await db.select().from(docUpdates).where(eq(docUpdates.docId, doc.id));
    t += 1000;
    const same = ok<Doc>(await a.req("PUT", `docs/${doc.id}/text`, { text: "first and second", baseVersion: 2 }));
    expect(same.version).toBe(2);
    expect(same.updatedBy.id).toBe(o.id);
    expect(await db.select().from(docUpdates).where(eq(docUpdates.docId, doc.id))).toHaveLength(rowsBefore.length);
    expect((await db.select().from(auditLog).where(and(eq(auditLog.target, `doc:${doc.id}`), eq(auditLog.action, "doc.edit"))))).toHaveLength(1);
    expect(ok<Doc>(await a.req("GET", `docs/${doc.id}`)).text).toBe("first and second");
  });

  it("two racing PUTs: one 200, one 409", async () => {
    const { o, a, roomId } = await cast();
    const doc = await newDoc(a, roomId, { kind: "markdown", title: "race", text: "base" });
    const [r1, r2] = await Promise.all([
      o.req("PUT", `docs/${doc.id}/text`, { text: "base from the owner", baseVersion: 1 }),
      a.req("PUT", `docs/${doc.id}/text`, { text: "base from the member", baseVersion: 1 }),
    ]);
    expect([r1.statusCode, r2.statusCode].sort()).toEqual([200, 409]);
    const lost = r1.statusCode === 409 ? r1 : r2;
    expect(lost.json()).toEqual({ error: staleVersion(1) });
    const won = (r1.statusCode === 200 ? r1 : r2).json() as Doc;
    const now = ok<Doc>(await o.req("GET", `docs/${doc.id}`));
    expect(now.version).toBe(2);
    expect(now.text).toBe(won.text);
  });

  it("state?sv= returns only the gap", async () => {
    const { o, a, roomId } = await cast();
    const marker = "ORIGINALMARKER";
    const doc = await newDoc(a, roomId, { kind: "markdown", title: "state", text: `${marker} paragraph one\n` });
    const full = await o.req("GET", `docs/${doc.id}/state`);
    expect(full.statusCode).toBe(200);
    expect(full.headers["content-type"]).toBe("application/octet-stream");
    expect(full.headers["x-doc-version"]).toBe("1");
    expect(full.headers["x-doc-epoch"]).toBe("1");
    const local = new Y.Doc();
    Y.applyUpdate(local, new Uint8Array(full.rawPayload));
    expect(local.getText("content").toString()).toBe(`${marker} paragraph one\n`);
    const sv = Buffer.from(Y.encodeStateVector(local)).toString("base64url");
    ok(await a.req("PUT", `docs/${doc.id}/text`, { text: `${marker} paragraph one\nGAPMARKER paragraph two\n`, baseVersion: 1 }));
    const gap = await o.req("GET", `docs/${doc.id}/state?sv=${sv}`);
    expect(gap.statusCode).toBe(200);
    expect(gap.headers["x-doc-version"]).toBe("2");
    const bytes = new Uint8Array(gap.rawPayload);
    const asText = Buffer.from(bytes).toString("latin1");
    expect(asText).toContain("GAPMARKER");
    expect(asText).not.toContain(marker);
    const whole = new Uint8Array((await o.req("GET", `docs/${doc.id}/state`)).rawPayload);
    expect(bytes.length).toBeLessThan(whole.length);
    Y.applyUpdate(local, bytes);
    expect(local.getText("content").toString()).toBe(ok<Doc>(await o.req("GET", `docs/${doc.id}`)).text);
    // Plain base64 works too; junk is 400.
    expect((await o.req("GET", `docs/${doc.id}/state?sv=${encodeURIComponent(Buffer.from(Y.encodeStateVector(local)).toString("base64"))}`)).statusCode).toBe(200);
    refused(await o.req("GET", `docs/${doc.id}/state?sv=***`), 400, "sv must be a base64 state vector");
    // The guest reads it too (people who can read); an agent key is the auth hook's 403.
    const k = await agentIn(o, roomId, "full");
    refused(await as(k.key, "GET", `docs/${doc.id}/state`), 403, NOT_FOR_AGENTS);
  });

  it("the 31st person PUT in a minute 429; another doc and the next minute are free", async () => {
    const { a, roomId } = await cast();
    const doc = await newDoc(a, roomId, { kind: "markdown", title: "busy", text: "v1" });
    for (let i = 2; i <= 31; i++) ok(await a.req("PUT", `docs/${doc.id}/text`, { text: `v${i}`, baseVersion: i - 1 }));
    const res = await a.req("PUT", `docs/${doc.id}/text`, { text: "v32", baseVersion: 31 });
    expect(res.statusCode, res.body).toBe(429);
    expect(res.json().error).toBe("Slow down");
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
    const other = await newDoc(a, roomId, { kind: "markdown", title: "calm", text: "x" });
    ok(await a.req("PUT", `docs/${other.id}/text`, { text: "y", baseVersion: 1 }));
    t += 61_000;
    ok(await a.req("PUT", `docs/${doc.id}/text`, { text: "v32", baseVersion: 31 }));
  });
});

describe("D1b: caps", () => {
  it("201st doc 409; a deleted doc frees a place", async () => {
    const { o, a, roomId } = await cast();
    for (let i = 0; i < MAX_DOCS_PER_ROOM - 1; i++) await insertDoc(roomId, { type: "user", id: o.id });
    const last = await newDoc(a, roomId, { kind: "markdown", title: "the 200th" });
    refused(await a.req("POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "one too many" }), 409, TOO_MANY_DOCS);
    expect(ok<DocsPage>(await a.req("GET", `rooms/${roomId}/docs`)).docs).toHaveLength(MAX_DOCS_PER_ROOM);
    ok(await a.req("DELETE", `docs/${last.id}`), 204);
    await newDoc(a, roomId, { kind: "markdown", title: "in its place" });
    // A restore counts as a create: the room is full again, so the deleted one can't come back.
    refused(await a.req("POST", `docs/${last.id}/restore`), 409, TOO_MANY_DOCS);
  });

  it("51st agent-made doc 409 and a person's 201", async () => {
    const { o, roomId } = await cast();
    const bot = await agentIn(o, roomId, "full");
    for (let i = 0; i < MAX_AGENT_DOCS_PER_ROOM - 1; i++) await insertDoc(roomId, { type: "agent", id: bot.agent.id });
    const fiftieth = ok<Doc>(await as(bot.key, "POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "the 50th" }), 201);
    expect(fiftieth.createdBy).toMatchObject({ id: bot.agent.id, isAgent: true });
    refused(await as(bot.key, "POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "the 51st" }), 409, AGENTS_DOCS_FULL);
    expect(AGENTS_DOCS_FULL).toBe("Agents have filled their share of this room's docs");
    await newDoc(o, roomId, { kind: "markdown", title: "a person's" });
    // A deleted agent-made doc, restored while agents hold their 50: 409 whoever restores it.
    ok(await o.req("DELETE", `docs/${fiftieth.id}`), 204);
    ok(await as(bot.key, "POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "the new 50th" }), 201);
    refused(await o.req("POST", `docs/${fiftieth.id}/restore`), 409, AGENTS_DOCS_FULL);
  });
});

describe("D1b: who may do what", () => {
  it("DM 403", async () => {
    const o = await person(app, unique("DM one"));
    const p = await person(app, unique("DM two"));
    await roomWith(o, [p], unique("shared"));
    const dm = ok(await o.req("POST", "dms", { userId: p.id }), 201);
    refused(await o.req("POST", `rooms/${dm.id}/docs`, { kind: "markdown", title: "ours" }), 403, DM_NO_DOCS);
    expect(ok<DocsPage>(await o.req("GET", `rooms/${dm.id}/docs`)).docs).toEqual([]);
  });

  it("guest reads, writes 403", async () => {
    const { a, g, roomId } = await cast();
    const doc = await newDoc(a, roomId);
    const read = ok<Doc>(await g.req("GET", `docs/${doc.id}`));
    expect(read.text).toBe(doc.text);
    expect(read.canEdit).toBe(false);
    expect(ok<DocsPage>(await g.req("GET", `rooms/${roomId}/docs`)).docs.map((d) => d.id)).toEqual([doc.id]);
    expect((await g.req("GET", `docs/${doc.id}/state`)).statusCode).toBe(200);
    const cant = "You can't change boards or docs in this room";
    refused(await g.req("POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "guest's" }), 403, cant);
    refused(await g.req("PUT", `docs/${doc.id}/text`, { text: "guest was here", baseVersion: 1 }), 403, cant);
    refused(await g.req("PATCH", `docs/${doc.id}`, { title: "guest's title" }), 403, cant);
    refused(await g.req("DELETE", `docs/${doc.id}`), 403, cant);
    refused(await g.req("POST", `docs/${doc.id}/restore`), 403, cant);
    expect(ok<Doc>(await a.req("GET", `docs/${doc.id}`)).version).toBe(1);
  });

  it("agentsWrite:false blocks an agent's PUT and not a person's; only the owner or a mod flips it; people only", async () => {
    const { o, m, a, roomId } = await cast();
    const bot = await agentIn(o, roomId, "full");
    const doc = await newDoc(a, roomId, { kind: "markdown", title: "switch", text: "v1" });
    expect(ok<Doc>(await as(bot.key, "PUT", `docs/${doc.id}/text`, { text: "v2 by the agent", baseVersion: 1 })).version).toBe(2);
    refused(await a.req("PATCH", `docs/${doc.id}`, { agentsWrite: false }), 403, AGENTS_WRITE_MODS_ONLY);
    refused(await as(bot.key, "PATCH", `docs/${doc.id}`, { agentsWrite: true }), 403, NOT_FOR_AGENTS);
    const off = ok<Doc>(await m.req("PATCH", `docs/${doc.id}`, { agentsWrite: false }));
    expect(off.agentsWrite).toBe(false);
    const seen = ok<Doc>(await as(bot.key, "GET", `docs/${doc.id}`));
    expect(seen).toMatchObject({ agentsWrite: false, canEdit: false });
    refused(await as(bot.key, "PUT", `docs/${doc.id}/text`, { text: "v3 by the agent", baseVersion: 2 }), 403, AGENTS_WRITE_OFF);
    expect(ok<Doc>(await a.req("PUT", `docs/${doc.id}/text`, { text: "v3 by a person", baseVersion: 2 })).version).toBe(3);
    // The same value again writes nothing (no audit row); the owner turns it back on.
    ok(await m.req("PATCH", `docs/${doc.id}`, { agentsWrite: false }));
    expect(await db.select().from(auditLog).where(and(eq(auditLog.target, `doc:${doc.id}`), eq(auditLog.action, "doc.settings")))).toHaveLength(1);
    ok(await o.req("PATCH", `docs/${doc.id}`, { agentsWrite: true }));
    expect(ok<Doc>(await as(bot.key, "PUT", `docs/${doc.id}/text`, { text: "v4 by the agent", baseVersion: 3 })).version).toBe(4);
  });

  it("rename: a member may; trimmed and checked; the same title writes nothing; an empty PATCH 400", async () => {
    const { a, b, roomId } = await cast();
    const doc = await newDoc(a, roomId, { kind: "markdown", title: "old name", text: "x" });
    const renamed = ok<Doc>(await b.req("PATCH", `docs/${doc.id}`, { title: "  new name " }));
    expect(renamed).toMatchObject({ title: "new name", version: 1, text: "x" });
    ok(await b.req("PATCH", `docs/${doc.id}`, { title: "new name" }));
    expect(await db.select().from(auditLog).where(and(eq(auditLog.target, `doc:${doc.id}`), eq(auditLog.action, "doc.rename")))).toHaveLength(1);
    refused(await b.req("PATCH", `docs/${doc.id}`, {}), 400, NOTHING_TO_UPDATE);
    refused(await b.req("PATCH", `docs/${doc.id}`, { title: "" }), 400, DOC_TITLE_EMPTY);
  });

  it("delete and restore: the creator, the owner or a mod; another member 403; 404 between; restore within 30 days", async () => {
    const { o, m, a, b, g, roomId } = await cast();
    const doc = await newDoc(a, roomId, { kind: "markdown", title: "to delete", text: "keep me" });
    refused(await b.req("DELETE", `docs/${doc.id}`), 403, DOC_DELETE_RIGHTS);
    ok(await a.req("DELETE", `docs/${doc.id}`), 204);
    for (const [method, url] of [["GET", `docs/${doc.id}`], ["GET", `docs/${doc.id}/state`], ["PUT", `docs/${doc.id}/text`], ["PATCH", `docs/${doc.id}`], ["DELETE", `docs/${doc.id}`]] as const) {
      const body = method === "PUT" ? { text: "x", baseVersion: 1 } : method === "PATCH" ? { title: "x" } : undefined;
      refused(await o.req(method, url, body), 404, DOC_NOT_FOUND);
    }
    expect(ok<DocsPage>(await o.req("GET", `rooms/${roomId}/docs`)).docs).toEqual([]);
    refused(await b.req("POST", `docs/${doc.id}/restore`), 403, DOC_DELETE_RIGHTS);
    const back = ok<Doc>(await m.req("POST", `docs/${doc.id}/restore`));
    expect(back).toMatchObject({ id: doc.id, text: "keep me", version: 1 });
    // A restore of a live doc answers it as it is and writes nothing.
    ok(await o.req("POST", `docs/${doc.id}/restore`));
    expect(await db.select().from(auditLog).where(and(eq(auditLog.target, `doc:${doc.id}`), eq(auditLog.action, "doc.restore")))).toHaveLength(1);
    // Written again after the restore: the store forgot its deleted copy.
    expect(ok<Doc>(await a.req("PUT", `docs/${doc.id}/text`, { text: "keep me, again", baseVersion: 1 })).version).toBe(2);
    // Past the window: 404 as an unknown doc. (The delete is moved back in time rather than the clock forward, which
    // would end everyone's session.)
    ok(await o.req("DELETE", `docs/${doc.id}`), 204);
    await db.update(docs).set({ deletedAt: new Date(t - DOC_RESTORE_MS) }).where(eq(docs.id, doc.id));
    refused(await o.req("POST", `docs/${doc.id}/restore`), 404, DOC_NOT_FOUND);
    // The same 404 for a guest and a member who is not the creator: the rights checks don't run first and tell them
    // the expired doc is still there.
    refused(await g.req("POST", `docs/${doc.id}/restore`), 404, DOC_NOT_FOUND);
    refused(await b.req("POST", `docs/${doc.id}/restore`), 404, DOC_NOT_FOUND);
    await db.update(docs).set({ deletedAt: new Date(t - DOC_RESTORE_MS + 1) }).where(eq(docs.id, doc.id));
    expect(ok<Doc>(await o.req("POST", `docs/${doc.id}/restore`)).text).toBe("keep me, again");
  });

  it("a muted agent reads and cannot write", async () => {
    const { o, a, roomId } = await cast();
    const bot = await agentIn(o, roomId, "full");
    const doc = await newDoc(a, roomId, { kind: "markdown", title: "quiet", text: "v1" });
    ok(await o.req("PATCH", `rooms/${roomId}/agents/${bot.agent.id}`, { muted: true }));
    const read = ok<Doc>(await as(bot.key, "GET", `docs/${doc.id}`));
    expect(read).toMatchObject({ text: "v1", canEdit: false });
    expect(ok<DocsPage>(await as(bot.key, "GET", `rooms/${roomId}/docs`)).docs.map((d) => d.id)).toEqual([doc.id]);
    refused(await as(bot.key, "PUT", `docs/${doc.id}/text`, { text: "v2", baseVersion: 1 }), 403, "You are muted in this room");
    refused(await as(bot.key, "POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "muted's" }), 403, "You are muted in this room");
    ok(await o.req("PATCH", `rooms/${roomId}/agents/${bot.agent.id}`, { muted: false }));
    ok(await as(bot.key, "PUT", `docs/${doc.id}/text`, { text: "v2", baseVersion: 1 }));
  });

  it("an agent without `work` reads and cannot write", async () => {
    const { o, a, roomId } = await cast();
    const bot = await agentIn(o, roomId, "full");
    const doc = await newDoc(a, roomId, { kind: "markdown", title: "no work", text: "v1" });
    ok(await o.req("PATCH", `rooms/${roomId}/agents/${bot.agent.id}`, { work: false }));
    expect(ok<Doc>(await as(bot.key, "GET", `docs/${doc.id}`)).canEdit).toBe(false);
    refused(await as(bot.key, "PUT", `docs/${doc.id}/text`, { text: "v2", baseVersion: 1 }), 403, "You can't change boards or docs in this room");
  });
});

describe("D1b: read scope (a hidden doc is the unknown-id 404 on every door)", () => {
  it("three scopes x (doc before join, after join, own)", async () => {
    const { o, a, roomId } = await cast();
    t += 1000;
    const before = await newDoc(a, roomId, { kind: "markdown", title: "before the agents", text: "before" });
    t += 1000;
    const full = await agentIn(o, roomId, "full");
    const since = await agentIn(o, roomId, "since_join");
    const ment = await agentIn(a, roomId, "mentions", o);
    t += 1000;
    const after = await newDoc(a, roomId, { kind: "markdown", title: "after the agents", text: "after" });
    const own = new Map<string, string>();
    for (const k of [full, since, ment]) {
      own.set(k.agent.id, ok<Doc>(await as(k.key, "POST", `rooms/${roomId}/docs`, { kind: "markdown", title: unique("own"), text: "mine" }), 201).id);
    }
    // Edited later by a person: a doc made before the agent joined stays hidden.
    t += 1000;
    ok(await o.req("PUT", `docs/${before.id}/text`, { text: "before, edited after", baseVersion: 1 }));
    const all = [before.id, after.id, ...own.values()];
    const expected: [CreatedAgentKey, string, string[]][] = [
      [full, "full", all],
      [since, "since_join", [after.id, ...own.values()]],
      [ment, "mentions", [own.get(ment.agent.id)!]],
    ];
    for (const [k, scope, sees] of expected) {
      const listed = ok<DocsPage>(await as(k.key, "GET", `rooms/${roomId}/docs`)).docs.map((d) => d.id);
      expect([...listed].sort(), `${scope}: list`).toEqual([...sees].sort());
      for (const id of all) {
        const get = await as(k.key, "GET", `docs/${id}`);
        const put = await as(k.key, "PUT", `docs/${id}/text`, { text: `${scope} wrote`, baseVersion: 1_000_000 });
        if (sees.includes(id)) {
          expect(get.statusCode, `${scope} GET ${id}`).toBe(200);
          expect(put.statusCode, `${scope} PUT ${id}`).toBe(409); // seen: refused only for its stale version
        } else {
          for (const r of [get, put]) {
            refused(r, 404, DOC_NOT_FOUND);
            expect(r.body).not.toContain(id);
          }
          // Its range and kind filters say nothing either.
          refused(await as(k.key, "GET", `docs/${id}?startLine=1&endLine=1`), 404, DOC_NOT_FOUND);
        }
      }
      // The agent's own doc stays its own after a person edits it; the people-only doors are the hook's 403 either way.
      for (const id of [before.id, own.get(k.agent.id)!]) {
        refused(await as(k.key, "GET", `docs/${id}/state`), 403, NOT_FOR_AGENTS);
        refused(await as(k.key, "PATCH", `docs/${id}`, { title: "x" }), 403, NOT_FOR_AGENTS);
        refused(await as(k.key, "DELETE", `docs/${id}`), 403, NOT_FOR_AGENTS);
        refused(await as(k.key, "POST", `docs/${id}/restore`), 403, NOT_FOR_AGENTS);
      }
    }
    // The kind filter lists visible docs only, and refuses an unknown kind.
    expect(ok<DocsPage>(await as(ment.key, "GET", `rooms/${roomId}/docs?kind=markdown`)).docs.map((d) => d.id)).toEqual([own.get(ment.agent.id)]);
    expect(ok<DocsPage>(await as(ment.key, "GET", `rooms/${roomId}/docs?kind=chart`)).docs).toEqual([]);
    refused(await as(ment.key, "GET", `rooms/${roomId}/docs?kind=slides`), 400, DOC_KIND_RULE);
  });

  it("a re-added agent can't open its first stay's doc", async () => {
    const { o, roomId } = await cast();
    const bot = await agentIn(o, roomId, "mentions");
    const first = ok<Doc>(await as(bot.key, "POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "first stay" }), 201);
    ok(await o.req("DELETE", `rooms/${roomId}/agents/${bot.agent.id}`), 204);
    t += 1000;
    ok(await o.req("POST", `rooms/${roomId}/agents`, { agentId: bot.agent.id }), 201);
    refused(await as(bot.key, "GET", `docs/${first.id}`), 404, DOC_NOT_FOUND);
    expect(ok<DocsPage>(await as(bot.key, "GET", `rooms/${roomId}/docs`)).docs).toEqual([]);
  });

  it("non-member 404 everywhere; a person who left and an agent taken out get the same", async () => {
    const { o, a, b, roomId } = await cast();
    const bot = await agentIn(a, roomId, "full", o);
    const doc = await newDoc(a, roomId, { kind: "markdown", title: "members only", text: "secret" });
    ok(await a.req("DELETE", `docs/${(await newDoc(a, roomId, { kind: "markdown", title: "deleted one" })).id}`), 204);
    const deletedId = (await db.select({ id: docs.id }).from(docs).where(and(eq(docs.roomId, roomId), eq(docs.title, "deleted one"))))[0].id;
    const stranger = await person(app, unique("Stranger"));
    ok(await b.req("DELETE", `rooms/${roomId}/members/me`), 204);
    ok(await o.req("DELETE", `rooms/${roomId}/agents/${bot.agent.id}`), 204);
    const doors: [Method, string, object?][] = [
      ["GET", `docs/${doc.id}`],
      ["GET", `docs/${doc.id}?startLine=1`],
      ["GET", `docs/${doc.id}/state`],
      ["PUT", `docs/${doc.id}/text`, { text: "x", baseVersion: 1 }],
      ["PATCH", `docs/${doc.id}`, { title: "x" }],
      ["DELETE", `docs/${doc.id}`],
      ["POST", `docs/${doc.id}/restore`],
      ["POST", `docs/${deletedId}/restore`],
    ];
    for (const who of [stranger, b]) {
      for (const [method, url, body] of doors) {
        const r = await who.req(method, url, body);
        refused(r, 404, DOC_NOT_FOUND);
      }
      refused(await who.req("GET", `rooms/${roomId}/docs`), 404, "Room not found");
      refused(await who.req("POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "x" }), 404, "Room not found");
    }
    for (const [method, url, body] of doors.filter(([m, u]) => (m === "GET" && !u.endsWith("/state")) || m === "PUT")) {
      refused(await as(bot.key, method, url, body), 404, DOC_NOT_FOUND);
    }
    refused(await as(bot.key, "GET", `rooms/${roomId}/docs`), 404, "Room not found");
    refused(await as(bot.key, "POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "x" }), 404, "Room not found");
    // Nothing changed.
    expect(ok<Doc>(await o.req("GET", `docs/${doc.id}`))).toMatchObject({ title: "members only", text: "secret", version: 1 });
    // An unknown id and a junk id answer the same.
    for (const id of ["00000000-0000-4000-8000-000000000000", "junk"]) refused(await o.req("GET", `docs/${id}`), 404, DOC_NOT_FOUND);
  });
});

describe("D1b: lines and audit rows", () => {
  it("doc.created, doc.deleted and doc.restored lines carry the id and fixed words; no audit row or line carries text or title", async () => {
    const { o, a, roomId } = await cast();
    const TITLE = "TITLEMARKER77";
    const TEXT = "TEXTMARKER77";
    const doc = await newDoc(a, roomId, { kind: "markdown", title: TITLE, text: `${TEXT} one` });
    ok(await a.req("PUT", `docs/${doc.id}/text`, { text: `${TEXT} two`, baseVersion: 1 }));
    ok(await a.req("PATCH", `docs/${doc.id}`, { title: `${TITLE} renamed` }));
    ok(await o.req("PATCH", `docs/${doc.id}`, { agentsWrite: false }));
    ok(await a.req("DELETE", `docs/${doc.id}`), 204);
    ok(await a.req("POST", `docs/${doc.id}/restore`));
    const lines = await db.select().from(messages).where(and(eq(messages.roomId, roomId), eq(messages.kind, "system")));
    expect(lines.map((l) => [l.system, l.body])).toEqual([
      [{ kind: "doc.created", docId: doc.id }, "doc created"],
      [{ kind: "doc.deleted", docId: doc.id }, "doc deleted"],
      [{ kind: "doc.restored", docId: doc.id }, "doc restored"],
    ]);
    expect(lines.map((l) => l.authorId)).toEqual([a.id, a.id, a.id]);
    const rows = await db.select().from(auditLog).where(eq(auditLog.target, `doc:${doc.id}`));
    // doc.edit.live is D1a's fold (the delete folds the loaded copy): a count per actor, no text.
    expect(rows.map((r) => r.action).sort()).toEqual(["doc.create", "doc.delete", "doc.edit", "doc.edit.live", "doc.rename", "doc.restore", "doc.settings"].sort());
    expect(rows.find((r) => r.action === "doc.edit.live")).toMatchObject({ actorId: a.id, count: 1 });
    const everything = JSON.stringify([...await db.select().from(auditLog), ...await db.select().from(messages).where(eq(messages.kind, "system"))]);
    expect(everything).not.toContain(TEXT);
    expect(everything).not.toContain(TITLE);
  });

  it("the room's doc line window: the 11th line in a minute is dropped, the write stands", async () => {
    const { a, roomId } = await cast();
    t += 120_000;
    for (let i = 0; i < 11; i++) await newDoc(a, roomId, { kind: "markdown", title: unique("burst") });
    const lines = await db.select().from(messages).where(and(eq(messages.roomId, roomId), eq(messages.kind, "system")));
    expect(lines).toHaveLength(10);
    expect(ok<DocsPage>(await a.req("GET", `rooms/${roomId}/docs`)).docs).toHaveLength(11);
    t += 61_000;
    await newDoc(a, roomId, { kind: "markdown", title: unique("later") });
    expect(await db.select().from(messages).where(and(eq(messages.roomId, roomId), eq(messages.kind, "system")))).toHaveLength(11);
  });
});

describe("D1b: rights asked again inside the write (another write commits between the checks and the transaction)", () => {
  /**
   * A doc store and a service Ctx on a database whose next transaction first runs `meanwhile` (testing/race.ts's idea,
   * armed by hand: the store's own load opens a transaction too, so the doc is loaded before the race is armed).
   */
  function racing() {
    let meanwhile: (() => Promise<unknown>) | null = null;
    const raceDb = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "transaction") {
          return async (...args: Parameters<Db["transaction"]>) => {
            const m = meanwhile;
            meanwhile = null;
            if (m) await m();
            return target.transaction(...args);
          };
        }
        const v = Reflect.get(target, prop, receiver);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    const store = new DocStore({ db: raceDb, now: clock });
    const ctx = { db: raceDb, bus: new InProcessBus(), names: { ready: true }, now: clock } as unknown as Ctx;
    return { store, ctx, arm: (fn: () => Promise<unknown>) => { meanwhile = fn; } };
  }
  const member = (roomId: string, id: string) => and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberId, id));
  const fails = async (p: Promise<unknown>, status: number, error: string) => {
    const err = await p.then(() => null, (e) => e);
    expect(err, "the write went through").toBeInstanceOf(HttpError);
    expect([err.status, err.message]).toEqual([status, error]);
  };

  it("a PUT: demoted to guest, left the room, narrowed out of scope, agentsWrite turned off, the doc deleted: refused, nothing written, memory equal to the database", async () => {
    const { o, a, roomId } = await cast();
    const bot = await agentIn(o, roomId, "full");
    t += 1000;
    const doc = await newDoc(a, roomId, { kind: "markdown", title: "raced", text: "as it was" });
    const cases: [string, { type: "user" | "agent"; id: string }, () => Promise<unknown>, () => Promise<unknown>, number, string][] = [
      ["demoted", { type: "user", id: a.id },
        () => db.update(roomMembers).set({ role: "guest" }).where(member(roomId, a.id)),
        () => db.update(roomMembers).set({ role: "member" }).where(member(roomId, a.id)),
        403, "You can't change boards or docs in this room"],
      ["narrowed", { type: "agent", id: bot.agent.id },
        () => db.update(roomMembers).set({ permissions: { post: true, react: true, work: true, scope: "mentions", muted: false } }).where(member(roomId, bot.agent.id)),
        () => db.update(roomMembers).set({ permissions: { post: true, react: true, work: true, scope: "full", muted: false } }).where(member(roomId, bot.agent.id)),
        404, DOC_NOT_FOUND],
      ["switched off", { type: "agent", id: bot.agent.id },
        () => db.update(docs).set({ agentsWrite: false }).where(eq(docs.id, doc.id)),
        () => db.update(docs).set({ agentsWrite: true }).where(eq(docs.id, doc.id)),
        403, AGENTS_WRITE_OFF],
      ["muted", { type: "agent", id: bot.agent.id },
        () => db.update(roomMembers).set({ permissions: { post: true, react: true, work: true, scope: "full", muted: true } }).where(member(roomId, bot.agent.id)),
        () => db.update(roomMembers).set({ permissions: { post: true, react: true, work: true, scope: "full", muted: false } }).where(member(roomId, bot.agent.id)),
        403, "You are muted in this room"],
      ["deleted", { type: "user", id: a.id },
        () => db.update(docs).set({ deletedAt: new Date(t), deletedByType: "user", deletedById: o.id }).where(eq(docs.id, doc.id)),
        () => db.update(docs).set({ deletedAt: null, deletedByType: null, deletedById: null }).where(eq(docs.id, doc.id)),
        404, DOC_NOT_FOUND],
    ];
    for (const [name, actor, meanwhile, undo, status, error] of cases) {
      const { store, ctx, arm } = racing();
      await store.read(doc.id); // loaded before the race is armed
      arm(meanwhile);
      await fails(putDocText(ctx, store, actor, doc.id, { text: `written by the ${name} one`, baseVersion: 1 }, {}), status, error);
      await undo();
      expect((await db.select().from(docUpdates).where(eq(docUpdates.docId, doc.id))), name).toEqual([]);
      expect((await store.read(doc.id)).text, name).toBe("as it was");
      expect((await db.select({ seq: docs.seq }).from(docs).where(eq(docs.id, doc.id)))[0].seq, name).toBe(1);
      await store.shutdown();
    }
    expect(await db.select().from(auditLog).where(and(eq(auditLog.target, `doc:${doc.id}`), eq(auditLog.action, "doc.edit")))).toEqual([]);
  });

  it("a create: demoted to guest meanwhile is refused under the room lock; nothing is stored", async () => {
    const { a, roomId } = await cast();
    const { store, ctx, arm } = racing();
    arm(() => db.update(roomMembers).set({ role: "guest" }).where(member(roomId, a.id)));
    await fails(createDoc(ctx, store, { type: "user", id: a.id }, roomId, { kind: "markdown", title: "raced create" }, {}), 403, "You can't change boards or docs in this room");
    expect(await db.select().from(docs).where(eq(docs.roomId, roomId))).toEqual([]);
    await store.shutdown();
  });
});

describe("D1b: what docs/AGENTS.md says about docs today", () => {
  // D4b (2026-12-05): the section is "Working with docs" now, with the doc tools beside their REST twins.
  it("its Working with docs section matches the routes, the words and the numbers", () => {
    const guide = readFileSync(fileURLToPath(new URL("../../../../docs/AGENTS.md", import.meta.url)), "utf8").replace(/\s+/g, " ");
    const section = guide.slice(guide.indexOf("## Working with docs"));
    expect(section.length).toBeGreaterThan(200);
    // The four agent doors are the table's agent-flagged doc rows, and nothing else of docs is.
    // MODEL-DOCS-SPEC CAD1a: the model routes under /docs/:id aren't built yet (CAD1e writes "Working on a model").
    const agentDocRows = ROUTE_TABLE.filter((r) => /\/docs\b/.test(r.url) && r.agents && !isModelRoute(r.method, r.url)).map((r) => `${r.method} ${r.url}`).sort();
    expect(agentDocRows).toEqual([
      "GET /api/v1/docs/:id", "GET /api/v1/rooms/:id/docs", "POST /api/v1/docs/:id/edits", "POST /api/v1/rooms/:id/docs", "PUT /api/v1/docs/:id/text",
    ]);
    for (const row of agentDocRows) expect(section).toContain(`\`${row}\``);
    expect(section).toContain(`404 ${DOC_NOT_FOUND}`);
    expect(section).toContain(staleVersion(Number.NaN).replace("NaN", "N"));
    expect(section).toContain(`at most ${MAX_AGENT_DOCS_PER_ROOM} of a room's ${MAX_DOCS_PER_ROOM} docs`);
    expect(section).toContain("You cannot rename, delete or restore a doc");
    for (const tool of [
      "list_docs(roomId, kind?)", "read_doc(docId, startLine?, endLine?)", "create_doc(roomId, kind, title, text?)",
      "edit_doc(docId, edits, baseVersion?)", "replace_doc(docId, text, baseVersion)",
    ]) expect(section).toContain(`\`${tool}\``);
    expect(section).toContain(`at most ${READ_DOC_LINES} lines a call`);
    expect(section).toContain(`\`400: ${DOC_TEXT_PER_CALL}\``);
    expect(section).toContain(`${DOC_AGENT_WRITES_IN_A_ROW} agent changes in a row`);
    expect(section).toContain(`\`409: ${editNotFound(2)}\``);
  });
});

describe("D1b: buckets", () => {
  it("agent doc buckets: the 21st agent write on one doc in a minute 429; a refused write is refunded", async () => {
    const { o, a, roomId } = await cast();
    const bot = await agentIn(o, roomId, "full");
    const doc = await newDoc(a, roomId, { kind: "markdown", title: "agent busy", text: "0" });
    // A refused write (stale) costs nothing.
    refused(await as(bot.key, "PUT", `docs/${doc.id}/text`, { text: "stale", baseVersion: 99 }), 409);
    for (let i = 1; i <= 20; i++) ok(await as(bot.key, "PUT", `docs/${doc.id}/text`, { text: String(i), baseVersion: i }));
    const r = await as(bot.key, "PUT", `docs/${doc.id}/text`, { text: "21", baseVersion: 21 });
    expect(r.statusCode, r.body).toBe(429);
    // A person is not in the agents' buckets.
    ok(await a.req("PUT", `docs/${doc.id}/text`, { text: "21 by a person", baseVersion: 21 }));
    t += 61_000;
  });

  it("the docs lane's registered buckets equal the spec's rate table", () => {
    const whole = readFileSync(fileURLToPath(new URL("../../../../docs/PHASE3-SPEC.md", import.meta.url)), "utf8");
    const spec = whole.slice(whole.indexOf("## Rate limits and caps"), whole.indexOf("## Security notes"));
    const row = (name: string) => {
      const m = new RegExp(`^\\| ${name} \\| ([^\\n]*) \\|$`, "m").exec(spec);
      expect(m, name).not.toBeNull();
      return m![1];
    };
    expect(row("Doc writes")).toMatch(/^agent 20\/min per doc, 60\/min all docs; owner's agents 90\/min; all agents 40\/min per doc, 120\/min per room;.*person `PUT`\/edits 30\/min per doc$/);
    expect(row("Doc creates")).toBe("agent 10/hour; owner's agents 15/hour; all agents 30/hour per room; person 30/hour per room");
    const lane = registeredBuckets().filter((b) => b.name.startsWith("doc.")).map((b) => [b.name, b.limit, b.windowMs, b.keys.join("+")]).sort();
    expect(lane).toEqual([
      [DOC_WRITE_PERSON, 30, 60_000, "person+doc"],
      [DOC_WRITE_AGENT_DOC, 20, 60_000, "agent+doc"],
      [DOC_WRITE_AGENT, 60, 60_000, "agent"],
      [DOC_WRITE_OWNER, 90, 60_000, "owner"],
      [DOC_WRITE_DOC, 40, 60_000, "doc"],
      [DOC_WRITE_ROOM, 120, 60_000, "room"],
      [DOC_CREATE_PERSON, 30, 3_600_000, "person+room"],
      [DOC_CREATE_AGENT, 10, 3_600_000, "agent"],
      [DOC_CREATE_OWNER, 15, 3_600_000, "owner"],
      [DOC_CREATE_ROOM, 30, 3_600_000, "room"],
      [DOC_LINES_ROOM, 10, 60_000, "room"],
    ].sort());
  });
});
