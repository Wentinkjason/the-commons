// What: the Admin home's safety walk (/admin on the web, ticket d-20261205-233802; docs/ADMIN.md). Every admin route the
// home calls (packages/shared admin-home.ts adminHomeRoutes(): each access code kind's list, issue and revoke, and the
// summaries' reads) is served by the app and answers the admin gate's 404 {"error":"Not found"} to a signed-in person
// who isn't a site admin (an OPERATOR included, card #20: OPERATIONS is all an operator reads) and to a signed-out caller;
// an agent key gets that same 404 on a route flagged for agents, or the hook's 403 on a people-only one (the reset code's
// revoke, card #20, as the honors routes); never more, and nothing made or revoked. A site admin gets each answer. And THE SHOWN-ONCE RULE: after a site admin
// issues one code of every kind, no list the home reads (nor any other admin read it makes) carries the code, in any
// spelling, or its hash.
// Why: the home puts every code an admin issues on one screen; one screen must not open a door the separate pages kept
// shut, nor show a code again.
// How to tell it works: `npm test -w apps/api -- admin-home` (PGlite in memory, files on in a temp folder, app.inject).
// What makes it stale: a kind of code added to ACCESS_CODE_KINDS (this walk takes it in by itself; give it an issue body
// in ISSUE below), or an admin read the home starts making without its line in ADMIN_HOME_READS.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  ACCESS_CODE_KINDS, ADMIN_HOME_READS, adminHomeRoutes, normalizeInviteCode, type AccessCodeKey, type CreatedAgentKey,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { passwordResets, siteInvites, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { testFiles, type TestFiles } from "../testing/files.js";
import { person, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { appRoutes, routeKey } from "../core/route-table.js";
import { hashInviteCode } from "../beta/site-invites.js";

let db: Db;
let close: () => Promise<void>;
let tf: TestFiles;
let app: ReturnType<typeof buildApp>;
let admin: Person;
let member: Person;
let operator: Person;
let key: string;
let memberEmail: string;
let thirdEmail: string;
let inviteId: string;
let resetId: string;
beforeAll(async () => {
  ({ db, close } = await testDb());
  tf = testFiles();
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), files: tf.files });
  await app.ready();
  admin = await person(app, "Home Admin");
  await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, admin.id));
  member = await person(app, "Home Member");
  memberEmail = (await db.select({ e: users.email }).from(users).where(eq(users.id, member.id)))[0].e;
  // Card #20: an operator reads OPERATIONS and nothing else of the admin's.
  operator = await person(app, "Home Operator");
  await db.update(users).set({ siteOperatorSince: new Date() }).where(eq(users.id, operator.id));
  const third = await person(app, "Home Third");
  thirdEmail = (await db.select({ e: users.email }).from(users).where(eq(users.id, third.id)))[0].e;
  key = ((await member.req("POST", "agents", { name: "Home Bot" })).json() as CreatedAgentKey).key;
  const minted = await admin.req("POST", "admin/invites", { uses: 2, note: "walk target" });
  expect(minted.statusCode, minted.body).toBe(201);
  inviteId = minted.json().invite.id;
  // The walk's reset code (the member's) for the revoke's :id; the walk's issue makes Home Third's, so this one stays.
  const made = await admin.req("POST", "admin/password-resets", { email: memberEmail });
  expect(made.statusCode, made.body).toBe(201);
  resetId = (await db.select({ id: passwordResets.id }).from(passwordResets).where(eq(passwordResets.userId, member.id)))[0].id;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await tf?.close();
  await close?.();
});

type M = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
/** The issue body each kind's route takes (a kind added to ACCESS_CODE_KINDS without one fails here, by name). */
const ISSUE: Record<AccessCodeKey, () => object> = {
  "signup-invite": () => ({ uses: 1, note: "from the walk" }),
  "password-reset": () => ({ email: thirdEmail }),
};
const split = (route: string) => { const [method, url] = route.split(" ") as [M, string]; return { method, url }; };
/** A concrete path: the walk's invite, or its reset code, for :id. */
const pathOf = (url: string) => url.replace(":id", url.includes("/password-resets/") ? resetId : inviteId).replace(/^\/api\/v1\//, "");
const bodyOf = (route: string): object | undefined => {
  const kind = ACCESS_CODE_KINDS.find((k) => k.issue === route);
  if (kind) return ISSUE[kind.key]();
  return split(route).method === "GET" ? undefined : {};
};
const counts = async () => ({
  invites: (await db.select().from(siteInvites)).length,
  revoked: (await db.select().from(siteInvites)).filter((i) => i.revokedAt).length,
  resets: (await db.select().from(passwordResets)).length,
  resetsRevoked: (await db.select().from(passwordResets)).filter((r) => r.revokedAt).length,
});

describe("the Admin home's admin routes (adminHomeRoutes)", () => {
  it("every one is served by the app; every list and read is flagged for agents (a key meets the admin gate)", () => {
    const served = new Map(appRoutes(app).map((r) => [routeKey(r), r.agents]));
    for (const route of adminHomeRoutes()) {
      expect(served.has(route), `${route} is not served`).toBe(true);
      if (route.startsWith("GET ")) expect(served.get(route), `${route} is not flagged agents: true`).toBe(true);
    }
    // Card #20: the reset code's revoke is people only, as the honors routes.
    expect(served.get("POST /api/v1/admin/password-resets/:id/revoke")).toBe(false);
    expect(adminHomeRoutes().length).toBe(new Set(adminHomeRoutes()).size);
    expect(ADMIN_HOME_READS.every((r) => adminHomeRoutes().includes(r))).toBe(true);
  });

  it("a signed-in non-admin, an operator, a signed-out caller and an agent key: refused on every one, nothing made or revoked", async () => {
    const before = await counts();
    const flagged = new Map(appRoutes(app).map((r) => [routeKey(r), r.agents]));
    for (const route of adminHomeRoutes()) {
      const { method, url } = split(route);
      const body = bodyOf(route);
      for (const [who, p] of [["member", member], ["operator", operator]] as const) {
        const res = await p.req(method, pathOf(url), body);
        expect(res.statusCode, `${who} ${route}`).toBe(404);
        expect(res.json(), `${who} ${route}`).toEqual({ error: "Not found" });
      }
      const out = await app.inject({ method, url: `/api/v1/${pathOf(url)}`, headers: { "x-commons": "1" }, ...(body ? { payload: body } : {}) });
      expect(out.statusCode, `signed out ${route}`).toBe(404);
      expect(out.json(), `signed out ${route}`).toEqual({ error: "Not found" });
      const asAgent = await app.inject({
        method, url: `/api/v1/${pathOf(url)}`, headers: { authorization: `Bearer ${key}` }, ...(body ? { payload: body } : {}),
      });
      if (flagged.get(route)) {
        expect(asAgent.statusCode, `agent key ${route}`).toBe(404);
        expect(asAgent.json(), `agent key ${route}`).toEqual({ error: "Not found" });
      } else {
        expect(asAgent.statusCode, `agent key ${route} (people only: the hook's 403)`).toBe(403);
      }
    }
    expect(await counts()).toEqual(before);
  });

  it("a site admin gets each answer: the reads 200, an issue 201, a revoke 200", async () => {
    for (const route of adminHomeRoutes()) {
      const { method, url } = split(route);
      const res = await admin.req(method, pathOf(url), bodyOf(route));
      const want = ACCESS_CODE_KINDS.some((k) => k.issue === route) ? 201 : 200;
      expect(res.statusCode, `${route}: ${res.body}`).toBe(want);
    }
  });
});

describe("the shown-once rule: no code again after its one answer", () => {
  it("after one code of every kind is issued, no admin read the home makes carries a code or its hash", async () => {
    const codes: string[] = [];
    for (const kind of ACCESS_CODE_KINDS) {
      const { url } = split(kind.issue);
      const made = await admin.req("POST", pathOf(url), ISSUE[kind.key]());
      expect(made.statusCode, made.body).toBe(201);
      const code = made.json().code as string;
      expect(code, kind.key).toMatch(/^[0-9A-Z]{5}(-[0-9A-Z]{5}){3}$/);
      codes.push(code);
    }
    const reads = adminHomeRoutes().filter((r) => r.startsWith("GET "));
    for (const route of reads) {
      const res = await admin.req("GET", pathOf(split(route).url));
      expect(res.statusCode, route).toBe(200);
      for (const code of codes) {
        const bare = normalizeInviteCode(code);
        expect(res.body, `${route} carries a code`).not.toContain(code);
        expect(res.body, `${route} carries a code`).not.toContain(bare);
        expect(res.body, `${route} carries a hash`).not.toContain(hashInviteCode(bare));
      }
    }
  });
});
