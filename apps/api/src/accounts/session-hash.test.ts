// What: outside review 2026-12-02, M1. sessions.id holds sha256(token) as hex, never the cookie's token: sign-up and
// login store the hash; the cookie still works; logout removes the hashed row; a slide re-sends the token, never the
// hash; a row stored before M1 under the token itself is found once, re-keyed to its hash, and keeps working (nobody is
// signed out, no migration). Not shown here (PGlite runs one request at a time): two requests racing one re-key; the
// code reads the hashed key once more before it answers "no session" (accounts/sessions.ts).
// Why: agent keys and site invites were hashed but sessions were stored in plain text, so a database read or a backup
// dump handed out live 30-day sessions, site admins' included.
// How to tell it works: `npm test -w apps/api -- session-hash`. Before M1 the first case fails (the token is the row's
// id) and the re-key case finds the token still stored after the request.
// What makes it stale: what accounts/sessions.ts's header says.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { SESSION_COOKIE } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { sessions } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person } from "../testing/people.js";
import { InProcessBus } from "../live/bus.js";
import { resolveSession, SESSION_TTL_MS, sessionKey } from "./sessions.js";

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

const rowById = async (id: string) => db.select().from(sessions).where(eq(sessions.id, id));
const me = (token: string) => app.inject({ method: "GET", url: "/api/v1/me", cookies: { [SESSION_COOKIE]: token } });

describe("M1: sessions are stored as sha256(token), never the token", () => {
  it("sign-up stores the hash: no row holds the cookie's token, and the cookie works", async () => {
    const p = await person(app);
    expect(p.sid).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await rowById(p.sid)).toHaveLength(0);
    const [row] = await rowById(sessionKey(p.sid));
    expect(row?.userId).toBe(p.id);
    expect(row.id).toMatch(/^[0-9a-f]{64}$/);
    expect((await me(p.sid)).statusCode).toBe(200);
  });

  it("login stores the hash too", async () => {
    const p = await person(app);
    const email = (await p.req("GET", "me")).json().email as string;
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", headers: { "x-commons": "1" }, payload: { email, password: "correct horse battery" } });
    expect(res.statusCode).toBe(200);
    const token = res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
    expect(await rowById(token)).toHaveLength(0);
    expect(await rowById(sessionKey(token))).toHaveLength(1);
  });

  it("logout removes the hashed row, and the cookie is then no session", async () => {
    const p = await person(app);
    expect((await p.req("POST", "auth/logout")).statusCode).toBe(204);
    expect(await rowById(sessionKey(p.sid))).toHaveLength(0);
    expect((await me(p.sid)).statusCode).toBe(401);
  });

  it("a row from before M1 (stored under the token) works once and is re-keyed to its hash on that request", async () => {
    const p = await person(app);
    const legacy = randomBytes(32).toString("base64url"); // what createSession made before M1, stored as is
    expect(legacy).toHaveLength(43);
    await db.insert(sessions).values({ id: legacy, userId: p.id, expiresAt: new Date(Date.now() + SESSION_TTL_MS) });
    const first = await me(legacy);
    expect(first.statusCode).toBe(200);
    expect(first.json().id).toBe(p.id);
    expect(await rowById(legacy)).toHaveLength(0); // the token is no longer in the database
    expect(await rowById(sessionKey(legacy))).toHaveLength(1);
    expect((await me(legacy)).statusCode).toBe(200); // and it keeps working
  });

  it("a slide sends the token back in the cookie, never the stored hash", async () => {
    const p = await person(app);
    const later = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000); // past the once-a-day slide
    const s = await resolveSession(db, p.sid, later);
    expect(s?.slid).toBe(true);
    expect(s?.token).toBe(p.sid);
    expect(s?.sessionId).toBe(sessionKey(p.sid));
  });
});
