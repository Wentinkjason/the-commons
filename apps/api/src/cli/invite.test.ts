// What: the invite CLI (`npm run invite -w apps/api -- --uses 1 --note "..."`, closed beta gate): main() prints the store
// first, then exactly one code (and a ready link when PUBLIC_ORIGIN is set); the code signs up once in invite mode; the
// row is the shell's (created_by null) with the note, uses and expiry asked for; bad arguments are refused before
// anything opens; a PGlite store the running API holds (its lock, db/pglite-lock.ts) is refused with a pointer to
// /admin/invites, and a free one is migrated and minted into (throwaway directories in the OS temp folder).
// Why: the first code on a fresh box has to come from the shell (nobody can sign up yet to be an admin).
// How to tell it works: all pass under `npm test -w apps/api`; written before cli/invite.ts existed.
// What makes it stale: the API's store choice changing (cli/store.ts), or minting moving behind a route only.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { siteInvites } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { lockPgliteDir } from "../db/pglite-lock.js";
import { openStore } from "./store.js";
import { main, USAGE, type InviteDeps } from "./invite.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, signupMode: "invite" });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const NOW = Date.now();
function deps(over: Partial<InviteDeps> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  let opened = 0;
  const d: InviteDeps = {
    open: async () => { opened++; return { db, describe: "PGlite (test)", close: async () => {}, migrate: async () => {} }; },
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    // The real clock (2026-12-17): the signup below checks the code's expiry against it, so a fixed 12/5 here went
    // red on 12/12, the day a 7-day code minted then ran out.
    now: () => NOW,
    ...over,
  };
  return { d, out, err, opened: () => opened };
}
const CODE = /^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}$/;
const signup = (inviteCode: string) => app.inject({
  method: "POST", url: "/api/v1/auth/signup", headers: { "x-commons": "1" },
  payload: { email: `cli${Math.random()}@example.com`, password: "correct horse battery", displayName: `Cli ${Math.random()}`, inviteCode },
});

describe("npm run invite", () => {
  it("prints the store, then one code (and the link with PUBLIC_ORIGIN); the code signs up once", async () => {
    const t = deps();
    expect(await main(["--", "--uses", "1", "--note", "first admin", "--expires-days", "7"], { PUBLIC_ORIGIN: "https://commons.example.org/" }, t.d)).toBe(0);
    expect(t.err).toEqual([]);
    expect(t.out[0]).toBe("Store: PGlite (test)");
    const code = t.out[1];
    expect(code).toMatch(CODE);
    expect(t.out.slice(2).join("\n")).toContain(`https://commons.example.org/signup?code=${code}`);
    expect(t.out.join("\n")).toContain(`1 use, expires ${new Date(NOW + 7 * 86_400_000).toISOString().slice(0, 10)}`);
    const [row] = await db.select().from(siteInvites).orderBy(siteInvites.createdAt);
    expect(row).toMatchObject({ createdBy: null, note: "first admin", maxUses: 1, uses: 0 });
    expect((await signup(code)).statusCode).toBe(201);
    expect((await signup(code)).statusCode).toBe(400);
  });

  it("with no flags: one code, one use, no expiry, no note", async () => {
    const t = deps();
    expect(await main([], {}, t.d)).toBe(0);
    expect(t.out[1]).toMatch(CODE);
    const rows = await db.select().from(siteInvites);
    const mine = rows.find((r) => r.note === null && r.maxUses === 1 && r.expiresAt === null);
    expect(mine).toBeTruthy();
  });

  it("refuses bad arguments before opening anything", async () => {
    for (const argv of [["--uses"], ["--uses", "0"], ["--uses", "101"], ["--uses", "two"], ["--expires-days", "91"], ["--note"], ["--note", "x".repeat(201)], ["--colour", "red"], ["stray"]]) {
      const t = deps();
      expect(await main(argv, {}, t.d), argv.join(" ")).toBe(1);
      expect(t.opened()).toBe(0);
      expect(t.err.join("\n")).toContain(USAGE);
    }
  });

  it("a PGlite store the API holds is refused (use /admin/invites); a free one is migrated and minted into", async () => {
    const dir = mkdtempSync(join(tmpdir(), "commons-invite-cli-"));
    try {
      const init = new PGlite(dir);
      await init.query("select 1");
      await init.close();
      const release = lockPgliteDir(dir, "dev-server");
      const held = deps({ open: openStore });
      expect(await main(["--uses", "2"], { PGLITE_DIR: dir }, held.d)).toBe(1);
      expect(held.err.join("\n")).toMatch(/in use by dev-server/);
      expect(held.err.join("\n")).toMatch(/\/admin\/invites/);
      release();
      const free = deps({ open: openStore });
      expect(await main(["--uses", "2"], { PGLITE_DIR: dir }, free.d)).toBe(0);
      expect(free.out[0]).toBe(`Store: PGlite ${dir}`);
      expect(free.out[1]).toMatch(CODE);
      const check = await openStore({ PGLITE_DIR: dir });
      try {
        const rows = await check.db.select().from(siteInvites).where(eq(siteInvites.maxUses, 2));
        expect(rows).toHaveLength(1);
      } finally {
        await check.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
