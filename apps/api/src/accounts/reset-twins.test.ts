// What: the timing-twin rule (blocks/twins.test.ts, library/twins.test.ts) for decision 11's reset by code (owner
// decisions 2026-12-04, TG 37223): POST /auth/reset answers an unknown email, a wrong code, an expired code, a used code
// and someone else's code exactly alike: the same status, the same bytes, the same SQL statements (accounts/reset.ts
// reads everything in ONE statement that reads one real users row and one real password_resets row whatever was typed),
// and in time (paired, ABBA: the known-email side must not be the slower in most pairs).
// Why: a refusal that costs more for "that email has an account" than for "nobody has it" tells a stranger which emails
// are here; one that costs more for "that code exists" says a code was made.
// How to tell it works: `npm test -w apps/api -- reset-twins` (about 30 s: the timing pairs). Run alone on a quiet box
// for the timing (the full suite's other files share the machine): five runs in a row are the check.
// What makes it stale: a read added before the refusal on one path only (the SQL comparison fails first).
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { ACCOUNT_SENTENCES } from "@commons/shared";
import { buildApp } from "../app.js";
import { schema, type Db } from "../db/index.js";
import { passwordResets, users } from "../db/schema.js";
import { LoginLimiter } from "./rate-limit.js";
import { makeResetCode } from "./reset.js";

const statements: string[] = [];
let recording = false;
let client: PGlite;
let db: Db;
let app: ReturnType<typeof buildApp>;
const HOUR = 60 * 60 * 1000;
beforeAll(async () => {
  client = new PGlite();
  const d = drizzle(client, { schema, logger: { logQuery: (q) => { if (recording) statements.push(q); } } });
  await migrate(d, { migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)) });
  db = d as unknown as Db;
  // The limits are raised: this file is about the answers, not the counting (reset-code.test.ts counts).
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), resetLimiter: new LoginLimiter(100_000), sessionSweepMs: 0 });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await client?.close();
});

let n = 0;
/** People straight into the table (no argon2: this file never signs anyone in), each with an email. */
async function people(count: number): Promise<{ id: string; email: string }[]> {
  const rows = Array.from({ length: count }, () => ({ email: `twin-${++n}-${Math.random().toString(36).slice(2, 8)}@example.com`, passwordHash: "x", displayName: `Twin ${n}` }));
  return db.insert(users).values(rows).returning({ id: users.id, email: users.email });
}
const reset = (email: string, code: string) => app.inject({
  method: "POST", url: "/api/v1/auth/reset", headers: { "x-commons": "1" }, payload: { email, code, newPassword: "a brand new password" },
});
async function recorded(email: string, code: string) {
  statements.length = 0;
  recording = true;
  const res = await reset(email, code);
  recording = false;
  return { status: res.statusCode, body: res.body, sql: [...statements] };
}

describe("the reset's one refusal (decision 11)", () => {
  let known: { id: string; email: string };
  let other: { id: string; email: string };
  let otherCode: string;
  let expiredCode: string;
  let usedCode: string;
  let expiredOwner = "";
  let usedOwner = "";
  beforeAll(async () => {
    const everyone = await people(400);
    [known, other] = everyone;
    const admin = { type: "user" as const, id: everyone[2].id };
    // Many live codes, so the index lookups are real ones.
    for (const p of everyone.slice(10, 210)) await makeResetCode(db, admin, p.email, Date.now());
    otherCode = (await makeResetCode(db, admin, other.email, Date.now())).code;
    expiredCode = (await makeResetCode(db, admin, everyone[3].email, Date.now() - 25 * HOUR)).code;
    usedCode = (await makeResetCode(db, admin, everyone[4].email, Date.now())).code;
    await db.update(passwordResets).set({ usedAt: new Date() }).where(eq(passwordResets.userId, everyone[4].id));
    // The expired and used codes' own people, for the "right email, dead code" twins.
    expiredOwner = everyone[3].email;
    usedOwner = everyone[4].email;
  }, 120_000);

  it("unknown email, wrong code, expired, used, someone else's: the same status, bytes and SQL", async () => {
    const unknown = await recorded(`nobody-${Date.now()}@example.com`, "AAAAA-AAAAA-AAAAA-AAAAA");
    const cases = {
      wrong: await recorded(known.email, "AAAAA-AAAAA-AAAAA-AAAAA"),
      notACode: await recorded(known.email, "hello"),
      expired: await recorded(expiredOwner, expiredCode),
      used: await recorded(usedOwner, usedCode),
      othersCode: await recorded(known.email, otherCode),
      unknownWithRealCode: await recorded(`nobody-${Date.now()}@example.com`, otherCode),
    };
    expect(unknown.status).toBe(400);
    expect(JSON.parse(unknown.body)).toEqual({ error: ACCOUNT_SENTENCES.resetRefused });
    expect(unknown.sql.length).toBe(1);
    for (const [what, c] of Object.entries(cases)) {
      expect(c.status, what).toBe(unknown.status);
      expect(c.body, what).toBe(unknown.body);
      expect(c.sql, what).toEqual(unknown.sql);
    }
  });

  // The same paired check blocks/twins.test.ts makes (chance is half; a leak shows as nearly every pair).
  it("they take the same time (paired timing)", async () => {
    const timeOf = async (email: string, code: string) => {
      const t0 = process.hrtime.bigint();
      const res = await reset(email, code);
      const dt = process.hrtime.bigint() - t0;
      expect(res.statusCode).toBe(400);
      return dt;
    };
    type Call = () => [string, string];
    const slowerShare = async (hidden: Call, missing: Call) => {
      for (let i = 0; i < 10; i++) { await timeOf(...hidden()); await timeOf(...missing()); }
      let hiddenSlower = 0;
      const pairs = 120;
      for (let i = 0; i < pairs; i += 2) {
        const h1 = await timeOf(...hidden());
        const m1 = await timeOf(...missing());
        const m2 = await timeOf(...missing());
        const h2 = await timeOf(...hidden());
        if (h1 > m1) hiddenSlower++;
        if (h2 > m2) hiddenSlower++;
      }
      return hiddenSlower / pairs;
    };
    const unknown: Call = () => [`nobody-${Math.random().toString(36).slice(2)}@example.com`, "AAAAA-AAAAA-AAAAA-AAAAA"];
    const shares = {
      // A real email with a wrong code against an email nobody has: which emails are here.
      account: await slowerShare(() => [known.email, "AAAAA-AAAAA-AAAAA-AAAAA"], unknown),
      // A real email with its own expired code against an email nobody has.
      expired: await slowerShare(() => [expiredOwner, expiredCode], unknown),
      // A real email with its own used code.
      used: await slowerShare(() => [usedOwner, usedCode], unknown),
      // A real code typed with the wrong (real) email: does the code exist.
      code: await slowerShare(() => [known.email, otherCode], () => [known.email, "AAAAA-AAAAA-AAAAA-AAAAA"]),
    };
    console.log(`[reset twins] slower shares: ${Object.entries(shares).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(", ")}`);
    for (const [what, share] of Object.entries(shares)) expect(share, what).toBeLessThan(0.75);
  }, 180_000);
});
