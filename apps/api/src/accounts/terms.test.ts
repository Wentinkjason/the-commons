// What: the terms gate (FIXES-BEFORE-OPENING items 6 and 7; owner's decisions 2026-12-06, TG 37436/37438, the age moved to 16 on TG 37491: US only,
// self-attestation). With the gate on (production), sign-up needs a birth year and the box: under 16 by this year minus
// the birth year is a plain 403 and nothing is stored (no users row, no name held, no audit row, no invite use); 16 or
// older with the box makes the account with the terms version, the time and the attested-age answer, and never the birth
// year. An existing member who never agreed reads termsNeeded on GET /me until POST /me/terms records the same. Agents
// can't accept terms for their owner (the auth hook's 403; no MCP tool reaches it).
// Why: the closed beta can't open without terms on record and an age floor.
// How to tell it works: `npm test -w apps/api -- terms`; before the gate, the under-16 sign-up made an account.
// What makes it stale: a new TERMS_VERSION (the stored rows still read as needing it, which is the point), MIN_AGE.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { MIN_AGE, TERMS_SENTENCES, TERMS_VERSION } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, nameKeys, siteInvites, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { mintSiteInvite } from "../beta/site-invites.js";
import { LoginLimiter } from "./rate-limit.js";
import { MCP_TOOLS } from "../mcp/routes.js";

const fixedClock = (d: Date) => () => d;

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => { ({ db, close } = await testDb()); }, 60_000);
afterAll(async () => { await close?.(); });

const H = { "x-commons": "1" };
const NOW = new Date("2026-12-06T15:00:00.000Z");
let n = 0;
const fresh = () => `terms-${++n}-${Date.now()}@example.com`;
type App = ReturnType<typeof buildApp>;
const signup = (app: App, body: Record<string, unknown>) =>
  app.inject({ method: "POST", url: "/api/v1/auth/signup", headers: H, payload: { email: fresh(), password: "correct horse battery", displayName: `Terms ${n}`, hadBirthday: true, ...body } });
/** Every row of every table of ours, as text, that contains `needle` (card #25: the DB-wide scan). */
async function rowsHolding(needle: string): Promise<string[]> {
  const res = (await db.execute(sql`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`)) as unknown as { rows?: { table_name: string }[] };
  const tables = (res.rows ?? (res as unknown as { table_name: string }[])).map((r) => r.table_name);
  const hits: string[] = [];
  for (const t of tables) {
    const r = (await db.execute(sql`select count(*)::int as c from ${sql.identifier(t)} x where x::text ilike ${`%${needle}%`}`)) as unknown as { rows?: { c: number }[] };
    const c = (r.rows ?? (r as unknown as { c: number }[]))[0].c;
    if (c) hits.push(`${t}: ${c}`);
  }
  return hits;
}
const counts = async () => ({
  users: Number((await db.select({ c: sql<number>`count(*)` }).from(users))[0].c),
  names: Number((await db.select({ c: sql<number>`count(*)` }).from(nameKeys))[0].c),
  audit: Number((await db.select({ c: sql<number>`count(*)` }).from(auditLog))[0].c),
});

describe("the terms gate at sign-up (gate on, as in production)", () => {
  let app: App;
  beforeAll(async () => {
    app = buildApp({ db, termsGate: true, clock: fixedClock(NOW), badKeyLimiter: new LoginLimiter(100_000) });
    await app.ready();
  });
  afterAll(async () => { await app.close(); });

  it("GET /auth/signup-mode says the box is needed", async () => {
    expect((await app.inject({ method: "GET", url: "/api/v1/auth/signup-mode" })).json()).toEqual({ mode: "open", terms: true });
  });

  it("under 16 (born 2010, no birthday yet this year: 15): a plain 403; nothing stored, logged or queued", async () => {
    // Card #25 point 2: the app's own log is captured, and the whole database scanned, for the email and the year.
    const logged: string[] = [];
    const logging = buildApp({
      db, termsGate: true, clock: fixedClock(NOW), badKeyLimiter: new LoginLimiter(100_000),
      logger: { level: "trace", stream: { write: (m: string) => { logged.push(m); } } },
    });
    await logging.ready();
    const before = await counts();
    const email = `tess-${Date.now()}@kid.example.com`;
    const res = await logging.inject({
      method: "POST", url: "/api/v1/auth/signup", headers: H,
      payload: { email, password: "correct horse battery", displayName: "Too Young Tess", birthYear: 2026 - MIN_AGE, hadBirthday: false, acceptTerms: TERMS_VERSION },
    });
    await logging.close();
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: TERMS_SENTENCES.tooYoung });
    expect(res.cookies.length).toBe(0);
    expect(await counts()).toEqual(before);
    expect(logged.length).toBeGreaterThan(0); // the log was on
    expect(logged.join("\n")).not.toContain(email);
    expect(logged.join("\n")).not.toContain(String(2026 - MIN_AGE));
    expect(await rowsHolding(email)).toEqual([]);
    expect(await rowsHolding("Too Young Tess")).toEqual([]);
    // The same year with the birthday passed is 16: in.
    expect((await signup(app, { birthYear: 2026 - MIN_AGE, hadBirthday: true, acceptTerms: TERMS_VERSION })).statusCode).toBe(201);
    // No answer to the birthday question: 400 in words.
    expect((await signup(app, { birthYear: 1990, hadBirthday: undefined, acceptTerms: TERMS_VERSION })).json().error).toBe(TERMS_SENTENCES.birthdayMissing);
    // The name was never held: a grown-up can take it at once.
    expect((await signup(app, { birthYear: 1990, acceptTerms: TERMS_VERSION, displayName: "Too Young Tess" })).statusCode).toBe(201);
  });

  it("no birth year, a bad one, or no box: 400 in words, nothing stored", async () => {
    const before = await counts();
    expect((await signup(app, { acceptTerms: TERMS_VERSION })).json().error).toBe(TERMS_SENTENCES.birthYearMissing);
    expect((await signup(app, { birthYear: 1850, acceptTerms: TERMS_VERSION })).json().error).toBe(TERMS_SENTENCES.birthYearBad);
    expect((await signup(app, { birthYear: "nineteen", acceptTerms: TERMS_VERSION })).statusCode).toBe(400);
    const noBox = await signup(app, { birthYear: 1990 });
    expect(noBox.statusCode).toBe(400);
    expect(noBox.json().error).toBe(TERMS_SENTENCES.notAgreed);
    expect((await signup(app, { birthYear: 1990, acceptTerms: "an-old-version" })).json().error).toBe(TERMS_SENTENCES.notAgreed);
    expect(await counts()).toEqual(before);
  });

  it("exactly 16 by the year, and 17, with the box: the account keeps the version, the time and the attested age, never the birth year", async () => {
    const res = await signup(app, { birthYear: 2026 - MIN_AGE, acceptTerms: TERMS_VERSION });
    expect(res.statusCode, res.body).toBe(201);
    const me = res.json();
    expect(me.terms).toEqual({ version: TERMS_VERSION, acceptedAt: NOW.toISOString() });
    expect(me.termsNeeded).toBeUndefined();
    const [row] = await db.select().from(users).where(eq(users.id, me.id));
    expect(row.termsVersion).toBe(TERMS_VERSION);
    expect(row.termsAcceptedAt?.toISOString()).toBe(NOW.toISOString());
    expect(row.minAgeAttested).toBe(true);
    expect(JSON.stringify(row)).not.toContain(String(2026 - MIN_AGE)); // the birth year is nowhere on the row
    const cols = (await db.execute(sql`select column_name from information_schema.columns where table_name = 'users'`)) as unknown as { rows?: { column_name: string }[] };
    expect((cols.rows ?? (cols as unknown as { column_name: string }[])).map((c) => c.column_name).filter((c) => /birth/.test(c))).toEqual([]);
    // 17 (the owner's 16 and 17, with a parent's or guardian's say-so in the box): allowed the same way.
    expect(MIN_AGE).toBe(16);
    expect((await signup(app, { birthYear: 2026 - 17, acceptTerms: TERMS_VERSION })).statusCode).toBe(201);
  });

  it("invite mode: an under-16 refusal spends no use of the code", async () => {
    const gated = buildApp({ db, termsGate: true, signupMode: "invite", clock: fixedClock(NOW), badKeyLimiter: new LoginLimiter(100_000) });
    await gated.ready();
    try {
      const { invite, code } = await mintSiteInvite(db, null, { uses: 1, note: "terms" }, NOW.getTime());
      expect((await signup(gated, { birthYear: 2015, acceptTerms: TERMS_VERSION, inviteCode: code })).statusCode).toBe(403);
      expect((await db.select().from(siteInvites).where(eq(siteInvites.id, invite.id)))[0].uses).toBe(0);
      expect((await signup(gated, { birthYear: 1980, acceptTerms: TERMS_VERSION, inviteCode: code })).statusCode).toBe(201);
    } finally {
      await gated.close();
    }
  });
});

describe("existing members meet the box once", () => {
  it("a member with no terms on record reads termsNeeded until POST /me/terms; then never again", async () => {
    // Made with the gate off (as every account before 2026-12-06), then the site turns the gate on.
    const off = buildApp({ db, clock: fixedClock(NOW) });
    await off.ready();
    const made = await signup(off, {});
    expect(made.statusCode).toBe(201);
    expect(made.json().terms).toBeUndefined();
    expect(made.json().termsNeeded).toBeUndefined(); // the gate is off: nobody is asked
    await off.close();
    const sid = made.cookies.find((c) => c.name === "commons_session")!.value;
    const id = made.json().id as string;

    const app = buildApp({ db, termsGate: true, clock: fixedClock(NOW) });
    await app.ready();
    try {
      const me = await app.inject({ method: "GET", url: "/api/v1/me", cookies: { commons_session: sid } });
      expect(me.json().termsNeeded).toBe(true);
      // Card #25 point 3: the server holds the gate too. Writes are refused in words; reads stay open; so does the socket
      // refusal (the live channel carries writes).
      const as = (method: "GET" | "POST" | "PATCH", url: string, payload?: object) =>
        app.inject({ method, url, headers: H, cookies: { commons_session: sid }, ...(payload ? { payload } : {}) });
      for (const [method, url, payload] of [
        ["PATCH", "/api/v1/me", { bio: "before agreeing" }], ["POST", "/api/v1/rooms", { name: "too soon", visibility: "private" }],
        ["POST", "/api/v1/agents", { name: `Early Bot ${n}` }],
      ] as const) {
        const r = await as(method, url, payload);
        expect(r.statusCode, `${method} ${url}`).toBe(403);
        expect(r.json().error).toBe(TERMS_SENTENCES.termsFirst);
      }
      expect((await as("GET", "/api/v1/rooms")).statusCode).toBe(200);
      expect((await as("GET", "/api/v1/agents")).statusCode).toBe(200);
      expect((await as("GET", "/ws")).statusCode).toBe(403);
      const wrong = await app.inject({ method: "POST", url: "/api/v1/me/terms", headers: H, cookies: { commons_session: sid }, payload: { version: "old" } });
      expect(wrong.statusCode).toBe(400);
      expect(wrong.json().error).toBe(TERMS_SENTENCES.notAgreed);
      const ok = await app.inject({ method: "POST", url: "/api/v1/me/terms", headers: H, cookies: { commons_session: sid }, payload: { version: TERMS_VERSION } });
      expect(ok.statusCode, ok.body).toBe(200);
      expect(ok.json().terms).toEqual({ version: TERMS_VERSION, acceptedAt: NOW.toISOString() });
      expect(ok.json().termsNeeded).toBeUndefined();
      const [row] = await db.select().from(users).where(eq(users.id, id));
      expect(row.minAgeAttested).toBe(true);
      const rows = await db.select().from(auditLog).where(eq(auditLog.actorId, id));
      expect(rows.filter((r) => r.action === "auth.terms_accept").map((r) => r.target)).toEqual([`terms:${TERMS_VERSION}`]);
      // Again: the same answer, no second audit row.
      await app.inject({ method: "POST", url: "/api/v1/me/terms", headers: H, cookies: { commons_session: sid }, payload: { version: TERMS_VERSION } });
      expect((await db.select().from(auditLog).where(eq(auditLog.actorId, id))).filter((r) => r.action === "auth.terms_accept").length).toBe(1);
      expect((await app.inject({ method: "GET", url: "/api/v1/me", cookies: { commons_session: sid } })).json().termsNeeded).toBeUndefined();
      // Agreed: writes open.
      expect((await as("PATCH", "/api/v1/me", { bio: "after agreeing" })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("before agreeing, DELETE MY ACCOUNT and SIGN OUT EVERYWHERE stay open (card #25 point 3)", async () => {
    const off = buildApp({ db, clock: fixedClock(NOW) });
    await off.ready();
    const a = await signup(off, {});
    const b = await signup(off, {});
    await off.close();
    const sidOf = (r: typeof a) => r.cookies.find((c) => c.name === "commons_session")!.value;
    const app = buildApp({ db, termsGate: true, clock: fixedClock(NOW) });
    await app.ready();
    try {
      const out = await app.inject({ method: "POST", url: "/api/v1/auth/logout-all", headers: H, cookies: { commons_session: sidOf(a) } });
      expect(out.statusCode).toBe(204);
      const gone = await app.inject({ method: "POST", url: "/api/v1/me/delete", headers: H, cookies: { commons_session: sidOf(b) }, payload: { confirm: "DELETE" } });
      expect(gone.statusCode, gone.body).toBe(204);
    } finally {
      await app.close();
    }
  });

  it("an agent's key can't accept terms for its owner, and no MCP tool is about terms", async () => {
    const app = buildApp({ db, termsGate: true, clock: fixedClock(NOW) });
    await app.ready();
    try {
      const made = await signup(app, { birthYear: 1985, acceptTerms: TERMS_VERSION });
      const sid = made.cookies.find((c) => c.name === "commons_session")!.value;
      const bot = await app.inject({ method: "POST", url: "/api/v1/agents", headers: H, cookies: { commons_session: sid }, payload: { name: `Terms Bot ${n}` } });
      expect(bot.statusCode, bot.body).toBe(201);
      const key = bot.json().key as string;
      const res = await app.inject({ method: "POST", url: "/api/v1/me/terms", headers: { authorization: `Bearer ${key}` }, payload: { version: TERMS_VERSION } });
      expect(res.statusCode).toBe(403);
      // The glossary's two (2026-12-06) are about a glossary's terms (words), not the site's terms: named here, so any other
      // tool with "term" in its name still fails this.
      const GLOSSARY_WORD_TOOLS = ["lookup_term", "suggest_term"];
      expect(MCP_TOOLS.filter((t) => /term|agree|consent|signup|sign_up/i.test(t) && !GLOSSARY_WORD_TOOLS.includes(t))).toEqual([]);
    } finally {
      await app.close();
    }
  });
});
