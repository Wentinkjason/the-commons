// What: MODEL-DOCS-SPEC CAD1c, models/headers.test.ts: an onSend hook on the whole app fails any answer that isn't JSON
// (a Content-Type other than application/json) unless sendModelFile marked it, or its route is on the allow-list with a
// reason. A model's whole life (create, start, PUT, every read, the file GET and HEAD, refusals) and D1b's state read are
// walked through it.
// Why: rule 6, bytes are served one way. A second path that sends bytes (a new route, a static folder, a debug read)
// would skip the header set; this catches it at the door instead of in review.
// How to tell it works: `npm test -w apps/api -- models/headers`. Break sendModelFile's mark (or send bytes another way)
// and the walk names the route.
// What makes it stale: UPLOADS F1d's sendFile (it joins sendModelFile as one function; its routes then pass the same
// mark), a new non-JSON route (add it to ALLOWED with its reason, or send it through the one function).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { BRACKET, TRI, call, fullBuild, makeModel, modelWorld, putFile, startBuild, type ModelWorld } from "../testing/models.js";
import { isModelFileReply } from "./serve.js";

/** Non-JSON answers that don't go through sendModelFile, each with its reason. */
const ALLOWED: Record<string, string> = {
  "GET /api/v1/docs/:id/state": "D1b's Yjs state for D2's large opens: an update, never a file, read by the editor with fetch",
};

let db: Db;
let close: () => Promise<void>;
let w: ModelWorld;
const seen: { route: string; type: string; marked: boolean; status: number }[] = [];
beforeAll(async () => {
  ({ db, close } = await testDb());
  w = await modelWorld(db, {
    beforeReady: (app) => app.addHook("onSend", async (req: FastifyRequest, reply: FastifyReply, payload) => {
      const type = String(reply.getHeader("content-type") ?? "");
      seen.push({ route: `${req.method} ${req.routeOptions.url ?? req.url}`, type, marked: isModelFileReply(reply), status: reply.statusCode });
      return payload;
    }),
  });
}, 60_000);
afterAll(async () => {
  await w?.app.close();
  await close?.();
});

describe("every non-JSON answer goes through sendModelFile", () => {
  it("a model's whole life, refusals and D1b's state read: nothing else sends bytes", async () => {
    const doc = await makeModel(w);
    const { started } = await fullBuild(w, w.o, doc, BRACKET);
    const id = started.build.id;
    const up = await startBuild(w, w.o, doc, TRI);
    await putFile(w.app, w.o, up.build.id, TRI, { "content-type": "text/plain" }); // 415
    await putFile(w.app, w.m, up.build.id, TRI); // 404
    for (const path of [`docs/${doc.id}/model`, `docs/${doc.id}/timeline`, `model-builds/${id}`, `model-builds/${id}/source`]) {
      expect((await call(w.app, w.m, "GET", path)).statusCode).toBe(200);
    }
    for (const headers of [{}, { "accept-encoding": "gzip" }, { range: "bytes=0-1" }]) {
      expect((await call(w.app, w.m, "GET", `model-builds/${id}/files/stl`, undefined, headers)).statusCode).toBe(200);
    }
    expect((await call(w.app, w.m, "HEAD", `model-builds/${id}/files/stl`)).statusCode).toBe(200);
    expect((await call(w.app, w.s, "GET", `model-builds/${id}/files/stl`)).statusCode).toBe(404);
    expect((await call(w.app, w.m, "GET", `model-builds/${id}/files/glb`)).statusCode).toBe(404);
    expect((await call(w.app, w.m, "GET", `docs/${doc.id}/state`)).statusCode).toBe(200);

    const files = seen.filter((s) => s.route.endsWith("/files/:format") && s.status === 200 && s.route.startsWith("GET"));
    expect(files.length).toBe(3);
    const bad = seen.filter((s) => s.type && !s.type.startsWith("application/json") && !s.marked && !ALLOWED[s.route]);
    expect(bad).toEqual([]);
    // Every marked answer is a model file's, with the one type; every refusal is JSON and unmarked.
    for (const s of seen.filter((x) => x.marked)) {
      expect(s.route).toMatch(/^(GET|HEAD) \/api\/v1\/model-builds\/:id\/files\/:format$/);
      expect(s.type).toBe("application/octet-stream");
    }
    for (const s of seen.filter((x) => x.status >= 400)) {
      expect(s.marked, s.route).toBe(false);
      expect(s.type, s.route).toMatch(/^application\/json/);
    }
    expect(seen.some((s) => s.route === "GET /api/v1/docs/:id/state" && s.type === "application/octet-stream")).toBe(true);
  });
});
