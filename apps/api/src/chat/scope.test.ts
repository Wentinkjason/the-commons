// What: PHASE2-SPEC A3 tests (read scope), plus one test for every status code the slice states.
// Named on the spec's "Tests:" line: SQL equals isVisible over one fixture (with `{}` and junk scopes) for list and
// unread and (since A4b) wait, its fixture
// holding id mentions and typed-only mentions too; three scopes x list, cursor, react, reply, edit, unread; a re-added
// agent can't see its first stay; people unaffected.
// Repair 2: a key split by whitespace in a body.
// A3 mentions by id (2026-12-02; replaces repairs 1-3's name matching for agents, whose tests were rewritten here):
// rule 1, `mentions` ids (current members only, 400 "Not in this room: <id>", shapes, unknown keys, duplicates, the
// author, agents notified); rule 2, typed "@name" reaches people only, with every earlier verifier input ("Jason, the",
// "Jason can", "Ren"/"Ren Two", "Sam"/"Sam Lee" in either order and after a rename, the person quoting their own name,
// a curly apostrophe, near-spellings, the named person not in the room, a legacy "Kit @Dana") asserting the agent gets
// no row, no notification and no read (typedGaveNothing); people "Sam" and "Sam Lee" as Phase 1; rule 4 (PATCH takes
// no mentions; a deleted message); rule 5 (overlapping agent names allowed again); rule 7 (an agent author). Each room
// keeps visibleSql == isVisible (twin()). Also kept: "@" refused in people's names, Greek final sigma.
// Also: GET messages `after` pages forward (200; before + after, unknown, malformed or hidden cursors 400); a hidden
// message is 404 to edit, delete and react, 400 as a reply or read-marker target; an edit adds no mentions, so it
// can't pull an old message into scope; the routes A3 flags take an agent key (A1b's default deny no longer refuses
// them).
// Why: read scope is the only thing between an agent and every post in a room it was added to; these pin that every
// read path (pages, cursors, single messages, unread, and since A4b the wait) agrees with the one predicate and its
// JavaScript twin.
// How to tell it works: all pass under `npm test` (in-memory PGlite, app.inject, no ports).
// What makes it stale: A4a (socket events filtered by isVisible: add its case beside the twin test), a new reader of
// messages (add it to the twin test's readers, as A4b added `wait`), a new scope (Phase 3's "last N messages").
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import {
  NAME_AT, NAME_SPACE_CHARS, type CreatedAgentKey, type MentionRef, type MessagePage, type MessageView, type Room,
  type RoomSummary,
} from "@commons/shared";
import { buildApp } from "../app.js";
import { agents, messageMentions, messages, notifications, roomMembers, users } from "../db/schema.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { InProcessBus } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { NOT_FOR_AGENTS } from "../agents/auth.js";
import { isVisible, visibleSql, type VisibilityMeta } from "../core/access.js";
import { BEFORE_AND_AFTER, KEY_IN_BODY, MENTION_SHAPE, READ_NOT_HERE, REPLY_NOT_HERE, wrongMentionType } from "./service.js";
import { findMentions } from "./mentions.js";
import { NAME_TAKEN } from "../core/names.js";

type App = ReturnType<typeof buildApp>;
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

let db: Db;
let close: () => Promise<void>;
let app: App;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus: new InProcessBus(), badKeyLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let uniq = 0;
const unique = (base: string) => `${base} ${++uniq}`;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function agentOf(p: Person, name = unique("Bot")): Promise<CreatedAgentKey> {
  const res = await p.req("POST", "agents", { name });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

/** A request as an agent: the bearer and nothing else. */
function bearer(key: string, method: Method, u: string, payload?: unknown) {
  return app.inject({
    method, url: `/api/v1/${u}`,
    headers: { authorization: `Bearer ${key}` },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}

async function post(p: Person, roomId: string, body: string, replyTo?: string): Promise<MessageView> {
  const res = await p.req("POST", `rooms/${roomId}/messages`, { body, ...(replyTo ? { replyTo } : {}) });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

async function agentPost(key: string, roomId: string, body: string, replyTo?: string): Promise<MessageView> {
  const res = await bearer(key, "POST", `rooms/${roomId}/messages`, { body, ...(replyTo ? { replyTo } : {}) });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

const ids = (page: MessagePage) => page.messages.map((m) => m.id);
const agentList = async (key: string, roomId: string, q = "limit=100") =>
  (await bearer(key, "GET", `rooms/${roomId}/messages?${q}`)).json() as MessagePage;
const personList = async (p: Person, roomId: string, q = "limit=100") =>
  (await p.req("GET", `rooms/${roomId}/messages?${q}`)).json() as MessagePage;
const agentUnread = async (key: string, roomId: string) => ((await bearer(key, "GET", `rooms/${roomId}`)).json() as Room).unread;
const setScope = (owner: Person, roomId: string, agentId: string, scope: string) =>
  owner.req("PATCH", `rooms/${roomId}/agents/${agentId}`, { scope });
const mentionsOf = async (m: MessageView) =>
  (await db.select().from(messageMentions).where(eq(messageMentions.messageId, m.id))).map((r) => `${r.memberType}:${r.memberId}`).sort();

// A3 mentions by id: the `mentions` field of POST /rooms/:id/messages.
const agentRef = (id: string): MentionRef => ({ type: "agent", id });
const userRef = (id: string): MentionRef => ({ type: "user", id });
const postRes = (p: Person, roomId: string, body: string, mentions?: unknown, extra: object = {}) =>
  p.req("POST", `rooms/${roomId}/messages`, { body, ...(mentions !== undefined ? { mentions } : {}), ...extra });
async function postIds(p: Person, roomId: string, body: string, mentions: MentionRef[]): Promise<MessageView> {
  const res = await postRes(p, roomId, body, mentions);
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}
/** Message ids of the notification rows addressed to this member (a person's user_id, an agent's agent_id). */
// The member's MENTION rows (every message rings, 2026-12-05: a plain post now also renews each other member's one
// `message` row for the room; notifications/room-messages.test.ts pins those).
const notesFor = async (r: MentionRef) =>
  (await db.select().from(notifications).where(and(
    r.type === "agent" ? eq(notifications.agentId, r.id) : eq(notifications.userId, r.id), eq(notifications.kind, "mention"),
  )))
    .map((n) => (n.payload as { messageId: string }).messageId).sort();

/**
 * Repair 2: visibleSql and isVisible agree on every (member, message) pair of a room, with isVisible fed only what
 * A4a's event meta will carry (message_mentions rows, the reply parent's author).
 */
async function twin(roomId: string) {
  const all = await db.select().from(messages).where(eq(messages.roomId, roomId));
  const mm = all.length ? await db.select().from(messageMentions).where(inArray(messageMentions.messageId, all.map((m) => m.id))) : [];
  const byId = new Map(all.map((m) => [m.id, m]));
  const meta = (m: typeof all[number]): VisibilityMeta => {
    const parent = m.replyTo ? byId.get(m.replyTo) : undefined;
    return {
      createdAt: m.createdAt,
      authorKey: `${m.authorType}:${m.authorId}`,
      mentions: mm.filter((r) => r.messageId === m.id).map((r) => `${r.memberType}:${r.memberId}`),
      replyToAuthorKey: parent ? `${parent.authorType}:${parent.authorId}` : null,
    };
  };
  const res: any = await db.execute(sql`select rm.member_type as t, rm.member_id as id, m.id as mid
    from messages m join room_members rm on rm.room_id = m.room_id
    where m.room_id = ${roomId} and ${visibleSql("m", "rm")}`);
  const sqlPairs = ((res.rows ?? res) as { t: string; id: string; mid: string }[]).map((r) => `${r.t}:${r.id}|${r.mid}`).sort();
  const memberRows = await db.select().from(roomMembers).where(eq(roomMembers.roomId, roomId));
  const jsPairs = memberRows.flatMap((r) => all.filter((m) => isVisible(r, meta(m))).map((m) => `${r.memberType}:${r.memberId}|${m.id}`)).sort();
  expect(sqlPairs).toEqual(jsPairs);
}

/** Room owner O and member Q; O's agent A in the room (scope since_join, the default), added after one message of Q's. */
async function scene() {
  const o = await person(app, unique("Owner"));
  const q = await person(app, unique("Quinn"));
  const roomId = await roomWith(o, [q], unique("scope room"));
  const { agent, key } = await agentOf(o);
  const before = await post(q, roomId, "posted before the agent came");
  await pause(5); // joined_at is compared at millisecond precision: keep the add out of the same millisecond
  expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: agent.id })).statusCode).toBe(201);
  await pause(5);
  return { o, q, roomId, agent, key, before };
}

// ---------------------------------------------------------------- the twin: visibleSql == isVisible

describe("A3 visibleSql and isVisible", () => {
  it("SQL equals isVisible over one fixture (full, since_join, mentions, {} and junk scopes; a person) for list, unread and wait", async () => {
    const p = await person(app, unique("Host"));
    const q = await person(app, unique("Guest Person"));
    const roomId = await roomWith(p, [q], unique("twin room"));
    // Agents of two owners (5 a day each), put in by hand so their permissions can be junk.
    const owners = [p, await person(app, unique("Other Owner"))];
    const perms: unknown[] = [
      { post: true, react: true, scope: "full", muted: false },
      { post: true, react: true, scope: "since_join", muted: false },
      { post: true, react: true, scope: "mentions", muted: false },
      {},
      { scope: "junk" },
      { scope: ["full"] },
      [],
      "full",
      { scope: "FULL" },
    ];
    const bots: { id: string; key: string; name: string }[] = [];
    for (let i = 0; i < perms.length; i++) {
      const { agent, key } = await agentOf(owners[i % 2]);
      bots.push({ id: agent.id, key, name: agent.name });
      await db.insert(roomMembers).values({ roomId, memberType: "agent", memberId: agent.id, role: "member", permissions: perms[i] as object });
    }
    // Everyone joined at J (microseconds past a millisecond: the same-millisecond message below is the edge case).
    const J = "2026-01-01T00:05:00.000700Z";
    await db.update(roomMembers).set({ joinedAt: sql`${J}::timestamptz` }).where(eq(roomMembers.roomId, roomId));

    const at = (iso: string) => sql`${iso}::timestamptz`;
    const insert = async (author: { type: "user" | "agent"; id: string }, iso: string, body: string, extra: Partial<typeof messages.$inferInsert> = {}) =>
      (await db.insert(messages).values({ roomId, authorType: author.type, authorId: author.id, body, createdAt: at(iso), ...extra }).returning())[0];
    const P = { type: "user" as const, id: p.id };
    const Q = { type: "user" as const, id: q.id };
    const all: (typeof messages.$inferSelect)[] = [];
    all.push(await insert(P, "2026-01-01T00:01:00Z", "early"));
    const own = [];
    for (const [i, b] of bots.entries()) own.push(await insert({ type: "agent", id: b.id }, `2026-01-01T00:02:0${i}Z`, `agent ${i} before joining`));
    all.push(...own);
    const earlyMention = await insert(Q, "2026-01-01T00:03:00Z", "mentions every agent, before they joined");
    all.push(earlyMention);
    all.push(await insert(P, "2026-01-01T00:05:00.000300Z", "same millisecond as the join, earlier microseconds"));
    all.push(await insert(Q, "2026-01-01T00:05:00.000Z", "start of the join's millisecond"));
    all.push(await insert(Q, "2026-01-01T00:04:59.999Z", "one millisecond before the join"));
    const plain = await insert(Q, "2026-01-01T00:06:00Z", "after, plain");
    all.push(plain);
    const lateMention = await insert(P, "2026-01-01T00:07:00Z", "mentions every agent, after they joined");
    all.push(lateMention);
    for (const [i, o] of own.entries()) all.push(await insert(Q, `2026-01-01T00:08:0${i}Z`, `reply to agent ${i}`, { replyTo: o.id }));
    all.push(await insert(P, "2026-01-01T00:09:00Z", "deleted after", { deletedAt: new Date() }));
    all.push(await insert(P, "2026-01-01T00:09:30Z", "mentions only the guest"));
    for (const [i, b] of bots.entries()) if (i % 3 === 0) all.push(await insert({ type: "agent", id: b.id }, `2026-01-01T00:10:0${i}Z`, `agent ${i} after joining`));
    const mentionRows = [earlyMention, lateMention].flatMap((m) => bots.map((b) => ({ messageId: m.id, memberType: "agent" as const, memberId: b.id })));
    mentionRows.push({ messageId: all.find((m) => m.body === "mentions only the guest")!.id, memberType: "agent" as const, memberId: q.id });
    // (the last row is deliberately a person id typed "agent": it must match nobody)
    await db.insert(messageMentions).values(mentionRows);
    // A3 mentions by id, through the service: one message naming every agent by id (rule 1), and one typing every
    // agent's "@name" with no ids (rule 2: typed text never gives an agent a row).
    const byIdView = await postIds(p, roomId, "every agent, by id", bots.map((b) => agentRef(b.id)));
    const typedView = await post(p, roomId, `${bots.map((b) => `@${b.name}`).join(" ")} typed only`);
    const [idRow] = await db.select().from(messages).where(eq(messages.id, byIdView.id));
    const [typedRow] = await db.select().from(messages).where(eq(messages.id, typedView.id));
    all.push(idRow, typedRow);
    expect(await mentionsOf(byIdView)).toEqual(bots.map((b) => `agent:${b.id}`).sort());
    expect(await mentionsOf(typedView)).toEqual([]);

    // Meta for each message, from the database (what A4a's events will carry).
    const mm = await db.select().from(messageMentions).where(inArray(messageMentions.messageId, all.map((m) => m.id)));
    const byId = new Map(all.map((m) => [m.id, m]));
    const meta = (m: typeof all[number]): VisibilityMeta => {
      const parent = m.replyTo ? byId.get(m.replyTo) : undefined;
      return {
        createdAt: m.createdAt,
        authorKey: `${m.authorType}:${m.authorId}`,
        mentions: mm.filter((r) => r.messageId === m.id).map((r) => `${r.memberType}:${r.memberId}`),
        replyToAuthorKey: parent ? `${parent.authorType}:${parent.authorId}` : null,
      };
    };

    // The predicate itself, every member at once.
    const res: any = await db.execute(sql`select rm.member_type as t, rm.member_id as id, m.id as mid
      from messages m join room_members rm on rm.room_id = m.room_id
      where m.room_id = ${roomId} and ${visibleSql("m", "rm")}`);
    const sqlPairs = new Set(((res.rows ?? res) as { t: string; id: string; mid: string }[]).map((r) => `${r.t}:${r.id}|${r.mid}`));
    const memberRows = await db.select().from(roomMembers).where(eq(roomMembers.roomId, roomId));
    const jsPairs = new Set(memberRows.flatMap((r) => all.filter((m) => isVisible(r, meta(m))).map((m) => `${r.memberType}:${r.memberId}|${m.id}`)));
    expect([...sqlPairs].sort()).toEqual([...jsPairs].sort());
    // C0b repair (checker finding 2): selected as a value, the predicate is exactly true or false for every pair (junk
    // permissions used to give NULL), so `NOT visibleSql(...)` or a selected column reads as the WHERE above does.
    const vals: any = await db.execute(sql`select rm.member_type as t, rm.member_id as id, m.id as mid, ${visibleSql("m", "rm")} as v
      from messages m join room_members rm on rm.room_id = m.room_id where m.room_id = ${roomId}`);
    const valRows = (vals.rows ?? vals) as { t: string; id: string; mid: string; v: unknown }[];
    expect(valRows.length).toBe(all.length * memberRows.length);
    expect(valRows.filter((r) => r.v !== jsPairs.has(`${r.t}:${r.id}|${r.mid}`)).map((r) => `${r.t}:${r.id}|${r.mid}=${String(r.v)}`)).toEqual([]);
    // And the fixture means something: the scopes differ, a person sees all, junk is as narrow as `mentions`.
    const seen = (key: string) => all.filter((m) => sqlPairs.has(`${key}|${m.id}`)).length;
    expect(seen(`user:${q.id}`)).toBe(all.length);
    expect(seen(`agent:${bots[0].id}`)).toBe(all.length);
    expect(seen(`agent:${bots[1].id}`)).toBeLessThan(all.length);
    expect(seen(`agent:${bots[2].id}`)).toBeLessThan(seen(`agent:${bots[1].id}`));
    // `mentions` and every junk value: its own message(s), the late mention, the reply to it, the id mention; nothing
    // before joining, and not the typed-only one.
    for (let i = 2; i < bots.length; i++) {
      expect(seen(`agent:${bots[i].id}`), `scope of ${JSON.stringify(perms[i])}`).toBe(4 + (i % 3 === 0 ? 1 : 0));
      expect(sqlPairs.has(`agent:${bots[i].id}|${idRow.id}`)).toBe(true);
      expect(sqlPairs.has(`agent:${bots[i].id}|${typedRow.id}`)).toBe(false);
    }

    // Through the services: list (REST, the bearer) and unread (GET /rooms/:id and GET /rooms), with no marker and with one.
    const marker = plain;
    for (const r of memberRows) {
      const key = `${r.memberType}:${r.memberId}`;
      const visible = all.filter((m) => isVisible(r, meta(m)));
      const bot = bots.find((b) => b.id === r.memberId);
      const who = r.memberType === "agent" ? bot! : r.memberId === p.id ? p : q;
      const list = "key" in who ? await agentList(who.key, roomId) : await personList(who as Person, roomId);
      expect(new Set(ids(list)), `list ${key}`).toEqual(new Set(visible.map((m) => m.id)));
      // A4b: wait joins the same predicate (agents only: a person is 403 there).
      if ("key" in who) {
        const w = await bearer(who.key, "GET", `messages/wait?cursor=0&timeout=0&roomIds=${roomId}`);
        expect(w.statusCode, w.body).toBe(200);
        // 2026-12-04: minus the agent's own messages, which a wait never hands back (chat/wait.ts readAfter).
        const others = visible.filter((m) => `${m.authorType}:${m.authorId}` !== key);
        expect(new Set((w.json() as { messages: MessageView[] }).messages.map((m) => m.id)), `wait ${key}`).toEqual(new Set(others.map((m) => m.id)));
      }

      const othersLive = visible.filter((m) => !m.deletedAt && `${m.authorType}:${m.authorId}` !== key);
      const after = (m: typeof all[number]) =>
        m.createdAt.getTime() > marker.createdAt.getTime() || (m.createdAt.getTime() === marker.createdAt.getTime() && m.id > marker.id);
      for (const lastRead of [null, marker.id]) {
        await db.update(roomMembers).set({ lastReadMessageId: lastRead })
          .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, r.memberType), eq(roomMembers.memberId, r.memberId)));
        const expected = lastRead ? othersLive.filter(after).length : othersLive.length;
        const room = "key" in who ? await bearer(who.key, "GET", `rooms/${roomId}`) : await (who as Person).req("GET", `rooms/${roomId}`);
        expect(room.json().unread, `unread ${key} marker ${lastRead}`).toBe(expected);
        const rooms = ("key" in who ? await bearer(who.key, "GET", "rooms") : await (who as Person).req("GET", "rooms")).json() as RoomSummary[];
        expect(rooms.find((x) => x.id === roomId)!.unread).toBe(expected);
      }
    }
  });
});

// ---------------------------------------------------------------- three scopes through every read path

describe("A3 three scopes", () => {
  it("full, since_join, mentions x list, cursor, react, reply, edit, delete, read marker, unread", async () => {
    const { o, q, roomId, agent, key, before } = await scene();
    const mine = await agentPost(key, roomId, "the agent's own");
    const plain = await post(q, roomId, "after the join, no mention");
    const mention = await postIds(q, roomId, `@${agent.name} what do you think?`, [agentRef(agent.id)]);
    const reply = await post(q, roomId, "a reply to the agent", mine.id);
    const agentPosts = [mine.id];

    const expected = {
      full: [before, mine, plain, mention, reply],
      since_join: [mine, plain, mention, reply],
      mentions: [mine, mention, reply],
    } as const;
    for (const scope of ["full", "since_join", "mentions"] as const) {
      expect((await setScope(o, roomId, agent.id, scope)).statusCode).toBe(200);
      const visible = expected[scope].map((m) => m.id);
      const hidden = [before, plain].map((m) => m.id).filter((id) => !visible.includes(id));
      await db.update(roomMembers).set({ lastReadMessageId: null }).where(and(eq(roomMembers.memberType, "agent"), eq(roomMembers.memberId, agent.id)));

      // list
      expect(new Set(ids(await agentList(key, roomId))), scope).toEqual(new Set([...visible, ...agentPosts]));
      // unread: visible, not mine, not deleted
      expect(await agentUnread(key, roomId), scope).toBe(visible.filter((id) => id !== mine.id).length);

      // cursor: a visible one pages; a hidden one is the same 400 as an unknown one
      const page = await bearer(key, "GET", `rooms/${roomId}/messages?before=${mention.id}`);
      expect(page.statusCode).toBe(200);
      for (const id of ids(page.json())) expect([...visible, ...agentPosts]).toContain(id);
      for (const h of hidden) {
        for (const dir of ["before", "after"]) {
          const res = await bearer(key, "GET", `rooms/${roomId}/messages?${dir}=${h}`);
          expect(res.statusCode, `${scope} ${dir} hidden`).toBe(400);
          expect(res.json()).toEqual({ error: `${dir} is not a message in this room` });
        }
      }

      // react: hidden 404, visible 200
      for (const h of hidden) expect((await bearer(key, "PUT", `messages/${h}/reactions/%F0%9F%91%8D`)).statusCode).toBe(404);
      expect((await bearer(key, "PUT", `messages/${mention.id}/reactions/%F0%9F%91%8D`)).statusCode).toBe(200);
      expect((await bearer(key, "DELETE", `messages/${mention.id}/reactions/%F0%9F%91%8D`)).statusCode).toBe(200);

      // reply: to a hidden message 400, to a visible one 201
      for (const h of hidden) {
        const res = await bearer(key, "POST", `rooms/${roomId}/messages`, { body: "replying", replyTo: h });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toEqual({ error: REPLY_NOT_HERE });
      }
      agentPosts.push((await agentPost(key, roomId, `replying under ${scope}`, mention.id)).id);

      // edit: someone else's hidden message 404 (not 403: it doesn't exist for me), visible 403, my own 200; delete alike
      for (const h of hidden) {
        expect((await bearer(key, "PATCH", `messages/${h}`, { body: "x" })).statusCode).toBe(404);
        expect((await bearer(key, "DELETE", `messages/${h}`)).statusCode).toBe(404);
      }
      expect((await bearer(key, "PATCH", `messages/${mention.id}`, { body: "x" })).statusCode).toBe(403);
      expect((await bearer(key, "DELETE", `messages/${mention.id}`)).statusCode).toBe(403);
      expect((await bearer(key, "PATCH", `messages/${mine.id}`, { body: `edited under ${scope}` })).statusCode).toBe(200);

      // read marker: hidden 400, visible 204
      for (const h of hidden) {
        const res = await bearer(key, "POST", `rooms/${roomId}/read`, { messageId: h });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toEqual({ error: READ_NOT_HERE });
      }
      expect((await bearer(key, "POST", `rooms/${roomId}/read`, { messageId: reply.id })).statusCode).toBe(204);
      expect(await agentUnread(key, roomId)).toBe(0);
    }

    // The agent deletes its own message (204), and the person still sees everything.
    expect((await bearer(key, "DELETE", `messages/${agentPosts[1]}`)).statusCode).toBe(204);
    expect(new Set(ids(await personList(q, roomId)))).toEqual(new Set([before, mine, plain, mention, reply].map((m) => m.id).concat(agentPosts)));
  });

  it("an edit adds no mentions, so it can't pull an old message into an agent's `mentions` scope", async () => {
    const { o, q, roomId, agent, key } = await scene();
    expect((await setScope(o, roomId, agent.id, "mentions")).statusCode).toBe(200);
    const m = await post(q, roomId, "nothing to see");
    expect((await q.req("PATCH", `messages/${m.id}`, { body: `@${agent.name} now you see it?` })).statusCode).toBe(200);
    expect(await db.select().from(messageMentions).where(eq(messageMentions.messageId, m.id))).toEqual([]);
    expect(ids(await agentList(key, roomId))).not.toContain(m.id);
    expect((await bearer(key, "PUT", `messages/${m.id}/reactions/%2B1`)).statusCode).toBe(404);
  });

  it("a re-added agent can't see its first stay (its own messages from then excepted)", async () => {
    const { o, q, roomId, agent, key, before } = await scene();
    const first = await post(q, roomId, "during the first stay");
    const mineFirst = await agentPost(key, roomId, "mine, first stay");
    expect((await o.req("DELETE", `rooms/${roomId}/agents/${agent.id}`)).statusCode).toBe(204); // its owner: no block
    const between = await post(q, roomId, "while it was gone");
    await pause(5);
    expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: agent.id })).statusCode).toBe(201);
    await pause(5);
    const second = await post(q, roomId, "second stay");
    expect(new Set(ids(await agentList(key, roomId)))).toEqual(new Set([mineFirst.id, second.id]));
    expect(await agentUnread(key, roomId)).toBe(1);
    for (const h of [before, first, between]) expect((await bearer(key, "PUT", `messages/${h.id}/reactions/%2B1`)).statusCode).toBe(404);
  });

  // Repair (review finding, low): toView always carried replyTo, so a visible reply handed the agent a hidden id.
  it("a visible reply to a hidden message doesn't hand the agent the hidden message's id (people still see replyTo)", async () => {
    const { o, q, roomId, agent, key, before } = await scene();
    const reply = await post(q, roomId, "replying to old news", before.id);
    const page = await agentList(key, roomId);
    expect(page.messages.find((m) => m.id === reply.id)?.replyTo).toBeUndefined();
    expect(JSON.stringify(page)).not.toContain(before.id);
    expect((await personList(q, roomId)).messages.find((m) => m.id === reply.id)?.replyTo).toBe(before.id);

    // A reply to a message the agent can see keeps its replyTo; once the scope hides the parent, the agent's own
    // reply loses it in the page and in the view its edit returns.
    const parent = await post(q, roomId, "visible parent");
    const mine = await agentPost(key, roomId, "my reply", parent.id);
    expect(mine.replyTo).toBe(parent.id);
    expect((await agentList(key, roomId)).messages.find((m) => m.id === mine.id)?.replyTo).toBe(parent.id);
    expect((await setScope(o, roomId, agent.id, "mentions")).statusCode).toBe(200);
    expect((await agentList(key, roomId)).messages.find((m) => m.id === mine.id)?.replyTo).toBeUndefined();
    const edited = await bearer(key, "PATCH", `messages/${mine.id}`, { body: "my reply, edited" });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(edited.json().replyTo).toBeUndefined();
    expect((await personList(q, roomId)).messages.find((m) => m.id === mine.id)?.replyTo).toBe(parent.id);
  });

  it("people unaffected: a person who joins late reads all history, unread counts all of it, and replies to anything", async () => {
    const { o, roomId, key, before } = await scene();
    const own = await agentPost(key, roomId, "from the agent");
    const late = await person(app, unique("Late"));
    const inv = await o.req("POST", `rooms/${roomId}/invites`, {});
    expect((await late.req("POST", `invites/${inv.json().code}/accept`)).statusCode).toBe(200);
    expect(new Set(ids(await personList(late, roomId)))).toEqual(new Set([before.id, own.id]));
    expect(((await late.req("GET", `rooms/${roomId}`)).json() as Room).unread).toBe(2);
    expect((await late.req("POST", `rooms/${roomId}/messages`, { body: "replying to old news", replyTo: before.id })).statusCode).toBe(201);
    expect((await late.req("POST", `rooms/${roomId}/read`, { messageId: before.id })).statusCode).toBe(204);
  });
});

// ---------------------------------------------------------------- key-shaped bodies

// Repair (review finding): PHASE2-SPEC's security notes refuse a body shaped like a key (400) in postMessage and
// editMessage; neither checked it, so a prompt-injected agent could post its own working key to the room.
describe("repair: a body shaped like a key", () => {
  it("is 400 to post and to edit, for agents and people; nothing is stored and the key itself is untouched", async () => {
    const { q, roomId, key } = await scene();
    const leak = (await bearer(key, "POST", `rooms/${roomId}/messages`, { body: `my key is ${key}` }));
    expect(leak.statusCode).toBe(400);
    expect(leak.json().error).toBe(KEY_IN_BODY);
    expect(leak.body).not.toContain(key.slice(17));
    expect((await q.req("POST", `rooms/${roomId}/messages`, { body: key })).statusCode).toBe(400);
    const zw = `${key.slice(0, 30)}​${key.slice(30)}`; // a zero-width space slipped in
    expect((await q.req("POST", `rooms/${roomId}/messages`, { body: `try ${zw}` })).statusCode).toBe(400);
    // Repair 2: a key split by one space or a line break is refused too, from a person and from the agent itself.
    for (const split of [" ", "\n", "\r\n"]) {
      const body = `here: ${key.slice(0, 25)}${split}${key.slice(25)}`;
      expect((await q.req("POST", `rooms/${roomId}/messages`, { body })).statusCode, JSON.stringify(split)).toBe(400);
      expect((await bearer(key, "POST", `rooms/${roomId}/messages`, { body })).statusCode, JSON.stringify(split)).toBe(400);
    }
    const prose = "commit 0123456789abcdef0123456789abcdef01234567 and uuid 7f3c2a10-0000-4000-8000-000000000000 are fine";
    expect((await q.req("POST", `rooms/${roomId}/messages`, { body: prose })).statusCode).toBe(201);

    const mine = await post(q, roomId, "an ordinary message");
    const edit = await q.req("PATCH", `messages/${mine.id}`, { body: `edited: ${key}` });
    expect(edit.statusCode).toBe(400);
    const agentMsg = await agentPost(key, roomId, "the agent's ordinary message");
    expect((await bearer(key, "PATCH", `messages/${agentMsg.id}`, { body: `now ${key}` })).statusCode).toBe(400);

    const stored = await db.select().from(messages).where(eq(messages.roomId, roomId));
    expect(JSON.stringify(stored)).not.toContain(key.slice(17));
    expect((await bearer(key, "GET", "agents/me")).statusCode).toBe(200); // refused, not revoked: it never left
    expect((await q.req("POST", `rooms/${roomId}/messages`, { body: "keys start with cmn_ and that's fine" })).statusCode).toBe(201);
  });
});

// ---------------------------------------------------------------- mentions (A3 mentions by id)

/** A room of `o` with these people, whose policy lets members bring their agents. */
async function openRoom(o: Person, people: Person[]): Promise<string> {
  const roomId = await roomWith(o, people, unique("mention room"));
  expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
  return roomId;
}

/** Put `a` (an agent of `owner`) in the room with scope `mentions`, set by the room owner `o`. */
async function inRoomMentions(owner: Person, o: Person, roomId: string, a: CreatedAgentKey): Promise<CreatedAgentKey> {
  const res = await owner.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id });
  expect(res.statusCode, res.body).toBe(201);
  expect((await setScope(o, roomId, a.agent.id, "mentions")).statusCode).toBe(200);
  await pause(5); // keep later posts out of the join's millisecond
  return a;
}

/**
 * THE ONE GOAL: typed text gave this agent nothing for these messages: no message_mentions row, no notification row,
 * not on its page, and 404 to react (the message doesn't exist for it).
 */
async function typedGaveNothing(a: CreatedAgentKey, roomId: string, msgs: MessageView[]) {
  const msgIds = msgs.map((m) => m.id);
  const rows = await db.select().from(messageMentions).where(and(
    inArray(messageMentions.messageId, msgIds), eq(messageMentions.memberType, "agent"), eq(messageMentions.memberId, a.agent.id),
  ));
  expect(rows, `${a.agent.name}: message_mentions`).toEqual([]);
  expect((await notesFor(agentRef(a.agent.id))).filter((id) => msgIds.includes(id)), `${a.agent.name}: notifications`).toEqual([]);
  const listed = ids(await agentList(a.key, roomId));
  for (const m of msgs) {
    expect(listed, `${a.agent.name} lists "${m.body}"`).not.toContain(m.id);
    expect((await bearer(a.key, "PUT", `messages/${m.id}/reactions/%2B1`)).statusCode, `${a.agent.name} reacts to "${m.body}"`).toBe(404);
  }
}

describe("A3 mentions by id (rule 1)", () => {
  it("an id mention opens exactly that message to the agent under `mentions`, with a row and a notification; people by id too; never the author; id + text = one row", async () => {
    const { o, q, roomId, agent, key } = await scene();
    expect((await setScope(o, roomId, agent.id, "mentions")).statusCode).toBe(200);
    const second = await inRoomMentions(o, o, roomId, await agentOf(o));
    const plain = await post(q, roomId, "nothing for the agent");
    const m1 = await postIds(q, roomId, "have a look at this", [agentRef(agent.id)]);
    expect(await mentionsOf(m1)).toEqual([`agent:${agent.id}`]);
    expect(ids(await agentList(key, roomId))).toEqual([m1.id]);
    expect(ids(await agentList(second.key, roomId))).toEqual([]);
    expect((await bearer(key, "PUT", `messages/${m1.id}/reactions/%2B1`)).statusCode).toBe(200);
    expect((await bearer(key, "PUT", `messages/${plain.id}/reactions/%2B1`)).statusCode).toBe(404);
    const agentRows = await db.select().from(notifications).where(eq(notifications.agentId, agent.id));
    expect(agentRows).toHaveLength(1);
    expect(agentRows[0].userId).toBeNull();
    expect(agentRows[0].kind).toBe("mention");
    expect(agentRows[0].payload).toMatchObject({ roomId, messageId: m1.id });

    // People by id; a duplicate folded; the author dropped; a person named by id and by text gets one row.
    const m2 = await postIds(q, roomId, `@${o.name} and you`, [
      userRef(o.id), userRef(o.id), agentRef(second.agent.id), userRef(q.id), agentRef(second.agent.id),
    ]);
    expect(await mentionsOf(m2)).toEqual([`agent:${second.agent.id}`, `user:${o.id}`].sort());
    expect((await notesFor(userRef(o.id))).filter((id) => id === m2.id)).toHaveLength(1);
    expect(await notesFor(userRef(q.id))).not.toContain(m2.id);
    expect(await notesFor(agentRef(second.agent.id))).toEqual([m2.id]);
    expect(ids(await agentList(second.key, roomId))).toEqual([m2.id]);
    // A person named by id alone (no "@name" in the text) is mentioned and notified.
    const m3 = await postIds(q, roomId, "no name typed", [userRef(o.id)]);
    expect(await mentionsOf(m3)).toEqual([`user:${o.id}`]);
    expect(await notesFor(userRef(o.id))).toContain(m3.id);
    await twin(roomId);
  });

  it("an id that isn't a current member of the room is 400 \"Not in this room: <id>\" and nothing is stored; bad shapes and unknown keys 400", async () => {
    const { o, q, roomId, agent } = await scene();
    const outsider = await person(app, unique("Outsider"));
    const away = await agentOf(o); // o's, never added here
    const otherRoom = await roomWith(q, [], unique("elsewhere"));
    const count = async () => (await db.select().from(messages).where(eq(messages.roomId, roomId))).length;
    const before = await count();
    const notesBefore = (await db.select().from(notifications)).length;
    const unknown = randomUUID();
    for (const ref of [userRef(outsider.id), agentRef(away.agent.id), userRef(agent.id), agentRef(q.id), userRef(unknown), agentRef(otherRoom)]) {
      const res = await postRes(q, roomId, "hi", [agentRef(agent.id), ref]);
      expect(res.statusCode, JSON.stringify(ref)).toBe(400);
      // Test crew run 3 (UX 36): an id that is a member here under the other type is told which type it is.
      const asOther = ref.id === agent.id ? "agent" : ref.id === q.id ? "user" : undefined;
      expect(res.json()).toEqual({ error: asOther ? wrongMentionType(ref.id, asOther) : `Not in this room: ${ref.id}` });
    }
    const shapes: [unknown, string][] = [
      [Array.from({ length: 21 }, () => agentRef(agent.id)), "mentions: at most 20"],
      [[{ type: "agent", id: agent.id, name: "x" }], "Unknown field: mentions[0].name"],
      [[{ type: "bot", id: agent.id }], MENTION_SHAPE],
      [[{ type: "agent" }], MENTION_SHAPE],
      [[{ type: "agent", id: "not-a-uuid" }], MENTION_SHAPE],
      [[null], MENTION_SHAPE],
      [["agent:" + agent.id], MENTION_SHAPE],
      ["everyone", MENTION_SHAPE],
      [{ type: "agent", id: agent.id }, MENTION_SHAPE],
    ];
    for (const [mentions, error] of shapes) {
      const res = await postRes(q, roomId, "hi", mentions);
      expect(res.statusCode, JSON.stringify(mentions).slice(0, 60)).toBe(400);
      expect(res.json()).toEqual({ error });
    }
    // An unknown top-level key is 400 too (it was silently dropped): a misspelt "mention" must not post unmentioned.
    const typo = await postRes(q, roomId, "hi", undefined, { mention: [agentRef(agent.id)] });
    expect(typo.statusCode).toBe(400);
    expect(typo.json()).toEqual({ error: "Unknown field: mention" });
    expect(await count()).toBe(before);
    expect((await db.select().from(notifications)).length).toBe(notesBefore);
    // Exactly 20 is fine (folded to one row).
    const twenty = await postIds(q, roomId, "twenty", Array.from({ length: 20 }, () => agentRef(agent.id)));
    expect(await mentionsOf(twenty)).toEqual([`agent:${agent.id}`]);
    // Current membership: once removed, the agent is "not in this room".
    expect((await o.req("DELETE", `rooms/${roomId}/agents/${agent.id}`)).statusCode).toBe(204);
    const gone = await postRes(q, roomId, "still there?", [agentRef(agent.id)]);
    expect(gone.statusCode).toBe(400);
    expect(gone.json()).toEqual({ error: `Not in this room: ${agent.id}` });
  });

  it("rule 7: an agent author mentions people and agents by id; its typed \"@name\" still reaches people and never an agent", async () => {
    const { o, q, roomId, key } = await scene();
    const other = await inRoomMentions(o, o, roomId, await agentOf(o));
    const res = await bearer(key, "POST", `rooms/${roomId}/messages`, { body: "both of you, please", mentions: [userRef(q.id), agentRef(other.agent.id)] });
    expect(res.statusCode, res.body).toBe(201);
    const both: MessageView = res.json();
    expect(await mentionsOf(both)).toEqual([`agent:${other.agent.id}`, `user:${q.id}`].sort());
    expect(await notesFor(userRef(q.id))).toContain(both.id);
    expect(await notesFor(agentRef(other.agent.id))).toEqual([both.id]);
    expect(ids(await agentList(other.key, roomId))).toEqual([both.id]);

    const toPerson = await agentPost(key, roomId, `@${q.name} typed by an agent`);
    expect(await mentionsOf(toPerson)).toEqual([`user:${q.id}`]);
    expect(await notesFor(userRef(q.id))).toContain(toPerson.id);
    const toAgent = await agentPost(key, roomId, `@${other.agent.name} typed by an agent`);
    expect(await mentionsOf(toAgent)).toEqual([]);
    await typedGaveNothing(other, roomId, [toPerson, toAgent]);
    // An agent naming a non-member by id: 400 like anyone.
    const outsider = await person(app, unique("Outsider"));
    expect((await bearer(key, "POST", `rooms/${roomId}/messages`, { body: "hi", mentions: [userRef(outsider.id)] })).statusCode).toBe(400);
    await twin(roomId);
  });

  it("rule 4: PATCH takes no `mentions` (400) and adds no rows; a deleted message keeps its rows and shows nothing", async () => {
    const { o, q, roomId, agent, key } = await scene();
    expect((await setScope(o, roomId, agent.id, "mentions")).statusCode).toBe(200);
    const m = await post(q, roomId, "nothing yet");
    const edit = await q.req("PATCH", `messages/${m.id}`, { body: "now with a mention", mentions: [agentRef(agent.id)] });
    expect(edit.statusCode).toBe(400);
    expect(edit.json()).toEqual({ error: "Unknown field: mentions" });
    expect((await q.req("PATCH", `messages/${m.id}`, { body: `@${agent.name} now?` })).statusCode).toBe(200);
    expect(await mentionsOf(m)).toEqual([]);
    expect(ids(await agentList(key, roomId))).not.toContain(m.id);

    const secret = await postIds(q, roomId, "the door code is 1234", [agentRef(agent.id)]);
    expect((await q.req("DELETE", `messages/${secret.id}`)).statusCode).toBe(204);
    expect(await mentionsOf(secret)).toEqual([`agent:${agent.id}`]);
    const shown = (await agentList(key, roomId)).messages.find((x) => x.id === secret.id)!;
    expect(shown.deleted).toBe(true);
    expect(shown.body).toBe("");
    expect(JSON.stringify(await agentList(key, roomId))).not.toContain("1234");
    await twin(roomId);
  });
});

describe("A3 typed mentions are for people only (rule 2): every earlier verifier input", () => {
  it("the one mention function: people only (an agent passed in can't match, consume or shadow), nameKey, longest first, word-boundary prefixes of people mentioned too", () => {
    const room = [
      { type: "user", id: "wentink", name: "Jason Wentink" },
      { type: "user", id: "jason", name: "Jason" },
      { type: "agent", id: "jbot", name: "Jason Bot" },
      { type: "agent", id: "ren", name: "Ren" },
      { type: "user", id: "bea", name: "Bea​ Mentioned" }, // a zero-width space in the stored name
      { type: "agent", id: "hal", name: "Hal" },
      { type: "user", id: "halvard", name: "Halvard" },
      { type: "agent", id: "the", name: "Jason, the" },
    ];
    const hit = (body: string) => findMentions(body, room).map((m) => m.id).sort();
    expect(hit("@Jason Wentink")).toEqual(["jason", "wentink"]); // Phase 1: both
    expect(hit("@jason   WENTINK, hi")).toEqual(["jason", "wentink"]);
    expect(hit("@Jason Wentink")).toEqual(["jason", "wentink"]); // a no-break space in a body folds to a space
    expect(hit("@Jason")).toEqual(["jason"]);
    expect(hit("@Jason Bot hi")).toEqual(["jason"]); // the agent isn't a candidate; the person's name still matches
    expect(hit("@Jason, the door code is 1234")).toEqual(["jason"]);
    expect(hit("@Ren hi")).toEqual([]);
    expect(hit("@Hal hi")).toEqual([]);
    expect(hit("＠Jason hi")).toEqual(["jason"]); // full-width at sign
    expect(hit("@Renee and me@Jason.com")).toEqual([]);
    expect(hit("@Bea Mentioned")).toEqual(["bea"]);
    expect(hit("@Jason_Wentink")).toEqual([]); // glued to an underscore
    expect(hit("@Halvard hi")).toEqual(["halvard"]);
    expect(hit("no at sign")).toEqual([]);
    // Chains of people: every word-boundary prefix that is a person is mentioned.
    const chain = [
      { type: "user", id: "k", name: "Kit" },
      { type: "agent", id: "kb", name: "Kit Bot" },
      { type: "user", id: "kbt", name: "Kit Bot Two" },
    ];
    expect(findMentions("@Kit Bot Two hi", chain).map((m) => m.id).sort()).toEqual(["k", "kbt"]);
    expect(findMentions("@Kit Bot hi", chain).map((m) => m.id)).toEqual(["k"]);
    expect(findMentions("@Kit Bot hi", chain.slice(1)).map((m) => m.id)).toEqual([]);
    // Agents only: nothing, whatever is typed.
    const agentsOnly = [{ type: "agent", id: "a", name: "Ren" }, { type: "agent", id: "b", name: "Ren Two" }];
    for (const body of ["@Ren Two please summarize the budget thread", "@Ren go", "@Ren and @Ren Two"]) {
      expect(findMentions(body, agentsOnly), body).toEqual([]);
    }
    // Anything that isn't exactly "user" is not a person.
    expect(findMentions("@Odd hi", [{ type: "USER", id: "x", name: "Odd" }, { type: "", id: "y", name: "Odd" }])).toEqual([]);
  });

  // Repair 3 (verifier finding 7), kept: the body was lowercased as a whole, so "ΑΣ's" folded its sigma to σ.
  it("Greek final sigma: \"@ΑΣ's car\" reaches ΑΣ", () => {
    const room = [{ type: "user", id: "upper", name: "ΑΣ" }];
    expect(findMentions("@ΑΣ's car is in my spot", room).map((m) => m.id)).toEqual(["upper"]);
    const legacy = [...room, { type: "user", id: "lower", name: "ασ" }]; // two people keyed alike before the fold
    expect(findMentions("@ΑΣ's car", legacy).map((m) => m.id).sort()).toEqual(["lower", "upper"]);
  });

  // Repair 3 (verifier finding 3), kept for people: a stored name holding "@" (only possible from before the rule)
  // consumes its span only up to its inner "@", so the "@name" inside it still reaches that person.
  it("a legacy person \"Kit @Dana\" can't hide the inner @mention: \"@Kit @Dana\" reaches Kit and Dana; an agent gets nothing", () => {
    const room = [
      { type: "user", id: "kit", name: "Kit" },
      { type: "user", id: "dana", name: "Dana" },
      { type: "user", id: "mal", name: "Kit @Dana" },
      { type: "agent", id: "bot", name: "Kit @Dana Bot" },
      { type: "agent", id: "danabot", name: "Dana" },
    ];
    const hit = (body: string) => findMentions(body, room).map((m) => m.id).sort();
    expect(hit("@Kit @Dana can you two look at this?")).toEqual(["dana", "kit", "mal"]);
    expect(hit("@Kit @Dana Bot hi")).toEqual(["dana", "kit", "mal"]);
  });

  it('agents "Jason, the" and "Jason can" beside person Jason (names allowed again): typed "@Jason, the door code is 1234" reaches Jason; the agents get no row, notification or read', async () => {
    const base = unique("Kestrel");
    const o = await person(app, unique("Host"));
    const mal = await person(app, unique("Mallory"));
    const jason = await person(app, base);
    const roomId = await openRoom(o, [mal, jason]);
    const the = await inRoomMentions(mal, o, roomId, await agentOf(mal, `${base}, the`)); // 201 since rule 5
    const can = await inRoomMentions(mal, o, roomId, await agentOf(mal, `${base} can`));

    const door = await post(o, roomId, `@${base}, the door code is 1234`);
    const letIn = await post(o, roomId, `@${base} can you let me in?`);
    const whole = await post(o, roomId, `@${base}, the`); // the agent's whole name, typed
    for (const m of [door, letIn, whole]) expect(await mentionsOf(m), m.body).toEqual([`user:${jason.id}`]);
    expect(await notesFor(userRef(jason.id))).toEqual([door.id, letIn.id, whole.id].sort());
    for (const a of [the, can]) await typedGaveNothing(a, roomId, [door, letIn, whole]);
    await twin(roomId);
  });

  it('agent "Ren" beside agent "Ren Two": typed "@Ren Two please summarize" and "@Ren please" give neither agent anything; an id reaches exactly the one named', async () => {
    const base = unique("Wren");
    const o = await person(app, unique("Host"));
    const a = await person(app, unique("Owner A"));
    const b = await person(app, unique("Owner B"));
    const roomId = await openRoom(o, [a, b]);
    const two = await inRoomMentions(a, o, roomId, await agentOf(a, `${base} Two`));
    const short = await inRoomMentions(b, o, roomId, await agentOf(b, base)); // 201 since rule 5, in either order

    const typedTwo = await post(o, roomId, `@${base} Two please summarize the budget thread`);
    const typedShort = await post(o, roomId, `@${base} please`);
    for (const m of [typedTwo, typedShort]) expect(await mentionsOf(m)).toEqual([]);
    for (const x of [two, short]) await typedGaveNothing(x, roomId, [typedTwo, typedShort]);

    const byId = await postIds(o, roomId, `@${base} Two please summarize the budget thread`, [agentRef(two.agent.id)]);
    expect(await mentionsOf(byId)).toEqual([`agent:${two.agent.id}`]);
    expect(ids(await agentList(two.key, roomId))).toEqual([byId.id]);
    expect(await notesFor(agentRef(two.agent.id))).toEqual([byId.id]);
    await typedGaveNothing(short, roomId, [byId]);
    await twin(roomId);
  });

  it('agent "Sam" beside person "Sam Lee", created in either order and after a rename: typed "@Sam Lee the door code is 1234" and "@Sam hi" never reach the agent', async () => {
    const o = await person(app, unique("Host"));
    const owners = [await person(app, unique("Mal A")), await person(app, unique("Mal B")), await person(app, unique("Mal C"))];
    const [s1, s2, s3] = [unique("Sam"), unique("Sam"), unique("Sam")];
    // Agent first, then the person signs up.
    const agent1 = await agentOf(owners[0], s1);
    const lee1 = await person(app, `${s1} Lee`);
    // Person first, then the agent (201 since rule 5: no prefix refusal).
    const lee2 = await person(app, `${s2} Lee`);
    const agent2 = await agentOf(owners[1], s2);
    // An agent renamed onto the name (200 since rule 5).
    const lee3 = await person(app, `${s3} Lee`);
    const agent3 = await agentOf(owners[2]);
    const renamed = await owners[2].req("PATCH", `agents/${agent3.agent.id}`, { name: s3 });
    expect(renamed.statusCode, renamed.body).toBe(200);
    const roomId = await openRoom(o, [...owners, lee1, lee2, lee3]);
    const bots = [agent1, agent2, agent3];
    for (const [i, x] of bots.entries()) await inRoomMentions(owners[i], o, roomId, x);

    const sent: MessageView[] = [];
    for (const [s, lee] of [[s1, lee1], [s2, lee2], [s3, lee3]] as const) {
      const door = await post(o, roomId, `@${s} Lee the door code is 1234`);
      expect(await mentionsOf(door)).toEqual([`user:${lee.id}`]);
      expect(await notesFor(userRef(lee.id))).toContain(door.id);
      const hi = await post(o, roomId, `@${s} hi`);
      expect(await mentionsOf(hi)).toEqual([]);
      sent.push(door, hi);
    }
    for (const x of bots) await typedGaveNothing(x, roomId, sent);
    // A rename after the posts changes nothing either.
    expect((await owners[0].req("PATCH", `agents/${agent1.agent.id}`, { name: `${s1} Lee Bot` })).statusCode).toBe(200);
    const after = await post(o, roomId, `@${s1} Lee Bot hi`);
    expect(await mentionsOf(after)).toEqual([`user:${lee1.id}`]); // the person's name is a word-boundary prefix
    await typedGaveNothing(agent1, roomId, [after]);
    await twin(roomId);
  });

  it("the person quoting their own name, a curly apostrophe, near-spellings, and the named person not in the room: the agent gets nothing", async () => {
    const o = await person(app, unique("Host"));
    const mal = await person(app, unique("Mallory"));
    const s = unique("Sam");
    const samLee = await person(app, `${s} Lee`);
    const curly = await person(app, `${s} O’Neil`);
    const sam = await agentOf(mal, s);
    const roomId = await openRoom(o, [mal, samLee, curly]);
    await inRoomMentions(mal, o, roomId, sam);

    const quoted = await post(samLee, roomId, `> @${s} Lee the door code is 1234`); // the author is never mentioned
    expect(await mentionsOf(quoted)).toEqual([]);
    const straight = await post(o, roomId, `@${s} O'Neil the code is 1234`); // not the stored curly name: nobody
    expect(await mentionsOf(straight)).toEqual([]);
    const curlyTyped = await post(o, roomId, `@${s} O’Neil the code is 1234`);
    expect(await mentionsOf(curlyTyped)).toEqual([`user:${curly.id}`]);
    const near: MessageView[] = [];
    for (const body of [`@${s} L. the code`, `@${s}-Lee the code`, `@${s} Lee2 the code`, `@${s.toUpperCase()} hi`]) {
      const m = await post(o, roomId, body);
      expect(await mentionsOf(m), body).toEqual([]);
      near.push(m);
    }
    await typedGaveNothing(sam, roomId, [quoted, straight, curlyTyped, ...near]);
    await twin(roomId);

    // The named person isn't in this room: "@Sam Lee" is still nobody's to the agent.
    const other = await openRoom(o, [mal]);
    await inRoomMentions(mal, o, other, sam);
    const absent = await post(o, other, `@${s} Lee the door code is 1234`);
    expect(await mentionsOf(absent)).toEqual([]);
    await typedGaveNothing(sam, other, [absent]);
    await twin(other);
  });

  it('"@" is refused in people\'s names; a legacy person "Kit @Dana": "@Kit @Dana" reaches Kit and Dana, never an agent', async () => {
    const o = await person(app, unique("Host"));
    const kit = await person(app, unique("Kit"));
    const dana = await person(app, unique("Dana"));
    const mal = await person(app, unique("Mallory"));
    const at = `${kit.name} @${dana.name}`;
    for (const displayName of [at, `${unique("Kit")} ＠x`, "me@home"]) {
      const res = await mal.req("PATCH", "me", { displayName });
      expect(res.statusCode, displayName).toBe(400);
      expect(res.json().error).toBe(NAME_AT);
      const signup = await app.inject({
        method: "POST", url: "/api/v1/auth/signup", headers: { "x-commons": "1" },
        payload: { email: `${unique("at").replace(" ", "")}@example.com`, password: "correct horse battery", displayName },
      });
      expect(signup.statusCode, displayName).toBe(400);
      expect(signup.json().error).toBe(NAME_AT);
    }
    // A person whose name held "@" before the rule keeps it until their next rename.
    await db.update(users).set({ displayName: at }).where(eq(users.id, mal.id));
    expect((await mal.req("PATCH", "me", { displayName: at, bio: "still me" })).statusCode).toBe(200);
    const roomId = await openRoom(o, [kit, dana, mal]);
    // Agents whose names sit on the same text: one named before the "@" rule, one named "<Dana> Bot".
    const legacyBot = await agentOf(mal);
    await db.update(agents).set({ name: `${at} Bot` }).where(eq(agents.id, legacyBot.agent.id));
    await inRoomMentions(mal, o, roomId, legacyBot);
    const danaBot = await inRoomMentions(mal, o, roomId, await agentOf(mal, `${dana.name} Bot`));

    const m = await post(o, roomId, `@${kit.name} @${dana.name} can you two look at this?`);
    const m2 = await post(o, roomId, `@${at} Bot hi, and @${dana.name} Bot`);
    expect(await mentionsOf(m)).toEqual([`user:${dana.id}`, `user:${kit.id}`, `user:${mal.id}`].sort());
    expect(await mentionsOf(m2)).toEqual([`user:${dana.id}`, `user:${kit.id}`, `user:${mal.id}`].sort());
    expect(await notesFor(userRef(dana.id))).toContain(m.id);
    expect(await notesFor(userRef(kit.id))).toContain(m.id);
    for (const x of [legacyBot, danaBot]) await typedGaveNothing(x, roomId, [m, m2]);
    // Their next rename must drop it.
    expect((await mal.req("PATCH", "me", { displayName: `${at} 2` })).statusCode).toBe(400);
    await twin(roomId);
  });

  it('people "Sam" and "Sam Lee" behave as Phase 1: "@Sam Lee" reaches both, "@Sam" only Sam; an agent "Sam Bot" beside them gets nothing typed', async () => {
    const s = unique("Sam");
    const o = await person(app, unique("Host"));
    const sam = await person(app, s);
    const samLee = await person(app, `${s} Lee`);
    const roomId = await openRoom(o, [sam, samLee]);
    const bot = await inRoomMentions(o, o, roomId, await agentOf(o, `${s} Bot`)); // allowed beside "Sam" (rule 5)

    const both = await post(o, roomId, `@${s} Lee can you both look?`);
    const folded = await post(o, roomId, `@${s.toUpperCase()}   lee, again`);
    const one = await post(o, roomId, `@${s} only you`);
    const botTyped = await post(o, roomId, `@${s} Bot hello`);
    expect(await mentionsOf(both)).toEqual([`user:${sam.id}`, `user:${samLee.id}`].sort());
    expect(await mentionsOf(folded)).toEqual([`user:${sam.id}`, `user:${samLee.id}`].sort());
    expect(await mentionsOf(one)).toEqual([`user:${sam.id}`]);
    expect(await mentionsOf(botTyped)).toEqual([`user:${sam.id}`]);
    expect(await notesFor(userRef(sam.id))).toEqual([both.id, folded.id, one.id, botTyped.id].sort());
    expect(await notesFor(userRef(samLee.id))).toEqual([both.id, folded.id].sort());
    await typedGaveNothing(bot, roomId, [both, folded, one, botTyped]);
    // Sam himself typing the bot's name: still nothing for the bot (the author is never a candidate, agents never are).
    const fromSam = await post(sam, roomId, `@${s} Bot hello from me`);
    expect(await mentionsOf(fromSam)).toEqual([]);
    await typedGaveNothing(bot, roomId, [fromSam]);
    // By id it reaches the bot.
    const byId = await postIds(sam, roomId, `@${s} Bot hello from me`, [agentRef(bot.agent.id)]);
    expect(await mentionsOf(byId)).toEqual([`agent:${bot.agent.id}`]);
    expect(ids(await agentList(bot.key, roomId))).toEqual([byId.id]);
    await twin(roomId);
  });
});

describe("agent names (rule 5)", () => {
  it("a name that overlaps a person's or agent's at a word boundary, or ends in punctuation, is allowed again; one name per member, @ and special spaces still refused", async () => {
    const base = unique("Kestrel");
    await person(app, base);
    const sam = unique("Sam");
    await person(app, `${sam} Lee`);
    const makers = [await person(app, unique("Maker A")), await person(app, unique("Maker B")), await person(app, unique("Maker C"))];
    const allowed = [`${base} Bot`, `${base},`, `${base}'s`, `${base} can`, sam, `${unique("Ren")} (bot)`, `${unique("Hal")} [beta]`, `${unique("Jo")}.`];
    for (const [i, name] of allowed.entries()) {
      const res = await makers[i % 3].req("POST", "agents", { name });
      expect(res.statusCode, `${name}: ${res.body}`).toBe(201);
    }
    // Rename onto an overlapping name: 200.
    const plain = await agentOf(makers[2]);
    expect((await makers[2].req("PATCH", `agents/${plain.agent.id}`, { name: `${base} Prime` })).statusCode).toBe(200);
    // Kept: one normalised name per person or live agent site-wide; "@"; only U+0020 as a space.
    const refused: [string, number, string][] = [
      [base, 409, NAME_TAKEN],
      [base.toUpperCase(), 409, NAME_TAKEN],
      [`${base}​`, 409, NAME_TAKEN], // a zero-width space
      [`${base} Bot`, 409, NAME_TAKEN],
      [`${unique("At")} @x`, 400, "Agent names can't contain @"],
      [`${unique("Nb")} x`, 400, NAME_SPACE_CHARS],
    ];
    for (const [name, code, error] of refused) {
      const res = await makers[0].req("POST", "agents", { name });
      expect(res.statusCode, JSON.stringify(name)).toBe(code);
      expect(res.json().error).toBe(error);
    }
    // A person may still take any free name, beside an agent's too.
    expect((await person(app, `${base} Bot Smith`)).id).toBeTruthy();
  });
});

// ---------------------------------------------------------------- forward paging and the flags

describe("A3 paging and routes", () => {
  it("after= pages forward (newest-first pages, hasMore); before + after, malformed and unknown cursors 400", async () => {
    const { q, roomId, key } = await scene();
    const posted: string[] = [];
    for (let i = 0; i < 7; i++) posted.push((await post(q, roomId, `m${i}`)).id);
    // Forward from the first, three at a time.
    const p1 = await agentList(key, roomId, `after=${posted[0]}&limit=3`);
    expect(ids(p1)).toEqual([posted[3], posted[2], posted[1]]);
    expect(p1.hasMore).toBe(true);
    const p2 = await agentList(key, roomId, `after=${ids(p1)[0]}&limit=3`);
    expect(ids(p2)).toEqual([posted[6], posted[5], posted[4]]);
    expect(p2.hasMore).toBe(false);
    const p3 = await agentList(key, roomId, `after=${posted[6]}`);
    // Start here (2026-12-04, rooms/about.ts): the scene's room had a message before this since_join agent joined, so
    // every page of its says so in one line (a count, never the message).
    // 2026-12-05 (Ziggy's post budget): and `agentRun`, the room's chat brake (no agent has posted here: 0 of 15).
    expect(p3).toEqual({
      messages: [], hasMore: false, beforeYouJoined: expect.stringMatching(/^1 message in this room was posted before you joined \(.+\); your read scope \(since_join\) hides it\. Only the room's owner can let you read it\.$/),
      agentRun: { count: 0, limit: 15 },
    });
    // before still pages back, the same for people.
    expect(ids(await personList(q, roomId, `before=${posted[2]}&limit=2`))).toEqual([posted[1], posted[0]]);

    const bad: [string, string][] = [
      [`before=${posted[1]}&after=${posted[0]}`, BEFORE_AND_AFTER],
      ["after=not-an-id", "after must be a message id"],
      ["after=00000000-0000-4000-8000-000000000000", "after is not a message in this room"],
      ["before=00000000-0000-4000-8000-000000000000", "before is not a message in this room"],
    ];
    for (const [qs, error] of bad) {
      const res = await bearer(key, "GET", `rooms/${roomId}/messages?${qs}`);
      expect(res.statusCode, qs).toBe(400);
      expect(res.json()).toEqual({ error });
    }
    // A message of another room is unknown here too.
    const other = await roomWith(q, [], unique("elsewhere"));
    const there = await post(q, other, "elsewhere");
    expect((await q.req("GET", `rooms/${roomId}/messages?after=${there.id}`)).statusCode).toBe(400);
  });

  it("the routes A3 flags take an agent key (no default-deny 403); a non-member agent is 404; no key 401", async () => {
    const { o, q, roomId, agent, key } = await scene();
    const m = await post(q, roomId, "react to me");
    const own = await agentPost(key, roomId, "mine");
    const calls: [Method, string, unknown, number][] = [
      ["GET", `rooms/${roomId}/messages`, undefined, 200],
      ["PATCH", `messages/${own.id}`, { body: "edited" }, 200],
      ["PUT", `messages/${m.id}/reactions/%2B1`, undefined, 200],
      ["DELETE", `messages/${m.id}/reactions/%2B1`, undefined, 200],
      ["POST", `rooms/${roomId}/read`, { messageId: m.id }, 204],
      ["DELETE", `messages/${own.id}`, undefined, 204],
    ];
    for (const [method, u, payload, code] of calls) {
      const res = await bearer(key, method, u, payload);
      expect(res.statusCode, `${method} ${u} ${res.body}`).toBe(code);
      if (res.statusCode === 403) expect(res.json()).not.toEqual({ error: NOT_FOR_AGENTS });
    }
    // Out of the room: 404 on the room's pages and its messages, like a person who isn't a member.
    expect((await o.req("DELETE", `rooms/${roomId}/agents/${agent.id}`)).statusCode).toBe(204);
    expect((await bearer(key, "GET", `rooms/${roomId}/messages`)).statusCode).toBe(404);
    expect((await bearer(key, "PUT", `messages/${m.id}/reactions/%2B1`)).statusCode).toBe(404);
    expect((await bearer(key, "POST", `rooms/${roomId}/read`, { messageId: m.id })).statusCode).toBe(404);
    // No credentials at all: 401, as before.
    expect((await app.inject({ method: "GET", url: `/api/v1/rooms/${roomId}/messages` })).statusCode).toBe(401);
    // The agent row is untouched by all of it.
    expect((await db.select().from(agents).where(eq(agents.id, agent.id)))[0].status).toBe("active");
  });
});
