// What: closeOnSignals (shutdown.ts), the stop path server.ts (Postgres, production) and dev-server.ts (PGlite) share:
// SIGTERM or SIGINT closes the app (so its onClose hooks run: the audit summaries' last flush among them), then the
// database, then exits 0; a second signal while closing does nothing more.
// Why: PHASE2-SPEC A5b writes the open ten-minute window "at app close", and server.ts never closed the app on a stop,
// so a container stop or redeploy lost up to eleven minutes of agent.read / denied / auth.failed counts (repair finding).
// How to tell it works: passes under `npm test` (a fake process object; no signal is sent to the test runner).
// What makes it stale: another entry point (it must call closeOnSignals too), or a platform that stops with a
// different signal.
import { EventEmitter } from "node:events";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { buildApp } from "./app.js";
import type { Db } from "./db/index.js";
import { auditLog } from "./db/schema.js";
import { testDb } from "./testing/db.js";
import { InProcessBus } from "./live/bus.js";
import { AuditSummaries } from "./audit/summaries.js";
import { closeOnSignals } from "./shutdown.js";

let db: Db;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ db, close } = await testDb());
}, 60_000);
afterAll(async () => {
  await close?.();
});

describe("repair: the API closes on SIGTERM and SIGINT", () => {
  for (const signal of ["SIGTERM", "SIGINT"]) {
    it(`${signal} closes the app (the open audit window is written), then the database, then exits 0, once`, async () => {
      const summaries = new AuditSummaries();
      const app = buildApp({ db, bus: new InProcessBus(), auditSummaries: summaries });
      await app.ready();
      const agentId = crypto.randomUUID();
      summaries.record("agent.read", agentId, { ip: "127.0.0.1" }); // a window still open at the stop
      const proc = new EventEmitter();
      const steps: string[] = [];
      let exited!: (code: number) => void;
      const done = new Promise<number>((r) => { exited = r; });
      closeOnSignals(app, {
        proc: proc as unknown as Pick<NodeJS.Process, "on">,
        after: async () => {
          const rows = await db.select().from(auditLog).where(eq(auditLog.actorId, agentId));
          steps.push(`after: ${rows.length} row(s)`);
        },
        exit: (code) => { steps.push(`exit ${code}`); exited(code); },
      });
      proc.emit(signal);
      proc.emit(signal); // a second one while closing
      expect(await done).toBe(0);
      expect(steps).toEqual(["after: 1 row(s)", "exit 0"]);
      const [row] = await db.select().from(auditLog).where(eq(auditLog.actorId, agentId));
      expect(row).toMatchObject({ action: "agent.read", count: 1 });
    }, 60_000);
  }
});
