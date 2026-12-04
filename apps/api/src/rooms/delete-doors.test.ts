// What: every route the app registers, walked against one deleted room (PHASE1-SPEC S2 "Room delete": "the room does
// not exist for anyone through any door"). The routes are read from the app itself (an onRoute hook), and the test
// fails when a route has no line in DOORS below, so a route added later must say what it does with a deleted room.
// Why: a delete that left one read path open (an unread count, a message by id, an invite preview, an agent's key)
// would show a room its owner believes is gone. The rule lives in one place (a deleted room has no member rows: they
// wait in parked_room_members), and this walk is the proof that no route reaches around it.
// How to tell it works: `npm test -w apps/api`. Each room route is called by the owner, a member and (where flagged
// for agents) the agent that was in the room, and must answer exactly as for an unknown room; message routes as for
// an unknown message; invite codes say expired; lists leave the room out; the rest must not mention the room's id.
// What makes it stale: a new route (add its line to DOORS: the test says which one is missing), or a route removed
// (its line then fails as unknown).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RouteOptions } from "fastify";
import { eq } from "drizzle-orm";
import type { CreatedAgentKey, DeletedRoom, NotificationsPage, RoomSummary, SiteNumbers } from "@commons/shared";
import { users } from "../db/schema.js";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { mcpDoors } from "../testing/mcp.js"; // Phase 2 A6: POST, GET and DELETE /mcp (every tool, as the agent)
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FILES_SENTENCES, SESSION_COOKIE } from "@commons/shared";
import { testFiles, type TestFiles } from "../testing/files.js"; // UPLOADS-SPEC F1c: files on in this app
import { NOT_BUILT } from "../files/routes.js";
import { fileKeys } from "../files/store.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let tf: TestFiles;
const routes: string[] = [];
beforeAll(async () => {
  ({ db, close } = await testDb());
  tf = testFiles();
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), files: tf.files });
  app.addHook("onRoute", (r: RouteOptions) => {
    for (const m of [r.method].flat()) if (m !== "HEAD") routes.push(`${m} ${r.url}`);
  });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await tf?.close();
  await close?.();
});

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
interface World {
  o: Person; m: Person; p: Person; roomId: string; name: string; msgId: string; code: string;
  agentId: string; key: string; spareAgents: string[];
  /** PHASE3-SPEC B2a: a board in the room, and its columns, made before the delete. */
  boardId: string; columnIds: string[];
  /** PHASE3-SPEC B3a: a card on that board (its title and body carry DOOR_TEXT), made before the delete. */
  cardId: string;
  /** PHASE3-SPEC B6: a comment on that card (its text carries DOOR_TEXT; it names the agent by id), made before the delete. */
  commentId: string;
  /** PHASE3-SPEC D1b: a doc in the room (its title and text carry DOOR_TEXT), made before the delete. */
  docId: string;
  /** UPLOADS-SPEC F1c: the owner's upload in the room, its first 100 bytes in, made before the delete. */
  uploadId: string;
}
type Door = (w: World) => Promise<void>;

const ROOM_NOT_FOUND = { error: "Room not found" };
const MESSAGE_NOT_FOUND = { error: "Message not found" };
const INVITE_GONE = { error: "That invite has expired or been used up" };
/** In the deleted room's one message: no door may read it back (the bell's excerpt did, before the 2026-12-02 repair). */
const DOOR_TEXT = "DOORSECRET41";

function bearer(key: string, method: Method, u: string, payload?: unknown) {
  return app.inject({
    method, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}

/** A room route: the owner, a member and (when `agent`) the agent's key all get the unknown-room 404. */
const roomDoor = (method: Method, path: (w: World) => string, body?: (w: World) => unknown, agent = false): Door => async (w) => {
  for (const who of [w.o, w.p]) {
    const res = await who.req(method, path(w), body?.(w));
    expect(res.statusCode, `${method} ${path(w)} as ${who.name}: ${res.body}`).toBe(404);
    expect(res.json()).toEqual(ROOM_NOT_FOUND);
  }
  if (agent) {
    const res = await bearer(w.key, method, path(w), body?.(w));
    expect(res.statusCode, `${method} ${path(w)} as the agent: ${res.body}`).toBe(404);
    expect(res.json()).toEqual(ROOM_NOT_FOUND);
  }
};
/** A message route: the unknown-message 404 for the owner, the author's fellow member and (when flagged) the agent. */
const messageDoor = (method: Method, path: (w: World) => string, body?: (w: World) => unknown, agent = false): Door => async (w) => {
  for (const who of [w.o, w.p]) {
    const res = await who.req(method, path(w), body?.(w));
    expect(res.statusCode, `${method} ${path(w)} as ${who.name}: ${res.body}`).toBe(404);
    expect(res.json()).toEqual(MESSAGE_NOT_FOUND);
  }
  if (agent) {
    const res = await bearer(w.key, method, path(w), body?.(w));
    expect(res.statusCode, `${method} ${path(w)} as the agent`).toBe(404);
  }
};
/**
 * PHASE3-SPEC B2a: a board or column by its own id (not through room_members first: boards/service.ts checks
 * rooms.deleted_at itself). The owner and the member get the unknown-board (or column) 404; the agent reads as unknown
 * too, and its key is the auth hook's 403 on a write (people only).
 */
const unitDoor = (method: Method, path: (w: World) => string, error: string, body?: (w: World) => unknown): Door => async (w) => {
  for (const who of [w.o, w.p]) {
    const res = await who.req(method, path(w), body?.(w));
    expect(res.statusCode, `${method} ${path(w)} as ${who.name}: ${res.body}`).toBe(404);
    expect(res.json()).toEqual({ error });
  }
  const res = await bearer(w.key, method, path(w), body?.(w));
  expect(res.statusCode, `${method} ${path(w)} as the agent: ${res.body}`).toBe(method === "GET" ? 404 : 403);
};
/**
 * PHASE3-SPEC B3a: a card route (or a board's card list and create, `error` "Board not found"). Agent-flagged, so the
 * agent that was in the room reads its own 404 too; the people-only history is the auth hook's 403 for it.
 */
const cardDoor = (method: Method, path: (w: World) => string, error: string, body?: (w: World) => unknown, agent = true): Door => async (w) => {
  for (const who of [w.o, w.p]) {
    const res = await who.req(method, path(w), body?.(w));
    expect(res.statusCode, `${method} ${path(w)} as ${who.name}: ${res.body}`).toBe(404);
    expect(res.json()).toEqual({ error });
  }
  const res = await bearer(w.key, method, path(w), body?.(w));
  expect(res.statusCode, `${method} ${path(w)} as the agent: ${res.body}`).toBe(agent ? 404 : 403);
  expect(res.body).not.toContain(DOOR_TEXT);
};
/** A route with no room in it: it works as before and its answer never names the deleted room. */
const noRoom = (call: (w: World) => Promise<{ statusCode: number; body: string }>, status: number | number[]): Door => async (w) => {
  const res = await call(w);
  expect([status].flat(), res.body).toContain(res.statusCode);
  expect(res.body).not.toContain(w.roomId);
  expect(res.body).not.toContain(w.msgId);
  expect(res.body).not.toContain(DOOR_TEXT);
};

/**
 * UPLOADS-SPEC F1c: an upload route by the upload's id (the owner's, its first piece in before the delete). The owner
 * and the member get the unknown-upload 404; the agent the hook's 403 (people only). The binary routes are sent bytes (a
 * JSON body is the gate's 415 before anything is looked up). After the walk the owner restores the room and the same
 * upload answers 200 again and completes with its bytes (the end of "none reaches the deleted room").
 */
const uploadDoor = (method: Method, path: (w: World) => string, opts: { binary?: boolean; body?: unknown } = {}): Door => async (w) => {
  for (const who of [w.o, w.p]) {
    const res = opts.binary
      ? await app.inject({
        method, url: `/api/v1/${path(w)}`, cookies: { [SESSION_COOKIE]: who.sid },
        headers: { "x-commons": "1", "content-type": "application/octet-stream" }, payload: Buffer.alloc(16, 1),
      })
      : await who.req(method, path(w), opts.body);
    expect(res.statusCode, `${method} ${path(w)} as ${who.name}: ${res.body}`).toBe(404);
    expect(res.json()).toEqual({ error: FILES_SENTENCES.uploadNotFound });
  }
  const res = await bearer(w.key, method, path(w));
  expect(res.statusCode, `${method} ${path(w)} as the agent: ${res.body}`).toBe(403);
  expect(res.body).not.toContain(w.roomId);
};
/**
 * UPLOADS-SPEC F1d-F1e's routes while not built (files are on in this app): 501 to people whatever the path names, the
 * hook's 403 to the agent, and the admin gate's 404 on the admin's to all three. F1d and F1e replace these lines with
 * real doors (fileDoor) when they build each route.
 */
const filesNotBuiltDoor = (method: Method, path: (w: World) => string, admin = false): Door => async (w) => {
  for (const who of [w.o, w.p]) {
    const res = await who.req(method, path(w), method === "GET" || method === "DELETE" ? undefined : {});
    expect(res.statusCode, `${method} ${path(w)} as ${who.name}: ${res.body}`).toBe(admin ? 404 : 501);
    expect(res.json()).toEqual({ error: admin ? "Not found" : NOT_BUILT });
  }
  const res = await bearer(w.key, method, path(w));
  expect(res.statusCode, `${method} ${path(w)} as the agent: ${res.body}`).toBe(admin ? 404 : 403);
  expect(res.body).not.toContain(w.roomId);
};
const NO_FILE = "00000000-0000-4000-8000-0000000000f1";
const PNG = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../files/fixtures/chrome-canvas.png"));
const pieceOf = (p: Person, uploadId: string, offset: number, bytes: Buffer) => app.inject({
  method: "PUT", url: `/api/v1/uploads/${uploadId}/bytes?offset=${offset}`, cookies: { [SESSION_COOKIE]: p.sid },
  headers: { "x-commons": "1", "content-type": "application/octet-stream" }, payload: bytes,
});

/**
 * MODEL-DOCS-SPEC CAD1a: a model route while models are off (this app is built without `models`): the owner, the member
 * and the agent (every model route is flagged for agents) all get the edge's 404 `Not found`, the deleted room's doc
 * included, and nothing names the room. CAD1c replaces these lines with real doors (the doc's or the build's 404) when it
 * builds each route and this app gains `models: {enabled: true}`.
 */
const modelsOffDoor = (method: Method, path: (w: World) => string): Door => async (w) => {
  for (const who of [w.o, w.p]) {
    const res = await who.req(method, path(w), method === "GET" || method === "DELETE" ? undefined : {});
    expect(res.statusCode, `${method} ${path(w)} as ${who.name}: ${res.body}`).toBe(404);
    expect(res.json()).toEqual({ error: "Not found" });
  }
  const res = await bearer(w.key, method, path(w));
  expect(res.statusCode, `${method} ${path(w)} as the agent: ${res.body}`).toBe(404);
  expect(res.json()).toEqual({ error: "Not found" });
  expect(res.body).not.toContain(w.roomId);
};
const NO_BUILD = "00000000-0000-4000-8000-0000000000b1";

const DOORS: Record<string, Door> = {
  // ---- rooms (requireMember: no member row, no room)
  "GET /api/v1/rooms/:id": roomDoor("GET", (w) => `rooms/${w.roomId}`, undefined, true),
  "GET /api/v1/rooms/:id/members": roomDoor("GET", (w) => `rooms/${w.roomId}/members`, undefined, true),
  "POST /api/v1/rooms/:id/invites": roomDoor("POST", (w) => `rooms/${w.roomId}/invites`, () => ({})),
  "DELETE /api/v1/rooms/:id/members/me": roomDoor("DELETE", (w) => `rooms/${w.roomId}/members/me`, undefined, true),
  "PATCH /api/v1/rooms/:id/members/:type/:memberId": roomDoor("PATCH", (w) => `rooms/${w.roomId}/members/user/${w.m.id}`, () => ({ role: "member" })),
  "PATCH /api/v1/rooms/:id/settings": roomDoor("PATCH", (w) => `rooms/${w.roomId}/settings`, () => ({ agents: { policy: "members" } })),
  "GET /api/v1/rooms/:id/agents": roomDoor("GET", (w) => `rooms/${w.roomId}/agents`),
  "POST /api/v1/rooms/:id/agents": roomDoor("POST", (w) => `rooms/${w.roomId}/agents`, (w) => ({ agentId: w.agentId })),
  "PATCH /api/v1/rooms/:id/agents/:agentId": roomDoor("PATCH", (w) => `rooms/${w.roomId}/agents/${w.agentId}`, () => ({ post: false })),
  "DELETE /api/v1/rooms/:id/agents/:agentId": roomDoor("DELETE", (w) => `rooms/${w.roomId}/agents/${w.agentId}`),
  "GET /api/v1/rooms/:id/messages": roomDoor("GET", (w) => `rooms/${w.roomId}/messages`, undefined, true),
  "POST /api/v1/rooms/:id/messages": roomDoor("POST", (w) => `rooms/${w.roomId}/messages`, () => ({ body: "anyone there?" }), true),
  "POST /api/v1/rooms/:id/read": roomDoor("POST", (w) => `rooms/${w.roomId}/read`, (w) => ({ messageId: w.msgId }), true),
  "GET /api/v1/rooms/:id/audit": roomDoor("GET", (w) => `rooms/${w.roomId}/audit`),
  "DELETE /api/v1/rooms/:id": roomDoor("DELETE", (w) => `rooms/${w.roomId}`, (w) => ({ confirmName: w.name })),
  // Public rooms (2026-12-02, rooms/public.ts): the room was public when it was deleted. The switch is a room route;
  // joining is the unknown-room 404 for its old members and a stranger alike (no member row: the delete parked it).
  "PATCH /api/v1/rooms/:id": roomDoor("PATCH", (w) => `rooms/${w.roomId}`, () => ({ visibility: "private" })),
  "POST /api/v1/rooms/:id/join": async (w) => {
    await roomDoor("POST", (x) => `rooms/${x.roomId}/join`)(w);
    const res = await (await person(app)).req("POST", `rooms/${w.roomId}/join`);
    expect(res.statusCode, res.body).toBe(404);
    expect(res.json()).toEqual(ROOM_NOT_FOUND);
    expect((await bearer(w.key, "POST", `rooms/${w.roomId}/join`)).statusCode).toBe(403); // people only
  },
  // The one door that is meant to work: the owner at deletion restores (rooms/delete.test.ts). Anyone else: 404.
  "POST /api/v1/rooms/:id/restore": async (w) => {
    const res = await w.p.req("POST", `rooms/${w.roomId}/restore`);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual(ROOM_NOT_FOUND);
    expect((await bearer(w.key, "POST", `rooms/${w.roomId}/restore`)).statusCode).toBe(403);
  },
  // ---- messages by id (a join on my membership of the message's room)
  "PATCH /api/v1/messages/:id": messageDoor("PATCH", (w) => `messages/${w.msgId}`, () => ({ body: "edited after the end" }), true),
  "DELETE /api/v1/messages/:id": messageDoor("DELETE", (w) => `messages/${w.msgId}`, undefined, true),
  "PUT /api/v1/messages/:id/reactions/:emoji": messageDoor("PUT", (w) => `messages/${w.msgId}/reactions/%F0%9F%91%8D`, undefined, true),
  "DELETE /api/v1/messages/:id/reactions/:emoji": messageDoor("DELETE", (w) => `messages/${w.msgId}/reactions/%F0%9F%91%8D`, undefined, true),
  "GET /api/v1/messages/:id/history": messageDoor("GET", (w) => `messages/${w.msgId}/history`),
  // PHASE3-SPEC B1: hiding a system line (people only: the agent's key is the hook's 403 before anything is looked up).
  "POST /api/v1/messages/:id/hide": async (w) => {
    await messageDoor("POST", (x) => `messages/${x.msgId}/hide`, () => ({ reason: "after the end" }))(w);
    expect((await bearer(w.key, "POST", `messages/${w.msgId}/hide`, { reason: "after the end" })).statusCode).toBe(403);
  },
  // ---- PHASE3-SPEC B2a: boards and columns
  "GET /api/v1/rooms/:id/boards": roomDoor("GET", (w) => `rooms/${w.roomId}/boards`, undefined, true),
  "POST /api/v1/rooms/:id/boards": async (w) => {
    await roomDoor("POST", (x) => `rooms/${x.roomId}/boards`, () => ({ name: "after the end" }))(w);
    // TEMPLATES-SPEC T1: the same 404 with a template (a known key and an unknown one: the room answers first).
    await roomDoor("POST", (x) => `rooms/${x.roomId}/boards`, () => ({ name: "after the end", template: "plan-a-build" }))(w);
    await roomDoor("POST", (x) => `rooms/${x.roomId}/boards`, () => ({ name: "after the end", template: "nope" }))(w);
    expect((await bearer(w.key, "POST", `rooms/${w.roomId}/boards`, { name: "after the end" })).statusCode).toBe(403);
  },
  "GET /api/v1/boards/:id": unitDoor("GET", (w) => `boards/${w.boardId}`, "Board not found"),
  "PATCH /api/v1/boards/:id": unitDoor("PATCH", (w) => `boards/${w.boardId}`, "Board not found", () => ({ name: "after the end" })),
  "POST /api/v1/boards/:id/columns": unitDoor("POST", (w) => `boards/${w.boardId}/columns`, "Board not found", () => ({ name: "late" })),
  "PATCH /api/v1/columns/:id": unitDoor("PATCH", (w) => `columns/${w.columnIds[0]}`, "Column not found", () => ({ name: "late" })),
  "POST /api/v1/columns/:id/move": unitDoor("POST", (w) => `columns/${w.columnIds[0]}/move`, "Column not found", (w) => ({ after: w.columnIds[2] })),
  "DELETE /api/v1/columns/:id": unitDoor("DELETE", (w) => `columns/${w.columnIds[0]}`, "Column not found"),
  // ---- PHASE3-SPEC B3a: cards (agent-flagged: the agent gets the same 404; history is people only)
  "POST /api/v1/boards/:id/cards": cardDoor("POST", (w) => `boards/${w.boardId}/cards`, "Board not found", () => ({ title: "after the end" })),
  "GET /api/v1/boards/:id/cards": cardDoor("GET", (w) => `boards/${w.boardId}/cards?archived=1`, "Board not found"),
  "GET /api/v1/cards/:id": cardDoor("GET", (w) => `cards/${w.cardId}`, "Card not found"),
  "PATCH /api/v1/cards/:id": cardDoor("PATCH", (w) => `cards/${w.cardId}`, "Card not found", () => ({ version: 1, title: "after the end" })),
  "POST /api/v1/cards/:id/move": cardDoor("POST", (w) => `cards/${w.cardId}/move`, "Card not found", (w) => ({ columnId: w.columnIds[1] })), // B4a
  "POST /api/v1/cards/:id/archive": cardDoor("POST", (w) => `cards/${w.cardId}/archive`, "Card not found"),
  "POST /api/v1/cards/:id/restore": cardDoor("POST", (w) => `cards/${w.cardId}/restore`, "Card not found"),
  "GET /api/v1/cards/:id/activity": cardDoor("GET", (w) => `cards/${w.cardId}/activity`, "Card not found"),
  "GET /api/v1/cards/:id/history": cardDoor("GET", (w) => `cards/${w.cardId}/history`, "Card not found", undefined, false),
  // ---- PHASE3-SPEC B5: assignees (the member and the agent were assigned to the card before the delete)
  "PUT /api/v1/cards/:id/assignees/:type/:memberId": cardDoor("PUT", (w) => `cards/${w.cardId}/assignees/user/${w.p.id}`, "Card not found"),
  "DELETE /api/v1/cards/:id/assignees/:type/:memberId": cardDoor("DELETE", (w) => `cards/${w.cardId}/assignees/user/${w.p.id}`, "Card not found"),
  // ---- PHASE3-SPEC B6: comments (the comment was posted, naming the agent, before the delete; history is people only)
  "GET /api/v1/cards/:id/comments": cardDoor("GET", (w) => `cards/${w.cardId}/comments`, "Card not found"),
  "POST /api/v1/cards/:id/comments": cardDoor("POST", (w) => `cards/${w.cardId}/comments`, "Card not found", () => ({ body: "after the end" })),
  "PATCH /api/v1/card-comments/:id": cardDoor("PATCH", (w) => `card-comments/${w.commentId}`, "Comment not found", () => ({ body: "after the end" })),
  "DELETE /api/v1/card-comments/:id": cardDoor("DELETE", (w) => `card-comments/${w.commentId}`, "Comment not found"),
  "GET /api/v1/card-comments/:id/history": cardDoor("GET", (w) => `card-comments/${w.commentId}/history`, "Comment not found", undefined, false),
  // ---- PHASE3-SPEC D1b: docs. The room's list and create are room routes; a doc by its own id is "Doc not found" for
  // everyone (docs/service.ts docForMember checks rooms.deleted_at); the people-only ones are the hook's 403 for the agent.
  // ---- TABLETOP-SPEC T1a: a roll in the deleted room is the unknown room's 404 for everyone, the agent included.
  "POST /api/v1/rooms/:id/rolls": roomDoor("POST", (w) => `rooms/${w.roomId}/rolls`, () => ({ dice: "1d20+3" }), true),
  "GET /api/v1/rooms/:id/docs": roomDoor("GET", (w) => `rooms/${w.roomId}/docs`, undefined, true),
  "POST /api/v1/rooms/:id/docs": roomDoor("POST", (w) => `rooms/${w.roomId}/docs`, () => ({ kind: "markdown", title: "after the end" }), true),
  "GET /api/v1/docs/:id": cardDoor("GET", (w) => `docs/${w.docId}`, "Doc not found"),
  "GET /api/v1/docs/:id/state": cardDoor("GET", (w) => `docs/${w.docId}/state`, "Doc not found", undefined, false),
  "PUT /api/v1/docs/:id/text": cardDoor("PUT", (w) => `docs/${w.docId}/text`, "Doc not found", () => ({ text: "after the end", baseVersion: 1 })),
  "PATCH /api/v1/docs/:id": cardDoor("PATCH", (w) => `docs/${w.docId}`, "Doc not found", () => ({ title: "after the end" }), false),
  "DELETE /api/v1/docs/:id": cardDoor("DELETE", (w) => `docs/${w.docId}`, "Doc not found", undefined, false),
  "POST /api/v1/docs/:id/restore": cardDoor("POST", (w) => `docs/${w.docId}/restore`, "Doc not found", undefined, false),
  // ---- UPLOADS-SPEC F1c: files on here (testFiles). GET /files/config answers the limits and never names a room.
  "GET /api/v1/files/config": async (w) => {
    for (const who of [w.o, w.p]) await noRoom(() => who.req("GET", "files/config"), 200)(w);
  },
  "POST /api/v1/rooms/:id/uploads": roomDoor("POST", (w) => `rooms/${w.roomId}/uploads`, () => ({ size: 10 })),
  "PUT /api/v1/uploads/:id/bytes": uploadDoor("PUT", (w) => `uploads/${w.uploadId}/bytes?offset=100`, { binary: true }),
  "PUT /api/v1/uploads/:id/thumb": uploadDoor("PUT", (w) => `uploads/${w.uploadId}/thumb`, { binary: true }),
  "POST /api/v1/uploads/:id/complete": uploadDoor("POST", (w) => `uploads/${w.uploadId}/complete`, { body: {} }),
  "GET /api/v1/uploads/:id": uploadDoor("GET", (w) => `uploads/${w.uploadId}`),
  "DELETE /api/v1/uploads/:id": uploadDoor("DELETE", (w) => `uploads/${w.uploadId}`),
  "GET /api/v1/rooms/:id/uploads/mine": roomDoor("GET", (w) => `rooms/${w.roomId}/uploads/mine`),
  "GET /api/v1/rooms/:id/files/usage": roomDoor("GET", (w) => `rooms/${w.roomId}/files/usage`),
  // F1d and F1e, not built yet (501 with files on); their slices replace these lines with real doors.
  "GET /api/v1/files/:id": filesNotBuiltDoor("GET", () => `files/${NO_FILE}`),
  "GET /api/v1/files/:id/content": filesNotBuiltDoor("GET", () => `files/${NO_FILE}/content`),
  "GET /api/v1/files/:id/thumb": filesNotBuiltDoor("GET", () => `files/${NO_FILE}/thumb`),
  "PATCH /api/v1/files/:id": filesNotBuiltDoor("PATCH", () => `files/${NO_FILE}`),
  "DELETE /api/v1/files/:id": filesNotBuiltDoor("DELETE", () => `files/${NO_FILE}`),
  "POST /api/v1/files/:id/restore": filesNotBuiltDoor("POST", () => `files/${NO_FILE}/restore`),
  "GET /api/v1/admin/files/usage": filesNotBuiltDoor("GET", () => "admin/files/usage", true),
  "GET /api/v1/admin/files/:id": filesNotBuiltDoor("GET", () => `admin/files/${NO_FILE}`, true),
  "GET /api/v1/admin/files/:id/content": filesNotBuiltDoor("GET", () => `admin/files/${NO_FILE}/content`, true),
  "GET /api/v1/admin/files/:id/thumb": filesNotBuiltDoor("GET", () => `admin/files/${NO_FILE}/thumb`, true),
  "POST /api/v1/admin/files/:id/remove": filesNotBuiltDoor("POST", () => `admin/files/${NO_FILE}/remove`, true),
  "POST /api/v1/admin/files/:id/hold": filesNotBuiltDoor("POST", () => `admin/files/${NO_FILE}/hold`, true),
  "POST /api/v1/admin/files/:id/release": filesNotBuiltDoor("POST", () => `admin/files/${NO_FILE}/release`, true),
  // ---- MODEL-DOCS-SPEC CAD1a: the model routes, models off here (modelsOffDoor).
  "GET /api/v1/docs/:id/model": modelsOffDoor("GET", (w) => `docs/${w.docId}/model`),
  "POST /api/v1/docs/:id/builds": modelsOffDoor("POST", (w) => `docs/${w.docId}/builds`),
  "PUT /api/v1/model-builds/:id/files/:format": modelsOffDoor("PUT", () => `model-builds/${NO_BUILD}/files/stl`),
  "GET /api/v1/docs/:id/timeline": modelsOffDoor("GET", (w) => `docs/${w.docId}/timeline`),
  "GET /api/v1/model-builds/:id": modelsOffDoor("GET", () => `model-builds/${NO_BUILD}`),
  "GET /api/v1/model-builds/:id/source": modelsOffDoor("GET", () => `model-builds/${NO_BUILD}/source`),
  "GET /api/v1/model-builds/:id/files/:format": modelsOffDoor("GET", () => `model-builds/${NO_BUILD}/files/stl`),
  "PATCH /api/v1/model-builds/:id": modelsOffDoor("PATCH", () => `model-builds/${NO_BUILD}`),
  "DELETE /api/v1/model-builds/:id": modelsOffDoor("DELETE", () => `model-builds/${NO_BUILD}`),
  "POST /api/v1/docs/:id/steps": modelsOffDoor("POST", (w) => `docs/${w.docId}/steps`),
  "DELETE /api/v1/model-steps/:id": modelsOffDoor("DELETE", () => `model-steps/${NO_BUILD}`),
  // D2: one Yjs update too big for a frame (people only).
  "POST /api/v1/docs/:id/updates": cardDoor("POST", (w) => `docs/${w.docId}/updates`, "Doc not found", () => ({ epoch: 1, update: "AAA=" }), false),
  // A list: the deleted room's card is left out for the person and the agent it was assigned to; naming the room is 404.
  "GET /api/v1/cards/mine": async (w) => {
    for (const res of [await w.p.req("GET", "cards/mine"), await bearer(w.key, "GET", "cards/mine")]) {
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual([]);
    }
    await roomDoor("GET", (x) => `cards/mine?roomId=${x.roomId}`, undefined, true)(w);
  },
  // ---- invite codes: the expired wording, and no room name
  "GET /api/v1/invites/:code": async (w) => {
    const res = await app.inject({ method: "GET", url: `/api/v1/invites/${w.code}` });
    expect(res.statusCode).toBe(410);
    expect(res.json()).toEqual(INVITE_GONE);
  },
  "POST /api/v1/invites/:code/accept": async (w) => {
    const stranger = await person(app);
    for (const who of [stranger, w.p]) {
      const res = await who.req("POST", `invites/${w.code}/accept`);
      expect(res.statusCode).toBe(410);
      expect(res.json()).toEqual(INVITE_GONE);
    }
  },
  // ---- lists: the room is left out
  "GET /api/v1/rooms": async (w) => {
    for (const who of [w.o, w.p]) expect((await who.req("GET", "rooms")).json().map((r: RoomSummary) => r.id)).not.toContain(w.roomId);
    expect((await bearer(w.key, "GET", "rooms")).body).not.toContain(w.roomId);
  },
  // Public rooms: a deleted public room is in nobody's public list (it was in a stranger's before the delete).
  "GET /api/v1/rooms/public": async (w) => {
    for (const who of [w.o, w.p, await person(app)]) {
      const res = await who.req("GET", "rooms/public?limit=100");
      expect(res.statusCode).toBe(200);
      expect(res.body).not.toContain(w.roomId);
    }
  },
  "GET /api/v1/rooms/deleted": async (w) => {
    expect((await w.o.req("GET", "rooms/deleted")).json().map((r: DeletedRoom) => r.id)).toEqual([w.roomId]);
    expect((await w.p.req("GET", "rooms/deleted")).json()).toEqual([]);
  },
  "GET /api/v1/notifications": async (w) => {
    const page = (await w.p.req("GET", "notifications")).json() as NotificationsPage;
    // Still listed, as any notification of a room I can't open: the mention, (B5) the card.assigned row and (B6) the
    // card.comment row of an assignee.
    expect(page.notifications.map((x) => x.kind).sort()).toEqual(["card.assigned", "card.comment", "mention"]);
    for (const x of page.notifications) expect(x.closed).toBe(true);
    expect(JSON.stringify(page)).not.toContain(w.cardId);
    expect(JSON.stringify(page)).not.toContain(w.roomId);
    expect(JSON.stringify(page)).not.toContain(w.name);
    expect(JSON.stringify(page)).not.toContain(DOOR_TEXT); // the message's text is content too (repair, 2026-12-02)
    // A4b: the agent the message named by id lists its row the same way: there, with nothing of the room in it.
    const res = await bearer(w.key, "GET", "notifications");
    expect(res.statusCode).toBe(200);
    expect((res.json() as NotificationsPage).notifications.map((x) => x.kind).sort()).toEqual(["card.assigned", "card.mention", "mention"]);
    for (const secret of [w.roomId, w.msgId, w.name, w.cardId, w.boardId, w.commentId, DOOR_TEXT]) expect(res.body).not.toContain(secret);
  },
  "POST /api/v1/notifications/read": async (w) => {
    await noRoom((x) => x.p.req("POST", "notifications/read", { all: true }), 200)(w);
    await noRoom((x) => bearer(x.key, "POST", "notifications/read", { all: true }), 200)(w); // A4b: flagged for agents
  },
  // A4b: a wait naming the deleted room is the unknown-room 404; one over all its rooms never returns the room's
  // message; a person is 403 (agents only).
  "GET /api/v1/messages/wait": async (w) => {
    const named = await bearer(w.key, "GET", `messages/wait?cursor=0&timeout=0&roomIds=${w.roomId}`);
    expect(named.statusCode).toBe(404);
    expect(named.json()).toEqual(ROOM_NOT_FOUND);
    await noRoom((x) => bearer(x.key, "GET", "messages/wait?cursor=0&timeout=0"), 200)(w);
    await noRoom((x) => bearer(x.key, "GET", "messages/wait"), 200)(w); // the head
    expect((await w.p.req("GET", "messages/wait?cursor=0&timeout=0")).statusCode).toBe(403);
  },
  "POST /api/v1/dms": async (w) => {
    const res = await w.o.req("POST", "dms", { userId: w.p.id }); // their only shared room is the deleted one
    expect(res.statusCode).toBe(404);
  },
  "GET /api/v1/agents/:id/audit": async (w) => {
    const res = await w.p.req("GET", `agents/${w.agentId}/audit`);
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(w.roomId); // its rows in the deleted room wait with the room
  },
  // ---- no room in them: they work as before and never name the room
  "POST /api/v1/rooms": noRoom((w) => w.o.req("POST", "rooms", { name: w.name, visibility: "private" }), 201), // a new room
  "GET /api/v1/health": noRoom(() => app.inject({ method: "GET", url: "/api/v1/health" }), 200),
  "POST /api/v1/auth/signup": noRoom(() => app.inject({
    method: "POST", url: "/api/v1/auth/signup", headers: { "x-commons": "1" },
    payload: { email: `door-${Date.now()}@example.com`, password: "correct horse battery", displayName: `Door ${Date.now()}` },
  }), 201),
  "POST /api/v1/auth/login": noRoom(() => app.inject({
    method: "POST", url: "/api/v1/auth/login", headers: { "x-commons": "1" }, payload: { email: "nobody@example.com", password: "wrong password!" },
  }), 401),
  "POST /api/v1/auth/logout": noRoom(async () => (await person(app)).req("POST", "auth/logout"), 204),
  "GET /api/v1/me": noRoom((w) => w.p.req("GET", "me"), 200),
  "PATCH /api/v1/me": noRoom((w) => w.p.req("PATCH", "me", { bio: "after the room" }), 200),
  "GET /api/v1/agents/me": noRoom((w) => bearer(w.key, "GET", "agents/me"), 200),
  "PATCH /api/v1/agents/me": noRoom((w) => bearer(w.key, "PATCH" as Method, "agents/me", { avatar: null }), 200),
  "GET /api/v1/agents": noRoom((w) => w.p.req("GET", "agents"), 200),
  "POST /api/v1/agents": noRoom((w) => w.o.req("POST", "agents", { name: `Door Bot ${Date.now()}` }), 201),
  "PATCH /api/v1/agents/:id": noRoom((w) => w.p.req("PATCH", `agents/${w.agentId}`, { description: "after the room" }), 200),
  "DELETE /api/v1/agents/:id": noRoom((w) => w.p.req("DELETE", `agents/${w.spareAgents[0]}`), 204),
  "POST /api/v1/agents/:id/key": noRoom((w) => w.p.req("POST", `agents/${w.spareAgents[1]}/key`), 200),
  "DELETE /api/v1/agents/:id/key": noRoom((w) => w.p.req("DELETE", `agents/${w.spareAgents[1]}/key`), 200),
  "POST /api/v1/admin/agents/:id/suspend": noRoom((w) => w.p.req("POST", `admin/agents/${w.agentId}/suspend`), 404),
  "POST /api/v1/admin/agents/:id/unsuspend": noRoom((w) => w.p.req("POST", `admin/agents/${w.agentId}/unsuspend`), 404),
  // Home page (2026-12-02): who is online reads only undeleted shared rooms (live/presence.test.ts shows a member of
  // the deleted room drop out with real sockets); here: it answers, never names the room, and an agent key is 403.
  "GET /api/v1/presence": async (w) => {
    await noRoom((x) => x.p.req("GET", "presence"), 200)(w);
    await noRoom((x) => x.o.req("GET", "presence"), 200)(w);
    expect((await bearer(w.key, "GET", "presence")).statusCode).toBe(403);
  },
  // Closed beta gate (2026-12-02, beta/routes.ts): no room in any of them. The mode answers anyone; a report stores the
  // person's text and answers only its id; the site admin's routes are 404 to a member who isn't one (beta-gate.test.ts
  // and reports.test.ts have the admin's side).
  "GET /api/v1/auth/signup-mode": noRoom(() => app.inject({ method: "GET", url: "/api/v1/auth/signup-mode" }), 200),
  "POST /api/v1/reports": noRoom((w) => w.p.req("POST", "reports", { body: `after the room ${w.name}`, page: `/r/${w.roomId}` }), 201),
  "GET /api/v1/admin/invites": noRoom((w) => w.p.req("GET", "admin/invites"), 404),
  "POST /api/v1/admin/invites": noRoom((w) => w.p.req("POST", "admin/invites", { uses: 1 }), 404),
  "POST /api/v1/admin/invites/:id/revoke": noRoom((w) => w.p.req("POST", `admin/invites/${w.agentId}/revoke`), 404),
  "GET /api/v1/admin/reports": noRoom((w) => w.p.req("GET", "admin/reports"), 404),
  "POST /api/v1/admin/reports/:id/close": noRoom((w) => w.p.req("POST", `admin/reports/${w.agentId}/close`), 404),
  // Profiles (2026-12-02): a deleted room is no shared room (the owner and the member share nothing else, so each other's
  // pages are the 404 again) and it is on nobody's page, their own included; the agent's key still reads its owner.
  "GET /api/v1/users/:id/profile": async (w) => {
    const res = await w.o.req("GET", `users/${w.p.id}/profile`);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "Profile not found" });
    await noRoom((x) => x.p.req("GET", `users/${x.p.id}/profile`), 200)(w);
    await noRoom((x) => x.o.req("GET", `users/${x.o.id}/profile`), 200)(w);
    await noRoom((x) => bearer(x.key, "GET", `users/${x.p.id}/profile`), 200)(w);
    expect((await bearer(w.key, "GET", `users/${w.o.id}/profile`)).statusCode).toBe(404);
  },
  "GET /api/v1/agents/:id/profile": async (w) => {
    expect((await w.o.req("GET", `agents/${w.agentId}/profile`)).statusCode).toBe(404);
    await noRoom((x) => x.p.req("GET", `agents/${x.agentId}/profile`), 200)(w);
    await noRoom((x) => bearer(x.key, "GET", `agents/${x.agentId}/profile`), 200)(w);
  },
  // Site numbers (2026-12-02, beta/numbers.ts): counts only. 404 to a member and to the agent's key; a site admin's
  // answer counts the room as deleted-and-restorable and never names it (beta/numbers.test.ts has the rest).
  "GET /api/v1/admin/numbers": async (w) => {
    await noRoom((x) => x.p.req("GET", "admin/numbers"), 404)(w);
    expect((await bearer(w.key, "GET", "admin/numbers")).statusCode).toBe(404);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, w.m.id));
    try {
      let body = "";
      await noRoom(async (x) => { const r = await x.m.req("GET", "admin/numbers"); body = r.body; return r; }, 200)(w);
      expect((JSON.parse(body) as SiteNumbers).rooms.deletedRestorable).toBeGreaterThanOrEqual(1);
      expect(body).not.toContain(w.name);
    } finally {
      await db.update(users).set({ isSiteAdmin: false }).where(eq(users.id, w.m.id));
    }
  },
  // The socket: a subscribe to the deleted room is refused (no membership); room.deleted itself is in delete.test.ts.
  "GET /ws": async (w) => {
    const res = await w.p.req("GET", "/ws"); // a plain GET, no upgrade: the hub's own 404
    expect(res.statusCode).toBe(404);
  },
  ...mcpDoors(() => app, DOOR_TEXT),
};

describe("a deleted room, through every door the app has", () => {
  it("every registered route has a line here, and no line names a route that doesn't exist", () => {
    expect(routes.length).toBeGreaterThan(30);
    const missing = routes.filter((r) => !(r in DOORS) && r !== "GET /api/v1/health");
    expect(missing, `routes with no line in DOORS: ${missing.join(", ")}`).toEqual([]);
    const stale = Object.keys(DOORS).filter((k) => !routes.includes(k) && k !== "GET /api/v1/health");
    expect(stale, `lines in DOORS for routes that don't exist: ${stale.join(", ")}`).toEqual([]);
  });

  it("none reaches the deleted room", async () => {
    const o = await person(app, "Door Owner");
    const m = await person(app, "Door Mod");
    const p = await person(app, "Door Member");
    const name = "door room";
    const roomId = await roomWith(o, [m, p], name);
    expect((await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" })).statusCode).toBe(200);
    expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    const made = async () => ((await p.req("POST", "agents", { name: `Door Bot ${Math.random()}` })).json() as CreatedAgentKey);
    const agent = await made();
    const spareAgents = [(await made()).agent.id, (await made()).agent.id];
    expect((await p.req("POST", `rooms/${roomId}/agents`, { agentId: agent.agent.id })).statusCode).toBe(201);
    const msg = await o.req("POST", `rooms/${roomId}/messages`, {
      body: `hello @${p.name} ${DOOR_TEXT}`, mentions: [{ type: "agent", id: agent.agent.id }], // A4b: the agent's row too
    });
    expect(msg.statusCode).toBe(201);
    const code = (await o.req("POST", `rooms/${roomId}/invites`, {})).json().code as string;
    const board = await o.req("POST", `rooms/${roomId}/boards`, { name: "door board", description: DOOR_TEXT });
    expect(board.statusCode, board.body).toBe(201);
    const boardId = board.json().board.id as string;
    const columnIds = (board.json().columns as { id: string }[]).map((c) => c.id);
    const card = await o.req("POST", `boards/${boardId}/cards`, { title: `door card ${DOOR_TEXT}`, body: DOOR_TEXT });
    expect(card.statusCode, card.body).toBe(201);
    const cardId = card.json().id as string;
    // B5: the member and the agent are assigned to it (each gets a card.assigned notification and is on /cards/mine).
    for (const who of [`user/${p.id}`, `agent/${agent.agent.id}`]) {
      expect((await o.req("PUT", `cards/${cardId}/assignees/${who}`)).statusCode).toBe(200);
    }
    expect((await p.req("GET", "cards/mine")).json().map((c: { id: string }) => c.id)).toEqual([cardId]);
    // B6: a comment on it, naming the agent by id (a card.mention for the agent, a card.comment for the assigned member).
    const comment = await o.req("POST", `cards/${cardId}/comments`, { body: `door comment ${DOOR_TEXT}`, mentions: [{ type: "agent", id: agent.agent.id }] });
    expect(comment.statusCode, comment.body).toBe(201);
    const commentId = comment.json().id as string;
    // D1b: a doc, its title and text carrying the marker.
    const doc = await o.req("POST", `rooms/${roomId}/docs`, { kind: "markdown", title: `door doc ${DOOR_TEXT}`, text: DOOR_TEXT });
    expect(doc.statusCode, doc.body).toBe(201);
    const docId = doc.json().id as string;
    // UPLOADS-SPEC F1c: the owner's upload, its first 100 bytes in.
    const up = await o.req("POST", `rooms/${roomId}/uploads`, { size: PNG.length });
    expect(up.statusCode, up.body).toBe(201);
    const uploadId = up.json().id as string;
    expect((await pieceOf(o, uploadId, 0, PNG.subarray(0, 100))).statusCode).toBe(200);
    // Public rooms (2026-12-02): public when deleted, and listed for a stranger until then.
    expect((await o.req("PATCH", `rooms/${roomId}`, { visibility: "public", confirm: true })).statusCode).toBe(200);
    expect((await (await person(app)).req("GET", "rooms/public?limit=100")).body).toContain(roomId);
    expect((await o.req("DELETE", `rooms/${roomId}`, { confirmName: name })).statusCode).toBe(204);
    const w: World = { o, m, p, roomId, name, msgId: msg.json().id, code, agentId: agent.agent.id, key: agent.key, spareAgents, boardId, columnIds, cardId, commentId, docId, uploadId };
    const order = Object.keys(DOORS).sort((a, b) => Number(a.endsWith("/restore")) - Number(b.endsWith("/restore")));
    for (const route of order) {
      try {
        await DOORS[route](w);
      } catch (e) {
        throw new Error(`${route}: ${e instanceof Error ? e.message : e}`);
      }
    }
    // UPLOADS-SPEC F1c: restored, the owner's upload answers again where it stopped and completes with its bytes.
    expect((await o.req("POST", `rooms/${roomId}/restore`)).statusCode).toBe(200);
    const back = await o.req("GET", `uploads/${uploadId}`);
    expect(back.statusCode, back.body).toBe(200);
    expect(back.json().received).toBe(100);
    expect((await pieceOf(o, uploadId, 100, PNG.subarray(100))).statusCode).toBe(200);
    const done = await o.req("POST", `uploads/${uploadId}/complete`, {});
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json()).toMatchObject({ id: uploadId, roomId, width: 160, height: 120 });
    expect(await tf.store.exists(fileKeys(uploadId).original)).toBe(true);
  });
});
