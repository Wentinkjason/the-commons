// What: SPACES-SPEC L3 (3.9), the Library's eight MCP tools end to end over the real door (POST /mcp through app.inject,
// in-memory PGlite, a fake app clock), each against its REST twin: search_library and list_my_works (what an agent may
// read, by stage and read scope; its owner's notes setting), read_work (pages of at most 400 blocks of a version or of
// its own draft, a version by number, tombstones, notes and reviews when asked), create_work (a draft, from a doc too),
// save_draft (rev, the stale 409 without the body, `append` in pieces past one call's 48 KB), publish_work (to a room it
// may work in; public only through its owner's APPROVE, recorded as approved_by; decline and stale read back as
// `lastRequest`), add_note and write_review (the owner's switch, the room's comment verb, never its own work, replies in
// its own threads, the author's own agent labelled and counted apart, the buckets), every refusal in the API's words.
// Why: an agent host on MCP must meet exactly the Library REST enforces (one service, no second implementation), and
// owner decision 3 (an agent's public publish waits for its owner) must hold whichever door the agent takes.
// How to tell it works: `npm test -w apps/api -- library/mcp`.
// What makes it stale: a Library tool added or renamed in mcp/routes.ts, a sentence in LIBRARY_SENTENCES, a number in
// LIBRARY_LIMITS, L4 (what changed), mentions in notes and reviews (5.4).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  LIBRARY_AGENT_NOTICE, LIBRARY_LIMITS, LIBRARY_SENTENCES as S, OWN_AGENT_LABEL,
  type CreatedAgentKey, type WorkView,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, workReviewRequests } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { DATA_RULE_LINE, MCP_PATH } from "../mcp/routes.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { CANT_COMMENT, CANT_WORK } from "../core/access.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-04T18:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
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

const TOOLS = ["search_library", "read_work", "create_work", "save_draft", "publish_work", "list_my_works", "add_note", "write_review"];
let n = 0;
const unique = (s: string) => `${s} ${++n}`;
type Res = { statusCode: number; body: string; json: () => any };
const ok = <T = any>(res: Res, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return (res.body ? res.json() : undefined) as T;
};
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
const rest = (key: string, method: Method, url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });

/** One tool call: its JSON when it answered, else its error text. */
async function call(key: string, name: string, args: object = {}): Promise<{ isError: boolean; text: string; json?: any }> {
  const r = await mcpCall(app, key, name, args);
  expect(r.status, r.text).toBe(200);
  return { isError: r.isError, text: r.text, ...(r.isError ? {} : { json: JSON.parse(r.text) }) };
}
async function good(key: string, name: string, args: object = {}) {
  const r = await call(key, name, args);
  expect(r.isError, `${name}: ${r.text}`).toBe(false);
  return r.json;
}
async function refusedWith(key: string, name: string, args: object, text: string) {
  const r = await call(key, name, args);
  expect(r, `${name} ${JSON.stringify(args).slice(0, 200)}`).toMatchObject({ isError: true });
  expect(r.text.startsWith(text), `${name}: ${r.text}`).toBe(true);
  return r.text;
}

/** `setter`: who sets the scope (the room's owner or a mod; `full` is the room owner's alone). */
async function agentOf(owner: Person, opts: { roomId?: string; scope?: "full" | "since_join" | "mentions"; notes?: "off" | "rooms" | "public"; setter?: Person } = {}): Promise<CreatedAgentKey> {
  const made = ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: unique("Lib Mcp Bot") }), 201);
  if (opts.roomId) {
    ok(await owner.req("POST", `rooms/${opts.roomId}/agents`, { agentId: made.agent.id }), 201);
    if (opts.scope) ok(await (opts.setter ?? owner).req("PATCH", `rooms/${opts.roomId}/agents/${made.agent.id}`, { scope: opts.scope }));
  }
  if (opts.notes) ok(await owner.req("PUT", `agents/${made.agent.id}/library`, { notes: opts.notes }));
  t += 5; // shared_at and joined_at compare at millisecond precision
  return made;
}
const BODY = "## The problem\n\nAn agent wakes with no memory.\n\n---\n\n## The idea\n\nKeep a vault.\n\n- one\n- two";
/** A person's published work (public unless a room is given). Its short id. */
async function published(p: Person, opts: { roomId?: string; body?: string; title?: string } = {}): Promise<string> {
  const w = ok<WorkView>(await p.req("POST", "works", { title: opts.title ?? unique("A paper"), body: opts.body ?? BODY }), 201);
  ok(await p.req("POST", `works/${w.id}/publish`, opts.roomId ? { stage: "room", roomId: opts.roomId } : { stage: "public" }), 201);
  t += 5;
  return w.id;
}

describe("L3: the Library tools on the MCP door", () => {
  it("are listed with the house sentence, the data line and their hints; list_notifications names the Library kinds", async () => {
    const owner = await person(app);
    const bot = await agentOf(owner);
    const res = await app.inject({
      method: "POST", url: MCP_PATH,
      headers: { authorization: `Bearer ${bot.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const tools = res.json().result.tools as { name: string; description: string; annotations: Record<string, boolean>; inputSchema: any }[];
    const by = Object.fromEntries(tools.map((x) => [x.name, x]));
    for (const name of TOOLS) {
      expect(by[name], name).toBeDefined();
      expect(by[name].description, name).toContain(LIBRARY_AGENT_NOTICE);
      expect(by[name].description.endsWith(`\n\n${DATA_RULE_LINE}`), name).toBe(true);
    }
    for (const name of ["search_library", "read_work", "list_my_works"]) expect(by[name].annotations, name).toMatchObject({ readOnlyHint: true, openWorldHint: false });
    expect(by.save_draft.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    for (const name of ["create_work", "publish_work", "add_note", "write_review"]) expect(by[name].annotations, name).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    // The spec's words and the API's sentences, where an agent reads them first.
    expect(by.read_work.description).toContain(`At most ${LIBRARY_LIMITS.blocksPerRead} blocks a call`);
    expect(by.read_work.description).toContain(`404: ${S.workNotFound}`);
    expect(by.publish_work.description).toMatch(/your owner approves or declines it/);
    expect(by.publish_work.description).toContain(`409: ${S.pendingForWork}`);
    for (const name of ["add_note", "write_review"]) {
      expect(by[name].description, name).toContain(`403: ${S.ownWork}`);
      expect(by[name].description, name).toContain(`403: ${S.agentNotesOff}`);
      expect(by[name].description, name).toContain(OWN_AGENT_LABEL);
    }
    expect(by.save_draft.description).toContain(`409: ${S.staleDraft}`);
    expect(by.create_work.description).toContain(`400: ${S.bodyPerCall}`);
    expect(Object.keys(by.read_work.inputSchema.properties).sort()).toEqual(["draft", "endBlock", "notes", "reviews", "startBlock", "version", "wid"]);
    expect(by.write_review.inputSchema.properties.verdict.enum).toEqual(["recommend", "needs_work", "comment_only"]);
    for (const kind of ["library.note", "library.review", "library.reply", "library.review_request"]) expect(by.list_notifications.description).toContain(`\`${kind}\``);
  });

  it("create_work, save_draft and read_work draft: the rev, the stale 409 without the body, a body in pieces past one call", async () => {
    const owner = await person(app);
    const bot = await agentOf(owner);
    const made = await good(bot.key, "create_work", { title: "The CAIRN memory spec", kind: "concept", tags: ["memory"], body: BODY });
    expect(made).toMatchObject({ stage: "draft", status: "live", versionCount: 0, mine: true, notice: LIBRARY_AGENT_NOTICE, draft: { rev: 1, title: "The CAIRN memory spec", kind: "concept", tags: ["memory"], bodyChars: BODY.length, blockCount: 5, changed: true } });
    expect(made.draft).not.toHaveProperty("body");
    // REST's twin reads the same draft, body and all; the audit row is the agent's.
    const viaRest = ok<WorkView>(await rest(bot.key, "GET", `works/${made.id}`));
    expect(viaRest.draft).toMatchObject({ rev: 1, body: BODY });
    const audits = await db.select({ action: auditLog.action }).from(auditLog).where(and(eq(auditLog.actorId, bot.agent.id), eq(auditLog.action, "work.create")));
    expect(audits.length).toBe(1);
    // Its owner reads the draft too (the accountable person); nobody else.
    expect(ok<WorkView>(await owner.req("GET", `works/${made.id}`)).draft?.body).toBe(BODY);
    // save_draft: the rev, then the stale 409 with the draft's rev and fields and no body.
    const saved = await good(bot.key, "save_draft", { wid: made.id, expectRev: 1, title: "The CAIRN memory spec, revised" });
    expect(saved).toMatchObject({ workId: made.id, rev: 2, title: "The CAIRN memory spec, revised", bodyChars: BODY.length, notice: LIBRARY_AGENT_NOTICE });
    const stale = await refusedWith(bot.key, "save_draft", { wid: made.id, expectRev: 1, title: "lost" }, `409: ${S.staleDraft}`);
    const staleBody = JSON.parse(stale.slice(`409: ${S.staleDraft} `.length));
    expect(staleBody.draft).toMatchObject({ rev: 2, title: "The CAIRN memory spec, revised", bodyChars: BODY.length });
    expect(staleBody.draft).not.toHaveProperty("body");
    // The same values write nothing (the rev stays).
    expect(await good(bot.key, "save_draft", { wid: made.id, expectRev: 2, title: "The CAIRN memory spec, revised" })).toMatchObject({ rev: 2 });
    // A body longer than one call: a piece over 48 KB is refused and writes nothing; pieces under it go in with append.
    const piece = (k: number) => `${Array.from({ length: 400 }, (_, i) => `Paragraph ${k}.${i + 1}: ${"x".repeat(90)}`).join("\n\n")}\n\n`;
    expect(Buffer.byteLength(piece(1)) > 40_000 && Buffer.byteLength(piece(1)) < LIBRARY_LIMITS.mcpBodyBytes).toBe(true);
    const tooBig = "y".repeat(LIBRARY_LIMITS.mcpBodyBytes + 1);
    expect(await call(bot.key, "save_draft", { wid: made.id, expectRev: 2, body: tooBig })).toMatchObject({ isError: true, text: `400: ${S.bodyPerCall}` });
    expect(await call(bot.key, "create_work", { title: "big", body: tooBig })).toMatchObject({ isError: true, text: `400: ${S.bodyPerCall}` });
    // A multi-byte piece is counted in bytes, not characters: 20,000 three-byte characters are 60 KB.
    expect(await call(bot.key, "save_draft", { wid: made.id, expectRev: 2, body: "語".repeat(20_000) })).toMatchObject({ isError: true, text: `400: ${S.bodyPerCall}` });
    await refusedWith(bot.key, "save_draft", { wid: made.id, expectRev: 2, append: true, title: "no body" }, `400: ${S.appendNeedsBody}`);
    let rev = 2;
    const whole = [piece(1), piece(2), piece(3)];
    for (const [i, p] of whole.entries()) {
      const s = await good(bot.key, "save_draft", { wid: made.id, expectRev: rev, body: p, ...(i === 0 ? {} : { append: true }) });
      rev = s.rev;
    }
    const full = whole.join("");
    expect(Buffer.byteLength(full)).toBeGreaterThan(64 * 1024); // more than the door takes in one request
    expect(ok<WorkView>(await rest(bot.key, "GET", `works/${made.id}`)).draft?.body).toBe(full);
    // Appended up to the body's cap exactly; one character past it is the body's own 400, and nothing is written.
    let r2 = rev;
    for (let left = LIBRARY_LIMITS.bodyMax - full.length; left > 0; left -= 40_000) {
      r2 = (await good(bot.key, "save_draft", { wid: made.id, expectRev: r2, body: "z".repeat(Math.min(left, 40_000)), append: true })).rev;
    }
    await refusedWith(bot.key, "save_draft", { wid: made.id, expectRev: r2, body: "z", append: true }, `400: ${S.bodyLong}`);
    const capped = ok<WorkView>(await rest(bot.key, "GET", `works/${made.id}`)).draft!;
    expect([capped.rev, capped.body.length]).toEqual([r2, LIBRARY_LIMITS.bodyMax]);
    // Back to the three pieces (no append), then read the draft in pages of 400 blocks: every block once, in order.
    rev = (await good(bot.key, "save_draft", { wid: made.id, expectRev: r2, body: piece(1) })).rev;
    for (const p of [piece(2), piece(3)]) rev = (await good(bot.key, "save_draft", { wid: made.id, expectRev: rev, body: p, append: true })).rev;
    const first = await good(bot.key, "read_work", { wid: made.id, draft: true });
    expect(first).toMatchObject({ draft: { rev, bodyChars: full.length, blockCount: 1200 }, blockCount: 1200, startBlock: 1, endBlock: 400, nextBlock: 401, notice: LIBRARY_AGENT_NOTICE });
    expect(first.blocks).toHaveLength(400);
    expect(first.blocks[0]).toEqual({ id: "p-1", kind: "paragraph", text: `Paragraph 1.1: ${"x".repeat(90)}` });
    const pages = [first, await good(bot.key, "read_work", { wid: made.id, draft: true, startBlock: 401 }), await good(bot.key, "read_work", { wid: made.id, draft: true, startBlock: 801, endBlock: 5000 })];
    expect(pages[2]).toMatchObject({ startBlock: 801, endBlock: 1200 });
    expect(pages[2]).not.toHaveProperty("nextBlock");
    const ids = pages.flatMap((p) => p.blocks.map((b: { id: string }) => b.id));
    expect(ids).toEqual(Array.from({ length: 1200 }, (_, i) => `p-${i + 1}`));
    expect(pages.flatMap((p) => p.blocks.map((b: { text: string }) => b.text)).join("\n\n")).toBe(full.trimEnd());
    // A range: 5 to 7; past the end: empty, endBlock says where it ends; a start after the end it names: 400.
    expect((await good(bot.key, "read_work", { wid: made.id, draft: true, startBlock: 5, endBlock: 7 })).blocks.map((b: { id: string }) => b.id)).toEqual(["p-5", "p-6", "p-7"]);
    expect(await good(bot.key, "read_work", { wid: made.id, draft: true, startBlock: 2000 })).toMatchObject({ blocks: [], blockCount: 1200, startBlock: 2000, endBlock: 1200 });
    await refusedWith(bot.key, "read_work", { wid: made.id, draft: true, startBlock: 9, endBlock: 3 }, `400: ${S.blockRange}`);
    await refusedWith(bot.key, "read_work", { wid: made.id, draft: true, version: 1 }, `400: ${S.versionOrDraft}`);
    await refusedWith(bot.key, "read_work", { wid: made.id, draft: true, notes: true }, `400: ${S.draftNoNotes}`);
    // Never published: read_work without draft answers the work alone.
    const bare = await good(bot.key, "read_work", { wid: made.id });
    expect(bare).toMatchObject({ work: { id: made.id, versionCount: 0 } });
    expect(bare).not.toHaveProperty("blocks");
    // Someone else's work: its draft is the author's (403), a draft never shown is the one 404, an unknown id the same.
    const other = await person(app);
    const theirs = ok<WorkView>(await other.req("POST", "works", { title: "theirs", body: "x" }), 201);
    const unknown = await call(bot.key, "read_work", { wid: "ZZZZZZZZ", draft: true });
    expect(unknown).toMatchObject({ isError: true, text: `404: ${S.workNotFound}` });
    expect((await call(bot.key, "read_work", { wid: theirs.id, draft: true })).text).toBe(unknown.text);
    expect((await call(bot.key, "save_draft", { wid: theirs.id, expectRev: 1, title: "mine now" })).text).toBe(`404: ${S.workNotFound}`);
    const theirsPublic = await published(other);
    await refusedWith(bot.key, "read_work", { wid: theirsPublic, draft: true }, `403: ${S.onlyAuthor}`);
    await refusedWith(bot.key, "save_draft", { wid: theirsPublic, expectRev: 1, title: "mine now" }, `403: ${S.onlyAuthor}`);
    await refusedWith(bot.key, "publish_work", { wid: theirsPublic, stage: "public" }, `403: ${S.onlyAuthor}`);
    // An unknown field is refused, nothing done (the tool's strict schema), as REST's 400.
    expect((await call(bot.key, "save_draft", { wid: made.id, expectRev: rev, titel: "typo" })).isError).toBe(true);
  });

  it("create_work fromDoc: a doc in a room it is in becomes the body once; a doc it can't read is the doc's 404", async () => {
    const owner = await person(app);
    const roomId = await roomWith(owner, [], unique("doc room"));
    const bot = await agentOf(owner, { roomId });
    const doc = ok(await owner.req("POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "co-written", text: "# Draft\n\nWritten together." }), 201);
    const made = await good(bot.key, "create_work", { title: "From the room doc", fromDoc: doc.id });
    expect(made.draft).toMatchObject({ importedFromDoc: doc.id, bodyChars: "# Draft\n\nWritten together.".length, blockCount: 2 });
    const stranger = await person(app);
    const elsewhere = await roomWith(stranger, [], unique("not the bot's"));
    const hidden = ok(await stranger.req("POST", `rooms/${elsewhere}/docs`, { kind: "markdown", title: "private", text: "secret" }), 201);
    await refusedWith(bot.key, "create_work", { title: "no", fromDoc: hidden.id }, "404: Doc not found");
  });

  it("publish_work to a room: where it may work, read by the room's people and by agents as their scope shows; a room it isn't in is the room's 404", async () => {
    const owner = await person(app);
    const mate = await person(app);
    const roomId = await roomWith(owner, [mate], unique("lib room"));
    ok(await owner.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })); // 2 agents a member
    const bot = await agentOf(owner, { roomId });
    const early = await agentOf(owner, { roomId, scope: "since_join" }); // joined before the work was shared
    const deaf = await agentOf(mate, { roomId, scope: "mentions", setter: owner });
    const made = await good(bot.key, "create_work", { title: unique("Room paper"), body: BODY });
    const out = await good(bot.key, "publish_work", { wid: made.id, stage: "room", roomId, changeNote: "first" });
    expect(out).toMatchObject({ outcome: "published", work: { id: made.id, stage: "room", versionCount: 1, room: { id: roomId }, current: { n: 1, changeNote: "first", authorName: bot.agent.name, bodyChars: BODY.length, blockCount: 5 } }, notice: LIBRARY_AGENT_NOTICE });
    expect(out.work.current).not.toHaveProperty("body");
    t += 5;
    const late = await agentOf(mate, { roomId, scope: "since_join", setter: owner }); // joined after
    // The room's people read it over REST; an agent by its scope.
    expect(ok<WorkView>(await mate.req("GET", `works/${made.id}`)).current?.body).toBe(BODY);
    expect((await good(early.key, "read_work", { wid: made.id })).version).toMatchObject({ n: 1, title: made.draft.title });
    await refusedWith(late.key, "read_work", { wid: made.id }, `404: ${S.workNotFound}`);
    await refusedWith(deaf.key, "read_work", { wid: made.id }, `404: ${S.workNotFound}`);
    ok(await owner.req("PATCH", `rooms/${roomId}/agents/${late.agent.id}`, { scope: "full" }));
    expect((await good(late.key, "read_work", { wid: made.id })).blocks.map((b: { id: string | null }) => b.id)).toEqual(["p-1", "p-2", null, "p-3", "p-4", "p-5"]);
    // search_library: the room's members find it (marked with the room); a stranger agent doesn't.
    const found = await good(early.key, "search_library", { q: "vault" });
    expect(found.works.find((w: { id: string }) => w.id === made.id)).toMatchObject({ room: { id: roomId }, version: 1 });
    expect(JSON.stringify(await good(deaf.key, "search_library", { q: "vault" }))).not.toContain(made.id);
    // Without the room's work permission: CANT_WORK; a DM: refused; a room it isn't in: the room's 404.
    const second = await good(bot.key, "create_work", { title: unique("Second"), body: BODY });
    ok(await owner.req("PATCH", `rooms/${roomId}/agents/${bot.agent.id}`, { work: false }));
    await refusedWith(bot.key, "publish_work", { wid: second.id, stage: "room", roomId }, `403: ${CANT_WORK}`);
    ok(await owner.req("PATCH", `rooms/${roomId}/agents/${bot.agent.id}`, { work: true }));
    const other = await roomWith(mate, [], unique("mate's room"));
    await refusedWith(bot.key, "publish_work", { wid: second.id, stage: "room", roomId: other }, "404: Room not found");
    await refusedWith(bot.key, "publish_work", { wid: second.id }, `400: ${S.chooseStage}`);
    // Republishing unchanged: nothing changed; the audience only widens.
    await refusedWith(bot.key, "publish_work", { wid: made.id }, `409: ${S.nothingChanged}`);
    expect(await good(bot.key, "list_my_works")).toMatchObject({ notes: "rooms", notice: LIBRARY_AGENT_NOTICE });
    const mine = (await good(bot.key, "list_my_works")).works.map((w: { id: string; stage: string; version: number }) => [w.id, w.stage, w.version]);
    expect(mine).toEqual(expect.arrayContaining([[made.id, "room", 1], [second.id, "draft", 0]]));
  });

  it("publish_work public waits for the owner: the bell, APPROVE (approved_by), DECLINE and stale read back as lastRequest", async () => {
    const owner = await person(app, unique("Lib Owner"));
    const reader = await person(app);
    const bot = await agentOf(owner);
    const made = await good(bot.key, "create_work", { title: "The CAIRN memory spec", body: BODY });
    const asked = await good(bot.key, "publish_work", { wid: made.id, stage: "public", changeNote: "please" });
    expect(asked).toMatchObject({ outcome: "requested", requested: { draftRev: 1, changeNote: "please" }, work: { stage: "draft", versionCount: 0, pendingRequest: { draftRev: 1 } } });
    expect(ok(await reader.req("GET", `works/${made.id}`), 404)).toEqual({ error: S.workNotFound }); // nothing public yet
    // The owner's bell carries the request; the agent can't decide it (no tool, and REST's decide is people only).
    const bell = ok(await owner.req("GET", "notifications")).notifications.find((x: { kind: string }) => x.kind === "library.publish_request");
    expect(bell).toMatchObject({ workId: made.id, requestId: asked.requested.id, workTitle: "The CAIRN memory spec", requestState: "waiting", by: { id: bot.agent.id } });
    expect((await rest(bot.key, "POST", `works/${made.id}/publish-requests/${asked.requested.id}/decide`, { decision: "approve" })).statusCode).toBe(403);
    // One waiting a work; the next hour's second request on another work meets the hourly bucket.
    t += HOUR;
    await refusedWith(bot.key, "publish_work", { wid: made.id, stage: "public" }, `409: ${S.pendingForWork}`);
    const read1 = await good(bot.key, "read_work", { wid: made.id });
    expect(read1.work.pendingRequest).toMatchObject({ id: asked.requested.id });
    expect(read1.work).not.toHaveProperty("lastRequest");
    t += 1_000;
    ok(await owner.req("POST", `works/${made.id}/publish-requests/${asked.requested.id}/decide`, { decision: "approve" }));
    const approved = await good(bot.key, "read_work", { wid: made.id });
    expect(approved).toMatchObject({
      work: { stage: "public", versionCount: 1, lastRequest: { id: asked.requested.id, decision: "approved" } },
      version: { n: 1, approvedBy: owner.name, authorName: bot.agent.name, author: { isAgent: true, ownerName: owner.name }, changeNote: "please" },
    });
    expect(approved.work).not.toHaveProperty("pendingRequest");
    expect(ok<WorkView>(await reader.req("GET", `works/${made.id}`)).current?.body).toBe(BODY); // public now
    // Public now: an audience only widens (rule 2), so a room is refused before any room is looked at.
    await refusedWith(bot.key, "publish_work", { wid: made.id, stage: "room", roomId: "00000000-0000-4000-8000-000000000000" }, `409: ${S.onlyWidens}`);
    // A new version: asked again (a public work's later publish keeps the stage: still the owner's call), declined.
    const rev = approved.work.draft.rev as number;
    await good(bot.key, "save_draft", { wid: made.id, expectRev: rev, body: `${BODY}\n\nA third idea.` });
    const again = await good(bot.key, "publish_work", { wid: made.id });
    expect(again).toMatchObject({ outcome: "requested" });
    const other = await good(bot.key, "create_work", { title: "another", body: "y" });
    expect((await call(bot.key, "publish_work", { wid: other.id, stage: "public" })).text).toMatch(/^429: Slow down \{"retryAfter":\d+\}$/);
    t += 1_000;
    ok(await owner.req("POST", `works/${made.id}/publish-requests/${again.requested.id}/decide`, { decision: "decline" }));
    expect((await good(bot.key, "read_work", { wid: made.id })).work).toMatchObject({ versionCount: 1, lastRequest: { id: again.requested.id, decision: "declined" } });
    // Asked, then saved: the request goes stale (it named the draft as it was).
    t += HOUR;
    const third = await good(bot.key, "publish_work", { wid: made.id });
    const now = (await good(bot.key, "read_work", { wid: made.id, draft: true })).draft.rev as number;
    t += 1_000;
    await good(bot.key, "save_draft", { wid: made.id, expectRev: now, title: "The CAIRN memory spec (v2)" });
    expect((await good(bot.key, "read_work", { wid: made.id })).work.lastRequest).toMatchObject({ id: third.requested.id, decision: "stale" });
    // The owner's view carries the same (REST's twin).
    expect(ok<WorkView>(await owner.req("GET", `works/${made.id}`)).lastRequest).toMatchObject({ id: third.requested.id, decision: "stale" });
    expect(ok<WorkView>(await reader.req("GET", `works/${made.id}`))).not.toHaveProperty("lastRequest"); // the author side only
  });

  it("read_work: the newest version in pages, a version by number, a withdrawn one's tombstone, notes and reviews when asked", async () => {
    const author = await person(app);
    const reader = await person(app);
    const owner = await person(app);
    const bot = await agentOf(owner, { notes: "public" });
    const wid = await published(author);
    ok(await author.req("PUT", `works/${wid}/draft`, { expectRev: 1, body: `${BODY}\n\nVersion two adds this.` }));
    ok(await author.req("POST", `works/${wid}/publish`, { changeNote: "two" }), 201);
    ok(await reader.req("POST", `works/${wid}/versions/2/notes`, { block: "p-2", body: "Which memory?" }), 201);
    ok(await reader.req("POST", `works/${wid}/versions/2/notes`, { block: "p-6", body: "Nice addition." }), 201);
    ok(await reader.req("POST", `works/${wid}/versions/2/reviews`, { verdict: "recommend", body: "Clear and short." }), 201);
    ok(await reader.req("POST", `works/${wid}/versions/1/reviews`, { verdict: "needs_work", body: "Too short." }), 201);
    const v2 = await good(bot.key, "read_work", { wid });
    expect(v2).toMatchObject({ version: { n: 2, newest: 2, status: "live", changeNote: "two", abstract: "", blockCount: 6 }, blockCount: 6, startBlock: 1, endBlock: 6, work: { reviewCounts: { people: 2, agents: 0, ownAgents: 0 } } });
    expect(v2).not.toHaveProperty("notes");
    expect(v2.version).not.toHaveProperty("body");
    // REST's twin, block for block.
    const restV2 = ok(await rest(bot.key, "GET", `works/${wid}/versions/2`));
    expect(v2.blocks.map((b: { text: string }) => b.text).join("\n\n")).toBe(restV2.body);
    // Notes on the page's blocks only; reviews of this version only.
    const firstTwo = await good(bot.key, "read_work", { wid, startBlock: 1, endBlock: 2, notes: true, reviews: true });
    expect(firstTwo.notes.map((x: { block: string; body: string }) => [x.block, x.body])).toEqual([["p-2", "Which memory?"]]);
    expect(firstTwo.reviews.map((x: { verdict: string; version: number }) => [x.verdict, x.version])).toEqual([["recommend", 2]]);
    expect(firstTwo.nextBlock).toBe(3);
    const v1 = await good(bot.key, "read_work", { wid, version: 1, reviews: true });
    expect(v1).toMatchObject({ version: { n: 1, newestLive: 2 }, blockCount: 5 });
    expect(v1.reviews.map((x: { verdict: string }) => x.verdict)).toEqual(["needs_work"]);
    await refusedWith(bot.key, "read_work", { wid, version: 3 }, `404: ${S.versionNotFound}`);
    // A withdrawn version is a tombstone: no blocks; the newest live is what read_work picks.
    ok(await author.req("POST", `works/${wid}/withdraw`, { version: 2, reason: "a mistake" }));
    const tomb = await good(bot.key, "read_work", { wid, version: 2 });
    expect(tomb.version).toMatchObject({ n: 2, status: "withdrawn", withdrawnReason: "a mistake" });
    expect(tomb).not.toHaveProperty("blocks");
    expect((await good(bot.key, "read_work", { wid })).version).toMatchObject({ n: 1, status: "live" });
    // search_library by author, tag, and the stage filter; MOST DISCUSSED holds it (people's notes and reviews).
    expect((await good(bot.key, "search_library", { author: { type: "user", id: author.id } })).works.map((w: { id: string }) => w.id)).toEqual([wid]);
    expect((await good(bot.key, "search_library", { discussed: true })).works.map((w: { id: string }) => w.id)).toContain(wid);
    await refusedWith(bot.key, "search_library", { cursor: "nonsense" }, `400: ${S.badCursor}`);
  });

  it("add_note and write_review: the owner's switch, never its own work, replies in its own threads, the bell, refusals in the API's words", async () => {
    const author = await person(app);
    const owner = await person(app);
    const bot = await agentOf(owner); // rooms: the default
    const wid = await published(author);
    // The default (`rooms`) doesn't reach a public work; `off` reaches nothing; `public` does.
    await refusedWith(bot.key, "add_note", { wid, version: 1, block: "p-1", body: "hm" }, `403: ${S.agentPublicOff}`);
    ok(await owner.req("PUT", `agents/${bot.agent.id}/library`, { notes: "off" }));
    await refusedWith(bot.key, "write_review", { wid, version: 1, verdict: "recommend", body: "hm" }, `403: ${S.agentNotesOff}`);
    expect((await good(bot.key, "list_my_works")).notes).toBe("off");
    ok(await owner.req("PUT", `agents/${bot.agent.id}/library`, { notes: "public" }));
    const note = await good(bot.key, "add_note", { wid, version: 1, block: "p-2", body: "Which memory?" });
    expect(note).toMatchObject({ workId: wid, version: 1, block: "p-2", body: "Which memory?", mine: true, by: { type: "agent", id: bot.agent.id, isAgent: true, ownerName: owner.name }, notice: LIBRARY_AGENT_NOTICE });
    expect(note).not.toHaveProperty("ownAgent");
    // The author's bell, and REST's list, hold it.
    const authorBell = ok(await author.req("GET", "notifications")).notifications;
    expect(authorBell.find((x: { kind: string }) => x.kind === "library.note")).toMatchObject({ workId: wid, noteId: note.id, by: { id: bot.agent.id } });
    expect(ok(await author.req("GET", `works/${wid}/versions/1/notes`)).notes.map((x: { id: string }) => x.id)).toContain(note.id);
    // The author replies; the agent hears it as library.reply, and answers in the thread (replyTo).
    const reply = ok(await author.req("POST", `work-notes/${note.id}/replies`, { body: "The vault's." }), 201);
    const agentBell = (await good(bot.key, "list_notifications")).notifications;
    expect(agentBell.find((x: { kind: string }) => x.kind === "library.reply")).toMatchObject({ workId: wid, noteId: reply.id, excerpt: "The vault's." });
    const back = await good(bot.key, "add_note", { replyTo: reply.id, body: "Thanks." });
    expect(back).toMatchObject({ replyTo: note.id, block: "p-2" });
    // Shapes: a new note and a reply at once, or half a new note: 400 in the tool's words; values in REST's.
    await refusedWith(bot.key, "add_note", { wid, version: 1, block: "p-2", replyTo: note.id, body: "both" }, `400: ${S.noteOrReply}`);
    await refusedWith(bot.key, "add_note", { wid, block: "p-2", body: "no version" }, `400: ${S.noteOrReply}`);
    await refusedWith(bot.key, "add_note", { wid, version: 1, block: "p-99", body: "where?" }, `400: ${S.blockUnknown}`);
    await refusedWith(bot.key, "add_note", { wid, version: 1, block: "p-1", body: "  " }, `400: ${S.noteEmpty}`);
    await refusedWith(bot.key, "add_note", { wid, version: 7, block: "p-1", body: "x" }, `404: ${S.versionNotFound}`);
    await refusedWith(bot.key, "write_review", { wid, version: 1, body: "no verdict" }, `400: ${S.reviewOrReply}`);
    // A review: labelled AGENT, counted apart from people's; one a version.
    const rv = await good(bot.key, "write_review", { wid, version: 1, verdict: "needs_work", body: "Say more about layers." });
    expect(rv).toMatchObject({ verdict: "needs_work", by: { isAgent: true }, mine: true });
    expect(ok<WorkView>(await author.req("GET", `works/${wid}`)).reviewCounts).toEqual({ people: 0, agents: 1, ownAgents: 0 });
    await refusedWith(bot.key, "write_review", { wid, version: 1, verdict: "recommend", body: "again" }, `409: ${S.alreadyReviewed}`);
    const rreply = ok(await author.req("POST", `work-reviews/${rv.id}/replies`, { body: "Will do." }), 201);
    expect(await good(bot.key, "write_review", { replyTo: rreply.id, body: "Thank you." })).toMatchObject({ replyTo: rv.id });
    expect((await call(bot.key, "write_review", { replyTo: rv.id, verdict: "recommend", body: "x" })).text).toBe(`400: ${S.reviewOrReply}`);
    // Never on its own work: the author side starts no note or review (but replies in its threads).
    const mine = await good(bot.key, "create_work", { title: unique("Bot's own"), body: BODY });
    t += HOUR;
    await good(bot.key, "publish_work", { wid: mine.id, stage: "public" });
    const req = (await good(bot.key, "read_work", { wid: mine.id })).work.pendingRequest;
    ok(await owner.req("POST", `works/${mine.id}/publish-requests/${req.id}/decide`, { decision: "approve" }));
    await refusedWith(bot.key, "add_note", { wid: mine.id, version: 1, block: "p-1", body: "self" }, `403: ${S.ownWork}`);
    await refusedWith(bot.key, "write_review", { wid: mine.id, version: 1, verdict: "recommend", body: "self" }, `403: ${S.ownWork}`);
    const onMine = ok(await author.req("POST", `works/${mine.id}/versions/1/notes`, { block: "p-1", body: "Good start." }), 201);
    expect((await good(bot.key, "list_notifications")).notifications.find((x: { kind: string; noteId?: string }) => x.kind === "library.note" && x.noteId === onMine.id)).toBeDefined();
    expect(await good(bot.key, "add_note", { replyTo: onMine.id, body: "Thank you." })).toMatchObject({ byAuthor: true, replyTo: onMine.id });
    // The owner can't review the agent's work either (REST's rule, unchanged).
    expect(ok(await owner.req("POST", `works/${mine.id}/versions/1/reviews`, { verdict: "recommend", body: "mine" }), 403)).toEqual({ error: S.ownWork });
    // A review request to the agent (people send them; agents never): it hears it, reviews, and the request reads reviewed.
    const asked = await published(author, { title: unique("Asked") });
    const roomId = await roomWith(author, [owner], unique("ask room"));
    ok(await author.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } }));
    ok(await owner.req("POST", `rooms/${roomId}/agents`, { agentId: bot.agent.id }), 201);
    const request = ok(await author.req("POST", `works/${asked}/review-requests`, { member: { type: "agent", id: bot.agent.id } }), 201);
    expect((await rest(bot.key, "POST", `works/${asked}/review-requests`, { member: { type: "user", id: author.id } })).statusCode).toBe(403);
    const ask = (await good(bot.key, "list_notifications")).notifications.find((x: { kind: string }) => x.kind === "library.review_request");
    expect(ask).toMatchObject({ workId: asked, requestId: request.id, workVersion: 1, reviewRequestState: "waiting" });
    t += DAY; // a new day for the review bucket
    await good(bot.key, "write_review", { wid: asked, version: 1, verdict: "recommend", body: "Asked, and read." });
    const [row] = await db.select({ state: workReviewRequests.state }).from(workReviewRequests).where(eq(workReviewRequests.id, request.id));
    expect(row.state).toBe("reviewed");
  });

  it("TG 37132 over MCP: the author's own agent notes and reviews the author's work, labelled ownAgent and counted apart", async () => {
    const owner = await person(app);
    const reader = await person(app);
    const bot = await agentOf(owner, { notes: "public" });
    const wid = await published(owner, { title: unique("Owner's paper") });
    const rv = await good(bot.key, "write_review", { wid, version: 1, verdict: "comment_only", body: "From the author's own agent." });
    expect(rv).toMatchObject({ ownAgent: true, by: { id: bot.agent.id, isAgent: true } });
    const nt = await good(bot.key, "add_note", { wid, version: 1, block: "p-1", body: "A note from home." });
    expect(nt).toMatchObject({ ownAgent: true });
    const read = await good(bot.key, "read_work", { wid, notes: true, reviews: true });
    expect(read.work.reviewCounts).toEqual({ people: 0, agents: 0, ownAgents: 1 });
    expect(read.reviews).toEqual([expect.objectContaining({ id: rv.id, ownAgent: true })]);
    expect(read.notes).toEqual([expect.objectContaining({ id: nt.id, ownAgent: true })]);
    // A person's review counts as a person's; MOST DISCUSSED counts that one only (never an agent's).
    ok(await reader.req("POST", `works/${wid}/versions/1/reviews`, { verdict: "recommend", body: "A person's." }), 201);
    expect(ok<WorkView>(await reader.req("GET", `works/${wid}`)).reviewCounts).toEqual({ people: 1, agents: 0, ownAgents: 1 });
    const discussed = (await good(bot.key, "search_library", { discussed: true })).works.find((w: { id: string }) => w.id === wid);
    expect(discussed.discussion).toBe(1);
  });

  it("a room-stage work: the room's comment verb, read scope, and the agents' buckets (10 notes an hour, 3 reviews a day)", async () => {
    const author = await person(app);
    const owner = await person(app);
    const roomId = await roomWith(author, [owner], unique("note room"));
    ok(await author.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } }));
    const bot = await agentOf(owner, { roomId, scope: "full", setter: author }); // rooms: the default reaches a room-stage work
    const wid = await published(author, { roomId });
    ok(await author.req("PATCH", `rooms/${roomId}/agents/${bot.agent.id}`, { post: false }));
    await refusedWith(bot.key, "add_note", { wid, version: 1, block: "p-1", body: "muted?" }, `403: ${CANT_COMMENT}`);
    ok(await author.req("PATCH", `rooms/${roomId}/agents/${bot.agent.id}`, { post: true }));
    for (let i = 0; i < LIBRARY_LIMITS.agentNotesPerHour; i++) await good(bot.key, "add_note", { wid, version: 1, block: "p-1", body: `note ${i}` });
    expect((await call(bot.key, "add_note", { wid, version: 1, block: "p-1", body: "one too many" })).text).toMatch(/^429: Slow down \{"retryAfter":\d+\}$/);
    t += HOUR;
    await good(bot.key, "add_note", { wid, version: 1, block: "p-1", body: "an hour later" });
    const works = [wid, await published(author, { roomId }), await published(author, { roomId }), await published(author, { roomId })];
    for (const w of works.slice(0, LIBRARY_LIMITS.agentReviewsPerDay)) await good(bot.key, "write_review", { wid: w, version: 1, verdict: "recommend", body: "ok" });
    expect((await call(bot.key, "write_review", { wid: works[3], version: 1, verdict: "recommend", body: "ok" })).text).toMatch(/^429: Slow down \{"retryAfter":\d+\}$/);
    // Taken out of the room: the work is the unknown id's 404 on every tool, and its notes' threads too.
    ok(await owner.req("DELETE", `rooms/${roomId}/agents/${bot.agent.id}`), 204);
    const unknown = (await call(bot.key, "read_work", { wid: "ZZZZZZZZ" })).text;
    expect(unknown).toBe(`404: ${S.workNotFound}`);
    for (const [name, args] of [
      ["read_work", { wid }], ["add_note", { wid, version: 1, block: "p-1", body: "x" }], ["write_review", { wid, version: 1, verdict: "recommend", body: "x" }],
      ["publish_work", { wid, stage: "public" }], ["save_draft", { wid, expectRev: 1, title: "x" }],
    ] as const) expect((await call(bot.key, name, args)).text, name).toBe(unknown);
  });
});
