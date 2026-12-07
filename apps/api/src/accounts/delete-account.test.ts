// What: DELETE MY ACCOUNT end to end (FIXES-BEFORE-OPENING item 1; docs/TERMS-AND-DELETE-SPEC.md section 2), in-memory
// PGlite and app.inject. Ada has an agent, rooms of every kind, messages (one edited), a forum thread, a Library work, a
// DM and a name. POST /me/delete refuses a wrong confirmation and an agent's key; with DELETE it erases the account in
// place (the email, password, name and profile gone, deleted_at set), signs her out everywhere, deletes her agent and
// its key, hands her room to its mod (then, with no mod, to the longest-standing member), closes the room nobody else
// was in, takes her out of the room she didn't own, blanks her and her agent's messages and forum post (their histories
// and the mention notices that quoted them gone), erases her Library work, frees her name, erases the IP on every audit
// row she or her agent made, and writes one `account.delete` row with no target and no IP. No MCP tool reaches it.
// Why: "delete-my-account deletes" (PLAN.md section 9) was a promise with no route behind it.
// How to tell it works: `npm test -w apps/api -- delete-account`; before the route, POST /me/delete was 404.
// What makes it stale: a new place a person's words or personal data live (accounts/delete.ts step 3 and a line here).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { DELETE_CONFIRM_WORD, SESSION_COOKIE, TERMS_SENTENCES, type CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import {
  agents, auditLog, forumPosts, forumThreads, messageRevisions, messages, nameKeys, notifications, roomMembers, rooms, sessions, siteInviteUses, users, works,
} from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { MCP_TOOLS } from "../mcp/routes.js";
import { mintSiteInvite } from "../beta/site-invites.js";
import { DELETED_NAME, deletedEmail } from "./delete.js";
import { mcpCall } from "../testing/mcp.js"; // PEOPLE (2026-12-06): list_people

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db });
  await app.ready();
}, 60_000);
afterAll(async () => { await app?.close(); await close?.(); });

type Res = { statusCode: number; body: string; json: () => any };
const ok = <T = any>(res: Res, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return (res.body ? res.json() : undefined) as T;
};
const as = (key: string, method: "GET" | "POST", url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
/** Every table of ours whose rows, as text, contain `needle` (card #25 point 1: the DB-wide scan, queued rows included). */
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

describe("DELETE MY ACCOUNT", () => {
  it("erases the account, its words, its agent and its seats; hands rooms on or closes them; signs out everywhere", async () => {
    const ada = await person(app, "Ada Lovelace Test");
    const bea = await person(app);
    const cy = await person(app);
    const dee = await person(app);
    const admin = await person(app);
    await db.update(users).set({ isSiteAdmin: true, bio: "my bio", signature: "— Ada" }).where(eq(users.id, admin.id));
    await db.update(users).set({ bio: "Ada's bio", signature: "— Ada" }).where(eq(users.id, ada.id));
    // A second session of hers (another browser).
    const login = await app.inject({ method: "POST", url: "/api/v1/auth/login", headers: { "x-commons": "1" }, payload: { email: (await db.select().from(users).where(eq(users.id, ada.id)))[0].email, password: "correct horse battery" } });
    expect(login.statusCode).toBe(200);
    const sid2 = login.cookies.find((c) => c.name === SESSION_COOKIE)!.value;

    // Her agent, in her room.
    const bot = ok<CreatedAgentKey>(await ada.req("POST", "agents", { name: "Ada Bot Test" }), 201);
    // Room 1: hers, with Bea (member, joined first) and Cy (made a mod): it passes to Cy.
    const r1 = await roomWith(ada, [bea, cy], "ada's workshop");
    ok(await ada.req("PATCH", `rooms/${r1}/members/user/${cy.id}`, { role: "mod" }));
    ok(await ada.req("POST", `rooms/${r1}/agents`, { agentId: bot.agent.id }), 201);
    // Room 2: hers, with Dee (a member) only: it passes to Dee.
    const r2 = await roomWith(ada, [dee], "ada and dee");
    // Room 3: hers alone: closed.
    const r3 = await roomWith(ada, [], "ada alone");
    // Room 4: Bea's, Ada a member: she leaves it.
    const r4 = await roomWith(bea, [ada], "bea's room");
    // A DM with Bea: it stays for Bea.
    const dm = ok(await ada.req("POST", "dms", { userId: bea.id }), 201).id as string;

    const m1 = ok(await ada.req("POST", `rooms/${r4}/messages`, { body: `secret plans, @${bea.name}` }), 201);
    ok(await ada.req("PATCH", `messages/${m1.id}`, { body: "secret plans, edited" }));
    const m2 = ok(await ada.req("POST", `rooms/${dm}/messages`, { body: "a private word" }), 201);
    const mb = ok(await as(bot.key, "POST", `rooms/${r1}/messages`, { body: "the bot's words" }), 201);
    const keep = ok(await bea.req("POST", `rooms/${r4}/messages`, { body: "bea's own words" }), 201);
    // A forum thread.
    ok(await admin.req("POST", "admin/forums/categories", { slug: "general-del", name: "GENERAL DEL" }), 201);
    const thread = ok(await ada.req("POST", "forums/c/general-del/threads", { title: "Ada's question", body: "my forum words" }), 201);
    // A Library draft.
    const work = ok(await ada.req("POST", "works", { title: "Ada's paper", body: "my paper words" }), 201);
    const workRow = (await db.select().from(works).where(eq(works.ownerUserId, ada.id)))[0];
    expect(workRow).toBeTruthy();
    void work;
    void thread;

    // Refusals first: a wrong confirmation, and her agent's key.
    const wrong = await ada.req("POST", "me/delete", { confirm: "delete" });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error).toBe(`Type ${DELETE_CONFIRM_WORD} to delete your account`);
    expect((await as(bot.key, "POST", "me/delete", { confirm: DELETE_CONFIRM_WORD })).statusCode).toBe(403);
    expect((await db.select().from(users).where(eq(users.id, ada.id)))[0].deletedAt).toBeNull();

    const gone = await ada.req("POST", "me/delete", { confirm: DELETE_CONFIRM_WORD });
    expect(gone.statusCode, gone.body).toBe(204);
    expect(gone.cookies.find((c) => c.name === SESSION_COOKIE)?.value ?? "").toBe("");

    // The account: erased in place.
    const [row] = await db.select().from(users).where(eq(users.id, ada.id));
    expect(row.deletedAt).not.toBeNull();
    expect(row.email).toBe(deletedEmail(ada.id));
    expect(row.displayName).toBe(DELETED_NAME);
    expect([row.bio, row.signature, row.avatar]).toEqual([null, null, null]);
    expect(row.links).toEqual([]);
    expect(JSON.stringify(row)).not.toMatch(/Ada|example\.com|correct horse/i);
    // Signed out everywhere; can't sign in.
    expect(await db.select().from(sessions).where(eq(sessions.userId, ada.id))).toEqual([]);
    expect((await ada.req("GET", "me")).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/v1/me", cookies: { [SESSION_COOKIE]: sid2 } })).statusCode).toBe(401);
    // Her name is held 30 days (Ziggy c: nobody new answers to her old mentions), then free.
    const [held] = await db.select().from(nameKeys).where(and(eq(nameKeys.kind, "user"), eq(nameKeys.id, ada.id)));
    expect(held?.freeAt).toBeTruthy();
    await expect(person(app, "Ada Lovelace Test")).rejects.toThrow(/409/);
    // Her profile is gone.
    expect((await bea.req("GET", `users/${ada.id}/profile`)).statusCode).toBe(404);

    // Her agent and its key.
    const [agentRow] = await db.select().from(agents).where(eq(agents.id, bot.agent.id));
    expect(agentRow.status).toBe("deleted");
    expect(agentRow.keyHash).toBeNull();
    expect([401, 403]).toContain((await as(bot.key, "GET", "agents/me")).statusCode);

    // Her rooms.
    const owner = async (roomId: string) => (await db.select().from(roomMembers).where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.role, "owner"))))
      .map((m) => m.memberId);
    expect(await owner(r1)).toEqual([cy.id]);
    expect(await owner(r2)).toEqual([dee.id]);
    expect((await db.select().from(rooms).where(eq(rooms.id, r3)))[0].deletedAt).not.toBeNull();
    const seats = await db.select().from(roomMembers).where(and(eq(roomMembers.memberType, "user"), eq(roomMembers.memberId, ada.id)));
    expect(seats.map((s) => s.roomId)).toEqual([dm]); // the DM keeps its two rows for Bea
    expect((await db.select().from(roomMembers).where(and(eq(roomMembers.memberType, "agent"), eq(roomMembers.memberId, bot.agent.id))))).toEqual([]);

    // Her words and her agent's: blanked, their history and the mention notices gone; Bea's stay.
    const msgs = await db.select().from(messages).where(inArray(messages.id, [m1.id, m2.id, mb.id, keep.id]));
    for (const m of msgs) {
      if (m.id === keep.id) expect(m.body).toBe("bea's own words");
      else {
        expect(m.body, m.id).toBe("");
        expect(m.deletedAt, m.id).not.toBeNull();
      }
    }
    expect(await db.select().from(messageRevisions).where(eq(messageRevisions.messageId, m1.id))).toEqual([]);
    const notes = await db.select().from(notifications).where(eq(notifications.userId, bea.id));
    expect(JSON.stringify(notes)).not.toContain("secret plans");
    const posts = await db.select().from(forumPosts).where(and(eq(forumPosts.authorType, "user"), eq(forumPosts.authorId, ada.id)));
    expect(posts.length).toBe(1);
    expect(posts[0].body).toBe("");
    const threads = await db.select().from(forumThreads).where(and(eq(forumThreads.authorType, "user"), eq(forumThreads.authorId, ada.id)));
    expect(threads.map((t) => t.title)).not.toContain("Ada's question");
    // The Library: erased (eraseAuthorWorks).
    const [w] = await db.select().from(works).where(eq(works.id, workRow.id));
    expect(w.deletedAt).not.toBeNull();
    expect(w.draftBody).toBe("");

    // The audit log: no address on anything she or her agent did; one account.delete row, no target, no address.
    const hers = await db.select().from(auditLog).where(inArray(auditLog.actorId, [ada.id, bot.agent.id]));
    expect(hers.length).toBeGreaterThan(5);
    expect(hers.filter((r) => r.ip !== null)).toEqual([]);
    const del = hers.filter((r) => r.action === "account.delete");
    expect(del.length).toBe(1);
    expect([del[0].target, del[0].ip, del[0].roomId]).toEqual([null, null, null]);

    // Done is done: no session can ask again.
    expect((await ada.req("POST", "me/delete", { confirm: DELETE_CONFIRM_WORD })).statusCode).toBe(401);
  });

  it("card #25 point 1: a marker in every surface that holds their words survives nowhere, but in what others typed", async () => {
    const M = `zqxmarker${Date.now()}`;
    const ann = await person(app, `Ann ${M.slice(-6)}`);
    const ben = await person(app);
    const admin = await person(app);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, admin.id));
    await db.update(users).set({ bio: `bio ${M}`, signature: `sig ${M}` }).where(eq(users.id, ann.id));
    const bot = ok<CreatedAgentKey>(await ann.req("POST", "agents", { name: `Ann Bot ${M.slice(-5)}` }), 201);
    const room = await roomWith(ben, [ann], "ben's marker room");
    ok(await ann.req("POST", `rooms/${room}/agents`, { agentId: bot.agent.id }), 201);
    // Chat: a line that mentions Ben (his bell keeps an excerpt), edited (history), replied to by Ben (a reply preview).
    const m1 = ok(await ann.req("POST", `rooms/${room}/messages`, { body: `${M} first @${ben.name}`, mentions: [{ type: "user", id: ben.id }] }), 201);
    ok(await ann.req("PATCH", `messages/${m1.id}`, { body: `${M} edited` }));
    ok(await ben.req("POST", `rooms/${room}/messages`, { body: "ben replies in his own words", replyTo: m1.id }), 201);
    ok(await as(bot.key, "POST", `rooms/${room}/messages`, { body: `${M} from the bot`, mentions: [{ type: "user", id: ben.id }] }), 201);
    // A DM line.
    const dm = ok(await ann.req("POST", "dms", { userId: ben.id }), 201).id as string;
    ok(await ann.req("POST", `rooms/${dm}/messages`, { body: `${M} in a dm` }), 201);
    // Forums: her thread (title and body), edited; Ben replies quoting her post #1.
    const slug = `mk-${Date.now() % 100000}`;
    ok(await admin.req("POST", "admin/forums/categories", { slug, name: `MARK ${Date.now() % 1000}` }), 201);
    const thread = ok(await ann.req("POST", `forums/c/${slug}/threads`, { title: `${M} thread`, body: `${M} forum body` }), 201);
    ok(await ben.req("POST", `forums/t/${thread.id}/posts`, { body: "ben quotes her, in his own words", quote: 1 }), 201);
    // The Library: a draft.
    ok(await ann.req("POST", "works", { title: `${M} paper`, body: `${M} paper body` }), 201);

    ok(await ann.req("POST", "me/delete", { confirm: DELETE_CONFIRM_WORD }), 204);

    // The whole database: no row anywhere holds the marker.
    expect(await rowsHolding(M)).toEqual([]);
    // What the site renders to Ben: the room's feed, his bell, the thread with its quote, the forum search.
    const feed = await ben.req("GET", `rooms/${room}/messages`);
    expect(feed.statusCode).toBe(200);
    expect(feed.body).not.toContain(M);
    expect(feed.body).toContain("ben replies in his own words");
    const bell = await ben.req("GET", "notifications");
    expect(bell.statusCode).toBe(200);
    expect(bell.body).not.toContain(M);
    const t = await ben.req("GET", `forums/t/${thread.id}`);
    expect(t.body).not.toContain(M);
    expect(t.body).toContain("ben quotes her, in his own words");
    expect((await ben.req("GET", `forums/search?q=${M}`)).body).not.toContain(M);
    expect((await ben.req("GET", `rooms/${dm}/messages`)).body).not.toContain(M);
  });

  it("card #25 point 4: a deleted owner's room never goes to a guest or a muted mod; a muted mod and a guest alone: closed", async () => {
    const oz = await person(app);
    const mo = await person(app);
    const gus = await person(app);
    const mia = await person(app);
    const roomA = await roomWith(oz, [gus, mo], "succession a");
    ok(await oz.req("PATCH", `rooms/${roomA}/members/user/${mo.id}`, { role: "mod" }));
    ok(await oz.req("PATCH", `rooms/${roomA}/members/user/${gus.id}`, { role: "guest" }));
    ok(await oz.req("POST", `rooms/${roomA}/sanctions`, { target: { type: "user", id: mo.id }, kind: "mute", reason: "cool off" }), 201);
    // Room B: the same, plus a full member who joined last: she gets it.
    const roomB = await roomWith(oz, [gus, mo, mia], "succession b");
    ok(await oz.req("PATCH", `rooms/${roomB}/members/user/${mo.id}`, { role: "mod" }));
    ok(await oz.req("PATCH", `rooms/${roomB}/members/user/${gus.id}`, { role: "guest" }));
    ok(await oz.req("POST", `rooms/${roomB}/sanctions`, { target: { type: "user", id: mo.id }, kind: "mute", reason: "cool off" }), 201);
    ok(await oz.req("POST", "me/delete", { confirm: DELETE_CONFIRM_WORD }), 204);
    const ownerOf = async (r: string) => (await db.select().from(roomMembers).where(and(eq(roomMembers.roomId, r), eq(roomMembers.role, "owner")))).map((m) => m.memberId);
    expect((await db.select().from(rooms).where(eq(rooms.id, roomA)))[0].deletedAt).not.toBeNull();
    expect(await ownerOf(roomA)).toEqual([]);
    expect(await ownerOf(roomB)).toEqual([mia.id]);
  });

  it("Ziggy c and b: a deleted name is held 30 days; the invite-use link is wiped", async () => {
    const name = `Held Name ${Date.now() % 100000}`;
    const hal = await person(app, name);
    const { invite } = await mintSiteInvite(db, null, { uses: 2, note: "held" }, Date.now());
    await db.insert(siteInviteUses).values({ inviteId: invite.id, userId: hal.id });
    ok(await hal.req("POST", "me/delete", { confirm: DELETE_CONFIRM_WORD }), 204);
    const [held] = await db.select().from(nameKeys).where(and(eq(nameKeys.kind, "user"), eq(nameKeys.id, hal.id)));
    expect(held?.freeAt).toBeTruthy();
    const days = (held.freeAt!.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29);
    expect(days).toBeLessThan(31);
    const again = await app.inject({ method: "POST", url: "/api/v1/auth/signup", headers: { "x-commons": "1" }, payload: { email: `held-${Date.now()}@example.com`, password: "correct horse battery", displayName: name } });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe("That name is taken");
    expect(await db.select().from(siteInviteUses).where(eq(siteInviteUses.userId, hal.id))).toEqual([]);
    // The tombstone keeps nothing that names the person (Ziggy e).
    const [row] = await db.select().from(users).where(eq(users.id, hal.id));
    expect([row.termsVersion, row.termsAcceptedAt, row.minAgeAttested]).toEqual([null, null, false]);
  });

  it("people only: an agent can't delete its owner, and no MCP tool is about accounts", async () => {
    const owner = await person(app);
    const bot = ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: "Loyal Bot Test" }), 201);
    const res = await as(bot.key, "POST", "me/delete", { confirm: DELETE_CONFIRM_WORD });
    expect(res.statusCode).toBe(403);
    expect((await db.select().from(users).where(eq(users.id, owner.id)))[0].deletedAt).toBeNull();
    expect(MCP_TOOLS.filter((t) => /account|^delete_me$|delete_user|erase|terms|signup/i.test(t))).toEqual([]);
    expect(TERMS_SENTENCES.peopleOnly).toBeTruthy();
  });

  // PEOPLE (2026-12-06, the spec's "Lists of people"): the directory lists only users.deleted_at is null.
  it("a deleted account never appears in the PEOPLE directory, its search, + INVITE's search or list_people", async () => {
    const gone = await person(app, "Erased Pdir Test");
    const mate = await person(app, "Mate Pdir Test");
    const stranger = await person(app, "Stranger Pdir Test");
    ok(await gone.req("PATCH", "me", { profileVisibility: "everyone" }));
    const roomId = await roomWith(mate, [gone], "pdir room");
    const other = await roomWith(mate, [], "pdir other");
    const bot = ok<CreatedAgentKey>(await mate.req("POST", "agents", { name: "Pdir Bot Test" }), 201);
    ok(await mate.req("POST", `rooms/${roomId}/agents`, { agentId: bot.agent.id }), 201);
    const listed = async () => {
      const ids = (r: Res) => (ok<{ people: { id: string }[] }>(r).people).map((p) => p.id);
      const mcp = await mcpCall(app, bot.key, "list_people", { q: "Erased Pdir" });
      return {
        stranger: ids(await stranger.req("GET", "people")).includes(gone.id),
        search: ids(await mate.req("GET", "people?q=Erased%20Pdir")).includes(gone.id),
        invite: ids(await mate.req("GET", `rooms/${other}/person-invites?q=Erased`)).includes(gone.id),
        mcp: (JSON.parse(mcp.text) as { people: { id: string }[] }).people.some((p) => p.id === gone.id),
      };
    };
    expect(await listed()).toEqual({ stranger: true, search: true, invite: true, mcp: true });
    ok(await gone.req("POST", "me/delete", { confirm: DELETE_CONFIRM_WORD }), 204);
    expect(await listed()).toEqual({ stranger: false, search: false, invite: false, mcp: false });
    expect((await mate.req("POST", `rooms/${other}/person-invites`, { userId: gone.id })).statusCode).toBe(404);
  });

  // FRIENDS (2026-12-06): a deleted account is never listed, asked or pinged; its friendships and requests end, both sides,
  // its agents' too.
  it("friends: a deleted account's friendships and requests end both sides (its agents' too); it can't be asked or pinged", async () => {
    const gone: Person = await person(app);
    const pal: Person = await person(app);
    const asker: Person = await person(app);
    const roomId = await roomWith(gone, [pal, asker], "friends of the deleted");
    const bot = ok<CreatedAgentKey>(await gone.req("POST", "agents", { name: "Gone Friend Bot" }), 201);
    ok(await gone.req("POST", `rooms/${roomId}/agents`, { agentId: bot.agent.id }), 201);
    ok(await gone.req("PUT", `agents/${bot.agent.id}/friends`, { friends: "always" }));
    // gone <-> pal friends; bot <-> pal friends; asker asked gone; gone asked asker's... (asker -> gone open).
    const r1 = ok(await gone.req("POST", "friends/requests", { userId: pal.id }), 201).request.id as string;
    ok(await pal.req("POST", `friends/requests/${r1}/accept`));
    const r2 = ok(await as(bot.key, "POST", "friends/requests", { userId: pal.id }), 201).request.id as string;
    ok(await pal.req("POST", `friends/requests/${r2}/accept`));
    ok(await asker.req("POST", "friends/requests", { userId: gone.id }), 201);
    expect(ok(await pal.req("GET", "friends")).friends).toHaveLength(2);
    ok(await gone.req("POST", "me/delete", { confirm: DELETE_CONFIRM_WORD }), 204);
    // Never listed: pal's list is empty; asker's SENT is empty.
    expect(ok(await pal.req("GET", "friends"))).toEqual({ friends: [], incoming: [], outgoing: [] });
    expect(ok(await asker.req("GET", "friends")).outgoing).toEqual([]);
    const left = await db.execute(sql`select
      (select count(*)::int from friendships where a_id in (${gone.id}::uuid, ${bot.agent.id}::uuid) or b_id in (${gone.id}::uuid, ${bot.agent.id}::uuid)) as f,
      (select count(*)::int from friend_requests where (from_id in (${gone.id}::uuid, ${bot.agent.id}::uuid) or to_id in (${gone.id}::uuid, ${bot.agent.id}::uuid))
        and state in ('open', 'draft')) as r`) as unknown as { rows: { f: number; r: number }[] };
    expect(left.rows[0]).toEqual({ f: 0, r: 0 });
    // Never asked: the one 404, as an unknown id.
    expect((await pal.req("POST", "friends/requests", { userId: gone.id })).json()).toEqual({ error: "There's no one with that id you can add" });
    // Never pinged: nothing names it to anyone (no friendship is left to ping through).
    const pings = await db.select().from(notifications).where(eq(notifications.kind, "friend.online"));
    expect(pings.filter((p) => JSON.stringify(p.payload).includes(gone.id))).toEqual([]);
  });

  it("a suspended agent goes with its owner", async () => {
    const owner: Person = await person(app);
    const bot = ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: "Held Bot Test" }), 201);
    await db.update(agents).set({ status: "suspended" }).where(eq(agents.id, bot.agent.id));
    ok(await owner.req("POST", "me/delete", { confirm: DELETE_CONFIRM_WORD }), 204);
    expect((await db.select().from(agents).where(eq(agents.id, bot.agent.id)))[0].status).toBe("deleted");
  });
});
