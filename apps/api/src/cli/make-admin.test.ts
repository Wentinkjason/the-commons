// What: the make-admin CLI (PHASE2-SPEC A5b): main() refuses while an API answers /health (and opens nothing), sets
// users.is_site_admin for the email given (case and spaces folded like login), prints the store first, is a no-op the
// second time, and refuses an unknown email or a bad argument; the person it names can then suspend through the app.
// openStore runs the migrations on a throwaway PGlite directory in the OS temp folder and refuses a missing one; the
// health check is driven with a fake fetch. Nothing here opens apps/api/.data or touches a port.
// Repair (2026-12-02): the store is printed and the email checked before migrations run (a wrong store stays as it
// was); a folder without PG_VERSION is refused and left untouched; the PGlite directory's lock (db/pglite-lock.ts)
// refuses a store the API holds and is taken over from a process that has exited.
// Why: the flag's only door; a wrong store or a running API must stop it before it writes.
// How to tell it works: all pass under `npm test`.
// What makes it stale: A8's convert CLI reusing cli/store.ts (add its own cases there), a change to how the API picks
// its store or port.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, like, sql } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { lockPgliteDir, PGLITE_LOCK_FILE } from "../db/pglite-lock.js";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person } from "../testing/people.js";
import { InProcessBus } from "../live/bus.js";
import { main, USAGE, type MakeAdminDeps } from "./make-admin.js";
import { apiAnswers, describeUrl, healthUrl, openStore } from "./store.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus: new InProcessBus() });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

function deps(over: Partial<MakeAdminDeps> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  let opened = 0;
  const d: MakeAdminDeps = {
    open: async () => {
      opened++;
      return { db, describe: "PGlite (test)", close: async () => {}, migrate: async () => {} };
    },
    apiAnswers: async () => false,
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    ...over,
  };
  return { d, out, err, opened: () => opened };
}

const isAdmin = async (id: string) => (await db.select({ a: users.isSiteAdmin }).from(users).where(eq(users.id, id)))[0].a;

describe("A5b: make-admin", () => {
  it("refuses while an API answers /health, before opening anything", async () => {
    const p = await person(app);
    const email = (await db.select({ e: users.email }).from(users).where(eq(users.id, p.id)))[0].e;
    const t = deps({ apiAnswers: async () => true });
    expect(await main([email], {}, t.d)).toBe(1);
    expect(t.opened()).toBe(0);
    expect(t.err.join("\n")).toMatch(/Stop it first/);
    expect(await isAdmin(p.id)).toBe(false);
  });

  it("sets the flag (email folded like login), prints the store first, and is a no-op the second time", async () => {
    const p = await person(app, "Ada Admin");
    const email = (await db.select({ e: users.email }).from(users).where(eq(users.id, p.id)))[0].e;
    const t = deps();
    expect(await main(["--", `  ${email.toUpperCase()} `], {}, t.d)).toBe(0);
    expect(t.out[0]).toBe("Store: PGlite (test)");
    expect(t.out[1]).toBe(`Ada Admin (${p.id}) is now a site admin.`);
    expect(await isAdmin(p.id)).toBe(true);
    // 2026-12-22 (outside review): the grant leaves an audit row. The shell has no user, so the row names the person as
    // actor and target, and the action says it came from the shell; no room, no address.
    const rowsFor = () => db.select().from(auditLog).where(and(eq(auditLog.target, `user:${p.id}`), like(auditLog.action, "site_admin.%")));
    expect(await rowsFor()).toMatchObject([
      { actorType: "user", actorId: p.id, action: "site_admin.grant.shell", roomId: null, ip: null },
    ]);
    const again = deps();
    expect(await main([email], {}, again.d)).toBe(0);
    expect(again.out[1]).toMatch(/already is a site admin/);
    expect(await rowsFor()).toHaveLength(1); // nothing changed, nothing written

    // And now the admin routes answer for them (before: 404).
    const owner = await person(app);
    const a = (await owner.req("POST", "agents", { name: "Flagged" })).json();
    expect((await p.req("POST", `admin/agents/${a.agent.id}/suspend`)).statusCode).toBe(200);
    expect((await owner.req("POST", `admin/agents/${a.agent.id}/unsuspend`)).statusCode).toBe(404);
  });

  it("refuses an unknown email, no argument, two arguments, and a store that won't open", async () => {
    const t = deps();
    expect(await main(["nobody@example.com"], {}, t.d)).toBe(1);
    expect(t.err).toEqual(["No person has that email in this store."]);
    for (const argv of [[], ["a@example.com", "b@example.com"], ["not-an-email"], ["a@example.com", "--last"]]) {
      const u = deps();
      expect(await main(argv, {}, u.d)).toBe(1);
      expect(u.err).toEqual([USAGE]);
      expect(u.opened()).toBe(0);
    }
    const broken = deps({ open: async () => { throw new Error("No PGlite store at /nowhere"); } });
    expect(await main(["a@example.com"], {}, broken.d)).toBe(1);
    expect(broken.err[0]).toMatch(/Couldn't open the store: No PGlite store/);
  });
});

describe("A5b repair: make-admin's order (store printed, email checked, then migrations)", () => {
  function recording(email: string | null) {
    const steps: string[] = [];
    const t = deps({
      open: async () => ({
        db, describe: "PGlite (test)", close: async () => { steps.push("close"); },
        migrate: async () => { steps.push("migrate"); },
      }),
      out: (l) => steps.push(`out: ${l}`),
      err: (l) => steps.push(`err: ${l}`),
    });
    return { steps, run: () => main([email ?? "nobody-here@example.com"], {}, t.d) };
  }

  it("an unknown email is refused after the store is printed and before any migration runs", async () => {
    const r = recording(null);
    expect(await r.run()).toBe(1);
    expect(r.steps).toEqual(["out: Store: PGlite (test)", "err: No person has that email in this store.", "close"]);
  });

  it("a known email: the store line first, then the migrations, then the flag", async () => {
    const p = await person(app);
    const email = (await db.select({ e: users.email }).from(users).where(eq(users.id, p.id)))[0].e;
    const r = recording(email);
    expect(await r.run()).toBe(0);
    expect(r.steps[0]).toBe("out: Store: PGlite (test)");
    expect(r.steps[1]).toBe("migrate");
    expect(r.steps[2]).toMatch(/is now a site admin/);
    expect(await isAdmin(p.id)).toBe(true);
  });

  it("a store with no users table (a wrong, empty database) is refused and left unmigrated", async () => {
    const dir = mkdtempSync(join(tmpdir(), "commons-make-admin-"));
    try {
      const blank = new PGlite(dir); // a real cluster, never migrated
      await blank.query("select 1");
      await blank.close();
      const t = deps({ open: openStore });
      expect(await main(["a@example.com"], { PGLITE_DIR: dir }, t.d)).toBe(1);
      expect(t.out).toEqual([`Store: PGlite ${dir}`]);
      expect(t.err.join("\n")).toMatch(/no users table/i);
      const after = new PGlite(dir);
      const tables = await after.query<{ n: number }>("select count(*)::int as n from information_schema.tables where table_schema = 'public'");
      expect(tables.rows[0].n).toBe(0);
      await after.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000); // on-disk PGlite clusters: seconds each when another crew's tests share the machine
});

describe("A5b: the CLI's store and health check", () => {
  it("openStore opens a PGlite store (a throwaway one here) without migrating it; migrate() is its own step", async () => {
    const dir = mkdtempSync(join(tmpdir(), "commons-make-admin-"));
    try {
      const init = new PGlite(dir);
      await init.query("select 1");
      await init.close();
      const store = await openStore({ PGLITE_DIR: dir });
      expect(store.describe).toBe(`PGlite ${dir}`);
      const cols = async () => {
        const res = await store.db.execute(sql`select column_name from information_schema.columns where table_name = 'audit_log'`);
        return ((res as unknown as { rows: { column_name: string }[] }).rows).map((r) => r.column_name);
      };
      expect(await cols()).toEqual([]); // opening changed nothing
      await store.migrate();
      expect(await cols()).toEqual(expect.arrayContaining(["count", "status"])); // 0004 ran
      await store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    await expect(openStore({ PGLITE_DIR: join(tmpdir(), "commons-no-such-store-xyz") })).rejects.toThrow(/No PGlite store/);
  }, 60_000);

  it("openStore refuses an existing folder that isn't a PGlite store (empty, or one level up) and writes nothing in it", async () => {
    const empty = mkdtempSync(join(tmpdir(), "commons-not-a-store-"));
    const parent = mkdtempSync(join(tmpdir(), "commons-not-a-store-"));
    mkdirSync(join(parent, "pglite"));
    try {
      for (const dir of [empty, parent]) {
        const before = readdirSync(dir);
        await expect(openStore({ PGLITE_DIR: dir })).rejects.toThrow(/No PGlite store/);
        expect(readdirSync(dir)).toEqual(before);
      }
    } finally {
      rmSync(empty, { recursive: true, force: true });
      rmSync(parent, { recursive: true, force: true });
    }
  }, 60_000);

  it("a store another process holds (the API's lock) is refused; a lock whose process is gone is taken over", async () => {
    const dir = mkdtempSync(join(tmpdir(), "commons-make-admin-"));
    try {
      const init = new PGlite(dir);
      await init.query("select 1");
      await init.close();
      // The running API holds it (dev-server.ts takes this lock before it opens the directory).
      const release = lockPgliteDir(dir, "dev-server");
      await expect(openStore({ PGLITE_DIR: dir })).rejects.toThrow(/in use by dev-server/);
      release();
      // Free again: the CLI takes it, and a second opener is refused while the CLI has it.
      const store = await openStore({ PGLITE_DIR: dir });
      await expect(openStore({ PGLITE_DIR: dir })).rejects.toThrow(/in use by cli/);
      expect(() => lockPgliteDir(dir, "dev-server")).toThrow(/in use by cli/);
      await store.close();
      expect(readdirSync(dir)).not.toContain(PGLITE_LOCK_FILE);
      // A lock left by a process that has exited (a crash) doesn't block forever.
      const gone = spawnSync(process.execPath, ["-e", ""]).pid;
      writeFileSync(join(dir, PGLITE_LOCK_FILE), JSON.stringify({ pid: gone, who: "dev-server", token: "old" }));
      const again = await openStore({ PGLITE_DIR: dir });
      await again.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("the health check: any answer or a timeout counts as running; a refused connection doesn't", async () => {
    const urls: string[] = [];
    const answering = (async (u: string) => { urls.push(u); return new Response("{}", { status: 503 }); }) as unknown as typeof fetch;
    expect(await apiAnswers({ PORT: "3999" }, answering)).toBe(true);
    expect(urls).toEqual(["http://127.0.0.1:3999/api/v1/health"]);
    const refused = (async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }); }) as unknown as typeof fetch;
    expect(await apiAnswers({}, refused)).toBe(false);
    const slow = (async () => { throw Object.assign(new Error("timed out"), { name: "TimeoutError" }); }) as unknown as typeof fetch;
    expect(await apiAnswers({}, slow)).toBe(true);
    expect(healthUrl({})).toBe("http://127.0.0.1:3000/api/v1/health");
    expect(healthUrl({ HOST: "0.0.0.0", PORT: "8123" })).toBe("http://127.0.0.1:8123/api/v1/health");
    expect(healthUrl({ HOST: "::1" })).toBe("http://[::1]:3000/api/v1/health");
    expect(describeUrl("postgres://commons:hunter2@db.local:5432/commons")).toBe("postgres://commons:***@db.local:5432/commons");
  });
});
