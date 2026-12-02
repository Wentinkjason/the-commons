// What: the review of test crew run 2's repairs, account side: a profile save that repeats a stored name or bio
// the old code-point rule allowed (review finding 1), and login's email wording (finding 12, the login half).
// Why: run 2 moved names and bios to UTF-16 limits and checked them on every PATCH /me, so a person whose stored name
// was 41-80 astral characters (or bio 501-1000) could no longer save anything from the web profile page, which sends
// both with every save. Login's schema still said "email is too long (at most 254 characters)" for a padded address
// it would have trimmed.
// How to tell it works: every test passes on in-memory PGlite (no ports); each failed on the code before the review
// repair. Stale when: the limits in packages/shared change, or the web stops sending the name with every save.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { BIO_MAX, DISPLAY_NAME_MAX } from "@commons/shared";
import { buildApp } from "../app.js";
import { users } from "../db/schema.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person } from "../testing/people.js";
import { BIO_LONG, NAME_LONG } from "./service.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

describe("finding 1: a stored over-long name or bio doesn't block other saves", () => {
  it("a legacy 50-astral-letter name (100 UTF-16 units) can save a new bio with the web's payload", async () => {
    const p = await person(app);
    const legacy = "\u{1D4D0}".repeat(50); // 50 code points, 100 units: valid when names counted code points
    expect(legacy.length).toBeGreaterThan(DISPLAY_NAME_MAX);
    await db.update(users).set({ displayName: legacy }).where(eq(users.id, p.id));
    const res = await p.req("PATCH", "me", { displayName: legacy, bio: "new bio" });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ displayName: legacy, bio: "new bio" });
    // Padding the same name still counts as unchanged (it is trimmed first).
    const padded = await p.req("PATCH", "me", { displayName: ` ${legacy} `, bio: "newer" });
    expect(padded.statusCode, padded.body).toBe(200);
  });

  it("renaming to an over-long name is still refused", async () => {
    const p = await person(app);
    const res = await p.req("PATCH", "me", { displayName: "\u{1D4D0}".repeat(41) });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: NAME_LONG });
  });

  it("a legacy 600-emoji bio (1200 units) can save a new name; a changed over-long bio is refused", async () => {
    const p = await person(app);
    const bio = "\u{1F600}".repeat(600);
    expect(bio.length).toBeGreaterThan(BIO_MAX);
    await db.update(users).set({ bio }).where(eq(users.id, p.id));
    const name = `Renamed ${Date.now()}`;
    const res = await p.req("PATCH", "me", { displayName: name, bio });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ displayName: name, bio });
    const longer = await p.req("PATCH", "me", { bio: bio + "!" });
    expect(longer.statusCode).toBe(400);
    expect(longer.json()).toEqual({ error: BIO_LONG });
  });
});

describe("finding 12 (login half): the email bound is the service's", () => {
  it("a padded email past 254 characters is trimmed and read as a login, not refused for its length", async () => {
    const p = await person(app);
    const [row] = await db.select().from(users).where(eq(users.id, p.id));
    const res = await app.inject({
      method: "POST", url: "/api/v1/auth/login", headers: { "x-commons": "1" },
      payload: { email: `${" ".repeat(300)}${row.email}`, password: "correct horse battery" },
    });
    expect(res.statusCode, res.body).toBe(200);
  });
});
