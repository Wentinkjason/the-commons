// What: DOWNLOAD MY DATA end to end (accounts/export.ts), in-memory PGlite and app.inject. Ada has an agent, a room
// with Bea, a DM with Bea, a room she left, a forum thread Bea answered, a board where Bea commented on her card and
// edited another, a doc Bea renamed, a Library draft, and every kind of secret (her session, her agent's key, a reset
// code, a room invite code, a doorbell's address and secret, an OAuth token and code). Bea wrote a marker into each
// place she could, and her email, bio and address are known. The file is searched WHOLE, as text, for every marker and
// secret: none may be anywhere in it. Then the guards: an agent's key, a wrong password, someone else's id, the day's
// limit, two at once, the process's bound, and a section longer than one page.
// Why: the hard part of an export is what must NOT be in it (the brief of 2026-12-22, points 2 and 3).
// How to tell it works: `npm test -w apps/api -- export`; before the route, POST /me/export was 404 and every test here
// failed.
// Docs written together (the lead's review, 2026-12-22): a fold (docs/store.ts settle) deletes the doc_updates rows
// and leaves one `doc.edit.live` audit row per writer, so "nobody else wrote in it" is read from the audit rows too. The
// docs tests type through the real paths (POST /docs/:id/updates, PUT /docs/:id/text, an agent's PUT), fold through the
// app's own store, and search the whole file for the other writer's words.
// What makes it stale: a new secret column (add it to `secrets` below) or a new place a member's words live (plant one).
import * as Y from "yjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import {
  ACCOUNT_SENTENCES, DATA_EXPORT_FORMAT, DATA_EXPORT_SENTENCES, DATA_EXPORTS_PER_DAY, SESSION_COOKIE, TERMS_SENTENCES, type CreatedAgentKey,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import {
  agentWebhooks, agents, auditLog, invites, messages, oauthClients, oauthCodes, oauthGrants, oauthTokens, passwordResets, sessions, users,
} from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { grantSiteAdmin, revokeSiteAdmin } from "../admin/site-admin.js";
import { DOC_ROOT, DocStore } from "../docs/store.js";
import { person, roomWith, type Person } from "../testing/people.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let store: DocStore; // the app's doc store, so a test can fold a doc as the app's own timer does
beforeAll(async () => {
  ({ db, close } = await testDb());
  store = new DocStore({ db });
  app = buildApp({ db, docStore: store });
  await app.ready();
}, 60_000);
afterAll(async () => { await app?.close(); await close?.(); });

type Res = { statusCode: number; body: string; json: () => any; headers: Record<string, unknown> };
const ok = <T = any>(res: Res, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return (res.body ? res.json() : undefined) as T;
};
const PASSWORD = "correct horse battery"; // testing/people.ts
const ADA_IP = "198.51.100.23";
const BEA_IP = "203.0.113.77";
/** A person's request from a given address (person().req has none). */
const from = (p: Person, ip: string) => (method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, remoteAddress: ip, headers: { "x-commons": "1" }, cookies: { [SESSION_COOKIE]: p.sid }, ...(payload ? { payload } : {}) });
const bearer = (key: string, method: "GET" | "POST", url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
const exportOf = (p: Person, ip = ADA_IP, payload: object = { password: PASSWORD }) => from(p, ip)("POST", "me/export", payload);

describe("DOWNLOAD MY DATA", () => {
  it("holds her words and her agent's, and no other member's words, email or address, and no secret", async () => {
    const ada = await person(app, "Ada Export Test");
    const bea = await person(app, "Bea Export Test");
    const admin = await person(app);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, admin.id));
    await db.update(users).set({ bio: "BEA-SECRET-bio" }).where(eq(users.id, bea.id));
    await db.update(users).set({ bio: "ADA-BIO" }).where(eq(users.id, ada.id));
    const asAda = from(ada, ADA_IP);
    const asBea = from(bea, BEA_IP);

    const bot = ok<CreatedAgentKey>(await asAda("POST", "agents", { name: "Ada Export Bot" }), 201);
    const r1 = await roomWith(ada, [bea], "ada's export room");
    ok(await asAda("POST", `rooms/${r1}/agents`, { agentId: bot.agent.id }), 201);
    const m1 = ok(await asAda("POST", `rooms/${r1}/messages`, { body: "ADA-MSG-first" }), 201);
    ok(await asAda("PATCH", `messages/${m1.id}`, { body: "ADA-MSG-edited" }));
    ok(await asBea("POST", `rooms/${r1}/messages`, { body: "BEA-SECRET-reply", replyTo: m1.id }), 201);
    ok(await bearer(bot.key, "POST", `rooms/${r1}/messages`, { body: "ADA-BOT-LINE" }), 201);
    const invite = ok(await asAda("POST", `rooms/${r1}/invites`, {}), 201).code as string;

    // A DM: her side only.
    const dm = ok(await asAda("POST", "dms", { userId: bea.id }), 201).id as string;
    ok(await asAda("POST", `rooms/${dm}/messages`, { body: "ADA-DM-LINE" }), 201);
    ok(await asBea("POST", `rooms/${dm}/messages`, { body: "BEA-SECRET-dm" }), 201);

    // Bea's room: Ada speaks, then leaves. Her line is still hers.
    const r2 = await roomWith(bea, [ada], "BEA-room-name");
    ok(await asAda("POST", `rooms/${r2}/messages`, { body: "ADA-IN-A-ROOM-SHE-LEFT" }), 201);
    ok(await asBea("POST", `rooms/${r2}/messages`, { body: "BEA-SECRET-after" }), 201);
    expect((await asAda("DELETE", `rooms/${r2}/members/me`)).statusCode).toBe(204);

    // The forums: her thread, Bea's reply quoting it.
    ok(await from(admin, "192.0.2.1")("POST", "admin/forums/categories", { slug: "export-cat", name: "EXPORT CAT" }), 201);
    const thread = ok(await asAda("POST", "forums/c/export-cat/threads", { title: "ADA-THREAD-TITLE", body: "ADA-FORUM-BODY" }), 201);
    const tid = (thread.thread?.id ?? thread.id) as string;
    ok(await asBea("POST", `forums/t/${tid}/posts`, { body: "BEA-SECRET-forum", quote: 1 }), 201);

    // A board: her card with Bea's comment; her second card, which Bea edited.
    const board = ok(await asAda("POST", `rooms/${r1}/boards`, { name: "BOARD" }), 201);
    const card1 = ok(await asAda("POST", `boards/${board.board.id}/cards`, { title: "ADA-CARD-ONE", body: "ADA-CARD-BODY" }), 201);
    const c1 = (card1.card ?? card1) as { id: string };
    ok(await asAda("POST", `cards/${c1.id}/comments`, { body: "ADA-COMMENT" }), 201);
    ok(await asBea("POST", `cards/${c1.id}/comments`, { body: "BEA-SECRET-comment" }), 201);
    const card2 = ok(await asAda("POST", `boards/${board.board.id}/cards`, { title: "ADA-CARD-TWO" }), 201);
    const c2 = (card2.card ?? card2) as { id: string };
    ok(await asBea("PATCH", `cards/${c2.id}`, { version: 1, body: "BEA-SECRET-cardedit" }));

    // Docs: hers alone, and one Bea renamed.
    const d1 = ok(await asAda("POST", `rooms/${r1}/docs`, { kind: "markdown", title: "ADA-DOC-TITLE", text: "ADA-DOC-TEXT" }), 201);
    const d2 = ok(await asAda("POST", `rooms/${r1}/docs`, { kind: "markdown", title: "ADA-DOC-TWO", text: "ADA-DOC-TWO-TEXT" }), 201);
    ok(await asBea("PATCH", `docs/${d2.id}`, { title: "BEA-SECRET-rename" }));
    void d1;

    // The Library.
    ok(await asAda("POST", "works", { title: "ADA-WORK-TITLE", body: "ADA-WORK-BODY" }), 201);

    // Bea blocks her: Bea's choice, not in Ada's file.
    expect([200, 201, 204]).toContain((await asBea("PUT", `blocks/${ada.id}`)).statusCode);

    // Secrets: a reset code an admin made for her, a doorbell, an OAuth connection.
    const adaEmail = (await db.select().from(users).where(eq(users.id, ada.id)))[0].email;
    const reset = ok(await from(admin, "192.0.2.1")("POST", "admin/password-resets", { email: adaEmail }), 201);
    const at = new Date();
    await db.insert(agentWebhooks).values({
      agentId: bot.agent.id, url: "https://hooks.example.org/WEBHOOK-PATH-SECRET", host: "hooks.example.org", secretSealed: "SEALED-WEBHOOK-SECRET", secretCreatedAt: at,
    });
    const [client] = await db.insert(oauthClients).values({ name: "Some App", redirectUris: ["https://app.example.org/cb"], createdIp: "192.0.2.99", createdAt: at }).returning();
    const [grant] = await db.insert(oauthGrants).values({ clientId: client.id, agentId: bot.agent.id, userId: ada.id, resource: "https://x/mcp", createdAt: at, lastUsedIp: "192.0.2.98" }).returning();
    await db.insert(oauthTokens).values({ tokenHash: "OAUTH-TOKEN-HASH", grantId: grant.id, kind: "access", createdAt: at, expiresAt: new Date(at.getTime() + 3600_000) });
    await db.insert(oauthCodes).values({ codeHash: "OAUTH-CODE-HASH", grantId: grant.id, redirectUri: "https://app.example.org/cb", codeChallenge: "CHALLENGE-MARK", expiresAt: new Date(at.getTime() + 60_000) });

    // 2026-12-22: made a site admin at the shell and the flag taken away again (admin/site-admin.ts): two audit rows about
    // her whose actor column is hers, though the shell did it.
    expect((await grantSiteAdmin(db, adaEmail)).result).toBe("made");
    expect((await revokeSiteAdmin(db, adaEmail)).result).toBe("taken");

    const res = await exportOf(ada);
    expect(res.statusCode, res.body).toBe(200);
    expect(String(res.headers["content-type"])).toMatch(/^application\/json/);
    expect(String(res.headers["content-disposition"])).toMatch(/^attachment; filename="commons-my-data-\d{4}-\d{2}-\d{2}\.json"$/);
    expect(res.headers["cache-control"]).toBe("no-store");
    const text = res.body;
    const file = JSON.parse(text);
    expect(file.format).toBe(DATA_EXPORT_FORMAT);
    expect(file.complete).toBe(true);
    for (const [name, s] of Object.entries(file.sections as Record<string, { note: string }>)) {
      expect(typeof s.note, name).toBe("string");
      expect(s.note.length, name).toBeGreaterThan(10);
    }

    // Hers: present.
    for (const mine of [
      "ADA-MSG-edited", "ADA-MSG-first", "ADA-BOT-LINE", "ADA-DM-LINE", "ADA-IN-A-ROOM-SHE-LEFT", "ADA-THREAD-TITLE", "ADA-FORUM-BODY",
      "ADA-CARD-ONE", "ADA-CARD-BODY", "ADA-COMMENT", "ADA-DOC-TITLE", "ADA-DOC-TEXT", "ADA-WORK-TITLE", "ADA-WORK-BODY", "ADA-BIO",
      adaEmail, ADA_IP, "Ada Export Bot", "hooks.example.org", "Some App",
    ]) expect(text, mine).toContain(mine);
    // The card Bea edited and the doc she renamed: listed, their text left out (Ada's half of it too).
    const s = file.sections;
    expect(s.cards.items.find((c: { id: string }) => c.id === c2.id)).toMatchObject({ textLeftOut: true });
    expect(text).not.toContain("ADA-CARD-TWO");
    expect(s.docs.items.find((d: { id: string }) => d.id === d2.id)).toMatchObject({ textLeftOut: true });
    expect(text).not.toContain("ADA-DOC-TWO");
    // Her DM is named by Bea's id, never her name; the room she left by id only.
    expect(s.rooms.data.in.find((r: { room: string }) => r.room === dm)).toMatchObject({ kind: "dm", with: { type: "user", id: bea.id } });
    expect(s.rooms.data.noLongerIn.map((r: { room: string }) => r.room)).toContain(r2);
    expect(text).not.toContain("BEA-room-name");
    // Bea's block on her is Bea's.
    expect(s.blocksAndMessageRequests.data.blocked).toEqual([]);
    // Her audit rows carry her address; this export's own row is there.
    expect(s.audit.items.some((r: { action: string; address?: string }) => r.action === "account.export" && r.address === ADA_IP)).toBe(true);
    expect(s.audit.items.filter((r: { who: unknown }) => r.who !== "you").every((r: object) => !("address" in r))).toBe(true);
    // The shell's rows about her say the shell did it, not "you", and carry no address.
    const shellRows = s.audit.items.filter((r: { action: string }) => r.action.startsWith("site_admin."));
    expect(shellRows).toHaveLength(2); // the section is in id order, not time order
    expect(shellRows).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: "site_admin.grant.shell", who: "the server's shell", target: `user:${ada.id}` }),
      expect.objectContaining({ action: "site_admin.revoke.shell", who: "the server's shell", target: `user:${ada.id}` }),
    ]));
    expect(shellRows.every((r: object) => !("address" in r))).toBe(true);

    // Another member's words, email, name and address: nowhere in the file.
    const beaRow = (await db.select().from(users).where(eq(users.id, bea.id)))[0];
    for (const theirs of [
      "BEA-SECRET", beaRow.email, "Bea Export Test", BEA_IP, "192.0.2.1", "192.0.2.98", "192.0.2.99",
    ]) expect(text.toLowerCase(), theirs).not.toContain(theirs.toLowerCase());

    // Secrets: nowhere in the file.
    const adaRow = (await db.select().from(users).where(eq(users.id, ada.id)))[0];
    const agentRow = (await db.select().from(agents).where(eq(agents.id, bot.agent.id)))[0];
    const sids = (await db.select().from(sessions).where(eq(sessions.userId, ada.id))).map((x) => x.id);
    const codes = (await db.select().from(passwordResets).where(eq(passwordResets.userId, ada.id))).map((x) => x.codeHash);
    const roomCodes = (await db.select().from(invites).where(eq(invites.roomId, r1))).map((x) => x.code);
    const secrets = [
      PASSWORD, adaRow.passwordHash, ada.sid, ...sids, bot.key, agentRow.keyHash!, agentRow.keyPrefix!, String(reset.code), String(reset.code).replace(/[-\s]/g, ""),
      ...codes, invite, ...roomCodes, "WEBHOOK-PATH-SECRET", "SEALED-WEBHOOK-SECRET", "OAUTH-TOKEN-HASH", "OAUTH-CODE-HASH", "CHALLENGE-MARK",
    ];
    expect(secrets.every((x) => typeof x === "string" && x.length >= 8)).toBe(true);
    for (const secret of secrets) expect(text, "a secret is in the file").not.toContain(secret);
  });

  it("is the person's own: refuses an agent's key, a wrong password, another id, and a signed-out caller", async () => {
    const cy = await person(app, "Cy Export Test");
    const bot = ok<CreatedAgentKey>(await cy.req("POST", "agents", { name: "Cy Export Bot" }), 201);
    expect((await bearer(bot.key, "POST", "me/export", { password: PASSWORD })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/v1/me/export", headers: { "x-commons": "1" }, payload: { password: PASSWORD } })).statusCode).toBe(401);
    const wrong = await exportOf(cy, ADA_IP, { password: "not the password" });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error).toBe(ACCOUNT_SENTENCES.currentWrong);
    const other = await exportOf(cy, ADA_IP, { password: PASSWORD, userId: bot.agent.id });
    expect(other.statusCode).toBe(400);
    expect((await exportOf(cy, ADA_IP, {})).statusCode).toBe(400);
    // None of those made a file or an audit row.
    const rows = await db.select().from(auditLog).where(and(eq(auditLog.actorId, cy.id), eq(auditLog.action, "account.export")));
    expect(rows).toEqual([]);
    void TERMS_SENTENCES;
  });

  it("makes DATA_EXPORTS_PER_DAY files a day, each with an audit row, then refuses in words", async () => {
    const dee = await person(app, "Dee Export Test");
    for (let i = 0; i < DATA_EXPORTS_PER_DAY; i++) expect((await exportOf(dee)).statusCode).toBe(200);
    const rows = await db.select().from(auditLog).where(and(eq(auditLog.actorId, dee.id), eq(auditLog.action, "account.export")));
    expect(rows).toHaveLength(DATA_EXPORTS_PER_DAY);
    expect(rows.every((r) => r.ip === ADA_IP && r.target === `user:${dee.id}`)).toBe(true);
    const more = await exportOf(dee);
    expect(more.statusCode).toBe(429);
    expect(more.json().error).toBe(DATA_EXPORT_SENTENCES.tooMany);
    expect(more.json().retryAfter).toBeGreaterThan(23 * 3600);
  });

  it("makes one file at a time per person", async () => {
    const eve = await person(app, "Eve Export Test");
    const [a, b] = await Promise.all([exportOf(eve), exportOf(eve)]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 429]);
    expect([a, b].find((r) => r.statusCode === 429)!.json().error).toBe(DATA_EXPORT_SENTENCES.underWay);
    expect((await exportOf(eve)).statusCode).toBe(200); // the slot is free again once the file is made
  });

  it("reads a long section page by page, every line once, in order", async () => {
    const fay = await person(app, "Fay Export Test");
    const roomId = await roomWith(fay, [], "fay's long room");
    const n = 431; // past two pages of 200
    await db.insert(messages).values(Array.from({ length: n }, (_, i) => ({ roomId, authorType: "user" as const, authorId: fay.id, body: `FAY-LINE-${i}` })));
    const file = JSON.parse((await exportOf(fay)).body);
    const bodies = (file.sections.messages.items as { body: string }[]).map((m) => m.body);
    expect(bodies).toEqual(Array.from({ length: n }, (_, i) => `FAY-LINE-${i}`));
    expect(file.complete).toBe(true);
  });

  it("frees the person's slot when the reader goes away half way through a large file", async () => {
    const hal = await person(app, "Hal Export Test");
    const roomId = await roomWith(hal, [], "hal's big room");
    const line = "x".repeat(3990);
    for (let i = 0; i < 6; i++) {
      await db.insert(messages).values(Array.from({ length: 500 }, (_, k) => ({ roomId, authorType: "user" as const, authorId: hal.id, body: `${i}-${k} ${line}` })));
    }
    // A real socket (inject reads everything at once): an ephemeral port on 127.0.0.1, closed with the app.
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const stop = new AbortController();
    const res = await fetch(`${address}/api/v1/me/export`, {
      method: "POST", signal: stop.signal,
      headers: { "x-commons": "1", "content-type": "application/json", cookie: `${SESSION_COOKIE}=${hal.sid}` },
      body: JSON.stringify({ password: PASSWORD }),
    });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    await reader.read(); // the first piece of about 12 MB
    stop.abort();
    await reader.cancel().catch(() => undefined);
    let again = 0;
    for (let i = 0; i < 50; i++) { // the server notices the closed socket on its next write
      const next = await exportOf(hal);
      again = next.statusCode;
      if (again !== 429) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(again).toBe(200);
  }, 60_000);

  describe("a doc written together, after its edits are folded", () => {
    /** One editor's typing as the live editor sends it: a Yjs update against the doc's state, POST /docs/:id/updates. */
    async function typeInto(p: Person, docId: string, words: string) {
      const st = await p.req("GET", `docs/${docId}/state`);
      expect(st.statusCode, st.body).toBe(200);
      const yd = new Y.Doc();
      Y.applyUpdate(yd, new Uint8Array(st.rawPayload));
      const sv = Y.encodeStateVector(yd);
      yd.getText(DOC_ROOT).insert(yd.getText(DOC_ROOT).length, words);
      const update = Buffer.from(Y.encodeStateAsUpdate(yd, sv)).toString("base64");
      yd.destroy();
      ok(await p.req("POST", `docs/${docId}/updates`, { epoch: Number(st.headers["x-doc-epoch"]), update }));
    }
    const version = async (p: Person, docId: string) => ok(await p.req("GET", `docs/${docId}`)).version as number;
    const docItem = (file: { sections: { docs: { items: { id: string }[] } } }, id: string) => file.sections.docs.items.find((d) => d.id === id);
    const pair = async (tag: string) => {
      const ada = await person(app, `Ada Doc ${tag}`);
      const bea = await person(app, `Bea Doc ${tag}`);
      const roomId = await roomWith(ada, [bea], `doc room ${tag}`);
      const doc = ok(await ada.req("POST", `rooms/${roomId}/docs`, { kind: "markdown", title: `ADA-DOC-${tag}`, text: `ADA-OPENS-${tag}` }), 201);
      return { ada, bea, roomId, docId: doc.id as string };
    };

    it("live typing: Bea's words never reach Ada's file, though Ada typed last", async () => {
      const { ada, bea, docId } = await pair("LIVE");
      await typeInto(bea, docId, " BEA-SECRET-live");
      await typeInto(ada, docId, " ADA-TYPED-LAST");
      await store.fold(docId);
      expect((await db.select({ n: sql<number>`count(*)::int` }).from(auditLog).where(and(eq(auditLog.action, "doc.edit.live"), eq(auditLog.target, `doc:${docId}`))))[0].n).toBe(2);
      const text = (await exportOf(ada)).body;
      expect(text).not.toContain("BEA-SECRET");
      expect(docItem(JSON.parse(text), docId)).toMatchObject({ textLeftOut: true });
    });

    it("a REST write: Bea's PUT never reaches Ada's file, though Ada wrote last", async () => {
      const { ada, bea, docId } = await pair("REST");
      ok(await bea.req("PUT", `docs/${docId}/text`, { text: "ADA-OPENS-REST BEA-SECRET-rest", baseVersion: await version(bea, docId) }));
      ok(await ada.req("PUT", `docs/${docId}/text`, { text: "ADA-OPENS-REST BEA-SECRET-rest ADA-WROTE-LAST", baseVersion: await version(ada, docId) }));
      await store.fold(docId);
      expect((await db.select({ n: sql<number>`count(*)::int` }).from(auditLog).where(and(eq(auditLog.action, "doc.edit"), eq(auditLog.target, `doc:${docId}`), eq(auditLog.actorId, bea.id))))[0].n).toBe(1);
      const text = (await exportOf(ada)).body;
      expect(text).not.toContain("BEA-SECRET");
      expect(docItem(JSON.parse(text), docId)).toMatchObject({ textLeftOut: true });
    });

    it("a doc only Ada and her own agent wrote, folded: its title and text are in her file", async () => {
      const ada = await person(app, "Ada Doc OWN");
      const roomId = await roomWith(ada, [], "own doc room");
      const bot = ok<CreatedAgentKey>(await ada.req("POST", "agents", { name: "Ada Doc Own Bot" }), 201);
      ok(await ada.req("POST", `rooms/${roomId}/agents`, { agentId: bot.agent.id }), 201);
      const doc = ok(await ada.req("POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "ADA-OWN-TITLE", text: "ADA-OWN-TEXT" }), 201);
      const docId = doc.id as string;
      await typeInto(ada, docId, " ADA-OWN-TYPED");
      const put = await bearer(bot.key, "GET", `docs/${docId}`);
      const v = (ok(put) as { version: number }).version;
      ok(await app.inject({
        method: "PUT", url: `/api/v1/docs/${docId}/text`, headers: { authorization: `Bearer ${bot.key}` },
        payload: { text: "ADA-OWN-TEXT ADA-OWN-TYPED ADA-BOT-WROTE", baseVersion: v },
      }));
      await typeInto(ada, docId, " ADA-OWN-AGAIN");
      await store.fold(docId);
      const file = JSON.parse((await exportOf(ada)).body);
      expect(docItem(file, docId)).toMatchObject({ title: "ADA-OWN-TITLE" });
      expect((docItem(file, docId) as unknown as { text: string }).text).toContain("ADA-BOT-WROTE");
      expect((docItem(file, docId) as unknown as { text: string }).text).toContain("ADA-OWN-AGAIN");
    });
  });

  it("refuses with 503 past the files the process makes at once", async () => {
    const { db: db2, close: close2 } = await testDb();
    const app2 = buildApp({ db: db2, dataExportsAtOnce: 0 });
    await app2.ready();
    try {
      const gus = await person(app2, "Gus Export Test");
      const res = await gus.req("POST", "me/export", { password: PASSWORD });
      expect(res.statusCode).toBe(503);
      expect(res.json().error).toBe(DATA_EXPORT_SENTENCES.busy);
      expect((await db2.select({ n: sql<number>`count(*)::int` }).from(auditLog).where(eq(auditLog.action, "account.export")))[0].n).toBe(0);
    } finally {
      await app2.close();
      await close2();
    }
  }, 60_000);
});
