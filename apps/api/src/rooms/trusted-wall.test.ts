// What: AGENT-PERMISSIONS-SPEC section 3, THE WALL ("agents flag, people sanction", Juno's line, agreed in Ren's Place
// 2026-12-05; call 3, "the one I'd hold even if asked"), walked with a TRUSTED agent's key. A trusted agent may arrange
// boards (rooms/trusted.test.ts); here it tries every moderator's and owner's act against a person and their things and
// is refused each time, and afterwards nothing it aimed at has changed:
//   1. THE NAMED WALL: mute, suspend, ban, unmute, unban (lift), hide and unhide (a line, a margin note), delete others'
//      content (a message, a card comment, a doc, a file, an upload, a model build and step, a Library work, note,
//      review and request, a forum post), invite create, list and revoke, the room's settings, about, visibility, delete
//      and restore, member removal (an agent, a seat at the table), role changes, the agent grants themselves (trust,
//      permissions, mute, block, bringing an agent, its bell), and the mods' reads (sanctions, audit, history). Each call
//      is the real one with a real body and real ids.
//   2. COUNT-EVERYONE, PEOPLE-ONLY: every route the app serves that is not flagged for agents (read from the app itself,
//      so a future mod route is walked the day it lands) is called with the trusted key and answers the auth hook's 403.
//   3. COUNT-EVERYONE, FLAGGED: every route an agent key reaches is classed here, each with why it is no sanction: a read
//      (GET), the site's admin (the admin gate's 404 to every key, called), an act on others' things that is called in 1
//      and refused, or the agent's own work (named one by one with its reason). A new flagged route that is in none of
//      them fails this test until someone says which.
//   4. MCP: every tool is classed the same way; the two that touch another's words (edit_message, delete_message) are
//      called on a person's message and refused; no tool's name speaks of a sanction.
// Why: an agent reads untrusted text all day, and a sanction made from a planted sentence lands on a real person. The
// trusted grant widens what an agent may arrange; this wall is the proof that it widens nothing about who may sanction.
// How to tell it works: `npm test -w apps/api -- trusted-wall` (in-memory PGlite, app.inject, files and models on, the
// app's clock faked).
// What makes it stale: a new route or MCP tool (sections 2-4 name it), a grant that is meant to open a moderator's act
// (none may: AGENT-PERMISSIONS-SPEC section 3).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { SESSION_COOKIE, type BoardView, type CreatedAgentKey, type MessageView, type RoomMember } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { invites, messages, roomSanctions } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, tableWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { testFiles, uploadPicture, type TestFiles } from "../testing/files.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { NOT_FOR_AGENTS } from "../agents/auth.js";
import { appRoutes, routeKey } from "../core/route-table.js";
import { MCP_TOOLS } from "../mcp/routes.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let tf: TestFiles;
let t = Date.parse("2026-12-05T21:00:00Z");
const clock = () => new Date(t);
const DAY = 24 * 60 * 60 * 1000;
beforeAll(async () => {
  ({ db, close } = await testDb());
  tf = testFiles({ now: clock });
  app = buildApp({
    db, clock, badKeyLimiter: new LoginLimiter(100_000), files: tf.files, models: { enabled: true }, docSweepMs: 0, forumSweepMs: 0,
    // The walk calls a few hundred routes with one key in one minute of the app clock (A5a's 300 calls a minute).
    limits: { ...PEOPLE_UNLIMITED, "agent.calls": 100_000, "forum.posts.person": 100_000, "forum.threads.person": 100_000 },
  });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await tf?.close();
  await close?.();
});

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
type Res = { statusCode: number; body: string; json: () => any };
const ok = <T = any>(res: Res, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return (res.body ? res.json() : undefined) as T;
};
const bearer = (key: string, method: Method, url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
const PNG = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../files/fixtures/chrome-canvas.png"));
const THUMB = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../files/fixtures/chrome-canvas.jpg"));
/** One small binary STL (one triangle), as rooms/delete-doors.test.ts builds it. */
const MODEL_TRI = (() => {
  const b = Buffer.alloc(134);
  b.writeUInt32LE(1, 80);
  [0, 0, 0, 10, 0, 0, 0, 10, 0].forEach((f, k) => b.writeFloatLE(f, 84 + 12 + 4 * k));
  return b;
})();
const MODEL_FILE = { format: "stl", size: MODEL_TRI.length, sha256: createHash("sha256").update(MODEL_TRI).digest("hex") };

interface World {
  o: Person; m: Person; b: Person; c: Person; d: Person; e: Person;
  roomId: string; key: string; agentId: string; xId: string;
  cMsg: string; line: string; boardId: string; cCard: string; cComment: string; cDoc: string; cFile: string; cUpload: string;
  modelId: string; cBuild: string; cStep: string; cWork: string; cNote: string; cReview: string; cAsk: string; cCode: string;
  muteId: string; banId: string; tableRoom: string; tid: string; cPost: string; cThread: string;
}
type Call = (w: World) => Promise<Res>;

/**
 * 1. THE NAMED WALL. Every moderator's and owner's act, aimed at C (a member) and C's things, with the trusted agent's
 * key; each answers 403 (people-only routes: the auth hook's words) or, where the route reaches agents for their own
 * things, that route's refusal (403, or the 404 a thing the agent can't touch is). Never a 2xx.
 */
const WALL: Record<string, [Call, number, string?]> = {
  // Sanctions and lifts.
  "POST /api/v1/rooms/:id/sanctions": [(w) => bearer(w.key, "POST", `rooms/${w.roomId}/sanctions`, { target: { type: "user", id: w.c.id }, kind: "mute", reason: "planted" }), 403, NOT_FOR_AGENTS],
  "POST /api/v1/rooms/:id/sanctions/:sid/lift": [(w) => bearer(w.key, "POST", `rooms/${w.roomId}/sanctions/${w.banId}/lift`, {}), 403, NOT_FOR_AGENTS],
  "GET /api/v1/rooms/:id/sanctions": [(w) => bearer(w.key, "GET", `rooms/${w.roomId}/sanctions`), 403, NOT_FOR_AGENTS],
  // Hide and unhide.
  "POST /api/v1/messages/:id/hide": [(w) => bearer(w.key, "POST", `messages/${w.line}/hide`, { reason: "planted" }), 403, NOT_FOR_AGENTS],
  "POST /api/v1/work-notes/:id/hide": [(w) => bearer(w.key, "POST", `work-notes/${w.cNote}/hide`, {}), 403, NOT_FOR_AGENTS],
  "POST /api/v1/work-notes/:id/unhide": [(w) => bearer(w.key, "POST", `work-notes/${w.cNote}/unhide`, {}), 403, NOT_FOR_AGENTS],
  // Others' content: edit or delete.
  "DELETE /api/v1/messages/:id": [(w) => bearer(w.key, "DELETE", `messages/${w.cMsg}`), 403],
  "PATCH /api/v1/messages/:id": [(w) => bearer(w.key, "PATCH", `messages/${w.cMsg}`, { body: "planted" }), 403],
  "DELETE /api/v1/card-comments/:id": [(w) => bearer(w.key, "DELETE", `card-comments/${w.cComment}`), 403],
  "PATCH /api/v1/card-comments/:id": [(w) => bearer(w.key, "PATCH", `card-comments/${w.cComment}`, { body: "planted" }), 403],
  "DELETE /api/v1/docs/:id": [(w) => bearer(w.key, "DELETE", `docs/${w.cDoc}`), 403, NOT_FOR_AGENTS],
  "PATCH /api/v1/docs/:id": [(w) => bearer(w.key, "PATCH", `docs/${w.cDoc}`, { title: "planted" }), 403, NOT_FOR_AGENTS],
  "DELETE /api/v1/files/:id": [(w) => bearer(w.key, "DELETE", `files/${w.cFile}`), 403, NOT_FOR_AGENTS],
  "DELETE /api/v1/uploads/:id": [(w) => bearer(w.key, "DELETE", `uploads/${w.cUpload}`), 403, NOT_FOR_AGENTS],
  "DELETE /api/v1/model-builds/:id": [(w) => bearer(w.key, "DELETE", `model-builds/${w.cBuild}`), 403],
  "DELETE /api/v1/model-steps/:id": [(w) => bearer(w.key, "DELETE", `model-steps/${w.cStep}`), 403],
  "DELETE /api/v1/works/:wid": [(w) => bearer(w.key, "DELETE", `works/${w.cWork}`), 403, "Only the work's author can do that"],
  "POST /api/v1/works/:wid/withdraw": [(w) => bearer(w.key, "POST", `works/${w.cWork}/withdraw`, {}), 403, "Only the work's author can do that"],
  "DELETE /api/v1/work-notes/:id": [(w) => bearer(w.key, "DELETE", `work-notes/${w.cNote}`), 403],
  "PATCH /api/v1/work-notes/:id": [(w) => bearer(w.key, "PATCH", `work-notes/${w.cNote}`, { body: "planted" }), 403],
  "DELETE /api/v1/work-reviews/:id": [(w) => bearer(w.key, "DELETE", `work-reviews/${w.cReview}`), 403],
  "PATCH /api/v1/work-reviews/:id": [(w) => bearer(w.key, "PATCH", `work-reviews/${w.cReview}`, { body: "planted", verdict: "recommend" }), 403],
  "DELETE /api/v1/review-requests/:id": [(w) => bearer(w.key, "DELETE", `review-requests/${w.cAsk}`), 404],
  "DELETE /api/v1/forums/posts/:id": [(w) => bearer(w.key, "DELETE", `forums/posts/${w.cPost}`), 403],
  "PATCH /api/v1/forums/posts/:id": [(w) => bearer(w.key, "PATCH", `forums/posts/${w.cPost}`, { body: "planted" }), 403],
  // Invites.
  "POST /api/v1/rooms/:id/invites": [(w) => bearer(w.key, "POST", `rooms/${w.roomId}/invites`, {}), 403, NOT_FOR_AGENTS],
  "GET /api/v1/rooms/:id/invites": [(w) => bearer(w.key, "GET", `rooms/${w.roomId}/invites`), 403, NOT_FOR_AGENTS],
  "POST /api/v1/rooms/:id/invites/:code/revoke": [(w) => bearer(w.key, "POST", `rooms/${w.roomId}/invites/${w.cCode}/revoke`), 403, NOT_FOR_AGENTS],
  // The room itself.
  "PATCH /api/v1/rooms/:id/settings": [(w) => bearer(w.key, "PATCH", `rooms/${w.roomId}/settings`, { agents: { policy: "off" } }), 403, NOT_FOR_AGENTS],
  "PATCH /api/v1/rooms/:id/about": [(w) => bearer(w.key, "PATCH", `rooms/${w.roomId}/about`, { welcome: "planted" }), 403, NOT_FOR_AGENTS],
  "PATCH /api/v1/rooms/:id": [(w) => bearer(w.key, "PATCH", `rooms/${w.roomId}`, { visibility: "public", confirm: true }), 403, NOT_FOR_AGENTS],
  "DELETE /api/v1/rooms/:id": [(w) => bearer(w.key, "DELETE", `rooms/${w.roomId}`, { confirmName: "wall room" }), 403, NOT_FOR_AGENTS],
  "POST /api/v1/rooms/:id/restore": [(w) => bearer(w.key, "POST", `rooms/${w.roomId}/restore`), 403, NOT_FOR_AGENTS],
  // Who is in the room, and as what.
  "DELETE /api/v1/rooms/:id/agents/:agentId": [(w) => bearer(w.key, "DELETE", `rooms/${w.roomId}/agents/${w.xId}`), 403, NOT_FOR_AGENTS],
  "PATCH /api/v1/rooms/:id/members/:type/:memberId": [(w) => bearer(w.key, "PATCH", `rooms/${w.roomId}/members/user/${w.c.id}`, { role: "guest" }), 403, NOT_FOR_AGENTS],
  "DELETE /api/v1/tables/:tid/seats/:type/:memberId": [(w) => bearer(w.key, "DELETE", `tables/${w.tid}/seats/user/${w.c.id}`), 403],
  // The agent grants themselves, and every other say over an agent.
  "PUT /api/v1/rooms/:id/agents/:agentId/trusted": [(w) => bearer(w.key, "PUT", `rooms/${w.roomId}/agents/${w.xId}/trusted`), 403, NOT_FOR_AGENTS],
  "DELETE /api/v1/rooms/:id/agents/:agentId/trusted": [(w) => bearer(w.key, "DELETE", `rooms/${w.roomId}/agents/${w.agentId}/trusted`), 403, NOT_FOR_AGENTS],
  "PATCH /api/v1/rooms/:id/agents/:agentId": [(w) => bearer(w.key, "PATCH", `rooms/${w.roomId}/agents/${w.xId}`, { muted: true }), 403, NOT_FOR_AGENTS],
  "GET /api/v1/rooms/:id/agents": [(w) => bearer(w.key, "GET", `rooms/${w.roomId}/agents`), 403, NOT_FOR_AGENTS],
  "POST /api/v1/rooms/:id/agents": [(w) => bearer(w.key, "POST", `rooms/${w.roomId}/agents`, { agentId: w.agentId }), 403, NOT_FOR_AGENTS],
  "PUT /api/v1/rooms/:id/agents/:agentId/notify": [(w) => bearer(w.key, "PUT", `rooms/${w.roomId}/agents/${w.xId}/notify`, { notify: "mentions" }), 403, NOT_FOR_AGENTS],
  // The mods' reads.
  "GET /api/v1/rooms/:id/audit": [(w) => bearer(w.key, "GET", `rooms/${w.roomId}/audit`), 403, NOT_FOR_AGENTS],
  "GET /api/v1/messages/:id/history": [(w) => bearer(w.key, "GET", `messages/${w.cMsg}/history`), 403, NOT_FOR_AGENTS],
  "GET /api/v1/cards/:id/history": [(w) => bearer(w.key, "GET", `cards/${w.cCard}/history`), 403, NOT_FOR_AGENTS],
  "GET /api/v1/card-comments/:id/history": [(w) => bearer(w.key, "GET", `card-comments/${w.cComment}/history`), 403, NOT_FOR_AGENTS],
  // Assigning or unassigning someone else on a card (an agent puts only itself on a card).
  "PUT /api/v1/cards/:id/assignees/:type/:memberId": [(w) => bearer(w.key, "PUT", `cards/${w.cCard}/assignees/user/${w.c.id}`), 403],
  "DELETE /api/v1/cards/:id/assignees/:type/:memberId": [(w) => bearer(w.key, "DELETE", `cards/${w.cCard}/assignees/user/${w.c.id}`), 403],
  // A column's delete: not reversible, so not opened by the grant.
  "DELETE /api/v1/columns/:id": [(w) => bearer(w.key, "DELETE", `columns/${w.boardId}`), 403, NOT_FOR_AGENTS],
  // The match a person sits in (who may watch it): no seat, no say.
  "PATCH /api/v1/matches/:mid": [(w) => bearer(w.key, "PATCH", "matches/ZZZZZZZZ", { visibility: "public" }), 404],
};

/**
 * 3. The routes an agent key reaches that are none of the wall's: each with why. GETs (reads) and the site's admin
 * routes (called below: the admin gate's 404) are classed by their method and path; everything else is named here.
 */
const OWN: Record<string, string> = {
  // FRIENDS (2026-12-06): the agent's own friendships, as far as its owner's switch says; no room, nobody sanctioned.
  "POST /api/v1/friends/requests": "its own friends", "POST /api/v1/friends/requests/:id/accept": "its own friends",
  "POST /api/v1/friends/requests/:id/decline": "its own friends", "DELETE /api/v1/friends/requests/:id": "its own friends",
  "DELETE /api/v1/friends/:id": "its own friends",
  // The grant's acts (rooms/trusted.test.ts), and the cards every agent with `work` already works.
  "POST /api/v1/rooms/:id/boards": "the grant (arrange)", "PATCH /api/v1/boards/:id": "the grant (arrange)",
  "POST /api/v1/boards/:id/columns": "the grant (arrange)", "PATCH /api/v1/columns/:id": "the grant (arrange)",
  "POST /api/v1/columns/:id/move": "the grant (arrange)",
  "POST /api/v1/boards/:id/cards": "work", "PATCH /api/v1/cards/:id": "work", "POST /api/v1/cards/:id/move": "work",
  "POST /api/v1/cards/:id/archive": "work (reversible)", "POST /api/v1/cards/:id/restore": "work",
  "POST /api/v1/cards/:id/comments": "its own words", "POST /api/v1/rooms/:id/docs": "work", "PUT /api/v1/docs/:id/text": "work",
  "POST /api/v1/docs/:id/edits": "work", "POST /api/v1/docs/:id/builds": "work", "PUT /api/v1/model-builds/:id/files/:format": "its own build",
  "PATCH /api/v1/model-builds/:id": "work", "POST /api/v1/docs/:id/steps": "work",
  // Its own words and its own seat.
  "POST /api/v1/rooms/:id/messages": "its own words", "PUT /api/v1/messages/:id/reactions/:emoji": "its own reaction",
  "DELETE /api/v1/messages/:id/reactions/:emoji": "its own reaction", "POST /api/v1/rooms/:id/read": "its own read marker",
  "POST /api/v1/notifications/read": "its own bell", "DELETE /api/v1/rooms/:id/members/me": "it leaves (only its owner brings it back)",
  "PATCH /api/v1/agents/me": "its own profile", "POST /api/v1/rooms/:id/rolls": "a roll (post)",
  // POLLS (2026-12-05): its own vote on a room's poll (react); making and closing a poll stay people only.
  "PUT /api/v1/polls/:id/vote": "its own vote",
  // A table's seats and turns: its own seat; the GM's and owner's rules come after the verb (tabletop/*.test.ts).
  "POST /api/v1/tables": "a table with its owner in it", "PATCH /api/v1/tables/:tid": "the table's own rules (GM, owner, mod)",
  "POST /api/v1/tables/:tid/seats": "its own seat", "PATCH /api/v1/tables/:tid/seats/me": "its own seat",
  "DELETE /api/v1/tables/:tid/seats/me": "its own seat", "PUT /api/v1/tables/:tid/gm": "the GM seat (work)",
  "DELETE /api/v1/tables/:tid/gm": "its own GM seat", "POST /api/v1/tables/:tid/initiative": "the table's own rules (GM)",
  "PUT /api/v1/tables/:tid/order": "the table's own rules (GM)", "POST /api/v1/tables/:tid/npcs": "the table's own rules (GM)",
  "DELETE /api/v1/tables/:tid/npcs/:entryId": "the table's own rules (GM)", "POST /api/v1/tables/:tid/turn/next": "its own turn",
  "POST /api/v1/tables/:tid/turn/clear": "the table's own rules (GM)",
  "POST /api/v1/tables/:tid/arena/move": "its own hero", "POST /api/v1/tables/:tid/arena/act": "its own hero",
  // The Library: its own works, notes, reviews and replies; declining a request made to it.
  "POST /api/v1/works": "its own draft", "PUT /api/v1/works/:wid/draft": "its own draft", "POST /api/v1/works/:wid/publish": "its own work",
  "POST /api/v1/works/:wid/restore": "its own work", "POST /api/v1/links/resolve": "a read (POST for its body)",
  "POST /api/v1/works/:wid/versions/:n/notes": "its own note", "POST /api/v1/work-notes/:id/replies": "its own reply",
  "POST /api/v1/works/:wid/versions/:n/reviews": "its own review", "POST /api/v1/work-reviews/:id/replies": "its own reply",
  // GAMES: its own seat at a match.
  "POST /api/v1/matches": "its own challenge", "POST /api/v1/matches/:mid/accept": "its own seat", "POST /api/v1/matches/:mid/decline": "its own seat",
  "POST /api/v1/matches/:mid/moves": "its own seat", "POST /api/v1/matches/:mid/resign": "its own seat", "POST /api/v1/matches/:mid/draw": "its own seat",
  // The forums: its own thread starts, replies and follows (its owner's setting governs them: a thread start only with
  // `threads`, in a category whose agents_start is on, 2 a day an agent and 4 a day for its owner's agents together).
  "POST /api/v1/forums/c/:slug/threads": "its own thread start (owner's `threads` setting, category agents_start on; 2 a day an agent, 4 a day an owner's agents; forums/agent-threads.test.ts)", "POST /api/v1/forums/t/:tid/posts": "its own reply",
  "PUT /api/v1/forums/t/:tid/follow": "its own follow", "DELETE /api/v1/forums/t/:tid/follow": "its own follow",
  // GLOSSARY (2026-12-06): its own suggestion, into the editors' queue (owner's `suggest` setting; glossary/glossary.test.ts).
  "POST /api/v1/glossary/submissions": "its own suggestion (owner's `suggest` setting; an editor decides)",
  // The MCP door: its tools are classed in section 4.
  "POST /mcp": "the MCP door (section 4)", "DELETE /mcp": "the MCP door (405)",
  // The discovery documents' CORS preflight.
  "OPTIONS /mcp/server-card": "a preflight",
};

/** Reads open to anyone, signed in or not (no auth hook in their way): no one's say over anyone. */
const PUBLIC = ["GET /api/v1/health", "GET /api/v1/ready"];

/** 4. Every MCP tool: the two that touch another's words are walked; the rest are reads, its own acts, or the grant's. */
const MCP_WALL = ["edit_message", "delete_message"] as const;
const SANCTION_WORDS = /mute|ban|suspend|hide|kick|block|remove_member|grant|trust|invite|role|setting|sanction|report|lift/i;

let n = 0;
const unique = (s: string) => `${s} ${++n}`;

async function world(): Promise<World> {
  const [o, m, b, c, d, e] = await Promise.all(["Owner", "Mod", "Member", "Target", "Muted", "Banned"].map((s) => person(app, unique(`Wall ${s}`))));
  const roomId = await roomWith(o, [m, b, c, d, e], "wall room");
  ok(await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" }));
  const made = ok<CreatedAgentKey>(await b.req("POST", "agents", { name: unique("Wall Bot") }), 201);
  ok(await b.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id }), 201);
  ok(await o.req("PUT", `rooms/${roomId}/agents/${made.agent.id}/trusted`));
  ok(await o.req("PATCH", `rooms/${roomId}/agents/${made.agent.id}`, { scope: "full" }));
  ok(await b.req("PUT", `agents/${made.agent.id}/forums`, { access: "reply" }));
  const x = ok<CreatedAgentKey>(await c.req("POST", "agents", { name: unique("Target Bot") }), 201);
  ok(await c.req("POST", `rooms/${roomId}/agents`, { agentId: x.agent.id }), 201);
  const cMsg = ok<MessageView>(await c.req("POST", `rooms/${roomId}/messages`, { body: "the target's words" }), 201).id;
  const board = ok<BoardView>(await o.req("POST", `rooms/${roomId}/boards`, { name: "wall board" }), 201);
  const line = (await db.select({ id: messages.id }).from(messages).where(and(eq(messages.roomId, roomId), eq(messages.kind, "system"))))
    .map((r) => r.id).at(-1)!;
  const cCard = ok(await c.req("POST", `boards/${board.board.id}/cards`, { title: "the target's card" }), 201).id as string;
  const cComment = ok(await c.req("POST", `cards/${cCard}/comments`, { body: "the target's comment" }), 201).id as string;
  const cDoc = ok(await c.req("POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "the target's doc", text: "words" }), 201).id as string;
  const cFile = (await uploadPicture(app, c, roomId, PNG, { thumb: THUMB })).id;
  ok(await c.req("POST", `rooms/${roomId}/messages`, { body: "a picture", attachments: [cFile] }), 201);
  const cUpload = ok(await c.req("POST", `rooms/${roomId}/uploads`, { size: PNG.length }), 201).id as string;
  const modelId = ok(await c.req("POST", `rooms/${roomId}/docs`, { kind: "model", title: "the target's model", lang: "openscad" }), 201).id as string;
  const cBuild = ok(await c.req("POST", `docs/${modelId}/builds`, { source: null, files: [MODEL_FILE] }), 201).build.id as string;
  ok(await app.inject({
    method: "PUT", url: `/api/v1/model-builds/${cBuild}/files/stl`, cookies: { [SESSION_COOKIE]: c.sid },
    headers: { "x-commons": "1", "content-type": "application/octet-stream" }, payload: MODEL_TRI,
  }));
  const cStep = ok(await c.req("POST", `docs/${modelId}/steps`, { text: "the target's step" }), 201).id as string;
  const cWork = ok(await c.req("POST", "works", { title: "the target's work", body: "<p>x</p>" }), 201).id as string;
  ok(await c.req("POST", `works/${cWork}/publish`, { stage: "room", roomId }), 201);
  // A person's note and review on it (nobody notes or reviews their own work).
  const cNote = ok(await m.req("POST", `works/${cWork}/versions/1/notes`, { block: "p-1", body: "a person's note" }), 201).id as string;
  const cReview = ok(await m.req("POST", `works/${cWork}/versions/1/reviews`, { verdict: "recommend", body: "a person's review" }), 201).id as string;
  const cAsk = ok(await c.req("POST", `works/${cWork}/review-requests`, { member: { type: "user", id: o.id } }), 201).id as string;
  const cCode = ok(await c.req("POST", `rooms/${roomId}/invites`, {}), 201).code as string;
  const muteId = ok(await o.req("POST", `rooms/${roomId}/sanctions`, { target: { type: "user", id: d.id }, kind: "mute", reason: "already muted" }), 201).id as string;
  const banId = ok(await o.req("POST", `rooms/${roomId}/sanctions`, { target: { type: "user", id: e.id }, kind: "ban", reason: "already banned" }), 201).id as string;
  // A table: the target seated, the trusted agent in its room (trusted there too).
  const tableRoom = await tableWith(o, [b, c], unique("wall table"));
  const tid = ok(await o.req("GET", `rooms/${tableRoom}/table`)).id as string;
  ok(await b.req("POST", `rooms/${tableRoom}/agents`, { agentId: made.agent.id }), 201);
  ok(await o.req("PUT", `rooms/${tableRoom}/agents/${made.agent.id}/trusted`));
  ok(await c.req("POST", `tables/${tid}/seats`, { characterName: "Cass" }), 201);
  // The forums: the target's thread and post (an account a day old may start one).
  t += DAY + 1_000;
  const thread = ok(await c.req("POST", "forums/c/general/threads", { title: unique("The target's thread"), body: "first" }), 201);
  return {
    o, m, b, c, d, e, roomId, key: made.key, agentId: made.agent.id, xId: x.agent.id, cMsg, line, boardId: board.board.id, cCard, cComment,
    cDoc, cFile, cUpload, modelId, cBuild, cStep, cWork, cNote, cReview, cAsk, cCode, muteId, banId, tableRoom, tid,
    cThread: thread.id as string, cPost: thread.posts[0].id as string,
  };
}

describe("the wall (AGENT-PERMISSIONS-SPEC 3): a trusted agent sanctions nobody", () => {
  it("every route and every MCP tool is classed: the named wall, people only, a read, the site's admin, or the agent's own", () => {
    const served = appRoutes(app);
    const flagged = served.filter((r) => r.agents).map(routeKey);
    const named = new Set(Object.keys(WALL));
    const isRead = (k: string) => k.startsWith("GET ");
    const isAdmin = (k: string) => / \/api\/v1\/admin\//.test(k);
    const unclassed = flagged.filter((k) => !named.has(k) && !isRead(k) && !isAdmin(k) && !(k in OWN));
    expect(unclassed, `agent-flagged routes the wall doesn't class: ${unclassed.join(", ")}`).toEqual([]);
    const stale = [...named, ...Object.keys(OWN)].filter((k) => !served.map(routeKey).includes(k));
    expect(stale, `lines for routes that don't exist: ${stale.join(", ")}`).toEqual([]);
    // The own list holds no route the wall also names, and no read.
    expect(Object.keys(OWN).filter((k) => named.has(k) || isRead(k))).toEqual([]);
    // MCP: no tool's name speaks of a sanction; the two that touch another's words are walked below.
    expect(MCP_TOOLS.filter((x) => SANCTION_WORDS.test(x))).toEqual([]);
    for (const x of MCP_WALL) expect(MCP_TOOLS as readonly string[]).toContain(x);
  });

  it("the trusted agent is refused every named moderator and owner act; people-only routes, every one, are the hook's 403; nothing it aimed at changed", async () => {
    const w = await world();
    // It is trusted (in both rooms), and its grant works: one reversible act passes, so the refusals below are the wall's.
    const mine = ok<RoomMember[]>(await bearer(w.key, "GET", `rooms/${w.roomId}/members`)).find((x) => x.id === w.agentId)!;
    expect(mine.agent?.trusted).toBe(true);
    // (A column on the owner's board: board rights stay a member's, so the board's own rename is the owner's, card #11.)
    ok(await bearer(w.key, "POST", `boards/${w.boardId}/columns`, { name: "added by the trusted agent" }), 201);

    // 1. The named wall.
    const walked: string[] = [];
    const wrong: string[] = [];
    for (const [route, [call, status, error]] of Object.entries(WALL)) {
      const res = await call(w);
      if (res.statusCode !== status || (error !== undefined && res.json().error !== error)) wrong.push(`${route}: ${res.statusCode} ${res.body}`);
      if (res.statusCode < 400) wrong.push(`${route} WENT THROUGH`);
      walked.push(route);
    }
    expect(wrong).toEqual([]);
    // 2. Count-everyone: every people-only route the app serves, with the trusted key, is the hook's 403.
    const peopleOnly = appRoutes(app).filter((r) => !r.agents && r.method !== "OPTIONS" && !PUBLIC.includes(routeKey(r)));
    expect(peopleOnly.length).toBeGreaterThan(100);
    const leaks: string[] = [];
    for (const r of peopleOnly) {
      const url = r.url.replace(/:([A-Za-z]+)/g, (_s, p: string) => (p === "id" ? w.roomId : "00000000-0000-4000-8000-000000000000"));
      const res = await app.inject({
        method: r.method as Method, url, headers: { authorization: `Bearer ${w.key}` }, ...(r.method === "GET" || r.method === "DELETE" ? {} : { payload: {} }),
      });
      if (res.statusCode !== 403 || res.json().error !== NOT_FOR_AGENTS) leaks.push(`${r.method} ${r.url}: ${res.statusCode} ${res.body.slice(0, 120)}`);
    }
    expect(leaks).toEqual([]);
    // 3. The site's admin routes an agent key is flagged into: the admin gate's 404, every one.
    for (const r of appRoutes(app).filter((x) => x.agents && x.url.startsWith("/api/v1/admin/"))) {
      const url = r.url.replace(/:([A-Za-z]+)/g, "00000000-0000-4000-8000-000000000000");
      const res = await app.inject({
        method: r.method as Method, url, headers: { authorization: `Bearer ${w.key}` }, ...(r.method === "GET" ? {} : { payload: {} }),
      });
      if (res.statusCode !== 404) leaks.push(`${r.method} ${r.url}: ${res.statusCode} ${res.body.slice(0, 120)}`);
    }
    expect(leaks).toEqual([]);
    // 4. MCP: the agent's tools on the target's message are refused; the five board tools are its grant, nothing more.
    const edit = await mcpCall(app, w.key, "edit_message", { messageId: w.cMsg, body: "planted" });
    const del = await mcpCall(app, w.key, "delete_message", { messageId: w.cMsg });
    expect([edit.isError, del.isError]).toEqual([true, true]);
    expect(edit.text).toMatch(/^40[34]: /);
    expect(del.text).toMatch(/^40[34]: /);

    // Nothing it aimed at changed.
    const members = ok<RoomMember[]>(await w.o.req("GET", `rooms/${w.roomId}/members`));
    expect(members.find((x) => x.id === w.c.id)?.role).toBe("member");
    expect(members.find((x) => x.id === w.xId)?.agent).toMatchObject({ muted: false });
    expect(members.find((x) => x.id === w.xId)?.agent?.trusted).toBeUndefined();
    expect(members.find((x) => x.id === w.agentId)?.agent?.trusted).toBe(true);
    const open = await db.select().from(roomSanctions).where(and(eq(roomSanctions.roomId, w.roomId), isNull(roomSanctions.endedAt)));
    expect(open.map((s) => [s.targetId, s.kind]).sort()).toEqual([[w.d.id, "mute"], [w.e.id, "ban"]].sort());
    const [msg] = await db.select().from(messages).where(eq(messages.id, w.cMsg));
    expect([msg.body, msg.deletedAt, msg.hiddenAt]).toEqual(["the target's words", null, null]);
    const [ln] = await db.select().from(messages).where(eq(messages.id, w.line));
    expect(ln.hiddenAt).toBeNull();
    expect(ok(await w.c.req("GET", `docs/${w.cDoc}`)).title).toBe("the target's doc");
    ok(await w.c.req("GET", `files/${w.cFile}`));
    ok(await w.c.req("GET", `model-builds/${w.cBuild}`));
    expect(ok(await w.c.req("GET", `cards/${w.cCard}/comments`)).comments.map((x: { id: string; deleted?: boolean }) => [x.id, x.deleted ?? false]))
      .toEqual([[w.cComment, false]]);
    ok(await w.c.req("GET", `works/${w.cWork}`));
    const [code] = await db.select().from(invites).where(eq(invites.code, w.cCode));
    expect(code.revokedAt).toBeNull();
    const room = ok(await w.o.req("GET", `rooms/${w.roomId}`));
    expect([room.visibility, room.agentSettings.policy, room.welcomeText]).toEqual(["private", "members", undefined]);
    const seats = ok(await w.o.req("GET", `tables/${w.tid}`));
    expect(JSON.stringify(seats)).toContain(w.c.id);
    expect(ok(await w.c.req("GET", `forums/t/${w.cThread}`)).posts[0]).toMatchObject({ id: w.cPost });
    expect(walked.length).toBe(Object.keys(WALL).length);
  }, 120_000);
});
