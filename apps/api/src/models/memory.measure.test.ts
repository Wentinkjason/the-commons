// What: MODEL-DOCS-SPEC CAD1c's memory measurement ("peak RSS for 4 parallel 8 MiB PUTs on on-disk PGlite"), a
// measurement, not a gate: skipped unless MODELS_MEASURE_MEMORY=1. It starts an app with models on over an on-disk
// PGlite in a fresh temp folder, listens on port 0, makes four builds of a 167,770-triangle (8 MiB) binary STL (two
// members, two each: the per-member cap is 2), then sends the four PUTs at once over real HTTP while sampling
// process.memoryUsage().rss every 5 ms, and prints the baseline (the four bodies already in memory), the peak and the
// difference. Run: `MODELS_MEASURE_MEMORY=1 npx vitest run src/models/memory.measure.test.ts` in apps/api.
// Why: the spec's rule: if four uploads in flight pass 400 MB, the site-wide upload cap drops from 4 to 2 (MODEL_LIMITS
// uploadsSite) and the Limits table says so. The numbers measured are written in the spec's CAD1c Status.
// How to tell it works: it prints `MODELS MEMORY` lines and asserts every PUT answered 200.
// What makes it stale: a change to the store path (gzip, the blob insert), PGlite or postgres-js versions, CAD9 (bytes
// to the file store). Postgres (PG_TEST_URL) is not measured here.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { fileURLToPath } from "node:url";
import { SESSION_COOKIE, type PostBuildResponse } from "@commons/shared";
import { schema, type Db } from "../db/index.js";
import { call, makeModel, modelWorld, sha256, type Who } from "../testing/models.js";

const ON = process.env.MODELS_MEASURE_MEMORY === "1";
const MB = 1024 * 1024;

/** A binary STL of `n` triangles with random vertices within 0..100 mm (the walker takes it; gzip saves little). */
function bigStl(n: number, seed: number): Uint8Array {
  const out = new Uint8Array(84 + 50 * n);
  const dv = new DataView(out.buffer);
  dv.setUint32(80, n, true);
  let x = seed >>> 0;
  const rnd = () => ((x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32) * 100;
  for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) dv.setFloat32(84 + 50 * i + 12 + 4 * k, rnd(), true);
  return out;
}

describe.skipIf(!ON)("CAD1c memory: 4 parallel 8 MiB PUTs on on-disk PGlite", () => {
  it("prints the peak RSS", async () => {
    const dir = mkdtempSync(join(tmpdir(), "commons-models-mem-"));
    const client = new PGlite(dir);
    const db = drizzle(client, { schema }) as unknown as Db;
    await migrate(db as never, { migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)) });
    const w = await modelWorld(db);
    try {
      await w.app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
      const port = (w.app.server.address() as AddressInfo).port;
      const n = Math.floor((8 * MB - 84) / 50); // 167,770
      const count = Number(process.env.MODELS_MEASURE_UPLOADS ?? 4); // 2 measures the fallback cap
      const files = Array.from({ length: count }, (_, s) => bigStl(n, s + 1));
      const makers: Who[] = [w.o, w.m, w.o, w.m].slice(0, count);
      const docs = [await makeModel(w), await makeModel(w)];
      const builds: string[] = [];
      for (let i = 0; i < count; i++) {
        const res = await call(w.app, makers[i], "POST", `docs/${docs[i % 2].id}/builds`, {
          source: null, files: [{ format: "stl", size: files[i].length, sha256: sha256(files[i]) }],
        });
        expect(res.statusCode, res.body).toBe(201);
        builds.push((res.json() as PostBuildResponse).build.id);
      }
      (globalThis as { gc?: () => void }).gc?.();
      const base = process.memoryUsage().rss;
      let peak = base;
      const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 5);
      const t0 = Date.now();
      const answers = await Promise.all(builds.map((id, i) => fetch(`http://127.0.0.1:${port}/api/v1/model-builds/${id}/files/stl`, {
        method: "PUT",
        headers: { "x-commons": "1", "content-type": "application/octet-stream", cookie: `${SESSION_COOKIE}=${(makers[i] as { sid: string }).sid}` },
        body: files[i],
      })));
      const ms = Date.now() - t0;
      clearInterval(timer);
      peak = Math.max(peak, process.memoryUsage().rss);
      expect(answers.map((a) => a.status)).toEqual(files.map(() => 200));
      console.log(`MODELS MEMORY file=${files[0].length} bytes x${count}; baseline rss=${(base / MB).toFixed(1)} MB; peak rss=${(peak / MB).toFixed(1)} MB; peak-baseline=${((peak - base) / MB).toFixed(1)} MB; wall=${ms} ms`);
    } finally {
      await w.app.close();
      await client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 300_000);
});
