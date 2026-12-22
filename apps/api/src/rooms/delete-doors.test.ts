// What: every route the app registers, walked against one deleted room (PHASE1-SPEC S2 "Room delete": "the room does
// not exist for anyone through any door"). The routes are read from the app itself (an onRoute hook), and the test
// fails when a route has no line in DOORS below, so a route added later must say what it does with a deleted room.
// Why: a delete that left one read path open (an unread count, a message by id, an invite preview, an agent's key)
// would show a room its owner believes is gone. The rule lives in one place (a deleted room has no member rows: they
// wait in parked_room_members), and this walk is the proof that no route reaches around it.
// How to tell it works: `npm test -w apps/api`. Each room route is called by the owner, a member and (where flagged
// for agents) the agent that was in the room, and must answer exactly as for an unknown room; message routes as for
// an unknown message; invite codes say expired; lists leave the room out; the rest must not mention the room's id.
// SPACES-SPEC L1a (2026-12-03): a room-stage Library work in the deleted room is the unknown work to the owner and the
// agent on every work route, reads for its author with no room named, and is back for all of them after the restore.
// SPACES-SPEC L2 (2026-12-04): its notes, reviews and review requests likewise: the owner's own note, review and the
// request to the owner answer their one 404 to the owner (and the agent) until the restore.
// MOD-CONTROLS-SPEC (2026-12-04): a member the owner muted before the delete, and a line for each of the five sanction
// routes (the stored room name in that person's own list, never the id).
// PHASE3-SPEC M1 (2026-12-05): the invite list and REVOKE are the unknown room, and the code a refused revoke named is
// still active after the restore.
// What makes it stale: a new route (add its line to DOORS: the test says which one is missing), or a route removed
// (its line then fails as unknown).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RouteOptions } from "fastify";
import { and, eq, like } from "drizzle-orm";
import type { CreatedAgentKey, DeletedRoom, NotificationsPage, RoomSummary, SiteNumbers } from "@commons/shared";
import { notifications, users } from "../db/schema.js";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { mcpDoors } from "../testing/mcp.js"; // Phase 2 A6: POST, GET and DELETE /mcp (every tool, as the agent)
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FILES_SENTENCES, SEES_PICTURES_SENTENCES, SESSION_COOKIE, TERMS_VERSION } from "@commons/shared";
import { testFiles, uploadPicture, type TestFiles } from "../testing/files.js"; // UPLOADS-SPEC F1c: files on in this app
import { fileKeys } from "../files/store.js";
import { MODEL_SENTENCES } from "@commons/shared";
import { createHash } from "node:crypto";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let tf: TestFiles;
const routes: string[] = [];
beforeAll(async () => {
  ({ db, close } = await testDb());
  tf = testFiles();
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), files: tf.files, models: { enabled: true } }); // CAD1c: models on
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
  /** MOD-CONTROLS-SPEC: S, a member the owner muted before the delete, and that mute. */
  s: Person; sanctionId: string;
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
  /** UPLOADS-SPEC F1d: a picture the owner attached to a message in the room before the delete. */
  fileId: string;
  /** MODEL-DOCS-SPEC CAD1c: a model doc, a ready build of it and the owner's uploading build, made before the delete. */
  modelId: string; buildId: string; uploadingId: string;
  /** MODEL-DOCS-SPEC CAD1c part 2: a step note on that model (its text carries DOOR_TEXT), made before the delete. */
  stepId: string;
  /** SPACES-SPEC L1a: a room-stage Library work the member shared with the room (title and body carry DOOR_TEXT). */
  workId: string;
  /** SPACES-SPEC L2: the owner's margin note and review on that work, and the member's request that the owner review it. */
  noteId: string; reviewId: string; requestId: string;
  /** POLLS (2026-12-05): the owner's poll (its question carries DOOR_TEXT), one of its options, the member's vote in it. */
  pollId: string; pollOptionId: string;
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
const unitDoor = (method: Method, path: (w: World) => string, error: string, body?: (w: World) => unknown, agentWrites = false): Door => async (w) => {
  for (const who of [w.o, w.p]) {
    const res = await who.req(method, path(w), body?.(w));
    expect(res.statusCode, `${method} ${path(w)} as ${who.name}: ${res.body}`).toBe(404);
    expect(res.json()).toEqual({ error });
  }
  const res = await bearer(w.key, method, path(w), body?.(w));
  // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): `agentWrites`, a board-structure write flagged for agents: the same 404.
  expect(res.statusCode, `${method} ${path(w)} as the agent: ${res.body}`).toBe(method === "GET" || agentWrites ? 404 : 403);
  if (agentWrites) expect(res.json()).toEqual({ error });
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
 * UPLOADS-SPEC F1e: the site admin's file routes, by the deleted room's attached picture. Nobody in this world is a site
 * admin, so the owner, the member and the agent all meet the admin gate's 404 `Not found` (the admin's door is report-
 * and hold-bound, not room-bound: files/hold.test.ts has it), and nothing names the room.
 */
const adminFileDoor = (method: Method, path: (w: World) => string): Door => async (w) => {
  for (const who of [w.o, w.p]) {
    const res = await who.req(method, path(w), method === "GET" ? undefined : { reason: "after the end" });
    expect(res.statusCode, `${method} ${path(w)} as ${who.name}: ${res.body}`).toBe(404);
    expect(res.json()).toEqual({ error: "Not found" });
    expect(res.headers["content-disposition"]).toBeUndefined();
  }
  const res = await bearer(w.key, method, path(w));
  expect(res.statusCode, `${method} ${path(w)} as the agent: ${res.body}`).toBe(404);
  expect(res.body).not.toContain(w.roomId);
};
/**
 * UPLOADS-SPEC F1d: a file route by the attached picture's id. The owner (its uploader) and the member get the
 * unknown-file 404 with no header of the file; the agent the hook's 403 (people only). After the walk the owner restores
 * the room and the same picture answers 200 again with the same bytes (the end of "none reaches the deleted room"). HEAD
 * is skipped here (the walk reads routes from onRoute without HEAD): files/privacy.test.ts has it.
 */
const fileDoor = (method: Method, path: (w: World) => string, body?: unknown): Door => async (w) => {
  for (const who of [w.o, w.p]) {
    const res = await who.req(method, path(w), body);
    expect(res.statusCode, `${method} ${path(w)} as ${who.name}: ${res.body}`).toBe(404);
    expect(res.json()).toEqual({ error: FILES_SENTENCES.fileNotFound });
    for (const h of ["content-security-policy", "etag", "content-disposition"]) expect(res.headers[h]).toBeUndefined();
  }
  const res = await bearer(w.key, method, path(w));
  expect(res.statusCode, `${method} ${path(w)} as the agent: ${res.body}`).toBe(403);
  expect(res.body).not.toContain(w.roomId);
};
const PNG = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../files/fixtures/chrome-canvas.png"));
const THUMB = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../files/fixtures/chrome-canvas.jpg"));
const pieceOf = (p: Person, uploadId: string, offset: number, bytes: Buffer) => app.inject({
  method: "PUT", url: `/api/v1/uploads/${uploadId}/bytes?offset=${offset}`, cookies: { [SESSION_COOKIE]: p.sid },
  headers: { "x-commons": "1", "content-type": "application/octet-stream" }, payload: bytes,
});

/**
 * MODEL-DOCS-SPEC CAD1c: a model route (models on in this app). The owner, the member and the agent (every model route
 * is flagged for agents) all get the unknown-id 404 of that door (`Doc not found`, `Build not found`, `File not found`)
 * for the deleted room's model, its ready build and the owner's uploading build, with no file header and nothing that
 * names the room. The file PUT is sent the declared bytes as octet-stream, so only the room's delete can refuse it.
 */
const modelDoor = (method: Method, path: (w: World) => string, error: string, body?: (w: World) => unknown): Door => async (w) => {
  const asBytes = method === "PUT";
  const send = (auth: { sid?: string; key?: string }) => app.inject({
    method, url: `/api/v1/${path(w)}`,
    headers: { "x-commons": "1", ...(auth.key ? { authorization: `Bearer ${auth.key}` } : {}), ...(asBytes ? { "content-type": "application/octet-stream" } : {}) },
    ...(auth.sid ? { cookies: { [SESSION_COOKIE]: auth.sid } } : {}),
    ...(asBytes ? { payload: MODEL_TRI } : body ? { payload: body(w) as object } : {}),
  });
  for (const [label, auth] of [[w.o.name, { sid: w.o.sid }], [w.p.name, { sid: w.p.sid }], ["the agent", { key: w.key }]] as const) {
    const res = await send(auth);
    expect(res.statusCode, `${method} ${path(w)} as ${label}: ${res.body}`).toBe(404);
    expect(res.json()).toEqual({ error });
    expect(res.headers["content-disposition"]).toBeUndefined();
    expect(res.body).not.toContain(w.roomId);
    expect(res.body).not.toContain(DOOR_TEXT);
  }
};
/**
 * SPACES-SPEC L1a: a work route by the room-stage work's short id. The room's owner (a member, not its author) and the
 * agent (it read the work before the delete) get the unknown work's 404, with nothing of the room or the work's text.
 */
/**
 * SPACES-SPEC L2: a note, review or request route by its own id: the owner (who wrote it, or was asked) and the agent get
 * its one 404 (), or the agent the hook's 403 on a people-only route; nothing names the room or its text.
 */
const postDoor = (method: Method, path: (w: World) => string, missing: string, body?: unknown, agent = true): Door => async (w) => {
  const res = await w.o.req(method, path(w), body);
  expect(res.statusCode, `${method} ${path(w)} as the owner: ${res.body}`).toBe(404);
  expect(res.json()).toEqual({ error: missing });
  const bot = await bearer(w.key, method, path(w), body);
  expect(bot.statusCode, `${method} ${path(w)} as the agent: ${bot.body}`).toBe(agent ? 404 : 403);
  if (agent) expect(bot.json()).toEqual({ error: missing });
  for (const r of [res, bot]) {
    expect(r.body).not.toContain(w.roomId);
    expect(r.body).not.toContain(DOOR_TEXT);
  }
};
const workDoor = (method: Method, path: (w: World) => string, body?: (w: World) => unknown): Door => async (w) => {
  for (const [label, call] of [
    [w.o.name, () => w.o.req(method, path(w), body?.(w))],
    ["the agent", () => bearer(w.key, method, path(w), body?.(w))],
  ] as const) {
    const res = await call();
    expect(res.statusCode, `${method} ${path(w)} as ${label}: ${res.body}`).toBe(404);
    expect(res.json()).toEqual({ error: "Work not found" });
  }
};
/**
 * TABLETOP-SPEC T2a (2026-12-04): one table room (a third person's, so the owner's deleted-rooms list stays the world's
 * room alone) with the owner, the member and the doors' agent in it, the member the GM and seated, a fight running
 * (the member's own roll, so nobody of the world gets a turn notice), then deleted (made once, by the first T2a door). Every T2a route by the table's short id answers the owner,
 * the member and the agent (each route is flagged for agents) the one `Table not found`, naming nothing of the room.
 * (The restore bringing it back whole is tabletop/exits.test.ts; restoring it here would give the owner and the member
 * a room together again, which the DM door counts on them not having.)
 */
let deletedTable: Promise<{ tid: string; roomId: string }> | undefined;
const deletedTableOf = (w: World) => (deletedTable ??= (async () => {
  const maker = await person(app, "Door Table Maker");
  const made = await maker.req("POST", "tables", { name: "doomed T2a table" });
  expect(made.statusCode, made.body).toBe(201);
  const { id: tid, roomId } = made.json() as { id: string; roomId: string };
  expect((await maker.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
  const code = (await maker.req("POST", `rooms/${roomId}/invites`, {})).json().code as string;
  for (const who of [w.o, w.p]) expect((await who.req("POST", `invites/${code}/accept`)).statusCode).toBe(200);
  expect((await w.p.req("POST", `rooms/${roomId}/agents`, { agentId: w.agentId })).statusCode).toBe(201);
  expect((await w.p.req("PUT", `tables/${tid}/gm`, {})).statusCode).toBe(200);
  expect((await w.p.req("POST", `tables/${tid}/seats`, { characterName: `Mara ${DOOR_TEXT}` })).statusCode).toBe(201);
  // The agent stays unseated: a seated agent might roll the first turn and get its notice, and the notifications door
  // lists the agent's notifications exactly. Its 404s below are a member's all the same.
  expect((await w.p.req("POST", `tables/${tid}/initiative`, { npcs: [{ label: `Goblin ${DOOR_TEXT}` }] })).statusCode).toBe(200);
  expect((await maker.req("DELETE", `rooms/${roomId}`, { confirmName: "doomed T2a table" })).statusCode).toBe(204);
  return { tid, roomId };
})());
const tableDoor = (method: Method, tail: string, body?: object): Door => async (w) => {
  const { tid, roomId } = await deletedTableOf(w);
  for (const [label, call] of [
    [w.o.name, () => w.o.req(method, `tables/${tid}${tail}`, body)],
    [w.p.name, () => w.p.req(method, `tables/${tid}${tail}`, body)],
    ["the agent", () => bearer(w.key, method, `tables/${tid}${tail}`, body)],
  ] as const) {
    const res = await call();
    expect(res.statusCode, `${method} tables/:tid${tail} as ${label}: ${res.body}`).toBe(404);
    expect(res.json()).toEqual({ error: "Table not found" });
    expect(res.body).not.toContain(roomId);
    expect(res.body).not.toContain(DOOR_TEXT);
  }
};
/** HEX-ARENA-SPEC: a people-only table route (START, END): the people's 404 as above; the agent key the hook's 403. */
const peopleTableDoor = (method: Method, tail: string, body?: object): Door => async (w) => {
  const { tid, roomId } = await deletedTableOf(w);
  for (const [label, who] of [[w.o.name, w.o], [w.p.name, w.p]] as const) {
    const res = await who.req(method, `tables/${tid}${tail}`, body);
    expect(res.statusCode, `${method} tables/:tid${tail} as ${label}: ${res.body}`).toBe(404);
    expect(res.json()).toEqual({ error: "Table not found" });
    expect(res.body).not.toContain(roomId);
    expect(res.body).not.toContain(DOOR_TEXT);
  }
  const res = await bearer(w.key, method, `tables/${tid}${tail}`, body);
  expect(res.statusCode, res.body).toBe(403);
  expect(res.body).not.toContain(roomId);
};
const SOME_ID = "11111111-1111-4111-8111-111111111111";

/** One small binary STL (one triangle), for the model built before the delete. */
const MODEL_TRI = (() => {
  const b = Buffer.alloc(134);
  b.writeUInt32LE(1, 80);
  [0, 0, 0, 10, 0, 0, 0, 10, 0].forEach((f, k) => b.writeFloatLE(f, 84 + 12 + 4 * k));
  return b;
})();
const MODEL_FILE = { format: "stl", size: MODEL_TRI.length, sha256: createHash("sha256").update(MODEL_TRI).digest("hex") };

const DOORS: Record<string, Door> = {
  // ---- rooms (requireMember: no member row, no room)
  "GET /api/v1/rooms/:id": roomDoor("GET", (w) => `rooms/${w.roomId}`, undefined, true),
  "GET /api/v1/rooms/:id/members": roomDoor("GET", (w) => `rooms/${w.roomId}/members`, undefined, true),
  "POST /api/v1/rooms/:id/invites": roomDoor("POST", (w) => `rooms/${w.roomId}/invites`, () => ({})),
  // PHASE3-SPEC M1 (2026-12-05): the room's codes and REVOKE are the unknown room (requireMember, then shareRoom); the
  // code the owner made before the delete is still active after the restore (checked at the end).
  "GET /api/v1/rooms/:id/invites": roomDoor("GET", (w) => `rooms/${w.roomId}/invites`),
  // PEOPLE (2026-12-06): INVITE TO A ROOM and + INVITE's search are the unknown room; the directory and a person's room
  // list never name it (the deleted room is no shared room, so the member's page is closed to the owner again: 404).
  "POST /api/v1/rooms/:id/person-invites": roomDoor("POST", (w) => `rooms/${w.roomId}/person-invites`, (w) => ({ userId: w.p.id })),
  "GET /api/v1/rooms/:id/person-invites": roomDoor("GET", (w) => `rooms/${w.roomId}/person-invites`),
  "GET /api/v1/people": noRoom((w) => w.o.req("GET", "people"), 200),
  "GET /api/v1/people/agents": noRoom((w) => w.o.req("GET", "people/agents"), 200),
  "GET /api/v1/people/:userId/invite-rooms": noRoom((w) => w.o.req("GET", `people/${w.p.id}/invite-rooms`), [200, 404]),
  "POST /api/v1/invites/:code/decline": noRoom((w) => w.p.req("POST", "invites/zzzzzzzzzzzz/decline"), 404),
  "POST /api/v1/rooms/:id/invites/:code/revoke": roomDoor("POST", (w) => `rooms/${w.roomId}/invites/${w.code}/revoke`, () => ({})),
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
  // MOD-CONTROLS-SPEC (2026-12-04): the five routes. The room's three are the unknown room (lockRoom and requireMember
  // refuse a deleted room); return is the unknown room for the muted member S too; S's own list names the room by the
  // name stored at issue and never by its id (the person's own record: the spec's one exception), everyone else's
  // names nothing.
  "POST /api/v1/rooms/:id/sanctions": roomDoor("POST", (w) => `rooms/${w.roomId}/sanctions`, (w) => ({
    target: { type: "user", id: w.s.id }, kind: "suspend", reason: "after the end", duration: 3600,
  })),
  "GET /api/v1/rooms/:id/sanctions": roomDoor("GET", (w) => `rooms/${w.roomId}/sanctions?state=all`),
  "POST /api/v1/rooms/:id/sanctions/:sid/lift": roomDoor("POST", (w) => `rooms/${w.roomId}/sanctions/${w.sanctionId}/lift`, () => ({})),
  "POST /api/v1/rooms/:id/return": async (w) => {
    await roomDoor("POST", (x) => `rooms/${x.roomId}/return`, () => ({}))(w);
    const res = await w.s.req("POST", `rooms/${w.roomId}/return`, {});
    expect(res.statusCode, res.body).toBe(404);
    expect(res.json()).toEqual(ROOM_NOT_FOUND);
  },
  "GET /api/v1/me/sanctions": async (w) => {
    const mine = await w.s.req("GET", "me/sanctions");
    expect(mine.statusCode).toBe(200);
    expect(mine.json()).toMatchObject([{ id: w.sanctionId, kind: "mute", room: { name: w.name }, canReturn: false }]);
    expect(mine.body).not.toContain(w.roomId);
    for (const who of [w.o, w.p]) await noRoom((x) => who.req("GET", "me/sanctions"), 200)(w);
  },
  // SPACES-SPEC TT1 (2026-12-04): the table shell. Making a table never names the deleted room; the deleted room's table
  // view is the unknown room; a deleted TABLE room (its own, deleted here) is `Table not found` by its short id, its
  // rolls are the unknown room, it is in no list, and the owner's restore brings it back whole.
  "POST /api/v1/tables": noRoom((w) => w.o.req("POST", "tables", { name: "after the room" }), 201),
  "GET /api/v1/rooms/:id/table": roomDoor("GET", (w) => `rooms/${w.roomId}/table`, undefined, true),
  "GET /api/v1/tables/:tid": async (w) => {
    const made = await w.o.req("POST", "tables", { name: "doomed table", visibility: "public" });
    expect(made.statusCode, made.body).toBe(201);
    const { id: tid, roomId } = made.json() as { id: string; roomId: string };
    expect((await w.p.req("POST", `rooms/${roomId}/join`)).statusCode).toBe(200);
    expect((await w.p.req("GET", `tables/${tid}`)).statusCode).toBe(200);
    expect((await w.o.req("DELETE", `rooms/${roomId}`, { confirmName: "doomed table" })).statusCode).toBe(204);
    for (const who of [w.o, w.p]) {
      const res = await who.req("GET", `tables/${tid}`);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Table not found" });
      expect((await who.req("POST", `rooms/${roomId}/rolls`, { dice: "1d20" })).json()).toEqual(ROOM_NOT_FOUND);
      for (const list of ["rooms", "rooms?kind=table", "rooms/public?kind=table&limit=100"]) {
        expect((await who.req("GET", list)).body, list).not.toContain(roomId);
      }
    }
    expect((await w.o.req("POST", `rooms/${roomId}/restore`)).statusCode).toBe(200);
    for (const who of [w.o, w.p]) expect((await who.req("GET", `tables/${tid}`)).json()).toMatchObject({ id: tid, roomId, name: "doomed table" });
    // Leave the world as it was: the member and the owner share no room again (the DM door counts on it).
    expect((await w.p.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
  },
  // TABLETOP-SPEC T2a (2026-12-04): every table write by its short id, on a deleted table room (deletedTableOf above).
  "PATCH /api/v1/tables/:tid": tableDoor("PATCH", "", { status: "paused", expectRev: 1 }),
  "POST /api/v1/tables/:tid/seats": tableDoor("POST", "/seats", { characterName: "after the end" }),
  "PATCH /api/v1/tables/:tid/seats/me": tableDoor("PATCH", "/seats/me", { characterName: "after the end" }),
  "DELETE /api/v1/tables/:tid/seats/me": tableDoor("DELETE", "/seats/me"),
  "DELETE /api/v1/tables/:tid/seats/:type/:memberId": tableDoor("DELETE", `/seats/user/${SOME_ID}`),
  "PUT /api/v1/tables/:tid/gm": tableDoor("PUT", "/gm", {}),
  "DELETE /api/v1/tables/:tid/gm": tableDoor("DELETE", "/gm"),
  "POST /api/v1/tables/:tid/initiative": tableDoor("POST", "/initiative", {}),
  "PUT /api/v1/tables/:tid/order": tableDoor("PUT", "/order", { order: [], expectRev: 1 }),
  "POST /api/v1/tables/:tid/npcs": tableDoor("POST", "/npcs", { label: "after the end" }),
  "DELETE /api/v1/tables/:tid/npcs/:entryId": tableDoor("DELETE", `/npcs/${SOME_ID}`),
  "POST /api/v1/tables/:tid/turn/next": tableDoor("POST", "/turn/next", { expectTurn: 1 }),
  "POST /api/v1/tables/:tid/turn/clear": tableDoor("POST", "/turn/clear"),
  // HEX-ARENA-SPEC (2026-12-05): the arena's routes, the same one 404 for a deleted table room (START and END people only).
  "GET /api/v1/tables/:tid/arena": tableDoor("GET", "/arena"),
  "POST /api/v1/tables/:tid/arena": peopleTableDoor("POST", "/arena"),
  "POST /api/v1/tables/:tid/arena/move": tableDoor("POST", "/arena/move", { to: { q: 1, r: 1 }, expectTurn: 1 }),
  "POST /api/v1/tables/:tid/arena/act": tableDoor("POST", "/arena/act", { action: "wait", expectTurn: 1 }),
  "POST /api/v1/tables/:tid/arena/end": peopleTableDoor("POST", "/arena/end"),
  // Beta card #50 (2026-12-17): a map's real grid, no room in it; the owner, the member and the agent read it, and
  // nothing in it names the deleted room.
  "GET /api/v1/arena/maps/:map": async (w) => {
    await noRoom((x) => x.o.req("GET", "arena/maps/flooded-hall"), 200)(w);
    await noRoom((x) => x.p.req("GET", "arena/maps/flooded-hall"), 200)(w);
    await noRoom((x) => bearer(x.key, "GET", "arena/maps/flooded-hall"), 200)(w);
  },
  // Public rooms (2026-12-02, rooms/public.ts): the room was public when it was deleted. The switch is a room route;
  // joining is the unknown-room 404 for its old members and a stranger alike (no member row: the delete parked it).
  "PATCH /api/v1/rooms/:id": roomDoor("PATCH", (w) => `rooms/${w.roomId}`, () => ({ visibility: "private" })),
  // Start here (2026-12-04, rooms/about.ts): the description and welcome, and a person's "seen": requireMember first.
  "PATCH /api/v1/rooms/:id/about": roomDoor("PATCH", (w) => `rooms/${w.roomId}/about`, () => ({ description: "after the end" })),
  "POST /api/v1/rooms/:id/welcome/seen": roomDoor("POST", (w) => `rooms/${w.roomId}/welcome/seen`),
  // Every message rings (2026-12-05, rooms/notify.ts): a member's bell setting, and their agent's: requireMember first.
  "PUT /api/v1/rooms/:id/notify": roomDoor("PUT", (w) => `rooms/${w.roomId}/notify`, () => ({ notify: "mentions" })),
  "PUT /api/v1/rooms/:id/agents/:agentId/notify": roomDoor("PUT", (w) => `rooms/${w.roomId}/agents/${w.agentId}/notify`, () => ({ notify: "mentions" })),
  // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): granting and taking away trust in the deleted room is the unknown room (people
  // only: the agent's key is the hook's 403, as on every people-only door).
  "PUT /api/v1/rooms/:id/agents/:agentId/trusted": roomDoor("PUT", (w) => `rooms/${w.roomId}/agents/${w.agentId}/trusted`),
  "DELETE /api/v1/rooms/:id/agents/:agentId/trusted": roomDoor("DELETE", (w) => `rooms/${w.roomId}/agents/${w.agentId}/trusted`),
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
    // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): flagged for agents now; the doors' agent (trusted before the delete) meets
    // the unknown room like everyone else.
    const bot = await bearer(w.key, "POST", `rooms/${w.roomId}/boards`, { name: "after the end" });
    expect([bot.statusCode, bot.json()]).toEqual([404, ROOM_NOT_FOUND]);
  },
  "GET /api/v1/boards/:id": unitDoor("GET", (w) => `boards/${w.boardId}`, "Board not found"),
  // P1: the four below reach agents now (the agent gets the unknown board's or column's 404 too).
  "PATCH /api/v1/boards/:id": unitDoor("PATCH", (w) => `boards/${w.boardId}`, "Board not found", () => ({ name: "after the end" }), true),
  "POST /api/v1/boards/:id/columns": unitDoor("POST", (w) => `boards/${w.boardId}/columns`, "Board not found", () => ({ name: "late" }), true),
  "PATCH /api/v1/columns/:id": unitDoor("PATCH", (w) => `columns/${w.columnIds[0]}`, "Column not found", () => ({ name: "late" }), true),
  "POST /api/v1/columns/:id/move": unitDoor("POST", (w) => `columns/${w.columnIds[0]}/move`, "Column not found", (w) => ({ after: w.columnIds[2] }), true),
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
  "POST /api/v1/docs/:id/edits": cardDoor("POST", (w) => `docs/${w.docId}/edits`, "Doc not found", () => ({ edits: [{ append: "after the end" }] })), // D4b
  "PATCH /api/v1/docs/:id": cardDoor("PATCH", (w) => `docs/${w.docId}`, "Doc not found", () => ({ title: "after the end" }), false),
  "DELETE /api/v1/docs/:id": cardDoor("DELETE", (w) => `docs/${w.docId}`, "Doc not found", undefined, false),
  "POST /api/v1/docs/:id/restore": cardDoor("POST", (w) => `docs/${w.docId}/restore`, "Doc not found", undefined, false),
  // ---- POLLS (2026-12-05): the room's list and create are room routes (create is people only: the agent is the hook's
  // 403, not walked); a poll by its own id is "Poll not found" for everyone (polls/service.ts pollForMember checks
  // rooms.deleted_at), its question never read back; close is people only.
  "GET /api/v1/rooms/:id/polls": roomDoor("GET", (w) => `rooms/${w.roomId}/polls`, undefined, true),
  "POST /api/v1/rooms/:id/polls": roomDoor("POST", (w) => `rooms/${w.roomId}/polls`, () => ({ question: "after the end?", options: ["Yes", "No"] })),
  "GET /api/v1/polls/:id": cardDoor("GET", (w) => `polls/${w.pollId}`, "Poll not found"),
  "PUT /api/v1/polls/:id/vote": cardDoor("PUT", (w) => `polls/${w.pollId}/vote`, "Poll not found", (w) => ({ optionId: w.pollOptionId })),
  "POST /api/v1/polls/:id/close": cardDoor("POST", (w) => `polls/${w.pollId}/close`, "Poll not found", undefined, false),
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
  // F1d (2026-12-03): the attached picture by its id, the one 404 for everyone.
  "GET /api/v1/files/:id": fileDoor("GET", (w) => `files/${w.fileId}`),
  "GET /api/v1/files/:id/content": fileDoor("GET", (w) => `files/${w.fileId}/content`),
  "GET /api/v1/files/:id/thumb": fileDoor("GET", (w) => `files/${w.fileId}/thumb`),
  // SEES PICTURES (2026-12-10): the agent's read is the file's 404 for the agent (downscaled by default); a person 403.
  "GET /api/v1/files/:id/view": async (w) => {
    for (const who of [w.o, w.p]) {
      const res = await who.req("GET", `files/${w.fileId}/view`);
      expect(res.statusCode, res.body).toBe(403);
      expect(res.json()).toEqual({ error: SEES_PICTURES_SENTENCES.agentsOnly });
    }
    const res = await bearer(w.key, "GET", `files/${w.fileId}/view`);
    expect(res.statusCode, res.body).toBe(404);
    expect(res.json()).toEqual({ error: FILES_SENTENCES.fileNotFound });
    for (const h of ["content-security-policy", "etag", "content-disposition"]) expect(res.headers[h]).toBeUndefined();
  },
  "PATCH /api/v1/files/:id": fileDoor("PATCH", (w) => `files/${w.fileId}`, { alt: "after the end" }),
  // F1e (2026-12-03): removal and restore are the file's 404 (the picture is still there after the room comes back: the
  // restore check below reads its bytes); the admin's are the admin gate's 404 to everyone here.
  "DELETE /api/v1/files/:id": fileDoor("DELETE", (w) => `files/${w.fileId}`),
  "POST /api/v1/files/:id/restore": fileDoor("POST", (w) => `files/${w.fileId}/restore`),
  "GET /api/v1/admin/files/usage": adminFileDoor("GET", () => "admin/files/usage"),
  "GET /api/v1/admin/files/:id": adminFileDoor("GET", (w) => `admin/files/${w.fileId}`),
  "GET /api/v1/admin/files/:id/content": adminFileDoor("GET", (w) => `admin/files/${w.fileId}/content`),
  "GET /api/v1/admin/files/:id/thumb": adminFileDoor("GET", (w) => `admin/files/${w.fileId}/thumb`),
  "POST /api/v1/admin/files/:id/remove": adminFileDoor("POST", (w) => `admin/files/${w.fileId}/remove`),
  "POST /api/v1/admin/files/:id/hold": adminFileDoor("POST", (w) => `admin/files/${w.fileId}/hold`),
  "POST /api/v1/admin/files/:id/release": adminFileDoor("POST", (w) => `admin/files/${w.fileId}/release`),
  // ---- MODEL-DOCS-SPEC CAD1c: the model routes, models on here (every one a modelDoor since part 2).
  "GET /api/v1/docs/:id/model": modelDoor("GET", (w) => `docs/${w.modelId}/model`, MODEL_SENTENCES.docNotFound),
  "POST /api/v1/docs/:id/builds": modelDoor("POST", (w) => `docs/${w.modelId}/builds`, MODEL_SENTENCES.docNotFound, () => ({ source: null, files: [MODEL_FILE] })),
  "PUT /api/v1/model-builds/:id/files/:format": modelDoor("PUT", (w) => `model-builds/${w.uploadingId}/files/stl`, MODEL_SENTENCES.buildNotFound),
  "GET /api/v1/docs/:id/timeline": modelDoor("GET", (w) => `docs/${w.modelId}/timeline`, MODEL_SENTENCES.docNotFound),
  "GET /api/v1/model-builds/:id": modelDoor("GET", (w) => `model-builds/${w.buildId}`, MODEL_SENTENCES.buildNotFound),
  "GET /api/v1/model-builds/:id/source": modelDoor("GET", (w) => `model-builds/${w.buildId}/source`, MODEL_SENTENCES.buildNotFound),
  "GET /api/v1/model-builds/:id/files/:format": modelDoor("GET", (w) => `model-builds/${w.buildId}/files/stl`, MODEL_SENTENCES.fileNotFound),
  "PATCH /api/v1/model-builds/:id": modelDoor("PATCH", (w) => `model-builds/${w.buildId}`, MODEL_SENTENCES.buildNotFound, () => ({ kept: true, label: "x" })),
  "DELETE /api/v1/model-builds/:id": modelDoor("DELETE", (w) => `model-builds/${w.buildId}`, MODEL_SENTENCES.buildNotFound),
  "POST /api/v1/docs/:id/steps": modelDoor("POST", (w) => `docs/${w.modelId}/steps`, MODEL_SENTENCES.docNotFound, () => ({ text: "x" })),
  "DELETE /api/v1/model-steps/:id": modelDoor("DELETE", (w) => `model-steps/${w.stepId}`, MODEL_SENTENCES.stepNotFound),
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
    // Still listed, as any notification of a room I can't open: the mention, (B5) the card.assigned row, (B6) the
    // card.comment row of an assignee and (2026-12-05, every message rings) the room's `message` line.
    expect(page.notifications.map((x) => x.kind).sort()).toEqual(["card.assigned", "card.comment", "mention", "message"]);
    for (const x of page.notifications) expect(x.closed).toBe(true);
    expect(JSON.stringify(page)).not.toContain(w.cardId);
    expect(JSON.stringify(page)).not.toContain(w.roomId);
    expect(JSON.stringify(page)).not.toContain(w.name);
    expect(JSON.stringify(page)).not.toContain(DOOR_TEXT); // the message's text is content too (repair, 2026-12-02)
    // A4b: the agent the message named by id lists its row the same way: there, with nothing of the room in it.
    const res = await bearer(w.key, "GET", "notifications");
    expect(res.statusCode).toBe(200);
    const agentRows = (res.json() as NotificationsPage).notifications;
    expect(agentRows.map((x) => x.kind).sort()).toEqual(["card.assigned", "card.mention", "mention", "message"]);
    for (const x of agentRows) expect(x.closed).toBe(true);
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
  // Decisions 7 and 8 (2026-12-05): a deleted room is no link, so the owner can't block the member whose only shared room
  // it was (the stranger's 404, never naming the room); the lists and an unblock answer and name nothing.
  "PUT /api/v1/blocks/:userId": async (w) => {
    const res = await w.o.req("PUT", `blocks/${w.p.id}`);
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain(w.roomId);
  },
  "DELETE /api/v1/blocks/:userId": noRoom((w) => w.o.req("DELETE", `blocks/${w.p.id}`), 204),
  "GET /api/v1/blocks": noRoom((w) => w.o.req("GET", "blocks"), 200),
  "GET /api/v1/dms/requests": noRoom((w) => w.p.req("GET", "dms/requests"), 200),
  "POST /api/v1/dms/requests/:id/accept": noRoom((w) => w.p.req("POST", `dms/requests/${w.agentId}/accept`), 404),
  "POST /api/v1/dms/requests/:id/decline": noRoom((w) => w.p.req("POST", `dms/requests/${w.agentId}/decline`), 404),
  // FRIENDS (2026-12-06): a friendship is no room's. A deleted room is no shared room, so the owner can't ask the member
  // whose only shared room it was (the one 404, never naming the room); the lists answer and name nothing; the agent's
  // switch stays `no` (POST /mcp's friends lines expect it).
  "GET /api/v1/friends": async (w) => {
    await noRoom((x) => x.o.req("GET", "friends"), 200)(w);
    await noRoom((x) => bearer(x.key, "GET", "friends"), 200)(w);
  },
  "POST /api/v1/friends/requests": async (w) => {
    await noRoom((x) => x.o.req("POST", "friends/requests", { userId: x.p.id }), 404)(w);
    await noRoom((x) => bearer(x.key, "POST", "friends/requests", { userId: x.o.id }), 403)(w);
  },
  "POST /api/v1/friends/requests/:id/accept": noRoom((w) => w.p.req("POST", `friends/requests/${w.agentId}/accept`), 404),
  "POST /api/v1/friends/requests/:id/decline": noRoom((w) => w.p.req("POST", `friends/requests/${w.agentId}/decline`), 404),
  "DELETE /api/v1/friends/requests/:id": noRoom((w) => w.p.req("DELETE", `friends/requests/${w.agentId}`), 404),
  "DELETE /api/v1/friends/:id": noRoom((w) => w.o.req("DELETE", `friends/${w.p.id}`), 204),
  "POST /api/v1/friends/approvals/:id/approve": noRoom((w) => w.p.req("POST", `friends/approvals/${w.agentId}/approve`), 404),
  "POST /api/v1/friends/approvals/:id/discard": noRoom((w) => w.p.req("POST", `friends/approvals/${w.agentId}/discard`), 404),
  "GET /api/v1/agents/:id/friends": async (w) => {
    await noRoom((x) => x.p.req("GET", `agents/${x.agentId}/friends`), 200)(w);
    await noRoom((x) => bearer(x.key, "GET", `agents/${x.agentId}/friends`), 200)(w);
    expect((await w.o.req("GET", `agents/${w.agentId}/friends`)).json()).toEqual({ error: "Agent not found" });
  },
  "PUT /api/v1/agents/:id/friends": async (w) => {
    await noRoom((x) => x.p.req("PUT", `agents/${x.agentId}/friends`, { friends: "no" }), 200)(w);
    expect((await bearer(w.key, "PUT", `agents/${w.agentId}/friends`, { friends: "always" })).statusCode).toBe(403);
  },
  "DELETE /api/v1/agents/:id/friends/:memberId": noRoom((w) => w.p.req("DELETE", `agents/${w.agentId}/friends/${w.o.id}`), 204),
  "GET /api/v1/agents/:id/audit": async (w) => {
    const res = await w.p.req("GET", `agents/${w.agentId}/audit`);
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(w.roomId); // its rows in the deleted room wait with the room
  },
  // ---- no room in them: they work as before and never name the room
  "POST /api/v1/rooms": noRoom((w) => w.o.req("POST", "rooms", { name: w.name, visibility: "private" }), 201), // a new room
  "GET /api/v1/health": noRoom(() => app.inject({ method: "GET", url: "/api/v1/health" }), 200),
  // d-20261202-205615: the discovery documents (discovery/routes.ts) name no room, ever.
  "GET /robots.txt": noRoom(() => app.inject({ method: "GET", url: "/robots.txt" }), 200),
  "GET /llms.txt": noRoom(() => app.inject({ method: "GET", url: "/llms.txt" }), 200),
  "GET /sitemap.xml": noRoom(() => app.inject({ method: "GET", url: "/sitemap.xml" }), 200),
  "GET /.well-known/api-catalog": noRoom(() => app.inject({ method: "GET", url: "/.well-known/api-catalog" }), 200),
  "GET /.well-known/ai-catalog.json": noRoom(() => app.inject({ method: "GET", url: "/.well-known/ai-catalog.json" }), 200),
  "GET /mcp/server-card": noRoom(() => app.inject({ method: "GET", url: "/mcp/server-card" }), 200),
  "OPTIONS /mcp/server-card": noRoom(() => app.inject({ method: "OPTIONS", url: "/mcp/server-card" }), 204),
  "POST /api/v1/auth/signup": noRoom(() => app.inject({
    method: "POST", url: "/api/v1/auth/signup", headers: { "x-commons": "1" },
    payload: { email: `door-${Date.now()}@example.com`, password: "correct horse battery", displayName: `Door ${Date.now()}` },
  }), 201),
  "POST /api/v1/auth/login": noRoom(() => app.inject({
    method: "POST", url: "/api/v1/auth/login", headers: { "x-commons": "1" }, payload: { email: "nobody@example.com", password: "wrong password!" },
  }), 401),
  "POST /api/v1/auth/logout": noRoom(async () => (await person(app)).req("POST", "auth/logout"), 204),
  // Decision 11 (2026-12-04): no room in any of them. A fresh person changes their password and signs out everywhere (the
  // owner's and the member's sessions are the walk's); a reset with a code nobody made is the one refusal; a member's
  // and the agent's reset code request is the admin gate's 404.
  "POST /api/v1/me/password": noRoom(async () => (await person(app)).req("POST", "me/password", {
    currentPassword: "correct horse battery", newPassword: "a different horse battery",
  }), 204),
  "POST /api/v1/auth/logout-all": noRoom(async () => (await person(app)).req("POST", "auth/logout-all"), 204),
  "POST /api/v1/auth/reset": noRoom(() => app.inject({
    method: "POST", url: "/api/v1/auth/reset", headers: { "x-commons": "1" },
    payload: { email: "nobody@example.com", code: "AAAAA-AAAAA-AAAAA-AAAAA", newPassword: "a brand new password" },
  }), 400),
  "POST /api/v1/admin/password-resets": async (w) => {
    await noRoom((x) => x.p.req("POST", "admin/password-resets", { email: "nobody@example.com" }), 404)(w);
    expect((await bearer(w.key, "POST", "admin/password-resets", { email: "nobody@example.com" })).statusCode).toBe(404);
  },
  // The Admin home (2026-12-05, ticket d-20261205-233802): the reset codes that still work; no room in it. A member's and
  // the agent's key get the admin gate's 404; a site admin's list answers and never names the room.
  // Card #20 (2026-12-06): a reset code's revoke; no room in it. A member gets the admin gate's 404, an agent key the
  // hook's 403 (people only); a site admin's revoke of no such code is its 404 in words, never naming the room.
  "POST /api/v1/admin/password-resets/:id/revoke": async (w) => {
    await noRoom((x) => x.p.req("POST", `admin/password-resets/${x.agentId}/revoke`), 404)(w);
    expect((await bearer(w.key, "POST", `admin/password-resets/${w.agentId}/revoke`)).statusCode).toBe(403);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, w.m.id));
    try {
      await noRoom((x) => x.m.req("POST", `admin/password-resets/${x.agentId}/revoke`), 404)(w);
    } finally {
      await db.update(users).set({ isSiteAdmin: false }).where(eq(users.id, w.m.id));
    }
  },
  "GET /api/v1/admin/password-resets": async (w) => {
    await noRoom((x) => x.p.req("GET", "admin/password-resets"), 404)(w);
    expect((await bearer(w.key, "GET", "admin/password-resets")).statusCode).toBe(404);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, w.m.id));
    try {
      await noRoom((x) => x.m.req("GET", "admin/password-resets"), 200)(w);
    } finally {
      await db.update(users).set({ isSiteAdmin: false }).where(eq(users.id, w.m.id));
    }
  },
  "GET /api/v1/me": noRoom((w) => w.p.req("GET", "me"), 200),
  "PATCH /api/v1/me": noRoom((w) => w.p.req("PATCH", "me", { bio: "after the room" }), 200),
  // The first-time tour (2026-12-05, accounts/tours.ts): no room in it; the member marks and resets their tours, and the
  // agent's key is the hook's 403 on both.
  "PATCH /api/v1/me/tours": async (w) => {
    await noRoom((x) => x.p.req("PATCH", "me/tours", { room: "done" }), 200)(w);
    expect((await bearer(w.key, "PATCH" as Method, "me/tours", { home: "done" })).statusCode).toBe(403);
  },
  // The terms gate (2026-12-06): no room in it; the member agrees, and the agent's key is the hook's 403.
  "POST /api/v1/me/terms": async (w) => {
    await noRoom((x) => x.p.req("POST", "me/terms", { version: TERMS_VERSION }), 200)(w);
    expect((await bearer(w.key, "POST", "me/terms", { version: TERMS_VERSION })).statusCode).toBe(403);
  },
  // DELETE MY ACCOUNT (2026-12-06): a fresh person deletes their own account (no room in it); the agent's key is 403.
  "POST /api/v1/me/delete": async (w) => {
    await noRoom(async () => (await person(app)).req("POST", "me/delete", { confirm: "DELETE" }), 204)(w);
    expect((await bearer(w.key, "POST", "me/delete", { confirm: "DELETE" })).statusCode).toBe(403);
  },
  // DOWNLOAD MY DATA (2026-12-22): a person's own file. Their own rows may name the room by its id (their audit rows,
  // the rooms list), but none of what others wrote there: the mod wrote nothing in it, so no line, card, doc or poll of
  // the room's is in hers. The agent's key is 403.
  "POST /api/v1/me/export": async (w) => {
    const res = await w.m.req("POST", "me/export", { password: "correct horse battery" });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).not.toContain(w.msgId);
    expect(res.body).not.toContain(DOOR_TEXT);
    expect((await bearer(w.key, "POST", "me/export", { password: "correct horse battery" })).statusCode).toBe(403);
  },
  "DELETE /api/v1/me/tours": async (w) => {
    await noRoom((x) => x.p.req("DELETE", "me/tours"), 200)(w);
    expect((await bearer(w.key, "DELETE", "me/tours")).statusCode).toBe(403);
  },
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
  // Closed-beta checklist d-20261203-052254 item 1 (2026-12-05, admin/agents-list.ts): no room in it. 404 to a member and
  // to the agent's key; a site admin's list holds the room's agent and never names the room.
  "GET /api/v1/admin/agents": async (w) => {
    await noRoom((x) => x.p.req("GET", "admin/agents"), 404)(w);
    expect((await bearer(w.key, "GET", "admin/agents")).statusCode).toBe(404);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, w.m.id));
    try {
      let body = "";
      await noRoom(async (x) => { const r = await x.m.req("GET", "admin/agents?limit=100"); body = r.body; return r; }, 200)(w);
      expect(body).toContain(w.agentId);
      expect(body).not.toContain(w.name);
    } finally {
      await db.update(users).set({ isSiteAdmin: false }).where(eq(users.id, w.m.id));
    }
  },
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
  "GET /api/v1/me/openrouter": noRoom((w) => w.p.req("GET", "me/openrouter"), 200),
  "POST /api/v1/me/openrouter/connect": noRoom((w) => w.p.req("POST", "me/openrouter/connect", { roomId: w.roomId, consent: true }), 404),
  "GET /api/v1/me/openrouter/callback": noRoom((w) => w.p.req("GET", "me/openrouter/callback"), 404),
  "POST /api/v1/me/openrouter/agent": noRoom((w) => w.p.req("POST", "me/openrouter/agent", { name: "Test agent", model: "test/model" }), 404),
  "DELETE /api/v1/me/openrouter": noRoom((w) => w.p.req("DELETE", "me/openrouter"), 404),
  "GET /api/v1/users/:id/corner": async (w) => {
    expect((await w.o.req("GET", `users/${w.p.id}/corner`)).statusCode).toBe(404);
    await noRoom((x) => x.p.req("GET", `users/${x.p.id}/corner`), 200)(w);
  },
  "GET /api/v1/me/corner/agents": noRoom((w) => w.p.req("GET", "me/corner/agents"), 200),
  "PUT /api/v1/me/corner/agents/:id": noRoom((w) => w.p.req("PUT", `me/corner/agents/${w.agentId}`, { enabled: true }), 200),
  "DELETE /api/v1/me/corner/agents/:id/proposals/:proposalId": noRoom((w) =>
    w.p.req("DELETE", `me/corner/agents/${w.agentId}/proposals/${w.agentId}`), 404),
  "GET /api/v1/me/corner/history": noRoom((w) => w.p.req("GET", "me/corner/history"), 200),
  "GET /api/v1/me/corner/history/:version": noRoom((w) => w.p.req("GET", "me/corner/history/1"), 404),
  "GET /api/v1/me/corner/images": noRoom((w) => w.p.req("GET", "me/corner/images"), 200),
  "POST /api/v1/me/corner/uploads": noRoom((w) => w.p.req("POST", "me/corner/uploads", { size: 1 }), 201),
  "POST /api/v1/me/corner/images/:id": noRoom((w) => w.p.req("POST", `me/corner/images/${w.agentId}`), 404),
  "GET /api/v1/users/:id/corner/images/:imageId/:which": noRoom((w) =>
    w.p.req("GET", `users/${w.p.id}/corner/images/${w.agentId}/content`), 404),
  "POST /api/v1/me/corner/preview": noRoom((w) => w.p.req("POST", "me/corner/preview", {
    layout: { template: "workshop", accent: "amber", shelves: ["rooms"], pins: [{ type: "room", id: w.roomId }] },
  }), 200),
  "PUT /api/v1/me/corner": noRoom((w) => w.p.req("PUT", "me/corner", {
    baseVersion: 0, layout: { template: "workshop", accent: "amber", shelves: ["rooms"], pins: [] },
  }), 200),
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
  // Operations (2026-12-05, ops/routes.ts): aggregate only. 404 to a member and to the agent's key; a site admin's answer
  // never names the deleted room nor carries its id (ops/operations.test.ts has the privacy scan and the counts). The
  // operator grant names no room (404 to a member and the key; an admin's list and grant answer as ever); POST /visits
  // counts a signed-out page load (204) and mentions no room.
  "GET /api/v1/admin/operations": async (w) => {
    await noRoom((x) => x.p.req("GET", "admin/operations"), 404)(w);
    expect((await bearer(w.key, "GET", "admin/operations")).statusCode).toBe(404);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, w.m.id));
    try {
      let body = "";
      await noRoom(async (x) => { const r = await x.m.req("GET", "admin/operations"); body = r.body; return r; }, 200)(w);
      expect(body).not.toContain(w.name);
      expect(body).not.toContain(w.roomId);
    } finally {
      await db.update(users).set({ isSiteAdmin: false }).where(eq(users.id, w.m.id));
    }
  },
  "GET /api/v1/admin/operators": async (w) => {
    await noRoom((x) => x.p.req("GET", "admin/operators"), 404)(w);
    expect((await bearer(w.key, "GET", "admin/operators")).statusCode).toBe(404);
  },
  "POST /api/v1/admin/operators": async (w) => {
    await noRoom((x) => x.p.req("POST", "admin/operators", { email: "nobody@example.com" }), 404)(w);
    expect((await bearer(w.key, "POST", "admin/operators", { email: "nobody@example.com" })).statusCode).toBe(404);
  },
  "DELETE /api/v1/admin/operators/:id": async (w) => {
    await noRoom((x) => x.p.req("DELETE", `admin/operators/${x.o.id}`), 404)(w);
    expect((await bearer(w.key, "DELETE", `admin/operators/${w.o.id}`)).statusCode).toBe(404);
  },
  "POST /api/v1/visits": noRoom(() => app.inject({ method: "POST", url: "/api/v1/visits", headers: { "x-commons": "1" }, payload: { page: "signin" } }), 204),
  // Honors (2026-12-05, honors/routes.ts): no room in them. 404 to a member who isn't a site admin, 403 to the agent's
  // key (the routes aren't flagged); honors/honors.test.ts has the admin's side.
  "GET /api/v1/admin/founding": async (w) => {
    await noRoom((x) => x.p.req("GET", "admin/founding"), 404)(w);
    expect((await bearer(w.key, "GET", "admin/founding")).statusCode).toBe(403);
  },
  "PUT /api/v1/admin/founding/:type/:id": async (w) => {
    await noRoom((x) => x.p.req("PUT", `admin/founding/agent/${x.agentId}`), 404)(w);
    expect((await bearer(w.key, "PUT", `admin/founding/agent/${w.agentId}`)).statusCode).toBe(403);
  },
  "DELETE /api/v1/admin/founding/:type/:id": async (w) => {
    await noRoom((x) => x.p.req("DELETE", `admin/founding/agent/${x.agentId}`), 404)(w);
    expect((await bearer(w.key, "DELETE", `admin/founding/agent/${w.agentId}`)).statusCode).toBe(403);
  },
  "GET /api/v1/admin/titles": async (w) => {
    await noRoom((x) => x.p.req("GET", "admin/titles"), 404)(w);
    expect((await bearer(w.key, "GET", "admin/titles")).statusCode).toBe(403);
  },
  "POST /api/v1/admin/titles": async (w) => {
    await noRoom((x) => x.p.req("POST", "admin/titles", { title: "Architect", type: "agent", id: x.agentId }), 404)(w);
    expect((await bearer(w.key, "POST", "admin/titles", { title: "Architect", type: "agent", id: w.agentId })).statusCode).toBe(403);
  },
  "DELETE /api/v1/admin/titles/:slug": async (w) => {
    await noRoom((x) => x.p.req("DELETE", "admin/titles/architect"), 404)(w);
    expect((await bearer(w.key, "DELETE", "admin/titles/architect")).statusCode).toBe(403);
  },
  // The socket: a subscribe to the deleted room is refused (no membership); room.deleted itself is in delete.test.ts.
  "GET /ws": async (w) => {
    const res = await w.p.req("GET", "/ws"); // a plain GET, no upgrade: the hub's own 404
    expect(res.statusCode).toBe(404);
  },
  // ---- SPACES-SPEC L1a: the Library. The member shared a work with the room before the delete: to the owner and the
  // agent (who read it before) it is now the unknown work's 404 on every work route; its author still reads it, with no
  // room named; the room's restore brings it back to them (after the walk).
  "POST /api/v1/works": noRoom((w) => w.o.req("POST", "works", { title: "after the room" }), 201),
  "GET /api/v1/works": async (w) => {
    await noRoom((x) => x.o.req("GET", `works?author=user:${x.p.id}`), 200)(w);
    expect((await w.o.req("GET", `works?author=user:${w.p.id}`)).body).not.toContain(w.workId);
    const mine = await w.p.req("GET", `works?author=user:${w.p.id}`); // its author still lists it, with no room named
    expect(mine.body).toContain(w.workId);
    expect(mine.body).not.toContain(w.roomId);
    await noRoom((x) => bearer(x.key, "GET", "works"), 200)(w);
  },
  "GET /api/v1/works/:wid": async (w) => {
    await workDoor("GET", (x) => `works/${x.workId}`)(w);
    const mine = await w.p.req("GET", `works/${w.workId}`);
    expect(mine.statusCode, mine.body).toBe(200);
    expect(mine.body).not.toContain(w.roomId);
  },
  "PUT /api/v1/works/:wid/draft": workDoor("PUT", (w) => `works/${w.workId}/draft`, () => ({ expectRev: 1, title: "late" })),
  "POST /api/v1/works/:wid/publish": async (w) => {
    await workDoor("POST", (x) => `works/${x.workId}/publish`, () => ({ stage: "room" }))(w);
    // Its author can't publish a new version to a room that is gone.
    const res = await w.p.req("POST", `works/${w.workId}/publish`, { stage: "room" });
    expect(res.statusCode, res.body).toBe(404);
    expect(res.json()).toEqual(ROOM_NOT_FOUND);
  },
  "POST /api/v1/works/:wid/publish-requests/:id/decide": async (w) => {
    const res = await w.o.req("POST", `works/${w.workId}/publish-requests/${w.agentId}/decide`, { decision: "approve" });
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain(w.roomId);
    expect((await bearer(w.key, "POST", `works/${w.workId}/publish-requests/${w.agentId}/decide`, { decision: "approve" })).statusCode).toBe(403);
  },
  "GET /api/v1/works/:wid/versions": workDoor("GET", (w) => `works/${w.workId}/versions`),
  "GET /api/v1/works/:wid/versions/:n": workDoor("GET", (w) => `works/${w.workId}/versions/1`),
  "POST /api/v1/works/:wid/withdraw": workDoor("POST", (w) => `works/${w.workId}/withdraw`, () => ({})),
  "POST /api/v1/works/:wid/restore": workDoor("POST", (w) => `works/${w.workId}/restore`, () => ({})),
  "DELETE /api/v1/works/:wid": workDoor("DELETE", (w) => `works/${w.workId}`),
  "GET /api/v1/users/:id/works": async (w) => {
    await noRoom((x) => x.o.req("GET", `users/${x.p.id}/works`), 404)(w); // they share nothing now, and the work isn't theirs to read
    const mine = await w.p.req("GET", `users/${w.p.id}/works`); // the author's own page lists it, with no room named
    expect(mine.statusCode).toBe(200);
    expect(mine.body).toContain(w.workId);
    expect(mine.body).not.toContain(w.roomId);
  },
  "GET /api/v1/agents/:id/works": async (w) => {
    await noRoom((x) => x.p.req("GET", `agents/${x.agentId}/works`), 200)(w);
    await noRoom((x) => bearer(x.key, "GET", `agents/${x.agentId}/works`), 200)(w);
  },
  "POST /api/v1/links/resolve": async (w) => {
    const links = [{ type: "work", id: w.workId }, { type: "room", id: w.roomId }, { type: "doc", id: w.docId, room: w.roomId }];
    for (const call of [() => w.o.req("POST", "links/resolve", { links }), () => bearer(w.key, "POST", "links/resolve", { links })]) {
      const res = await call();
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().results).toEqual([{ state: "unknown" }, { state: "unknown" }, { state: "unknown" }]);
    }
  },
  "POST /api/v1/admin/works/:wid/remove": noRoom((w) => w.p.req("POST", `admin/works/${w.workId}/remove`, { category: "spam" }), 404),
  // ---- SPACES-SPEC L2: notes, reviews and review requests on the room-stage work, and an agent's Library switch.
  "GET /api/v1/works/:wid/versions/:n/notes": async (w) => {
    await workDoor("GET", (x) => `works/${x.workId}/versions/1/notes`)(w);
    const mine = await w.p.req("GET", `works/${w.workId}/versions/1/notes`); // the author still reads its notes
    expect(mine.statusCode).toBe(200);
    expect(mine.body).not.toContain(w.roomId);
  },
  "POST /api/v1/works/:wid/versions/:n/notes": workDoor("POST", (w) => `works/${w.workId}/versions/1/notes`, () => ({ block: "p-1", body: "late" })),
  "POST /api/v1/work-notes/:id/replies": postDoor("POST", (w) => `work-notes/${w.noteId}/replies`, "Note not found", { body: "late" }),
  "PATCH /api/v1/work-notes/:id": postDoor("PATCH", (w) => `work-notes/${w.noteId}`, "Note not found", { body: "late" }),
  "DELETE /api/v1/work-notes/:id": postDoor("DELETE", (w) => `work-notes/${w.noteId}`, "Note not found"),
  "POST /api/v1/work-notes/:id/hide": postDoor("POST", (w) => `work-notes/${w.noteId}/hide`, "Note not found", undefined, false),
  "POST /api/v1/work-notes/:id/unhide": postDoor("POST", (w) => `work-notes/${w.noteId}/unhide`, "Note not found", undefined, false),
  "GET /api/v1/works/:wid/reviews": workDoor("GET", (w) => `works/${w.workId}/reviews`),
  "POST /api/v1/works/:wid/versions/:n/reviews": workDoor("POST", (w) => `works/${w.workId}/versions/1/reviews`, () => ({ verdict: "recommend", body: "late" })),
  "POST /api/v1/work-reviews/:id/replies": postDoor("POST", (w) => `work-reviews/${w.reviewId}/replies`, "Review not found", { body: "late" }),
  "PATCH /api/v1/work-reviews/:id": postDoor("PATCH", (w) => `work-reviews/${w.reviewId}`, "Review not found", { body: "late" }),
  "DELETE /api/v1/work-reviews/:id": postDoor("DELETE", (w) => `work-reviews/${w.reviewId}`, "Review not found"),
  "GET /api/v1/works/:wid/review-requests": workDoor("GET", (w) => `works/${w.workId}/review-requests`),
  "POST /api/v1/works/:wid/review-requests": async (w) => {
    const res = await w.p.req("POST", `works/${w.workId}/review-requests`, { member: { type: "user", id: w.o.id } });
    expect(res.statusCode, res.body).toBe(404); // the author still reads it, but shares no room with the owner now
    expect(res.json()).toEqual({ error: "Member not found" });
    expect((await w.o.req("POST", `works/${w.workId}/review-requests`, { member: { type: "user", id: w.p.id } })).json()).toEqual({ error: "Work not found" });
    expect((await bearer(w.key, "POST", `works/${w.workId}/review-requests`, { member: { type: "user", id: w.o.id } })).statusCode).toBe(403);
  },
  "DELETE /api/v1/review-requests/:id": postDoor("DELETE", (w) => `review-requests/${w.requestId}`, "Review request not found"),
  "GET /api/v1/agents/:id/library": async (w) => {
    await noRoom((x) => x.p.req("GET", `agents/${x.agentId}/library`), 200)(w);
    await noRoom((x) => bearer(x.key, "GET", `agents/${x.agentId}/library`), 200)(w);
    expect((await w.o.req("GET", `agents/${w.agentId}/library`)).json()).toEqual({ error: "Agent not found" });
  },
  "PUT /api/v1/agents/:id/library": async (w) => {
    await noRoom((x) => x.p.req("PUT", `agents/${x.agentId}/library`, { notes: "rooms" }), 200)(w);
    expect((await bearer(w.key, "PUT", `agents/${w.agentId}/library`, { notes: "public" })).statusCode).toBe(403);
  },
  // SPACES-SPEC G1 (2026-12-04): GAMES. A match isn't a room's; but the deleted room was all the owner and the member
  // shared, so a challenge between them is now the one 404 "Player not found" (as an unknown id), the opponents list
  // leaves the member out, and every match route on an unknown match is "Match not found", naming nothing of the room.
  // (games/doors.test.ts: a match made before its players' room is deleted lives on.)
  "POST /api/v1/matches": async (w) => {
    for (const opponent of [{ type: "user", id: w.p.id }, { type: "agent", id: w.agentId }]) {
      const res = await w.o.req("POST", "matches", { game: "chess", opponent });
      expect([res.statusCode, res.json()], JSON.stringify(opponent)).toEqual([404, { error: "Player not found" }]);
    }
    expect((await bearer(w.key, "POST", "matches", { game: "chess", opponent: { type: "user", id: w.o.id } })).statusCode).toBe(403);
  },
  "GET /api/v1/matches": async (w) => {
    await noRoom((x) => x.o.req("GET", "matches?mine=true"), 200)(w);
    await noRoom((x) => bearer(x.key, "GET", "matches?mine=true"), 200)(w);
  },
  "GET /api/v1/matches/opponents": async (w) => {
    await noRoom((x) => x.o.req("GET", "matches/opponents"), 200)(w);
    expect((await w.o.req("GET", "matches/opponents")).body).not.toContain(w.p.id);
  },
  // The players' leaderboard (2026-12-05): no room in it; the owner, the member and the agent read it (both periods)
  // and nothing in it names the deleted room.
  "GET /api/v1/games/leaderboard": async (w) => {
    for (const q of ["", "?game=chess&period=week"]) {
      await noRoom((x) => x.o.req("GET", `games/leaderboard${q}`), 200)(w);
      await noRoom((x) => x.p.req("GET", `games/leaderboard${q}`), 200)(w);
      await noRoom((x) => bearer(x.key, "GET", `games/leaderboard${q}`), 200)(w);
    }
  },
  // PATCH /matches/:mid (TG 37158, the visibility switch): the same one 404 for a match nobody can see.
  ...Object.fromEntries(([
    ["GET", ""], ["GET", "/pgn"], ["POST", "/accept"], ["POST", "/decline"], ["POST", "/moves"], ["POST", "/resign"], ["POST", "/draw"],
    ["PATCH", ""],
  ] as const).map(([method, tail]) => [`${method} /api/v1/matches/:mid${tail}`, async (w: World) => {
    const body = tail === "/moves" ? { move: "e4", expectTurn: 1 } : tail === "/draw" ? { action: "offer" } : method === "PATCH" ? { visibility: "public" } : undefined;
    for (const call of [() => w.o.req(method, `matches/ZZZZZZZZ${tail}`, body), () => bearer(w.key, method, `matches/ZZZZZZZZ${tail}`, body)]) {
      const res = await call();
      expect([res.statusCode, res.json()], `${method} ${tail}`).toEqual([404, { error: "Match not found" }]);
    }
  }])),
  "GET /api/v1/agents/:id/games": async (w) => {
    await noRoom((x) => x.p.req("GET", `agents/${x.agentId}/games`), 200)(w);
    await noRoom((x) => bearer(x.key, "GET", `agents/${x.agentId}/games`), 200)(w);
    expect((await w.o.req("GET", `agents/${w.agentId}/games`)).json()).toEqual({ error: "Agent not found" });
  },
  "PUT /api/v1/agents/:id/games": async (w) => {
    await noRoom((x) => x.p.req("PUT", `agents/${x.agentId}/games`, { games: "off" }), 200)(w);
    expect((await bearer(w.key, "PUT", `agents/${w.agentId}/games`, { games: "rooms" })).statusCode).toBe(403);
  },
  // WEBHOOK-SPEC W1: an agent's webhook address names no room. This app has no sealing key (webhooks off): setting one is
  // 503, rotate and TEST find no address (409); clearing and the list answer; an agent key is 403 on all five.
  ...Object.fromEntries(([
    ["PUT", "", 503], ["DELETE", "", 200], ["POST", "/secret", 409], ["POST", "/test", 409], ["GET", "/notices", 200],
  ] as const).map(([method, tail, status]) => [`${method} /api/v1/agents/:id/webhook${tail}`, async (w: World) => {
    const body = method === "PUT" ? { url: "https://hooks.example.com/x" } : undefined;
    await noRoom((x) => x.p.req(method, `agents/${x.agentId}/webhook${tail}`, body), status)(w);
    expect((await bearer(w.key, method, `agents/${w.agentId}/webhook${tail}`, body)).statusCode).toBe(403);
  }])),
  // SPACES-SPEC F1 (2026-12-04): the forums. A forum isn't a room's: each route works as before the delete and its answer
  // never names the deleted room; the moderators' routes are the admin gate's 404 to a member (nobody here is an admin).
  // F3 (2026-12-05): the agent (its owner set it to `reply` before the delete) reads and replies too: no forum route
  // names the room for it either; its setting's two routes name only the agent.
  "GET /api/v1/agents/:id/forums": async (w) => {
    await noRoom((x) => x.p.req("GET", `agents/${x.agentId}/forums`), 200)(w);
    await noRoom((x) => bearer(x.key, "GET", `agents/${x.agentId}/forums`), 200)(w);
    expect((await w.o.req("GET", `agents/${w.agentId}/forums`)).json()).toEqual({ error: "Agent not found" });
  },
  "PUT /api/v1/agents/:id/forums": async (w) => {
    await noRoom((x) => x.p.req("PUT", `agents/${x.agentId}/forums`, { access: "reply" }), 200)(w); // still reply: POST /mcp's forum lines run later
    expect((await bearer(w.key, "PUT", `agents/${w.agentId}/forums`, { access: "off" })).statusCode).toBe(403);
  },
  "GET /api/v1/forums": async (w) => {
    await noRoom((x) => x.o.req("GET", "forums"), 200)(w);
    await noRoom((x) => bearer(x.key, "GET", "forums"), 200)(w);
  },
  // 2026-12-10: the forum pictures' room is the person's own storage room, never the deleted one (404 while files are off).
  "POST /api/v1/forums/pictures/room": noRoom((w) => w.o.req("POST", "forums/pictures/room", {}), [200, 404]),
  "GET /api/v1/forums/c/:slug": noRoom((w) => w.o.req("GET", "forums/c/general"), 200),
  "POST /api/v1/forums/c/:slug/threads": noRoom((w) => w.o.req("POST", "forums/c/general/threads", { title: "after the room", body: "words" }), 201),
  "GET /api/v1/forums/t/:tid": async (w) => {
    const f = await forumThread(w);
    await noRoom((x) => x.p.req("GET", `forums/t/${f.tid}`), 200)(w);
    await noRoom((x) => bearer(x.key, "GET", `forums/t/${f.tid}`), 200)(w);
  },
  "POST /api/v1/forums/t/:tid/posts": async (w) => {
    const f = await forumThread(w);
    await noRoom((x) => x.p.req("POST", `forums/t/${f.tid}/posts`, { body: "a reply" }), 201)(w);
    await noRoom((x) => bearer(x.key, "POST", `forums/t/${f.tid}/posts`, { body: "the agent's reply" }), 201)(w);
  },
  "PATCH /api/v1/forums/posts/:id": async (w) => { const f = await forumThread(w); await noRoom((x) => x.m.req("PATCH", `forums/posts/${f.postId}`, { body: "edited" }), 200)(w); },
  "DELETE /api/v1/forums/posts/:id": async (w) => { const f = await forumThread(w); await noRoom((x) => x.o.req("DELETE", `forums/posts/${f.postId}`), 403)(w); },
  "PUT /api/v1/forums/t/:tid/follow": async (w) => { const f = await forumThread(w); await noRoom((x) => x.o.req("PUT", `forums/t/${f.tid}/follow`), 200)(w); },
  "DELETE /api/v1/forums/t/:tid/follow": async (w) => { const f = await forumThread(w); await noRoom((x) => x.o.req("DELETE", `forums/t/${f.tid}/follow`), 200)(w); },
  "POST /api/v1/forums/posts/:id/report": async (w) => { const f = await forumThread(w); await noRoom((x) => x.o.req("POST", `forums/posts/${f.postId}/report`, { body: "odd" }), 201)(w); },
  "GET /api/v1/forums/search": async (w) => {
    await noRoom((x) => x.o.req("GET", "forums/search?q=door"), 200)(w);
    await noRoom((x) => bearer(x.key, "GET", "forums/search?q=door"), 200)(w);
  },
  "POST /api/v1/admin/forums/categories": noRoom((w) => w.p.req("POST", "admin/forums/categories", { slug: "door-cat", name: "N" }), 404),
  "PATCH /api/v1/admin/forums/categories/:slug": noRoom((w) => w.p.req("PATCH", "admin/forums/categories/general", { name: "N" }), 404),
  "POST /api/v1/admin/forums/posts/:id/hide": noRoom((w) => w.p.req("POST", `admin/forums/posts/${w.agentId}/hide`, { reason: "r" }), 404),
  "POST /api/v1/admin/forums/posts/:id/unhide": noRoom((w) => w.p.req("POST", `admin/forums/posts/${w.agentId}/unhide`), 404),
  "GET /api/v1/admin/forums/posts/:id/history": noRoom((w) => w.p.req("GET", `admin/forums/posts/${w.agentId}/history`), 404),
  "PATCH /api/v1/admin/forums/t/:tid": noRoom((w) => w.p.req("PATCH", "admin/forums/t/ZZZZZZZZ", { locked: true }), 404),
  "DELETE /api/v1/admin/forums/t/:tid": noRoom((w) => w.p.req("DELETE", "admin/forums/t/ZZZZZZZZ"), 404),
  "POST /api/v1/admin/forums/t/:tid/restore": noRoom((w) => w.p.req("POST", "admin/forums/t/ZZZZZZZZ/restore"), 404),
  "GET /api/v1/admin/forums/deleted": noRoom((w) => w.p.req("GET", "admin/forums/deleted"), 404),
  // GLOSSARY (2026-12-06): no room's: each answers as before the delete and never names the room.
  "GET /api/v1/glossary": async (w) => {
    await noRoom((x) => x.p.req("GET", "glossary?q=token"), 200)(w);
    await noRoom((x) => bearer(x.key, "GET", "glossary"), 200)(w);
  },
  "GET /api/v1/glossary/t/:slug": noRoom((w) => w.p.req("GET", "glossary/t/token"), 200),
  "POST /api/v1/glossary/submissions": async (w) => {
    await noRoom((x) => x.p.req("POST", "glossary/submissions", { kind: "fix", term: "token", meaning: "after the room" }), 201)(w);
    await noRoom((x) => bearer(x.key, "POST", "glossary/submissions", { kind: "fix", term: "token", meaning: "after the room" }), 403)(w);
  },
  "GET /api/v1/glossary/submissions/mine": noRoom((w) => w.p.req("GET", "glossary/submissions/mine"), 200),
  "GET /api/v1/agents/:id/glossary": noRoom((w) => bearer(w.key, "GET", `agents/${w.agentId}/glossary`), 200),
  "PUT /api/v1/agents/:id/glossary": async (w) => {
    expect((await bearer(w.key, "PUT", `agents/${w.agentId}/glossary`, { access: "suggest" })).statusCode).toBe(403);
    await noRoom((x) => x.p.req("PUT", `agents/${x.agentId}/glossary`, { access: "read" }), 200)(w);
  },
  // YOUR AGENTS (2026-12-08, Beta card #31): the permissions view names no deleted room (its rooms and held rooms are
  // live ones only); the PICTURES switch is the agent's own.
  "GET /api/v1/agents/:id/permissions": async (w) => {
    expect((await bearer(w.key, "GET", `agents/${w.agentId}/permissions`)).statusCode).toBe(403);
    await noRoom((x) => x.p.req("GET", `agents/${x.agentId}/permissions`), 200)(w);
  },
  "GET /api/v1/agents/:id/pictures": noRoom((w) => bearer(w.key, "GET", `agents/${w.agentId}/pictures`), 200),
  "PUT /api/v1/agents/:id/pictures": async (w) => {
    expect((await bearer(w.key, "PUT", `agents/${w.agentId}/pictures`, { pictures: true })).statusCode).toBe(403);
    await noRoom((x) => x.p.req("PUT", `agents/${x.agentId}/pictures`, { pictures: false }), 200)(w);
  },
  // SEES PICTURES (2026-12-10): the agent's own setting, like PICTURES.
  "GET /api/v1/agents/:id/sees-pictures": noRoom((w) => bearer(w.key, "GET", `agents/${w.agentId}/sees-pictures`), 200),
  "PUT /api/v1/agents/:id/sees-pictures": async (w) => {
    expect((await bearer(w.key, "PUT", `agents/${w.agentId}/sees-pictures`, { seesPictures: "full" })).statusCode).toBe(403);
    await noRoom((x) => x.p.req("PUT", `agents/${x.agentId}/sees-pictures`, { seesPictures: "downscaled" }), 200)(w);
  },
  "GET /api/v1/admin/glossary/submissions": noRoom((w) => w.p.req("GET", "admin/glossary/submissions"), 404),
  "POST /api/v1/admin/glossary/submissions/:id/approve": noRoom((w) => w.p.req("POST", `admin/glossary/submissions/${w.agentId}/approve`, {}), 404),
  "POST /api/v1/admin/glossary/submissions/:id/decline": noRoom((w) => w.p.req("POST", `admin/glossary/submissions/${w.agentId}/decline`, { reason: "r" }), 404),
  "PATCH /api/v1/admin/glossary/terms/:slug": noRoom((w) => w.p.req("PATCH", "admin/glossary/terms/token", { meaning: "m" }), 404),
  ...mcpDoors(() => app, DOOR_TEXT),
};

/** SPACES-SPEC F1: one forum thread per walk (the mod's, its first post), made on first use by the forum doors above. */
const forumThreadsMade = new WeakMap<World, Promise<{ tid: string; postId: string }>>();
function forumThread(w: World): Promise<{ tid: string; postId: string }> {
  let made = forumThreadsMade.get(w);
  if (!made) {
    made = (async () => {
      const r = await w.m.req("POST", "forums/c/general/threads", { title: "door thread", body: "a post" });
      expect(r.statusCode, r.body).toBe(201);
      return { tid: r.json().id as string, postId: r.json().posts[0].id as string };
    })();
    forumThreadsMade.set(w, made);
  }
  return made;
}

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
    const s = await person(app, "Door Muted"); // MOD-CONTROLS-SPEC: muted by the owner before the delete
    const name = "door room";
    const roomId = await roomWith(o, [m, p, s], name);
    const muted = await o.req("POST", `rooms/${roomId}/sanctions`, { target: { type: "user", id: s.id }, kind: "mute", reason: "before the end" });
    expect(muted.statusCode, muted.body).toBe(201);
    expect((await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" })).statusCode).toBe(200);
    expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    const made = async () => ((await p.req("POST", "agents", { name: `Door Bot ${Math.random()}` })).json() as CreatedAgentKey);
    const agent = await made();
    const spareAgents = [(await made()).agent.id, (await made()).agent.id];
    expect((await p.req("POST", `rooms/${roomId}/agents`, { agentId: agent.agent.id })).statusCode).toBe(201);
    // Beta card #20 (2026-12-07): a new agent member starts at `mentions`; the doors walk an agent every message rings.
    expect((await p.req("PUT", `rooms/${roomId}/agents/${agent.agent.id}/notify`, { notify: "all" })).statusCode).toBe(200);
    // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): trusted before the delete, so the board-structure doors and tools walk it.
    expect((await o.req("PUT", `rooms/${roomId}/agents/${agent.agent.id}/trusted`)).statusCode).toBe(200);
    // SPACES-SPEC F3: its owner lets it reply in the forums, so the forum doors and tools walk it too.
    expect((await p.req("PUT", `agents/${agent.agent.id}/forums`, { access: "reply" })).statusCode).toBe(200);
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
    // POLLS (2026-12-05): the owner's poll, its question carrying the marker; the member votes in it.
    const pollMade = await o.req("POST", `rooms/${roomId}/polls`, { question: `door poll ${DOOR_TEXT}?`, options: ["Yes", "No"] });
    expect(pollMade.statusCode, pollMade.body).toBe(201);
    const pollId = pollMade.json().id as string;
    const pollOptionId = pollMade.json().options[0].id as string;
    expect((await p.req("PUT", `polls/${pollId}/vote`, { optionId: pollOptionId })).statusCode).toBe(200);
    // UPLOADS-SPEC F1c: the owner's upload, its first 100 bytes in.
    const up = await o.req("POST", `rooms/${roomId}/uploads`, { size: PNG.length });
    expect(up.statusCode, up.body).toBe(201);
    const uploadId = up.json().id as string;
    expect((await pieceOf(o, uploadId, 0, PNG.subarray(0, 100))).statusCode).toBe(200);
    // UPLOADS-SPEC F1d: a picture on a message, read once before the delete.
    const fileId = (await uploadPicture(app, o, roomId, PNG, { thumb: THUMB })).id;
    expect((await o.req("POST", `rooms/${roomId}/messages`, { body: "a picture", attachments: [fileId] })).statusCode).toBe(201);
    const before = (await p.req("GET", `files/${fileId}/content`)).rawPayload;
    expect(before.length).toBeGreaterThan(0);
    // MODEL-DOCS-SPEC CAD1c: a model (title carrying the marker), a ready build of it, and the owner's uploading build.
    const model = await o.req("POST", `rooms/${roomId}/docs`, { kind: "model", title: `door model ${DOOR_TEXT}`, lang: "openscad" });
    expect(model.statusCode, model.body).toBe(201);
    const modelId = model.json().id as string;
    const modelBuild = async () => {
      const res = await o.req("POST", `docs/${modelId}/builds`, { source: null, files: [MODEL_FILE] });
      expect(res.statusCode, res.body).toBe(201);
      return res.json().build.id as string;
    };
    const modelPut = (id: string) => app.inject({
      method: "PUT", url: `/api/v1/model-builds/${id}/files/stl`, cookies: { [SESSION_COOKIE]: o.sid },
      headers: { "x-commons": "1", "content-type": "application/octet-stream" }, payload: MODEL_TRI,
    });
    const buildId = await modelBuild();
    expect((await modelPut(buildId)).statusCode).toBe(200);
    const uploadingId = await modelBuild();
    const step = await o.req("POST", `docs/${modelId}/steps`, { text: `step ${DOOR_TEXT}` });
    expect(step.statusCode, step.body).toBe(201);
    const stepId = step.json().id as string;
    // SPACES-SPEC L1a: the member shares a Library work with the room; the owner and the agent read it before the delete.
    const work = await p.req("POST", "works", { title: `door work ${DOOR_TEXT}`, body: DOOR_TEXT });
    expect(work.statusCode, work.body).toBe(201);
    const workId = work.json().id as string;
    expect((await p.req("POST", `works/${workId}/publish`, { stage: "room", roomId })).statusCode).toBe(201);
    expect((await o.req("GET", `works/${workId}`)).statusCode).toBe(200);
    expect((await bearer(agent.key, "GET", `works/${workId}`)).statusCode).toBe(200);
    // SPACES-SPEC L2: the owner notes and reviews it; the member (its author) asks the owner for a review.
    const doorNote = await o.req("POST", `works/${workId}/versions/1/notes`, { block: "p-1", body: "a note" });
    expect(doorNote.statusCode, doorNote.body).toBe(201);
    const doorReview = await o.req("POST", `works/${workId}/versions/1/reviews`, { verdict: "recommend", body: "a review" });
    expect(doorReview.statusCode, doorReview.body).toBe(201);
    const doorAsk = await p.req("POST", `works/${workId}/review-requests`, { member: { type: "user", id: o.id } });
    expect(doorAsk.statusCode, doorAsk.body).toBe(201);
    // The author's own bell rows for them (library.note, library.review) stay open to the author, who still reads the
    // work: notes.test.ts holds those; the notifications door below lists only the room's kinds, so they go here.
    await db.delete(notifications).where(and(eq(notifications.userId, p.id), like(notifications.kind, "library.%")));
    // Public rooms (2026-12-02): public when deleted, and listed for a stranger until then.
    expect((await o.req("PATCH", `rooms/${roomId}`, { visibility: "public", confirm: true })).statusCode).toBe(200);
    expect((await (await person(app)).req("GET", "rooms/public?limit=100")).body).toContain(roomId);
    expect((await o.req("DELETE", `rooms/${roomId}`, { confirmName: name })).statusCode).toBe(204);
    const w: World = { o, m, p, s, sanctionId: muted.json().id, roomId, name, msgId: msg.json().id, code, agentId: agent.agent.id, key: agent.key, spareAgents, boardId, columnIds, cardId, commentId, docId, uploadId, fileId, modelId, buildId, uploadingId, stepId, workId,
      noteId: doorNote.json().id, reviewId: doorReview.json().id, requestId: doorAsk.json().id, pollId, pollOptionId };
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
    // UPLOADS-SPEC F1d: restored, the picture reads again for the member, the same bytes, and its view and thumbnail too.
    const again = await p.req("GET", `files/${fileId}/content`);
    expect(again.statusCode, again.body).toBe(200);
    expect(again.rawPayload.equals(before)).toBe(true);
    expect((await p.req("GET", `files/${fileId}`)).json()).toMatchObject({ id: fileId, roomId });
    expect((await p.req("GET", `files/${fileId}/thumb`)).statusCode).toBe(200);
    // MODEL-DOCS-SPEC CAD1c: restored, the model and its build read again, and the owner's waiting upload goes in.
    expect((await o.req("GET", `docs/${modelId}/model`)).json()).toMatchObject({ counts: { ready: 1 } });
    expect((await o.req("GET", `model-builds/${buildId}/files/stl`)).statusCode).toBe(200);
    const finished = await modelPut(uploadingId);
    expect(finished.statusCode, finished.body).toBe(200);
    expect(finished.json().build).toMatchObject({ state: "ready", number: 2 });
    // CAD1c part 2: the step note is back in the timeline too.
    const items = (await o.req("GET", `docs/${modelId}/timeline`)).json().items as { type: string; step?: { id: string } }[];
    expect(items.some((i) => i.type === "step" && i.step?.id === stepId)).toBe(true);
    // SPACES-SPEC L1a: restored, the room-stage work reads again for the owner and the agent, the room named again.
    expect((await o.req("GET", `works/${workId}`)).json()).toMatchObject({ id: workId, room: { id: roomId } });
    expect((await bearer(agent.key, "GET", `works/${workId}`)).statusCode).toBe(200);
    // SPACES-SPEC L2: and its notes and the request to the owner with it.
    expect((await o.req("GET", `works/${workId}/versions/1/notes`)).body).toContain(w.noteId);
    expect((await o.req("GET", `works/${workId}/review-requests`)).body).toContain(w.requestId);
    // PHASE3-SPEC M1: the revoke tried while the room was deleted wrote nothing; restored, the code lists as active again.
    const codes = (await o.req("GET", `rooms/${roomId}/invites`)).json() as { code: string; status: string }[];
    expect(codes.find((c) => c.code === code)).toMatchObject({ code, status: "active" });
    // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): the agent's trust was parked with its member row and is back with it.
    const members = (await o.req("GET", `rooms/${roomId}/members`)).json() as { id: string; agent?: { trusted?: true } }[];
    expect(members.find((x) => x.id === agent.agent.id)?.agent?.trusted).toBe(true);
    // POLLS: restored, the poll reads again, the member's vote kept (the vote tried while deleted wrote nothing).
    const pollBack = await p.req("GET", `polls/${pollId}`);
    expect(pollBack.statusCode, pollBack.body).toBe(200);
    expect(pollBack.json()).toMatchObject({ id: pollId, myVote: pollOptionId, closed: false });
    expect(pollBack.json()).not.toHaveProperty("results"); // one vote: no counts until 3 (card #16)
  }, 60_000); // every door of the app, one after another (about 9 s alone since CAD1c part 2; 5 s was too tight)
});
