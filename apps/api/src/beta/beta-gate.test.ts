// What: the closed beta gate through the app (docs/PHASE1-SPEC.md "Closed beta gate"; in-memory PGlite, app.inject, no
// ports): GET /auth/signup-mode; in invite mode a sign-up needs a valid site invite code (one-use and N-use, any typing
// of the code, expiry on an injected clock, revoke), every wrong, used-up, expired, revoked or missing code gets the one
// 400, an email already used gets that same 400 (and burns nothing), two sign-ups racing for a one-use code leave
// exactly one account, and the sign-up limiter counts refusals per IP; open mode is S1 unchanged; the admin routes are
// 404 to everyone but a site admin (signed out, a person, an agent key), never show a code again, and audit ids only.
// Why: Jason's closed beta (five to ten invited friends) must not be open to anyone who finds the page, and the gate
// must not become a way to learn which codes or emails exist.
// How to tell it works: all pass under `npm test -w apps/api`; written before beta/*.ts existed (all red then).
// What makes it stale: a second kind of site invite, the limiter moving to Postgres, or the sign-up route changing.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  INVITE_CODE_INVALID, SESSION_COOKIE, type CreatedAgentKey, type CreatedSiteInvite, type Me, type SiteInviteView,
} from "@commons/shared";
import { buildApp, type BuildAppOptions } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, siteInvites, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { mintSiteInvite } from "./site-invites.js";
import { signupModeFromEnv, SIGNUP_TOO_FAST } from "./config.js";

type App = ReturnType<typeof buildApp>;
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
const H = { "x-commons": "1" };
const DAY = 24 * 60 * 60 * 1000;
const INVALID = { error: INVITE_CODE_INVALID };

let db: Db;
let close: () => Promise<void>;
const apps: App[] = [];
let t = Date.parse("2026-12-05T12:00:00Z");
const clock = () => t;

async function makeApp(opts: Partial<BuildAppOptions> = {}): Promise<App> {
  const app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), loginLimiter: new LoginLimiter(100_000), siteInviteClock: clock, ...opts });
  await app.ready();
  apps.push(app);
  return app;
}

let gate: App; // invite mode
let open: App; // buildApp's default: open
beforeAll(async () => {
  ({ db, close } = await testDb());
  gate = await makeApp({ signupMode: "invite" });
  open = await makeApp();
}, 60_000);
afterAll(async () => {
  for (const a of apps) await a.close();
  await close?.();
});

let n = 0;
const email = () => `beta${++n}-${Date.now()}@example.com`;

function signup(app: App, body: Record<string, unknown>, ip = "203.0.113.7") {
  return app.inject({ method: "POST", url: "/api/v1/auth/signup", headers: H, remoteAddress: ip, payload: body });
}
const form = (inviteCode?: string, mail = email(), name = `Beta ${++n}`) => ({
  email: mail, password: "correct horse battery", displayName: name, ...(inviteCode !== undefined ? { inviteCode } : {}),
});

interface Who { id: string; email: string; sid: string; req: (m: Method, u: string, p?: unknown) => ReturnType<App["inject"]> }
function asWho(app: App, res: Awaited<ReturnType<App["inject"]>>, mail: string): Who {
  expect(res.statusCode, res.body).toBe(201);
  const sid = res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
  return {
    id: res.json().id, email: mail, sid,
    req: (method, u, payload) => app.inject({
      method, url: `/api/v1/${u}`, headers: H, cookies: { [SESSION_COOKIE]: sid }, ...(payload !== undefined ? { payload: payload as object } : {}),
    }),
  };
}

/** A person in invite mode: a code minted the CLI's way (no actor), then a sign-up with it. */
async function member(app = gate): Promise<Who> {
  const { code } = await mintSiteInvite(db, null, { uses: 1, note: "test" }, clock());
  const body = form(code);
  return asWho(app, await signup(app, body), body.email);
}
async function admin(app = gate): Promise<Who> {
  const w = await member(app);
  await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, w.id)); // what make-admin does
  return w;
}
async function mint(a: Who, body: Record<string, unknown> = {}): Promise<CreatedSiteInvite> {
  const res = await a.req("POST", "admin/invites", body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}
async function listed(a: Who, id: string): Promise<SiteInviteView> {
  const res = await a.req("GET", "admin/invites");
  expect(res.statusCode, res.body).toBe(200);
  const row = (res.json() as SiteInviteView[]).find((i) => i.id === id);
  expect(row, `invite ${id} listed`).toBeTruthy();
  return row!;
}
const userCount = async () => (await db.select({ id: users.id }).from(users)).length;

describe("sign-up mode", () => {
  it("GET /auth/signup-mode says which mode is on, with no session", async () => {
    expect((await gate.inject({ method: "GET", url: "/api/v1/auth/signup-mode" })).json()).toEqual({ mode: "invite" });
    const o = await open.inject({ method: "GET", url: "/api/v1/auth/signup-mode" });
    expect(o.statusCode).toBe(200);
    expect(o.json()).toEqual({ mode: "open" });
  });

  it("SIGNUP_MODE: open or invite; unset is the entry point's default; anything else is refused", () => {
    expect(signupModeFromEnv("invite", "open")).toBe("invite");
    expect(signupModeFromEnv(" OPEN ", "invite")).toBe("open");
    expect(signupModeFromEnv(undefined, "invite")).toBe("invite");
    expect(signupModeFromEnv("", "open")).toBe("open");
    expect(() => signupModeFromEnv("closed", "invite")).toThrow(/SIGNUP_MODE/);
  });

  it("open mode is S1 unchanged: no code needed, and a code sent anyway is ignored (not used up)", async () => {
    const res = await signup(open, form());
    expect(res.statusCode, res.body).toBe(201);
    const { invite, code } = await mintSiteInvite(db, null, { uses: 1 }, clock());
    expect((await signup(open, form(code))).statusCode).toBe(201);
    expect((await db.select().from(siteInvites).where(eq(siteInvites.id, invite.id)))[0].uses).toBe(0);
    expect((await signup(open, form("NOT-A-CODE"))).statusCode).toBe(201);
  });
});

describe("invite mode: the code", () => {
  it("a valid one-use code signs up once; the second use is the one 400; the list says who used it", async () => {
    const a = await admin();
    const { invite, code } = await mint(a, { uses: 1, note: "for a friend" });
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}$/);
    expect(invite).toMatchObject({ maxUses: 1, uses: 0, usesLeft: 1, note: "for a friend", state: "active", usedBy: [] });
    const body = form(code, email(), "First Friend");
    const first = await signup(gate, body);
    expect(first.statusCode, first.body).toBe(201);
    const again = await signup(gate, form(code));
    expect(again.statusCode).toBe(400);
    expect(again.json()).toEqual(INVALID);
    const row = await listed(a, invite.id);
    expect(row).toMatchObject({ uses: 1, usesLeft: 0, state: "used" });
    expect(row.usedBy).toEqual([{ id: first.json().id, name: "First Friend", at: expect.any(String) }]);
  });

  it("an N-use code signs up N people, then refuses", async () => {
    const a = await admin();
    const { invite, code } = await mint(a, { uses: 3 });
    for (let i = 0; i < 3; i++) expect((await signup(gate, form(code))).statusCode).toBe(201);
    const fourth = await signup(gate, form(code));
    expect(fourth.statusCode).toBe(400);
    expect(fourth.json()).toEqual(INVALID);
    expect((await listed(a, invite.id)).usedBy).toHaveLength(3);
  });

  it("reads a code typed loosely: lower case, spaces, no dashes, O for 0 and I or L for 1", async () => {
    const a = await admin();
    for (let i = 0; i < 6; i++) {
      const { code } = await mint(a);
      if (!/[01]/.test(code)) continue; // try for a code with a 0 or 1 in it
      const loose = code.toLowerCase().replace(/-/g, " ").replace(/0/g, "o").replace(/1/g, "l");
      expect((await signup(gate, form(`  ${loose}  `))).statusCode).toBe(201);
      return;
    }
    const { code } = await mint(a);
    expect((await signup(gate, form(code.toLowerCase().replace(/-/g, "")))).statusCode).toBe(201);
  });

  it("missing, empty, wrong, over-long and room-invite codes all get the same 400", async () => {
    const owner = await member();
    const room = (await owner.req("POST", "rooms", { name: "beta room" })).json();
    const roomCode = (await owner.req("POST", `rooms/${room.id}/invites`, {})).json().code as string;
    const before = await userCount();
    for (const code of [undefined, "", "   ", "AAAAA-AAAAA-AAAAA-AAAAA", "x".repeat(65), roomCode]) {
      const res = await signup(gate, form(code));
      expect(res.statusCode, `${code}: ${res.body}`).toBe(400);
      expect(res.json()).toEqual(INVALID);
    }
    expect(await userCount()).toBe(before);
  });

  it("an expired code is the same 400 (the app's clock), a live one still works", async () => {
    const a = await admin();
    const soon = await mint(a, { expiresInDays: 1 });
    const later = await mint(a, { expiresInDays: 7 });
    expect(soon.invite.expiresAt).toBe(new Date(t + DAY).toISOString());
    t += 2 * DAY;
    try {
      const res = await signup(gate, form(soon.code));
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual(INVALID);
      expect((await listed(a, soon.invite.id)).state).toBe("expired");
      expect((await signup(gate, form(later.code))).statusCode).toBe(201);
    } finally {
      t -= 2 * DAY;
    }
  });

  it("a revoked code is the same 400; revoking again changes, audits and answers nothing new", async () => {
    const a = await admin();
    const { invite, code } = await mint(a, { uses: 5 });
    expect((await signup(gate, form(code))).statusCode).toBe(201);
    const r1 = await a.req("POST", `admin/invites/${invite.id.toUpperCase()}/revoke`); // ids in any case
    expect(r1.statusCode, r1.body).toBe(200);
    expect(r1.json()).toMatchObject({ id: invite.id, state: "revoked", uses: 1, usesLeft: 0 });
    const res = await signup(gate, form(code));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual(INVALID);
    const audits = async () => (await db.select().from(auditLog).where(eq(auditLog.target, `site_invite:${invite.id}`))).map((r) => r.action);
    expect((await audits()).filter((x) => x === "site_invite.revoke")).toHaveLength(1);
    const r2 = await a.req("POST", `admin/invites/${invite.id}/revoke`);
    expect(r2.statusCode).toBe(200);
    expect(r2.json()).toEqual(r1.json());
    expect((await audits()).filter((x) => x === "site_invite.revoke")).toHaveLength(1);
    for (const bad of ["00000000-0000-4000-8000-000000000000", "nope"]) {
      const x = await a.req("POST", `admin/invites/${bad}/revoke`);
      expect(x.statusCode).toBe(404);
      expect(x.json()).toEqual({ error: "Invite not found" });
    }
  });

  it("two sign-ups racing for a one-use code: exactly one account", async () => {
    const a = await admin();
    const { invite, code } = await mint(a, { uses: 1 });
    const before = await userCount();
    const results = await Promise.all([signup(gate, form(code)), signup(gate, form(code)), signup(gate, form(code))]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 400, 400]);
    for (const r of results.filter((x) => x.statusCode === 400)) expect(r.json()).toEqual(INVALID);
    expect(await userCount()).toBe(before + 1);
    expect((await listed(a, invite.id)).uses).toBe(1);
  });
});

describe("invite mode: no oracle", () => {
  it("an email that already has an account gets the code's 400 with a valid code and with a wrong one, and burns nothing", async () => {
    const a = await admin();
    const taken = await member();
    const { invite, code } = await mint(a, { uses: 1 });
    const withValid = await signup(gate, form(code, taken.email));
    const withWrong = await signup(gate, form("ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ", taken.email));
    const freshWrong = await signup(gate, form("ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ"));
    for (const r of [withValid, withWrong, freshWrong]) {
      expect(r.statusCode).toBe(400);
      expect(r.body).toBe(JSON.stringify(INVALID));
      expect(r.headers["set-cookie"]).toBeUndefined();
    }
    expect((await listed(a, invite.id)).uses).toBe(0); // the valid code is still whole
    expect((await signup(gate, form(code))).statusCode).toBe(201);
  });

  it("a good code with a taken name answers the same 409 whether the email has an account or not, and burns nothing (repair)", async () => {
    // Review finding: the users insert (where a taken email fails, 400) ran before claimName (where a taken name fails,
    // 409), and a 409 is refunded by the limiter, so a good code plus a known name tested emails for free.
    const a = await admin();
    const holder = form(undefined);
    const { code: holderCode } = await mintSiteInvite(db, null, { uses: 1 }, clock());
    expect((await signup(gate, { ...holder, inviteCode: holderCode })).statusCode).toBe(201);
    const { invite, code } = await mint(a, { uses: 1 });
    const registered = await signup(gate, form(code, a.email, holder.displayName));
    const unregistered = await signup(gate, form(code, email(), holder.displayName));
    for (const r of [registered, unregistered]) {
      expect(r.statusCode, r.body).toBe(409);
      expect(r.json()).toEqual({ error: "That name is taken" });
      expect(r.headers["set-cookie"]).toBeUndefined();
    }
    expect(registered.body).toBe(unregistered.body);
    expect((await listed(a, invite.id)).uses).toBe(0);
    expect((await signup(gate, form(code))).statusCode).toBe(201); // the code is still whole
  });

  it("the limiter counts refusals per IP (wrong code and taken email alike), not successes or form errors; then 429 even with a good code", async () => {
    const app = await makeApp({ signupMode: "invite", loginLimiter: new LoginLimiter(3, 15 * 60 * 1000, clock) });
    const a = await admin(app);
    const ip = "198.51.100.23";
    const good = await mint(a, { uses: 10 });
    expect((await signup(app, form(good.code), ip)).statusCode).toBe(201); // success: not counted
    expect((await signup(app, { ...form(good.code), email: "not an email" }, ip)).statusCode).toBe(400); // form error: not counted
    expect((await signup(app, form("WRONG-WRONG-WRONG-WRONG"), ip)).statusCode).toBe(400);
    expect((await signup(app, form(good.code, a.email), ip)).statusCode).toBe(400); // taken email: counted
    expect((await signup(app, form("WRONG-WRONG-WRONG-WRONG"), ip)).statusCode).toBe(400);
    const blocked = await signup(app, form(good.code), ip);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toEqual({ error: SIGNUP_TOO_FAST });
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    expect((await signup(app, form(good.code), "198.51.100.24")).statusCode).toBe(201); // another address
    t += 16 * 60 * 1000;
    try {
      expect((await signup(app, form(good.code), ip)).statusCode).toBe(201);
    } finally {
      t -= 16 * 60 * 1000;
    }
  });

  it("the database holds only a hash of the code, and no audit row holds the code", async () => {
    const a = await admin();
    const { invite, code } = await mint(a, { uses: 2, note: "audit check" });
    const bare = code.replace(/-/g, "");
    const [row] = await db.select().from(siteInvites).where(eq(siteInvites.id, invite.id));
    expect(JSON.stringify(row)).not.toContain(bare);
    expect(JSON.stringify(row)).not.toContain(code);
    expect(row.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect((await signup(gate, form(code))).statusCode).toBe(201);
    const audits = await db.select().from(auditLog);
    expect(JSON.stringify(audits)).not.toContain(bare);
    expect(audits.filter((r) => r.target === `site_invite:${invite.id}`).map((r) => r.action).sort()).toEqual(["site_invite.create", "site_invite.use"]);
    const list = await a.req("GET", "admin/invites");
    expect(list.body).not.toContain(bare);
    expect(list.body).not.toContain(code);
  });
});

describe("admin invite routes", () => {
  it("are 404 to everyone but a site admin: signed out, a person, an agent key", async () => {
    const someone = await member();
    const agent = (await someone.req("POST", "agents", { name: `Gate Bot ${++n}` })).json() as CreatedAgentKey;
    const a = await admin();
    const { invite } = await mint(a);
    const calls: [Method, string, unknown?][] = [
      ["GET", "admin/invites"], ["POST", "admin/invites", { uses: 1 }], ["POST", `admin/invites/${invite.id}/revoke`],
      ["GET", "admin/reports"], ["POST", `admin/reports/${invite.id}/close`],
    ];
    for (const [m, u, body] of calls) {
      const out = await gate.inject({ method: m, url: `/api/v1/${u}`, headers: H, ...(body ? { payload: body as object } : {}) });
      expect(out.statusCode, `${m} ${u} signed out`).toBe(404);
      expect(out.json()).toEqual({ error: "Not found" });
      const mine = await someone.req(m, u, body);
      expect(mine.statusCode, `${m} ${u} as a person`).toBe(404);
      expect(mine.json()).toEqual({ error: "Not found" });
      const key = await gate.inject({ method: m, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${agent.key}` }, ...(body ? { payload: body as object } : {}) });
      expect(key.statusCode, `${m} ${u} as an agent`).toBe(404);
      expect(key.json()).toEqual({ error: "Not found" });
    }
    expect((await listed(a, invite.id)).state).toBe("active"); // nobody's revoke went through
  });

  it("GET /me says isSiteAdmin only for a site admin", async () => {
    const a = await admin();
    const p = await member();
    expect(((await a.req("GET", "me")).json() as Me).isSiteAdmin).toBe(true);
    expect("isSiteAdmin" in ((await p.req("GET", "me")).json() as Me)).toBe(false);
  });

  it("mint: worded refusals, a note trimmed, expiry from the app's clock, audited as the admin", async () => {
    const a = await admin();
    const bad: [unknown, string][] = [
      [{ uses: 0 }, "uses must be between 1 and 100"], [{ uses: 101 }, "uses must be between 1 and 100"],
      [{ uses: 1.5 }, "uses must be a whole number"], [{ expiresInDays: 0 }, "expiresInDays must be between 1 and 90"],
      [{ expiresInDays: 91 }, "expiresInDays must be between 1 and 90"], [{ note: "x".repeat(201) }, "Notes max out at 200 characters"],
      [{ code: "MINE" }, "Unknown field: code"], [{ uses: "2" }, "uses must be a number"],
    ];
    for (const [body, error] of bad) {
      const res = await a.req("POST", "admin/invites", body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      expect(res.json()).toEqual({ error });
    }
    const { invite } = await mint(a, { note: "  for the book club  " });
    expect(invite).toMatchObject({ note: "for the book club", maxUses: 1, createdBy: { id: a.id } });
    expect(invite.expiresAt).toBeUndefined();
    const blank = await mint(a, { note: "   " });
    expect(blank.invite.note).toBeUndefined();
    const [row] = await db.select().from(auditLog).where(eq(auditLog.target, `site_invite:${invite.id}`));
    expect(row).toMatchObject({ action: "site_invite.create", actorType: "user", actorId: a.id });
  });

  it("lists newest first with who minted each (null: the shell)", async () => {
    const a = await admin();
    const shell = await mintSiteInvite(db, null, { uses: 2, note: "from the shell" }, clock());
    t += 1000;
    const mine = await mint(a, { uses: 1 });
    t -= 1000;
    const list = (await a.req("GET", "admin/invites")).json() as SiteInviteView[];
    const ids = list.map((i) => i.id);
    expect(ids.indexOf(mine.invite.id)).toBeLessThan(ids.indexOf(shell.invite.id));
    expect(list.find((i) => i.id === shell.invite.id)).toMatchObject({ createdBy: null, note: "from the shell", maxUses: 2 });
  });
});

describe("room invites in invite mode", () => {
  it("someone with no account needs a site code too; with one they sign up and the room invite still works", async () => {
    const owner = await member();
    const room = (await owner.req("POST", "rooms", { name: "come in" })).json();
    const roomCode = (await owner.req("POST", `rooms/${room.id}/invites`, {})).json().code as string;
    expect((await signup(gate, form())).json()).toEqual(INVALID);
    const { code } = await mintSiteInvite(db, null, { uses: 1 }, clock());
    const body = form(code);
    const friend = asWho(gate, await signup(gate, body), body.email);
    const accept = await friend.req("POST", `invites/${roomCode}/accept`);
    expect(accept.statusCode, accept.body).toBe(200);
    expect(accept.json().id).toBe(room.id);
  });
});
