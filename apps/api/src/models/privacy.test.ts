// What: MODEL-DOCS-SPEC rule 2 on every door CAD1c part 1 builds, models/privacy.test.ts: as a stranger, a member who
// left, a removed member (an agent taken out of the room), an agent whose scope hides the doc, a guessed id and a malformed id, every route (and HEAD) equals the unknown-id
// answer (`Doc not found`, `Build not found`, `File not found`), with no file header; another member of the room meets
// the same 404 on someone else's `uploading` build; the file PUT with a wrong content type and a wrong Content-Length
// from each of them is still the 404, never the 415 or the size sentence; signed out is 401; a guest reads and
// downloads but can't post a build.
// Why: a private room's facts never reach someone outside it, and a hidden doc must look exactly like one that isn't
// there, to people and agents alike.
// How to tell it works: `npm test -w apps/api -- models/privacy` (PGlite, app.inject).
// CAD1c part 2 (2026-12-03): PATCH and DELETE of a build and both step doors join the walk (a hidden caller's PATCH
// or DELETE is the 404 and changes nothing); a guest can't keep, post a step or remove; a URL downloaded, then the build
// removed, is 404. The events through modelVisibility and the agents' line filter are models/live.test.ts's.
// What makes it stale: CAD2's claim doors (add them to DOORS), CAD3 (the MCP doors).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MODEL_SENTENCES as S, type CreatedAgentKey, type Doc, type StepView, type TimelinePage } from "@commons/shared";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, type Person } from "../testing/people.js";
import { TRI, call, fullBuild, makeModel, modelWorld, putFile, sha256, startBuild, type ModelWorld, type Who } from "../testing/models.js";
import { CANT_WORK } from "../core/access.js";
import { MODEL_FILE_HEADERS } from "./serve.js";

let db: Db;
let close: () => Promise<void>;
let w: ModelWorld;
let doc: Doc;
let ready: string; // a ready build's id
let uploading: string; // the owner's uploading build
let step: string; // the owner's step note
let left: Person; let guest: Person; let hidden: CreatedAgentKey; let removed: CreatedAgentKey;
const NO_ID = "00000000-0000-4000-8000-00000000abcd";

async function join(p: Person) {
  const code = (await w.o.req("POST", `rooms/${w.roomId}/invites`, {})).json().code as string;
  expect((await p.req("POST", `invites/${code}/accept`)).statusCode).toBe(200);
}

beforeAll(async () => {
  ({ db, close } = await testDb());
  w = await modelWorld(db);
  left = await person(w.app);
  guest = await person(w.app);
  await join(left);
  await join(guest);
  expect((await w.o.req("PATCH", `rooms/${w.roomId}/members/user/${guest.id}`, { role: "guest" })).statusCode).toBe(200);
  // The hidden agent is the member's (an owner's agents in one room share the strictest scope, rooms/agents.ts strictest).
  expect((await w.o.req("PATCH", `rooms/${w.roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
  hidden = (await w.m.req("POST", "agents", { name: "Hidden Bot" })).json() as CreatedAgentKey;
  expect((await w.m.req("POST", `rooms/${w.roomId}/agents`, { agentId: hidden.agent.id })).statusCode).toBe(201);
  expect((await w.o.req("PATCH", `rooms/${w.roomId}/agents/${hidden.agent.id}`, { scope: "mentions" })).statusCode).toBe(200);
  // A removed member: an agent the owner put in with full scope, then took out (its key still works elsewhere).
  removed = (await w.o.req("POST", "agents", { name: "Removed Bot" })).json() as CreatedAgentKey;
  expect((await w.o.req("POST", `rooms/${w.roomId}/agents`, { agentId: removed.agent.id })).statusCode).toBe(201);
  expect((await w.o.req("PATCH", `rooms/${w.roomId}/agents/${removed.agent.id}`, { scope: "full" })).statusCode).toBe(200);
  doc = await makeModel(w);
  ready = (await fullBuild(w, w.o, doc)).started.build.id;
  uploading = (await startBuild(w, w.o, doc, TRI)).build.id;
  const posted = await call(w.app, w.o, "POST", `docs/${doc.id}/steps`, { text: "added the mounting holes" });
  expect(posted.statusCode, posted.body).toBe(201);
  step = (posted.json() as StepView).id;
  expect((await left.req("DELETE", `rooms/${w.roomId}/members/me`)).statusCode).toBe(204);
  expect((await call(w.app, { key: removed.key }, "GET", `model-builds/${ready}`)).statusCode).toBe(200); // it could see it
  expect((await w.o.req("DELETE", `rooms/${w.roomId}/agents/${removed.agent.id}`)).statusCode).toBe(204);
}, 60_000);
afterAll(async () => {
  await w?.app.close();
  await close?.();
});

type M = "GET" | "POST" | "HEAD" | "PATCH" | "DELETE";
type Ids = { doc: string; build: string; step?: string };
interface Door { method: M; path: (ids: Ids) => string; error: string; body?: unknown }
const DOORS: Door[] = [
  // CAD1c part 2's doors (a hidden caller's PATCH or DELETE changes nothing: it is the 404 before anything)
  { method: "PATCH", path: (i) => `model-builds/${i.build}`, error: S.buildNotFound, body: { kept: true, label: "final" } },
  { method: "DELETE", path: (i) => `model-builds/${i.build}`, error: S.buildNotFound },
  { method: "POST", path: (i) => `docs/${i.doc}/steps`, error: S.docNotFound, body: { text: "added the holes" } },
  { method: "DELETE", path: (i) => `model-steps/${i.step ?? i.build}`, error: S.stepNotFound },
  { method: "GET", path: (i) => `docs/${i.doc}/model`, error: S.docNotFound },
  { method: "GET", path: (i) => `docs/${i.doc}/timeline`, error: S.docNotFound },
  { method: "POST", path: (i) => `docs/${i.doc}/builds`, error: S.docNotFound, body: { source: null, files: [{ format: "stl", size: TRI.length, sha256: sha256(TRI) }] } },
  { method: "GET", path: (i) => `model-builds/${i.build}`, error: S.buildNotFound },
  { method: "GET", path: (i) => `model-builds/${i.build}/source`, error: S.buildNotFound },
  { method: "GET", path: (i) => `model-builds/${i.build}/files/stl`, error: S.fileNotFound },
  { method: "HEAD", path: (i) => `model-builds/${i.build}/files/stl`, error: S.fileNotFound },
];

function expectHidden(res: { statusCode: number; body: string; headers: Record<string, unknown>; json: () => unknown }, door: Door, label: string) {
  expect(res.statusCode, `${label}: ${res.body}`).toBe(404);
  if (door.method !== "HEAD") expect(res.json(), label).toEqual({ error: door.error });
  expect(res.headers["content-disposition"], label).toBeUndefined();
  expect(res.headers["content-security-policy"], label).toBeUndefined();
  expect(res.headers["content-type"], label).not.toBe(MODEL_FILE_HEADERS["content-type"]);
}

/** Every door, and the file PUT with a right body, a wrong content type and a wrong length: all the unknown-id 404. */
async function allHidden(who: Who, label: string, ids: Ids) {
  for (const door of DOORS) {
    const res = await call(w.app, who, door.method, door.path(ids), door.body);
    expectHidden(res, door, `${label} ${door.method} ${door.path(ids)}`);
  }
  for (const headers of [{}, { "content-type": "text/plain" }, { "content-type": "application/json" }]) {
    const res = await putFile(w.app, who, ids.build, TRI, headers);
    expect(res.statusCode, `${label} PUT ${JSON.stringify(headers)}: ${res.body}`).toBe(404);
    expect(res.json()).toEqual({ error: S.buildNotFound });
  }
  const wrongSize = await putFile(w.app, who, ids.build, new Uint8Array(TRI.length + 7));
  expect(wrongSize.statusCode, `${label} PUT wrong size`).toBe(404);
  expect(wrongSize.json()).toEqual({ error: S.buildNotFound });
  const chunked = await putFile(w.app, who, ids.build, TRI, { "transfer-encoding": "chunked" });
  expect(chunked.json(), `${label} PUT chunked`).toEqual({ error: S.buildNotFound });
}

describe("every door looks like an unknown id", () => {
  it("to a stranger, a member who left, a removed member and an agent whose scope hides the doc", async () => {
    for (const [who, label] of [[w.s, "stranger"], [left, "left"], [{ key: removed.key }, "removed agent"], [{ key: hidden.key }, "hidden agent"]] as const) {
      await allHidden(who, label, { doc: doc.id, build: ready, step });
      await allHidden(who, `${label} (uploading)`, { doc: doc.id, build: uploading, step });
    }
    // Nothing they sent changed anything.
    const b = (await call(w.app, w.o, "GET", `model-builds/${ready}`)).json() as { state: string; kept?: unknown };
    expect(b.state).toBe("ready");
    expect(b.kept).toBeUndefined();
    const items = ((await call(w.app, w.o, "GET", `docs/${doc.id}/timeline`)).json() as TimelinePage).items;
    expect(items.filter((i) => i.type === "step").map((i) => (i.type === "step" ? i.step.id : ""))).toEqual([step]);
  });

  it("to anyone, for a guessed id and a malformed one; the same bodies a real hidden id gets", async () => {
    for (const ids of [{ doc: NO_ID, build: NO_ID }, { doc: "nope", build: "nope" }, { doc: NO_ID.toUpperCase(), build: "1" }]) {
      await allHidden(w.o, `guessed ${ids.doc}`, ids);
      await allHidden({ key: w.key }, `agent guessed ${ids.doc}`, ids);
    }
  });

  it("another member of the room on someone else's uploading build: 404 on the build, its source, its file and its PUT", async () => {
    for (const who of [w.m, { key: w.key }, guest] as Who[]) {
      for (const door of DOORS.filter((d) => d.path({ doc: "", build: "B" }).includes("B"))) {
        expectHidden(await call(w.app, who, door.method, door.path({ doc: doc.id, build: uploading }), door.body), door, `member ${door.path({ doc: "", build: "" })}`);
      }
      const res = await putFile(w.app, who, uploading, TRI, { "content-type": "text/plain" });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: S.buildNotFound });
    }
    // Its maker sees it.
    expect((await call(w.app, w.o, "GET", `model-builds/${uploading}`)).statusCode).toBe(200);
  });

  it("signed out: 401 on every door, before anything", async () => {
    for (const door of DOORS) {
      const res = await call(w.app, null, door.method, door.path({ doc: doc.id, build: ready }), door.body);
      expect(res.statusCode, door.path({ doc: doc.id, build: ready })).toBe(401);
      expect(res.headers["content-disposition"]).toBeUndefined();
    }
    const put = await w.app.inject({
      method: "PUT", url: `/api/v1/model-builds/${uploading}/files/stl`,
      headers: { "x-commons": "1", "content-type": "application/octet-stream" }, payload: Buffer.from(TRI),
    });
    expect(put.statusCode).toBe(401);
  });

  it("the people and agents who may see it do: the member, the full-scope agent and the guest read and download", async () => {
    for (const who of [w.m, { key: w.key }, guest] as Who[]) {
      const info = await call(w.app, who, "GET", `docs/${doc.id}/model`);
      expect(info.statusCode, JSON.stringify(who) + info.body).toBe(200);
      expect((await call(w.app, who, "GET", `docs/${doc.id}/timeline`)).statusCode).toBe(200);
      expect((await call(w.app, who, "GET", `model-builds/${ready}`)).statusCode).toBe(200);
      expect((await call(w.app, who, "GET", `model-builds/${ready}/source`)).statusCode).toBe(200);
      const file = await call(w.app, who, "GET", `model-builds/${ready}/files/stl`);
      expect(file.statusCode).toBe(200);
      expect(file.headers["content-disposition"]).toMatch(/^attachment; /);
    }
  });

  it("a guest can't post a build (CANT_WORK)", async () => {
    const res = await call(w.app, guest, "POST", `docs/${doc.id}/builds`, { source: null, files: [{ format: "stl", size: TRI.length, sha256: sha256(TRI) }] });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: CANT_WORK });
  });

  it("part 2: a guest can't keep (CANT_WORK), post a step (CANT_WORK), or remove a build or a step it didn't make", async () => {
    const keep = await call(w.app, guest, "PATCH", `model-builds/${ready}`, { kept: true });
    expect([keep.statusCode, keep.json()]).toEqual([403, { error: CANT_WORK }]);
    const note = await call(w.app, guest, "POST", `docs/${doc.id}/steps`, { text: "hello" });
    expect([note.statusCode, note.json()]).toEqual([403, { error: CANT_WORK }]);
    const rm = await call(w.app, guest, "DELETE", `model-builds/${ready}`);
    expect([rm.statusCode, rm.json()]).toEqual([403, { error: S.removeRights }]);
    const rmStep = await call(w.app, guest, "DELETE", `model-steps/${step}`);
    expect([rmStep.statusCode, rmStep.json()]).toEqual([403, { error: S.stepRemoveRights }]);
  });

  it("part 2: a download, then the build removed, then the same URL is 404 File not found for everyone", async () => {
    const gone = (await fullBuild(w, w.o, doc)).started.build.id;
    const first = await call(w.app, w.m, "GET", `model-builds/${gone}/files/stl`);
    expect(first.statusCode).toBe(200);
    expect((await call(w.app, w.o, "DELETE", `model-builds/${gone}`)).statusCode).toBe(204);
    for (const who of [w.m, w.o, { key: w.key }, guest] as Who[]) {
      for (const method of ["GET", "HEAD"] as const) {
        const res = await call(w.app, who, method, `model-builds/${gone}/files/stl`);
        expect(res.statusCode).toBe(404);
        expect(res.headers["content-disposition"]).toBeUndefined();
      }
    }
  });
});
