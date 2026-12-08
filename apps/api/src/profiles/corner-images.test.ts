import { afterAll, beforeAll, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { SESSION_COOKIE, starterCorner } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { invites } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { testFiles } from "../testing/files.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";

let db: Db;
let app: ReturnType<typeof buildApp>;
let off: ReturnType<typeof buildApp>;
let dispose: () => Promise<void>;
let tf: ReturnType<typeof testFiles>;
const png = readFileSync(new URL("../files/fixtures/chrome-canvas.png", import.meta.url));
beforeAll(async () => {
  const test = await testDb();
  db = test.db;
  dispose = test.close;
  tf = testFiles();
  app = buildApp({ db, files: tf.files, limits: PEOPLE_UNLIMITED });
  off = buildApp({ db, limits: PEOPLE_UNLIMITED });
  await app.ready();
  await off.ready();
}, 60_000);
afterAll(async () => { await off?.close(); await app?.close(); await tf?.close(); await dispose?.(); });

async function upload(owner: Person, start: string) {
  const begun = await owner.req("POST", start, { size: png.length });
  expect(begun.statusCode, begun.body).toBe(201);
  const id = begun.json().id as string;
  const part = await app.inject({
    method: "PUT", url: `/api/v1/uploads/${id}/bytes?offset=0`, cookies: { [SESSION_COOKIE]: owner.sid },
    headers: { "x-commons": "1", "content-type": "application/octet-stream" }, payload: png,
  });
  expect(part.statusCode, part.body).toBe(200);
  const done = await owner.req("POST", `uploads/${id}/complete`, { alt: "A test photograph" });
  expect(done.statusCode, done.body).toBe(200);
  return id;
}
it("uses the existing image transport; never publishes a chat file, an unsaved image or a removed image", async () => {
  const a = await person(app, "Photographer");
  const b = await person(app, "Photo Viewer");
  expect((await a.req("PATCH", "me", { profileVisibility: "everyone" })).statusCode).toBe(200);
  await roomWith(a, [b], "Shared room for block controls");
  const ordinary = await roomWith(a, [], "A private chat, never a photo shelf");
  const id = await upload(a, "me/corner/uploads");
  const uncoupled = await upload(a, `rooms/${ordinary}/uploads`);
  expect((await a.req("POST", `me/corner/images/${uncoupled}`)).statusCode).toBe(404);
  expect((await b.req("POST", `me/corner/images/${id}`)).statusCode).toBe(404);
  const claim = await a.req("POST", `me/corner/images/${id}`);
  expect(claim.statusCode, claim.body).toBe(201);
  const bytes = `users/${a.id}/corner/images/${id}/content`;
  expect((await b.req("GET", bytes)).statusCode).toBe(404);
  expect((await b.req("GET", `files/${id}/content`)).statusCode).toBe(404);
  const layout = { ...starterCorner(), images: { banner: id, gallery: [] } };
  expect((await a.req("POST", "me/corner/preview", { layout })).statusCode).toBe(200);
  expect((await b.req("GET", bytes)).statusCode).toBe(404);
  const save = await a.req("PUT", "me/corner", { baseVersion: 0, layout });
  expect(save.statusCode, save.body).toBe(200);
  const received = await b.req("GET", bytes);
  expect(received.statusCode).toBe(200);
  expect(received.headers["content-type"]).toBe("image/png");
  expect(received.headers["cache-control"]).toContain("no-cache");
  expect(received.headers["x-content-type-options"]).toBe("nosniff");
  expect((await b.req("HEAD", bytes)).statusCode).toBe(200);
  const tag = String(received.headers.etag);
  const icon = (await a.req("POST", "agents", { name: "Picture Helper" })).json();
  const agent = icon.agent.id as string;
  const key = icon.key as string;
  const blockedWrite = await app.inject({ method: "POST", url: "/api/v1/me/corner/uploads", payload: { size: 1 }, headers: { authorization: `Bearer ${key}` } });
  expect(blockedWrite.statusCode).toBe(403);
  expect((await a.req("PUT", `me/corner/agents/${agent}`, { enabled: true })).statusCode).toBe(200);
  async function tool(name: string, args: object) {
    const res = await app.inject({ method: "POST", url: "/mcp", payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
      headers: { authorization: `Bearer ${key}`, accept: "application/json, text/event-stream" } });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().result;
  }
  const result = await tool("get_my_corner", {});
  const mine = result.structuredContent ?? JSON.parse(result.content[0].text);
  expect(mine.imageChoices).toEqual([id]);
  const { pins: _pins, ...appearance } = layout;
  expect((await tool("propose_corner_layout", { baseVersion: 1, layout: { ...appearance, images: { photo: uncoupled } } })).isError).toBe(true);
  expect((await tool("propose_corner_layout", { baseVersion: 1, layout: { ...appearance, images: { photo: id } } })).isError).not.toBe(true);
  expect((await b.req("GET", `users/${a.id}/corner`)).json().media.photo).toBeUndefined();
  const ownerCorner = `users/${a.id}/corner`;
  expect((await b.req("GET", ownerCorner)).json().media.banner.id).toBe(id);
  const offRes = await off.inject({ method: "GET", url: `/api/v1/${bytes}`, cookies: { [SESSION_COOKIE]: b.sid } });
  expect(offRes.statusCode).toBe(404);
  expect((await b.req("PUT", `blocks/${a.id}`)).statusCode).toBeLessThan(300);
  expect((await b.req("GET", bytes)).statusCode).toBe(404);
  expect((await b.req("DELETE", `blocks/${a.id}`)).statusCode).toBeLessThan(300);
  expect((await a.req("DELETE", `files/${id}`, { now: true })).statusCode).toBe(204);
  expect((await b.req("GET", bytes)).statusCode).toBe(404);
  expect((await b.req("GET", ownerCorner)).body).not.toContain(id);
  const cached = await app.inject({ method: "GET", url: `/api/v1/${bytes}`, cookies: { [SESSION_COOKIE]: b.sid }, headers: { "if-none-match": tag } });
  expect(cached.statusCode).toBe(404);
  expect((await a.req("POST", "me/delete", { confirm: "DELETE" })).statusCode).toBe(204);
  expect((await b.req("GET", ownerCorner)).statusCode).toBe(404);
});

it("keeps the Corner storage room out of navigation and refuses to share it", async () => {
  const a = await person(app, "Private Media Owner");
  const b = await person(app, "Private Media Stranger");
  expect((await b.req("PATCH", "me", { profileVisibility: "everyone" })).statusCode).toBe(200);
  const started = await a.req("POST", "me/corner/uploads", { size: png.length });
  expect(started.statusCode, started.body).toBe(201);
  const roomId = started.json().roomId as string;
  const normal = await roomWith(a, [b], "An ordinary visible room");
  const mine = await a.req("GET", "rooms");
  expect(mine.body).toContain(normal);
  expect(mine.body).not.toContain(roomId);
  expect((await a.req("GET", `users/${a.id}/profile`)).body).not.toContain(roomId);
  const options = await a.req("GET", `people/${b.id}/invite-rooms`);
  expect(options.statusCode, options.body).toBe(200);
  expect(options.body).not.toContain(roomId);
  expect((await a.req("POST", `rooms/${roomId}/invites`, {})).statusCode).toBe(403);
  expect((await a.req("POST", `rooms/${roomId}/person-invites`, { userId: b.id })).statusCode).toBe(403);
  const agent = (await a.req("POST", "agents", { name: "No Storage Agent" })).json().agent.id;
  expect((await a.req("POST", `rooms/${roomId}/agents`, { agentId: agent })).statusCode).toBe(403);
  expect((await a.req("PATCH", `rooms/${roomId}`, { visibility: "public", confirm: true })).statusCode).toBe(403);
  // A code issued before this guard must not reveal the room or seat a member either.
  const code = "legacyCorner";
  await db.insert(invites).values({ code, roomId, createdBy: a.id, maxUses: 1, expiresAt: new Date(Date.now() + 3600_000) });
  expect((await b.req("GET", `invites/${code}`)).statusCode).toBe(404);
  expect((await b.req("POST", `invites/${code}/accept`)).statusCode).toBe(404);
});
it("rejects an unknown upload field when files are on", async () => {
  const a = await person(app, "Corner Upload Strict");
  const res = await a.req("POST", "me/corner/uploads", { size: 1, zzJunk: 1 });
  expect(res.statusCode).toBe(400);
  expect(res.json().error).toBe("Unknown field: zzJunk");
});
it("returns off before examining upload arguments, with existing sign-in still first", async () => {
  const a = await person(app, "Off Gate Upload");
  const path = "/api/v1/me/corner/uploads";
  const headers = { "x-commons": "1" };
  expect((await off.inject({ method: "POST", url: path, headers, payload: { anything: "invalid" } })).statusCode).toBe(401);
  const res = await off.inject({ method: "POST", url: path, headers, payload: { anything: "invalid" }, cookies: { [SESSION_COOKIE]: a.sid } });
  expect(res.statusCode, res.body).toBe(404);
});
