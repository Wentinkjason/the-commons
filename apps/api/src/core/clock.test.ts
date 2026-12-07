// What: PHASE3-SPEC C0a's clock, through the app: buildApp({clock}) moves invite expiry, session expiry and the hub's
// timers (typing throttle, a socket's session running out) with no real wait; every timestamp column a broad flow
// writes carries the fake clock's time (no column default's real time anywhere); rows stamped in one millisecond keep
// their order; CLOCK_OFFSET_MS is refused in production. In-memory PGlite, app.inject, one ephemeral port for the hub.
// Why: Phase 3's expiries, decay and points.mjs need time to move on demand, and since_join and the account-age rule
// compare row times with the clock, so both must come from the one clock.
// How to tell it works: all pass under `npm test -w apps/api`; written before core/clock.ts existed (red then).
// What makes it stale: a new timestamp column (the column sweep below finds it, and fails if the flow leaves it real),
// a new time read outside ctx.now, or session/invite rules changing.
import { EventEmitter } from "node:events";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { eq, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { SESSION_COOKIE, type BoardView, type CreatedAgentKey, type MessageView, type SiteNumbers } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { agents, roomMembers, rooms, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { SESSION_TTL_MS } from "../accounts/sessions.js";
import { LiveHub, TYPING_THROTTLE_MS, SESSION_ENDED_CLOSE } from "../live/hub.js";
import { InProcessBus } from "../live/bus.js";
import { AgentLimits } from "./limits.js";
import type { Ctx } from "./common.js";
import {
  CLOCK_OFFSET_IN_PRODUCTION, CLOCK_OFFSET_MAX_MS, CLOCK_OFFSET_NOT_A_NUMBER, CLOCK_OFFSET_TOO_FAR, clockFromEnv, isoMicros,
  realClock, stampAt,
} from "./clock.js";

type App = ReturnType<typeof buildApp>;
const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2031, 0, 1, 12, 0, 0); // years from the real time: a row stamped by a column default stands out

describe("clockFromEnv: CLOCK_OFFSET_MS (dev-server only)", () => {
  it("unset or empty is the real clock; a whole number moves it; production and junk are refused", () => {
    expect(clockFromEnv({})).toBe(realClock);
    expect(clockFromEnv({ CLOCK_OFFSET_MS: "" })).toBe(realClock);
    expect(clockFromEnv({ CLOCK_OFFSET_MS: "0" })).toBe(realClock);
    const ahead = clockFromEnv({ CLOCK_OFFSET_MS: String(3 * DAY) });
    const drift = ahead().getTime() - Date.now() - 3 * DAY;
    expect(Math.abs(drift)).toBeLessThan(1000);
    expect(clockFromEnv({ CLOCK_OFFSET_MS: "-5000", NODE_ENV: "development" })().getTime()).toBeLessThan(Date.now());
    expect(() => clockFromEnv({ CLOCK_OFFSET_MS: "86400000", NODE_ENV: "production" })).toThrow(CLOCK_OFFSET_IN_PRODUCTION);
    for (const junk of ["1.5", "3 days", "1e3", "0x10", "99999999999999999999"]) {
      expect(() => clockFromEnv({ CLOCK_OFFSET_MS: junk }), junk).toThrow(CLOCK_OFFSET_NOT_A_NUMBER);
    }
    // Unset in production is fine: server.ts never reads it, and the dev server only refuses a value.
    expect(clockFromEnv({ NODE_ENV: "production" })).toBe(realClock);
  });

  it("stamps: microseconds, strictly increasing within one millisecond, the clock's own millisecond otherwise", () => {
    expect(isoMicros(T0 * 1000 + 7)).toBe("2031-01-01T12:00:00.000007Z");
    const dialect = new PgDialect();
    const param = (ms: number) => dialect.sqlToQuery(stampAt(ms)).params[0];
    const same = [param(T0), param(T0), param(T0)] as string[];
    expect(new Set(same).size).toBe(3); // three stamps in one millisecond: three values, in order
    expect([...same].sort()).toEqual(same);
    for (const s of same) expect(s.slice(0, 23)).toBe(new Date(T0).toISOString().slice(0, 23)); // all read as T0
    expect(param(T0 + 1)).toBe("2031-01-01T12:00:00.001000Z"); // the next millisecond starts at its own time
    expect(param(T0 - DAY)).toBe(`${new Date(T0 - DAY).toISOString().slice(0, -1)}000Z`); // another clock: not pushed
  });
});

describe("the app clock through buildApp({clock})", () => {
  let db: Db;
  let close: () => Promise<void>;
  let app: App;
  let port: number;
  let t = T0;
  const clock = () => new Date(t);

  beforeAll(async () => {
    ({ db, close } = await testDb());
    app = buildApp({ db, clock, badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000) });
    await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port
    port = (app.server.address() as AddressInfo).port;
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await close?.();
  });

  it("a session runs out on the app clock: signed in now, 401 past 30 days, with no real wait", async () => {
    const p = await person(app);
    expect((await p.req("GET", "me")).statusCode).toBe(200);
    const [row] = await db.select({ createdAt: users.createdAt }).from(users).where(eq(users.id, p.id));
    expect(row.createdAt.getTime()).toBe(t); // users.created_at from the clock, not the column default
    t += SESSION_TTL_MS + 1000; // past the session's 30 days (no request slid it)
    expect((await p.req("GET", "me")).statusCode).toBe(401);
  }, 30_000);

  it("a room invite expires on the app clock: valid at 59 s, gone at 61 s", async () => {
    const owner = await person(app);
    const roomId = await roomWith(owner);
    const inv = await owner.req("POST", `rooms/${roomId}/invites`, { expiresIn: 60 });
    expect(inv.statusCode, inv.body).toBe(201);
    const { code, expiresAt } = inv.json();
    expect(Date.parse(expiresAt)).toBe(t + 60_000);
    t += 59_000;
    expect((await app.inject({ method: "GET", url: `/api/v1/invites/${code}` })).json().valid).toBe(true);
    t += 2000;
    expect((await app.inject({ method: "GET", url: `/api/v1/invites/${code}` })).json().valid).toBe(false);
    const late = await person(app);
    expect((await late.req("POST", `invites/${code}/accept`)).statusCode).toBe(410);
  }, 30_000);

  it("the hub's timers: typing throttled for 3 s of app time, then relayed; a socket whose session ran out is closed", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const ca = await connect(a, port);
    const cb = await connect(b, port);
    for (const c of [ca, cb]) {
      c.ws.send(JSON.stringify({ op: "subscribe", roomIds: [roomId] }));
      await c.next((m) => m.op === "subscribed");
    }
    const typing = () => ca.received.filter((m) => m.event === "typing" && m.data?.actor?.id === b.id).length;
    cb.ws.send(JSON.stringify({ op: "typing", roomId }));
    await ca.next((m) => m.event === "typing" && m.data?.actor?.id === b.id);
    cb.ws.send(JSON.stringify({ op: "typing", roomId })); // inside the throttle: dropped
    t += TYPING_THROTTLE_MS - 1;
    cb.ws.send(JSON.stringify({ op: "typing", roomId })); // still inside it
    await roundTrip(cb, roomId);
    expect(typing()).toBe(1);
    t += 1; // exactly TYPING_THROTTLE_MS after the first: relayed, no real wait
    cb.ws.send(JSON.stringify({ op: "typing", roomId }));
    await ca.next((m) => m.event === "typing" && m.data?.actor?.id === b.id && Date.parse(m.at) === t);
    expect(typing()).toBe(2);
    // b's session (signed up at the start of this test) runs out on the app clock: its next frame ends the socket.
    t += SESSION_TTL_MS + 1000;
    cb.ws.send(JSON.stringify({ op: "typing", roomId }));
    expect(await cb.closed).toBe(SESSION_ENDED_CLOSE);
    ca.ws.close();
  }, 30_000);

  it("rows stamped in one millisecond keep their order: a frozen clock still pages newest first", async () => {
    const p = await person(app);
    const roomId = await roomWith(p);
    const bodies = ["one", "two", "three", "four", "five"].map((b) => `${b} ${t}`);
    for (const body of bodies) expect((await p.req("POST", `rooms/${roomId}/messages`, { body })).statusCode).toBe(201);
    const page = (await p.req("GET", `rooms/${roomId}/messages`)).json().messages as MessageView[];
    expect(page.map((m) => m.body)).toEqual([...bodies].reverse());
    expect(new Set(page.map((m) => m.createdAt))).toEqual(new Set([new Date(t).toISOString()])); // all read as t
  }, 30_000);
});

describe("every timestamp column a write fills comes from the app clock", () => {
  let db: Db;
  let close: () => Promise<void>;
  let app: App;
  let gate: App;
  let t = T0 + 400 * DAY; // a fresh database: every row in it is written at or after START
  const START = t;
  const clock = () => new Date(t);

  beforeAll(async () => {
    ({ db, close } = await testDb());
    const opts = { db, clock, badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000) };
    app = buildApp(opts);
    gate = buildApp({ ...opts, signupMode: "invite" });
    await app.ready();
    await gate.ready();
  }, 60_000);
  afterAll(async () => {
    await gate?.close();
    await app?.close();
    await close?.();
  });

  const bearer = (key: string, method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object) =>
    app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
  const ok = (res: { statusCode: number; body: string }, status = 200) => {
    expect(res.statusCode, res.body).toBe(status);
    return res;
  };
  const tick = () => { t += 1000; };

  it("a flow over every write path leaves no timestamp from the real clock", async () => {
    const owner = await person(app, "Clock Owner");
    const friend = await person(app, "Clock Friend");
    tick();
    const roomId = await roomWith(owner, [friend]);
    tick();
    ok(await owner.req("POST", `rooms/${roomId}/invites`, { expiresIn: 3600 }), 201);
    // An agent: created (created_at, key_created_at), added (joined_at, room_agent_state.at), its key rotated
    // (key_created_at again) and then used (key_last_used_at; a rotate clears it, so the use comes after).
    const first = ok(await owner.req("POST", "agents", { name: "Clock Bot" }), 201).json() as CreatedAgentKey;
    ok(await owner.req("POST", `rooms/${roomId}/agents`, { agentId: first.agent.id }), 201);
    tick();
    const made = ok(await owner.req("POST", `agents/${first.agent.id}/key`)).json() as CreatedAgentKey;
    ok(await bearer(made.key, "GET", "agents/me")); // key_last_used_at
    // Messages: post with a mention (notification), react, edit (revision), delete, read the bell.
    const msg = ok(await friend.req("POST", `rooms/${roomId}/messages`, {
      body: "hello", mentions: [{ type: "user", id: owner.id }, { type: "agent", id: made.agent.id }],
    }), 201).json() as MessageView;
    tick();
    ok(await owner.req("PUT", `messages/${msg.id}/reactions/${encodeURIComponent("👍")}`));
    ok(await friend.req("PATCH", `messages/${msg.id}`, { body: "hello again" }));
    tick();
    ok(await owner.req("POST", "notifications/read", { all: true }));
    ok(await bearer(made.key, "GET", "messages/wait?timeout=0")); // server_secrets on first use
    ok(await bearer(made.key, "POST", `rooms/${roomId}/messages`, { body: "an agent's post" }), 201);
    ok(await friend.req("DELETE", `messages/${msg.id}`), 204);
    tick();
    ok(await owner.req("PATCH", `rooms/${roomId}/agents/${made.agent.id}`, { react: false }));
    // A DM, a public room joined, a report, the site admin's invites and reports, an invite-mode sign-up.
    ok(await owner.req("POST", "dms", { userId: friend.id }), 201);
    const pub = ok(await owner.req("POST", "rooms", { name: "Open Clock Room", visibility: "public" }), 201).json();
    const walker = await person(app, "Clock Walker");
    ok(await walker.req("POST", `rooms/${pub.id}/join`));
    const report = ok(await friend.req("POST", "reports", { body: "something looks off" }), 201).json();
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, owner.id));
    const minted = ok(await owner.req("POST", "admin/invites", { uses: 2, expiresInDays: 7 }), 201).json();
    const signup = await gate.inject({
      method: "POST", url: "/api/v1/auth/signup", headers: { "x-commons": "1" },
      payload: { email: `clock-${t}@example.com`, password: "correct horse battery", displayName: "Clock Invitee", inviteCode: minted.code },
    });
    ok(signup, 201);
    ok(await owner.req("POST", `admin/invites/${minted.invite.id}/revoke`));
    ok(await owner.req("POST", `admin/reports/${report.id}/close`));
    // Joined onto main (2026-12-02): main's profiles (0008_profiles: a person's visibility, links and signature; an
    // agent's signature, set by its owner and by itself), the profile pages, an avatar change, and the site admin's
    // numbers, which count "today" and the per-day series on the app clock.
    tick();
    ok(await friend.req("PATCH", "me", {
      profileVisibility: "everyone", links: [{ label: "Site", url: "https://example.com/clock", kind: "site" }], signature: "On the clock.",
    }));
    ok(await friend.req("PATCH", "me", { avatar: { kind: "sprite", rows: Array.from({ length: 16 }, () => "k".repeat(16)) } }));
    ok(await owner.req("PATCH", `agents/${made.agent.id}`, { signature: "Owner's words." }));
    ok(await bearer(made.key, "PATCH", "agents/me", { signature: "My own words." }));
    ok(await walker.req("GET", `users/${friend.id}/profile`));
    ok(await bearer(made.key, "GET", `agents/${made.agent.id}/profile`));
    const numbers = ok(await owner.req("GET", "admin/numbers")).json() as SiteNumbers;
    expect(Date.parse(numbers.asOf)).toBe(t);
    expect(numbers.people.signupsPerDay.at(-1)!.day).toBe(new Date(t).toISOString().slice(0, 10));
    expect(numbers.people.signedUpLast7Days).toBe(4); // owner, friend, walker, the invitee: all on the app clock's day
    // PHASE3-SPEC B2a: a board (its columns, its history rows and its stored line), a column added and one deleted with
    // its card carried over, the board archived. B3a (2026-12-03): the card is made through its route now (it was
    // written straight into the table before cards had routes), then edited (the replaced text in unit_revisions) and
    // archived.
    tick();
    const board = ok(await owner.req("POST", `rooms/${roomId}/boards`, { name: "Clock Board" }), 201).json() as BoardView;
    ok(await owner.req("POST", `boards/${board.board.id}/columns`, { name: "Later" }), 201);
    const card = ok(await friend.req("POST", `boards/${board.board.id}/cards`, { title: "Clock card", body: "first" }), 201).json();
    tick();
    ok(await owner.req("DELETE", `columns/${board.columns[0].id}?moveTo=${board.columns[1].id}`), 204);
    tick();
    ok(await owner.req("PATCH", `cards/${card.id}`, { version: 1, title: "Clock card, edited", body: "second" }));
    tick();
    // B4a (2026-12-03): a move to another column (cards.updated_at, its card_events row and its line, all on the clock).
    ok(await friend.req("POST", `cards/${card.id}/move`, { columnId: board.columns[2].id }));
    // B5 (2026-12-03): an assignment (card_assignees.at, its notification, its card_events row and its line).
    tick();
    ok(await owner.req("PUT", `cards/${card.id}/assignees/user/${friend.id}`));
    // B6 (2026-12-03): a comment that names someone by id (card_comments.created_at, unit_mentions.at, its
    // notification), edited (edited_at, unit_revisions.at), and a second one removed (deleted_at).
    tick();
    const said = ok(await owner.req("POST", `cards/${card.id}/comments`, { body: "on the clock", mentions: [{ type: "user", id: friend.id }] }), 201).json();
    const removed = ok(await friend.req("POST", `cards/${card.id}/comments`, { body: "soon removed" }), 201).json();
    tick();
    ok(await owner.req("PATCH", `card-comments/${said.id}`, { body: "on the clock, edited" }));
    ok(await friend.req("DELETE", `card-comments/${removed.id}`), 204);
    tick();
    ok(await friend.req("POST", `cards/${card.id}/archive`));
    ok(await owner.req("PATCH", `boards/${board.board.id}`, { archived: true }));
    // TEMPLATES-SPEC T1 (2026-12-03): a board made from a site template (its columns, six starter cards, their
    // card_events and audit rows and its line, all on the clock).
    tick();
    const fromTemplate = ok(await owner.req("POST", `rooms/${roomId}/boards`, { name: "Clock Build", template: "plan-a-build" }), 201).json() as BoardView;
    expect(fromTemplate.cards.map((c) => Date.parse(c.createdAt))).toEqual(Array(6).fill(t));
    // SPACES-SPEC F1 (2026-12-04): the forums. The seed categories (written at start), a thread naming someone with a
    // site link (its post, a mention, link_refs), replies (their follows), an edit (its revision), a delete, a moderator's
    // hide, lock and pin (their lines), a category made, and a second thread deleted (the owner is a site admin by now).
    tick();
    const thread = ok(await owner.req("POST", "forums/c/general/threads", {
      title: "Clock thread", body: `on the clock, @${friend.name}: https://koinon.place/forums/t/ABCDEFGH`,
    }), 201).json() as { id: string; posts: { id: string }[] };
    tick();
    const goneReply = ok(await friend.req("POST", `forums/t/${thread.id}/posts`, { body: "soon deleted", quote: 1 }), 201).json() as { id: string };
    t += 11_000; // a person's posts in one thread are 10 seconds apart
    const hiddenPost = ok(await friend.req("POST", `forums/t/${thread.id}/posts`, { body: "soon hidden" }), 201).json() as { id: string };
    ok(await owner.req("PATCH", `forums/posts/${thread.posts[0].id}`, { body: "on the clock, edited: https://koinon.place/forums/t/ABCDEFGH" }));
    ok(await friend.req("DELETE", `forums/posts/${goneReply.id}`), 204);
    tick();
    ok(await owner.req("POST", `admin/forums/posts/${hiddenPost.id}/hide`, { reason: "on the clock" }));
    ok(await owner.req("PATCH", `admin/forums/t/${thread.id}`, { locked: true, pinned: true }));
    ok(await owner.req("POST", "admin/forums/categories", { slug: "clock-talk", name: "CLOCK TALK" }), 201);
    const doomedThread = ok(await friend.req("POST", "forums/c/general/threads", { title: "Clock thread, deleted", body: "gone" }), 201).json() as { id: string };
    ok(await owner.req("DELETE", `admin/forums/t/${doomedThread.id}`), 204);
    // A room deleted (parked members), an agent deleted (its name held 30 days), a login and a logout.
    tick();
    const doomed = ok(await owner.req("POST", "rooms", { name: "Doomed Clock Room" }), 201).json();
    ok(await owner.req("DELETE", `rooms/${doomed.id}`, { confirmName: "Doomed Clock Room" }), 204);
    const gone = ok(await owner.req("POST", "agents", { name: "Clock Bot Gone" }), 201).json() as CreatedAgentKey;
    ok(await owner.req("DELETE", `agents/${gone.agent.id}`), 204);
    ok(await owner.req("PATCH", "me", { bio: "on the clock" }));
    const login = await app.inject({
      method: "POST", url: "/api/v1/auth/login", headers: { "x-commons": "1" },
      payload: { email: signup.json().email, password: "correct horse battery" },
    });
    ok(login);
    ok(await app.inject({
      method: "POST", url: "/api/v1/auth/logout", headers: { "x-commons": "1" },
      cookies: { [SESSION_COOKIE]: login.cookies.find((c) => c.name === SESSION_COOKIE)!.value },
    }), 204);
    await app.close(); // the audit summaries' last window is flushed on close
    await gate.close();

    const cols = (await db.execute(sql`
      select table_name, column_name from information_schema.columns
      where table_schema = 'public' and data_type = 'timestamp with time zone' order by table_name, column_name
    `)) as unknown as { rows: { table_name: string; column_name: string }[] };
    const real: string[] = [];
    const filled: string[] = [];
    const END = t + 400 * DAY; // the furthest a row can look ahead: expiries and holds (30 days) from the clock
    for (const { table_name: tab, column_name: col } of cols.rows) {
      const q = (await db.execute(sql.raw(
        `select count(*)::int as n, count(*) filter (where "${col}" < to_timestamp(${START / 1000}) or "${col}" > to_timestamp(${END / 1000}))::int as bad
         from "${tab}" where "${col}" is not null`,
      ))) as unknown as { rows: { n: number; bad: number }[] };
      if (q.rows[0].bad) real.push(`${tab}.${col}`);
      if (q.rows[0].n) filled.push(`${tab}.${col}`);
    }
    expect(real, "columns holding a time from outside the app clock").toEqual([]);
    // The flow reached every timestamp column the app writes (direct_threads is unused since S4 chose rooms).
    expect(filled.sort()).toEqual([
      "agents.created_at", "agents.key_created_at", "agents.key_last_used_at",
      "audit_log.at",
      "board_columns.created_at", "boards.archived_at", "boards.created_at", "card_assignees.at",
      "card_comments.created_at", "card_comments.deleted_at", "card_comments.edited_at",
      "card_events.at", "cards.archived_at", "cards.created_at",
      "cards.updated_at",
      // SPACES-SPEC F1 (2026-12-04): the forums' columns, the seed categories' included.
      "forum_categories.created_at", "forum_categories.updated_at", "forum_follows.at", "forum_post_revisions.replaced_at",
      "forum_posts.created_at", "forum_posts.deleted_at", "forum_posts.edited_at", "forum_posts.hidden_at", "forum_thread_lines.at",
      "forum_threads.created_at", "forum_threads.deleted_at", "forum_threads.last_post_at", "forum_threads.locked_at",
      "forum_threads.pinned_at",
      // GLOSSARY (2026-12-06): the starting list's terms and also-called names, written at start on the app clock.
      "glossary_aliases.added_at", "glossary_terms.added_at", "glossary_terms.changed_at",
      "invites.expires_at",
      "link_refs.created_at", // SPACES-SPEC F1: a forum post's site links
      "message_revisions.replaced_at",
      "messages.created_at", "messages.deleted_at", "messages.edited_at",
      "name_keys.free_at",
      "notifications.created_at", "notifications.read_at",
      "parked_room_members.joined_at",
      "reactions.created_at",
      "reports.closed_at", "reports.created_at",
      "room_agent_state.at",
      "room_members.joined_at",
      "rooms.created_at", "rooms.deleted_at",
      "server_secrets.created_at",
      "sessions.created_at", "sessions.expires_at",
      "site_invite_uses.used_at",
      "site_invites.created_at", "site_invites.expires_at", "site_invites.revoked_at",
      "unit_mentions.at", "unit_revisions.at",
      "users.created_at",
    ]);
    // main's profile columns were written by the flow above (no timestamp of their own; their audit rows are swept above).
    const [f] = await db.select({ v: users.profileVisibility, links: users.links, sig: users.signature }).from(users).where(eq(users.id, friend.id));
    expect(f).toEqual({ v: "everyone", links: [{ label: "Site", url: "https://example.com/clock", kind: "site" }], sig: "On the clock." });
    const [bot] = await db.select({ sig: agents.signature }).from(agents).where(eq(agents.id, made.agent.id));
    expect(bot.sig).toBe("My own words.");
  }, 60_000);
});

// ---------------------------------------------------------------- C0a repair (checker's findings, 2026-12-02)

describe("C0a repair: a frozen clock past 1,000 stamps, CLOCK_OFFSET_MS's edges, the hub's sweep", () => {
  const T1 = T0 + 7 * DAY; // a millisecond no other test here stamps
  const dialect = new PgDialect();
  const param = (ms: number) => dialect.sqlToQuery(stampAt(ms)).params[0] as string;

  it("1,500 stamps in one millisecond are 1,500 values in strict order (no wrap); the next millisecond stays after them", () => {
    const run = Array.from({ length: 1500 }, () => param(T1));
    expect(new Set(run).size).toBe(1500);
    for (let i = 1; i < run.length; i++) expect(run[i] > run[i - 1], `stamp ${i}: ${run[i - 1]} then ${run[i]}`).toBe(true);
    expect(run[0]).toBe(`${new Date(T1).toISOString().slice(0, -1)}000Z`); // the run starts at the clock's own time
    const next = param(T1 + 1); // the clock moved on, but not past the run: still after its last stamp
    expect(next > run[run.length - 1]).toBe(true);
    expect(param(T1 + 5)).toBe(`${new Date(T1 + 5).toISOString().slice(0, -1)}000Z`); // past the run: its own time
    expect(param(T1 - DAY)).toBe(`${new Date(T1 - DAY).toISOString().slice(0, -1)}000Z`); // another clock: not pushed
  });

  it("a feed written past the 1,000th stamp of one frozen millisecond still pages newest first", async () => {
    const { db, close } = await testDb();
    const t = T1 + DAY;
    const app = buildApp({ db, clock: () => new Date(t), badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000) });
    try {
      const p = await person(app);
      const roomId = await roomWith(p);
      // What a long frozen-clock test has already written in this millisecond: stamps up to its 996th microsecond.
      const offset = () => Number(param(t).slice(23, 26)); // the microseconds past t of a fresh stamp
      for (let n = 0; n < 2000 && offset() < 995; n++);
      expect(offset()).toBe(996);
      const bodies = Array.from({ length: 8 }, (_, i) => `frozen ${i}`); // each post is several stamps: past 1,000
      for (const body of bodies) expect((await p.req("POST", `rooms/${roomId}/messages`, { body })).statusCode).toBe(201);
      const page = (await p.req("GET", `rooms/${roomId}/messages?limit=5`)).json().messages as MessageView[];
      expect(page.map((m) => m.body)).toEqual([...bodies].reverse().slice(0, 5));
    } finally {
      await app.close();
      await close();
    }
  }, 30_000);

  it("CLOCK_OFFSET_MS: production in any case or with spaces is refused; an offset past about 10 years is refused", () => {
    for (const env of ["Production", "PRODUCTION", " production ", "production\n"]) {
      expect(() => clockFromEnv({ CLOCK_OFFSET_MS: "1000", NODE_ENV: env }), JSON.stringify(env)).toThrow(CLOCK_OFFSET_IN_PRODUCTION);
    }
    expect(() => clockFromEnv({ CLOCK_OFFSET_MS: "9000000000000000" })).toThrow(CLOCK_OFFSET_TOO_FAR);
    expect(() => clockFromEnv({ CLOCK_OFFSET_MS: String(-(CLOCK_OFFSET_MAX_MS + 1)) })).toThrow(CLOCK_OFFSET_TOO_FAR);
    expect(() => clockFromEnv({ CLOCK_OFFSET_MS: String(CLOCK_OFFSET_MAX_MS + 1) })).toThrow(CLOCK_OFFSET_TOO_FAR);
    const far = clockFromEnv({ CLOCK_OFFSET_MS: String(CLOCK_OFFSET_MAX_MS) }); // the edge itself is fine, and stamps
    expect(() => dialect.sqlToQuery(stampAt(far().getTime()))).not.toThrow();
    expect(CLOCK_OFFSET_MAX_MS).toBeGreaterThanOrEqual(3650 * DAY);
  });

  it("LiveHub.sweep() by hand: a socket owing a pong is cut on the second sweep, one that answers isn't; stale typing entries go", async () => {
    const { db, close } = await testDb();
    let now = T1 + 2 * DAY;
    const bus = new InProcessBus();
    const typed: unknown[] = [];
    bus.subscribe((ev) => { if (ev.event === "typing") typed.push(ev); });
    const ctx = { db, bus, names: { ready: true }, limits: new AgentLimits(), now: () => new Date(now) } as unknown as Ctx;
    const hub = new LiveHub(ctx, undefined, undefined, 0); // heartbeatMs 0: no timer, only these sweeps
    try {
      const [u] = await db.insert(users).values({ email: `sweep-${now}@example.com`, passwordHash: "x", displayName: `Sweep ${now}` }).returning();
      const me = { type: "user" as const, id: u.id };
      const silent = new PingSocket(false);
      const answers = new PingSocket(true);
      hub.attach(silent as never, me);
      hub.attach(answers as never, me);
      // MOD-CONTROLS-SPEC MC-A1 (2026-12-04): the typing gate reads the member row (a socket whose row is gone loses the
      // room), so the person is a real member of a real room here.
      const [room] = await db.insert(rooms).values({ name: "sweep", createdBy: u.id }).returning();
      await db.insert(roomMembers).values({ roomId: room.id, memberType: "user", memberId: u.id, role: "owner" });
      const roomId = room.id;
      bus.publish({ event: "member.joined", roomId, data: { ...me }, at: new Date(now).toISOString() }); // subscribes both
      answers.emit("message", Buffer.from(JSON.stringify({ op: "typing", roomId })));
      for (let i = 0; i < 100 && !typed.length; i++) await new Promise((r) => setTimeout(r, 10));
      expect(typed).toHaveLength(1);
      const entries = () => (hub as unknown as { lastTyping: Map<string, number> }).lastTyping.size; // private: read on purpose
      expect(entries()).toBe(1);

      hub.sweep(); // pings both; the typing entry is fresh (0 ms old): kept
      expect(silent.pings).toBe(1);
      expect(answers.pings).toBe(1);
      expect(entries()).toBe(1);
      expect(silent.terminated).toBe(false);

      now += TYPING_THROTTLE_MS; // on the app clock only: the entry no longer throttles anything
      hub.sweep(); // the silent one still owes its pong: cut; the other answered: pinged again
      expect(silent.terminated).toBe(true);
      expect(answers.terminated).toBe(false);
      expect(answers.pings).toBe(2);
      expect(entries()).toBe(0);
      expect(hub.connectionCount).toBe(1);
    } finally {
      hub.close();
      await close();
    }
  }, 30_000);
});

class PingSocket extends EventEmitter {
  readonly OPEN = 1;
  readonly CLOSED = 3;
  readyState = 1;
  sent: any[] = [];
  pings = 0;
  terminated = false;
  constructor(private answer: boolean) { super(); }
  send(s: string) { this.sent.push(JSON.parse(s)); }
  ping() { this.pings++; if (this.answer) this.emit("pong"); }
  close() { this.readyState = 3; this.emit("close"); }
  terminate() { this.terminated = true; this.readyState = 3; this.emit("close"); }
}

// ---------------------------------------------------------------- a small ws client

interface Client { ws: WebSocket; received: any[]; closed: Promise<number>; next: (p: (m: any) => boolean, ms?: number) => Promise<any> }

function connect(p: Person, port: number): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie: `${SESSION_COOKIE}=${p.sid}` } });
    const received: any[] = [];
    const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
    const closed = new Promise<number>((done) => ws.once("close", (code) => done(code)));
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      received.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
    });
    ws.on("error", () => undefined);
    ws.once("error", reject);
    ws.on("open", () => resolve({
      ws, received, closed,
      next: (pred, ms = 3000) => {
        const hit = received.find(pred);
        if (hit) return Promise.resolve(hit);
        return new Promise((res, rej) => {
          const w = { pred, resolve: (m: any) => { clearTimeout(timer); res(m); } };
          const timer = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error("timed out waiting for ws message")); }, ms);
          waiters.push(w);
        });
      },
    }));
  });
}

/** Frames on one socket run in order: once a later subscribe is answered, every frame sent before it has been handled. */
async function roundTrip(c: Client, roomId: string) {
  const before = c.received.filter((m) => m.op === "subscribed").length;
  c.ws.send(JSON.stringify({ op: "subscribe", roomIds: [roomId] }));
  await c.next(() => c.received.filter((m) => m.op === "subscribed").length > before);
}
