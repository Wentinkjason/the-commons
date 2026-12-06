// What: review card #17, item 4: the memory of add_model_build's big body, measured the way models/memory.measure.test.ts
// measures REST's PUT (a measurement, not a gate: skipped unless MODELS_MEASURE_MEMORY=1). It starts an app with
// models on over an on-disk PGlite in a fresh temp folder, listens on port 0, and sends two ~11 MB calls at once over
// real HTTP, each one 167,770-triangle (8 MiB) binary STL as base64 inside a tools/call of add_model_build, while
// sampling process.memoryUsage().rss every 5 ms; it prints the baseline (the bodies already in memory), the peak and
// the difference. MODELS_MEASURE_MIX picks the pair: `mcp2` (default) two MCP calls, with the door's share raised to 2
// for the measurement (the site's default holds 1: the second would be 503); `mcp+rest` one MCP call and one person's
// REST PUT of the same size, the worst the defaults allow. Run: `MODELS_MEASURE_MEMORY=1 npx vitest run
// src/models/mcp-memory.measure.test.ts` in apps/api.
// Why: the spec's 400 MB line (MODEL-DOCS-SPEC CAD1c): REST's two parallel PUTs measured +392 MB. A call carrying the
// STL as base64 also holds the JSON text, the parsed string and the decoded bytes, so it is measured before it ships.
// How to tell it works: it prints `MCP MODELS MEMORY` lines and asserts every call answered 200 and built ready.
// What makes it stale: the store path (gzip, the blob insert), the MCP SDK's parse, PGlite or postgres-js versions,
// CAD9 (bytes to the file store), the door's share (MODEL_LIMITS.uploadsSiteMcp). Postgres is not measured here.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { SESSION_COOKIE, type PostBuildResponse } from "@commons/shared";
import { schema, type Db } from "../db/index.js";
import { call, makeModel, modelWorld, sha256 } from "../testing/models.js";
import { mcpCall } from "../testing/mcp.js";
import { MCP_PATH } from "../mcp/routes.js";

const ON = process.env.MODELS_MEASURE_MEMORY === "1";
const MIX = process.env.MODELS_MEASURE_MIX === "mcp+rest" ? "mcp+rest" : "mcp2";
const MB = 1024 * 1024;

/** A binary STL of `n` triangles with random vertices within 0..100 mm (memory.measure.test.ts's). */
function bigStl(n: number, seed: number): Uint8Array {
  const out = new Uint8Array(84 + 50 * n);
  const dv = new DataView(out.buffer);
  dv.setUint32(80, n, true);
  let x = seed >>> 0;
  const rnd = () => ((x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32) * 100;
  for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) dv.setFloat32(84 + 50 * i + 12 + 4 * k, rnd(), true);
  return out;
}

describe.skipIf(!ON)(`card #17 memory: two parallel ~11 MB add_model_build calls (${MIX}) on on-disk PGlite`, () => {
  it("prints the peak RSS", async () => {
    const dir = mkdtempSync(join(tmpdir(), "commons-mcp-models-mem-"));
    const client = new PGlite(dir);
    const db = drizzle(client, { schema }) as unknown as Db;
    await migrate(db as never, { migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)) });
    const w = await modelWorld(db, { runtime: { limits: MIX === "mcp2" ? { uploadsSiteMcp: 2 } : {} } });
    try {
      await w.app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
      const port = (w.app.server.address() as AddressInfo).port;
      const n = Math.floor((8 * MB - 84) / 50); // 167,770
      const files = [bigStl(n, 1), bigStl(n, 2)];
      const docIds: string[] = [];
      for (const t of ["mem A", "mem B"]) {
        const r = await mcpCall(w.app, w.key, "create_doc", { roomId: w.roomId, kind: "model", title: t, lang: "cadquery" });
        expect(r.isError, r.text).toBe(false);
        docIds.push(JSON.parse(r.text).id);
      }
      const mcpBody = (i: number) => Buffer.from(JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "add_model_build", arguments: { docId: docIds[i], source: null, stlBase64: Buffer.from(files[i]).toString("base64") } },
      }));
      const mcpSend = (body: Buffer) => fetch(`http://127.0.0.1:${port}${MCP_PATH}`, {
        method: "POST",
        headers: { authorization: `Bearer ${w.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body,
      });
      let sends: (() => Promise<Response>)[];
      let bodyBytes: number[];
      if (MIX === "mcp2") {
        const bodies = [mcpBody(0), mcpBody(1)];
        bodyBytes = bodies.map((b) => b.length);
        sends = bodies.map((b) => () => mcpSend(b));
      } else {
        const body = mcpBody(0);
        const doc = await makeModel(w, w.o);
        const res = await call(w.app, w.o, "POST", `docs/${doc.id}/builds`, {
          source: null, files: [{ format: "stl", size: files[1].length, sha256: sha256(files[1]) }],
        });
        expect(res.statusCode, res.body).toBe(201);
        const buildId = (res.json() as PostBuildResponse).build.id;
        bodyBytes = [body.length, files[1].length];
        sends = [
          () => mcpSend(body),
          () => fetch(`http://127.0.0.1:${port}/api/v1/model-builds/${buildId}/files/stl`, {
            method: "PUT",
            headers: { "x-commons": "1", "content-type": "application/octet-stream", cookie: `${SESSION_COOKIE}=${w.o.sid}` },
            body: files[1],
          }),
        ];
      }
      (globalThis as { gc?: () => void }).gc?.();
      const base = process.memoryUsage().rss;
      let peak = base;
      const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 5);
      const t0 = Date.now();
      const answers = await Promise.all(sends.map((s) => s()));
      const ms = Date.now() - t0;
      clearInterval(timer);
      peak = Math.max(peak, process.memoryUsage().rss);
      const texts = await Promise.all(answers.map((a) => a.text()));
      expect(answers.map((a) => a.status), texts.map((t) => t.slice(0, 200)).join(" | ")).toEqual([200, 200]);
      if (MIX === "mcp2") for (const t of texts) expect(JSON.parse(t).result.isError, t.slice(0, 300)).not.toBe(true);
      console.log(`MCP MODELS MEMORY mix=${MIX}; bodies=${bodyBytes.join("+")} bytes; baseline rss=${(base / MB).toFixed(1)} MB; peak rss=${(peak / MB).toFixed(1)} MB; peak-baseline=${((peak - base) / MB).toFixed(1)} MB; wall=${ms} ms`);
    } finally {
      await w.app.close();
      await client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 300_000);
});
