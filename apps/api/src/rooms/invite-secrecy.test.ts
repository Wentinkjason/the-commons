// What: beta checklist item 7 (2026-12-03 evidence, "Logs are verified to redact credentials"): a room's invite code is
// a credential (it lets its holder into a private room), and it travels in the URL path (GET /invites/:code, POST
// /invites/:code/accept and /decline, POST /rooms/:id/invites/:code/revoke). Asserted on the real app with a trace-level
// log stream: every door a code passes through (make, preview, accept, the list, a person's invite and its NO THANKS,
// REVOKE, a ban's cancelled codes, and a mistyped path under /invites/) leaves no log line and no audit_log row holding
// the code; the logged path reads INVITE_CODE_WITHHELD where the code was; an audit row names the code by
// inviteRef(code) (a hash, ids-only like every other target); the list's "made" time still comes from the code's
// invite.create row, for a new row (inviteRef) and for an old one written before this change (`invite:<code>`, rows
// sealed in the audit chain that are never rewritten); and the old link shape still previews and joins.
// Why: before this, the code was written in clear to the API's request log on every preview and accept, and in clear to
// audit_log.target on make, accept, revoke and decline (sealed, so it stayed in every dump for good).
// How to tell it works: `npm test -w apps/api -- rooms/invite-secrecy`. Red on 80ef4a1d (the log lines and the audit
// rows held the code); green after.
// What makes it stale: a new route with an invite code in its path outside /invites/ (logReq's pattern won't see it), a
// new audit writer for codes that doesn't use inviteRef, or a column on invites for its made time (then the list stops
// reading the audit row).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Invite, InvitePreview, NotificationsPage } from "@commons/shared";
import { buildApp, INVITE_CODE_WITHHELD } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { withAuditGuardOff } from "../testing/audit-guard.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { inviteRef } from "./invites.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const lines: string[] = [];
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({
    db, badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000),
    logger: { level: "trace", stream: { write: (s: string) => void lines.push(s) } },
  });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} Sec${++n}x`;
const make = async (p: Person, roomId: string) => {
  const r = await p.req("POST", `rooms/${roomId}/invites`, {});
  expect(r.statusCode, r.body).toBe(201);
  return (r.json() as Invite).code;
};

describe("a room invite code never reaches a log line or an audit row (checklist item 7)", () => {
  it("make, preview, accept, list, person invite + NO THANKS, REVOKE, a ban's cancelled code, a mistyped path", async () => {
    const o = await person(app, unique("Owner"));
    const a = await person(app, unique("Member"));
    const b = await person(app, unique("Joiner"));
    const dad = await person(app, unique("Dad"));
    expect((await dad.req("PATCH", "me", { profileVisibility: "everyone" })).statusCode).toBe(200);
    const roomId = await roomWith(o, [a], unique("secret room"));
    const codes: string[] = [];

    // Make, preview signed out and signed in, accept, accept again, the list.
    const linkCode = await make(o, roomId);
    codes.push(linkCode);
    expect((await app.inject({ method: "GET", url: `/api/v1/invites/${linkCode}` })).statusCode).toBe(200);
    expect(((await b.req("GET", `invites/${linkCode}`)).json() as InvitePreview).valid).toBe(true);
    expect((await b.req("POST", `invites/${linkCode}/accept`)).statusCode).toBe(200);
    expect((await b.req("POST", `invites/${linkCode}/accept`)).statusCode).toBe(200);
    // A mistyped path under /invites/ (a 404 route) and a query string beside the code.
    expect((await b.req("GET", `invites/${linkCode}/nonsense`)).statusCode).toBe(404);
    expect((await b.req("GET", `invites/${linkCode}?from=mail`)).statusCode).toBe(200);

    // A person's invite and NO THANKS.
    expect((await o.req("POST", `rooms/${roomId}/person-invites`, { userId: dad.id })).statusCode).toBe(201);
    const bell = (await dad.req("GET", "notifications")).json() as NotificationsPage;
    const personCode = bell.notifications.find((x) => x.kind === "room.invite")!.inviteCode!;
    codes.push(personCode);
    expect((await dad.req("POST", `invites/${personCode}/decline`)).statusCode).toBe(204);

    // REVOKE.
    const revoked = await make(o, roomId);
    codes.push(revoked);
    expect((await o.req("POST", `rooms/${roomId}/invites/${revoked}/revoke`)).statusCode).toBe(200);

    // A ban cancels the banned member's own codes (moderation/service.ts).
    const theirs = await make(a, roomId);
    codes.push(theirs);
    const ban = await o.req("POST", `rooms/${roomId}/sanctions`, { target: { type: "user", id: a.id }, kind: "ban", reason: "Spam" });
    expect(ban.statusCode, ban.body).toBe(201);

    // The list still says when each code was made (from its invite.create row, now named by inviteRef).
    const listed = (await o.req("GET", `rooms/${roomId}/invites`)).json() as Invite[];
    for (const c of [linkCode, revoked, theirs]) expect(listed.find((i) => i.code === c)?.createdAt, c).toBeTruthy();

    // No log line holds any code; the request lines show the placeholder where it was.
    const text = lines.join("");
    for (const c of codes) expect(text, c).not.toContain(c);
    const urls = lines.map((l) => JSON.parse(l)).filter((l) => l.msg === "incoming request").map((l) => l.req.url as string);
    expect(urls).toContain(`/api/v1/invites/${INVITE_CODE_WITHHELD}`);
    expect(urls).toContain(`/api/v1/invites/${INVITE_CODE_WITHHELD}/accept`);
    expect(urls).toContain(`/api/v1/invites/${INVITE_CODE_WITHHELD}/decline`);
    expect(urls).toContain(`/api/v1/invites/${INVITE_CODE_WITHHELD}/nonsense`);
    expect(urls).toContain(`/api/v1/rooms/${roomId}/invites/${INVITE_CODE_WITHHELD}/revoke`);
    expect(urls).toContain(`/api/v1/rooms/${roomId}/invites`); // the list's own path is left as it is

    // No audit row holds any code; each code's rows name it by inviteRef.
    const rows = await db.select().from(auditLog).where(eq(auditLog.roomId, roomId));
    const all = JSON.stringify(rows);
    for (const c of codes) expect(all, c).not.toContain(c);
    const targetsOf = (c: string) => rows.filter((r) => r.target === inviteRef(c)).map((r) => r.action).sort();
    expect(targetsOf(linkCode)).toEqual(["invite.accept", "invite.create"]);
    expect(targetsOf(personCode)).toEqual(["invite.decline"]);
    expect(targetsOf(revoked)).toEqual(["invite.create", "invite.revoke"]);
    expect(targetsOf(theirs)).toEqual(["invite.create", "invite.revoke"]);
  });

  it("inviteRef is one fixed-length hash per code, never the code; an old row (`invite:<code>`) still gives the list its made time", async () => {
    expect(inviteRef("abcdefghijkl")).toMatch(/^invite:sha256:[0-9a-f]{32}$/);
    expect(inviteRef("abcdefghijkl")).toBe(inviteRef("abcdefghijkl"));
    expect(inviteRef("abcdefghijkl")).not.toBe(inviteRef("abcdefghijkm"));
    expect(inviteRef("abcdefghijkl")).not.toContain("abcdefghijkl");

    const o = await person(app, unique("Old Owner"));
    const roomId = await roomWith(o, [], unique("old room"));
    const code = await make(o, roomId);
    // As a row written before this change reads: its target is the code itself (sealed rows are never rewritten).
    const at = new Date("2026-11-01T12:00:00.000Z");
    await withAuditGuardOff(db, (tx) => tx.update(auditLog).set({ target: `invite:${code}`, at }).where(eq(auditLog.target, inviteRef(code))));
    const listed = (await o.req("GET", `rooms/${roomId}/invites`)).json() as Invite[];
    expect(listed.find((i) => i.code === code)?.createdAt).toBe(at.toISOString());
    const rev = await o.req("POST", `rooms/${roomId}/invites/${code}/revoke`);
    expect(rev.statusCode, rev.body).toBe(200);
    expect((rev.json() as Invite).createdAt).toBe(at.toISOString());
    // The old link shape still works for a live code.
    const live = await make(o, roomId);
    const j = await person(app, unique("Old Link"));
    expect((await j.req("POST", `invites/${live}/accept`)).statusCode).toBe(200);
  });
});
