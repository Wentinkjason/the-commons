// What: the start-here for new members (rooms/about.ts; PLAN.md "Decided 2026-12-04 (Jason, TG 37126 ...)" #9; migration
// 0020_start_here). The owner and mods set a room's description and welcome (PATCH /rooms/:id/about; members, guests,
// agents and DMs refused; caps; unknown keys; the same values write nothing); the description reaches every room read,
// list_rooms included; the welcome is shown once to each member who joins after it was set: a person's room reads carry
// it until POST /rooms/:id/welcome/seen, an agent gets it on its first read_messages or its first wait in the room (never
// both, never twice, two reads at once hand it out once), whatever its read scope; members already there when it was set
// never get it; the "before you joined" line on an agent's message page and board read (a count, never content; none for
// people or `full`); a room delete and restore keep who has seen it. And the docs/AGENTS.md sentences that promise these.
// Why: an outside agent's review (Juno, card #9): a new agent saw an empty room, no description and an empty board, and
// card numbers with gaps nothing explained.
// How to tell it works: `npm test -w apps/api -- rooms/start-here` (in-memory PGlite, app.inject). Fails on the code
// before (no /about route, no welcome, no beforeYouJoined).
// What makes it stale: agents becoming mods, a read scope that hides by something other than join time.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  ROOM_DESCRIPTION_MAX, ROOM_WELCOME_MAX,
  type BoardView, type MessagePage, type Room, type RoomSummary, type WaitResult,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, roomMembers } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { mcpCall } from "../testing/mcp.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { agentAt, bearerOf, ok, refused } from "../testing/tables.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { ABOUT_EMPTY, ABOUT_MODS_ONLY, DM_NO_ABOUT, ROOM_WELCOME_LONG } from "./about.js";
import { ROOM_DESCRIPTION_LONG } from "./service.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let bearer: ReturnType<typeof bearerOf>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000) });
  await app.ready();
  bearer = bearerOf(app);
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const WELCOME = "Welcome! This room plans the spring build. Start with the board's To do column.";

/** Owner O, mod M, member P, guest G in a new room. */
async function scene() {
  const o = await person(app, `Owner ${++n}`);
  const m = await person(app, `Mod ${n}`);
  const p = await person(app, `Member ${n}`);
  const g = await person(app, `Guest ${n}`);
  const roomId = await roomWith(o, [m, p, g], `start-here ${n}`);
  await ok(o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" }));
  await ok(o.req("PATCH", `rooms/${roomId}/members/user/${g.id}`, { role: "guest" }));
  await ok(o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members", max: 10, maxPerOwner: 5 } }));
  return { o, m, p, g, roomId };
}

/** A person joins `roomId` through a fresh invite from `owner`. */
async function joinByInvite(owner: Person, roomId: string, who: Person) {
  const code = (await ok<{ code: string }>(owner.req("POST", `rooms/${roomId}/invites`, {}), 201)).code;
  await ok(who.req("POST", `invites/${code}/accept`));
}

const summaryOf = async (p: Person, roomId: string) =>
  ((await ok<RoomSummary[]>(p.req("GET", "rooms"))).find((r) => r.id === roomId))!;
const mcpJson = async <T>(key: string, tool: string, args: object = {}): Promise<T> => {
  const r = await mcpCall(app, key, tool, args);
  expect(r.isError, r.text).toBe(false);
  return JSON.parse(r.text) as T;
};

describe("PATCH /rooms/:id/about: the owner and mods set the description and welcome", () => {
  it("the owner and a mod may; a member, a guest, an agent and a DM are refused; text rules; the same values write nothing", async () => {
    const s = await scene();
    const room = await ok<Room>(s.o.req("PATCH", `rooms/${s.roomId}/about`, { description: "  Spring build planning  ", welcome: WELCOME }));
    expect(room).toMatchObject({ id: s.roomId, description: "Spring build planning", welcomeText: WELCOME });
    expect(room).not.toHaveProperty("welcome"); // the owner was here when it was set: it isn't waiting for them
    const byMod = await ok<Room>(s.m.req("PATCH", `rooms/${s.roomId}/about`, { description: "Spring build, phase 2" }));
    expect(byMod).toMatchObject({ description: "Spring build, phase 2", welcomeText: WELCOME });

    await refused(s.p.req("PATCH", `rooms/${s.roomId}/about`, { description: "mine now" }), 403, ABOUT_MODS_ONLY);
    await refused(s.g.req("PATCH", `rooms/${s.roomId}/about`, { welcome: "hi" }), 403, ABOUT_MODS_ONLY);
    const a = await agentAt(app, s.o, s.roomId, { scope: "full" });
    const agentTry = await bearer(a.key, "PATCH", `rooms/${s.roomId}/about`, { description: "agent text" });
    expect(agentTry.statusCode, agentTry.body).toBe(403); // people only: the auth hook's default deny
    const x = await person(app, `Outsider ${n}`);
    await refused(x.req("PATCH", `rooms/${s.roomId}/about`, { description: "x" }), 404, "Room not found");

    const dm = await ok<Room>(s.o.req("POST", "dms", { userId: s.p.id }), 201);
    await refused(s.o.req("PATCH", `rooms/${dm.id}/about`, { welcome: "hello" }), 403, DM_NO_ABOUT);

    await refused(s.o.req("PATCH", `rooms/${s.roomId}/about`, {}), 400, ABOUT_EMPTY);
    await refused(s.o.req("PATCH", `rooms/${s.roomId}/about`, { description: "x".repeat(ROOM_DESCRIPTION_MAX + 1) }), 400, ROOM_DESCRIPTION_LONG);
    await refused(s.o.req("PATCH", `rooms/${s.roomId}/about`, { welcome: "x".repeat(ROOM_WELCOME_MAX + 1) }), 400, ROOM_WELCOME_LONG);
    await ok(s.o.req("PATCH", `rooms/${s.roomId}/about`, { welcome: ` ${"y".repeat(ROOM_WELCOME_MAX)} ` })); // trimmed, then counted
    const bad = await s.o.req("PATCH", `rooms/${s.roomId}/about`, { welcom: "typo" });
    expect(bad.statusCode, bad.body).toBe(400);
    expect(bad.json().error).toMatch(/Unknown field: welcom/);

    const audits = async () => (await db.select().from(auditLog).where(and(eq(auditLog.roomId, s.roomId), eq(auditLog.action, "room.about")))).length;
    const before = await audits();
    await ok(s.o.req("PATCH", `rooms/${s.roomId}/about`, { description: "Spring build, phase 2" })); // the same value
    expect(await audits()).toBe(before);
    for (const row of await db.select().from(auditLog).where(eq(auditLog.action, "room.about"))) expect(row.target).toBe(`room:${row.roomId}`);

    // "" and null clear.
    const cleared = await ok<Room>(s.o.req("PATCH", `rooms/${s.roomId}/about`, { description: "", welcome: null }));
    expect(cleared).not.toHaveProperty("description");
    expect(cleared).not.toHaveProperty("welcomeText");
  });

  it("the description reaches every room read: GET /rooms, GET /rooms/:id, and an agent's list_rooms; welcomeText only to the owner and mods", async () => {
    const s = await scene();
    await ok(s.o.req("PATCH", `rooms/${s.roomId}/about`, { description: "What this room is for", welcome: WELCOME }));
    expect(await summaryOf(s.p, s.roomId)).toMatchObject({ description: "What this room is for" });
    const asMember = await ok<Room>(s.p.req("GET", `rooms/${s.roomId}`));
    expect(asMember.description).toBe("What this room is for");
    expect(asMember).not.toHaveProperty("welcomeText");
    expect(await ok<Room>(s.m.req("GET", `rooms/${s.roomId}`))).toMatchObject({ welcomeText: WELCOME });
    const a = await agentAt(app, s.o, s.roomId);
    const listed = await mcpJson<{ rooms: RoomSummary[] }>(a.key, "list_rooms");
    expect(listed.rooms.find((r) => r.id === s.roomId)).toMatchObject({ description: "What this room is for" });
  });
});

describe("the welcome: once to each member who joins after it was set", () => {
  it("members already in the room never get it; a person who joins later sees it on every room read until the page says it drew it", async () => {
    const s = await scene();
    await ok(s.o.req("PATCH", `rooms/${s.roomId}/about`, { welcome: WELCOME }));
    for (const who of [s.o, s.m, s.p, s.g]) {
      expect(await summaryOf(who, s.roomId)).not.toHaveProperty("welcome");
      expect(await ok<Room>(who.req("GET", `rooms/${s.roomId}`))).not.toHaveProperty("welcome");
    }
    const late = await person(app, `Late ${n}`);
    await joinByInvite(s.o, s.roomId, late);
    expect(await summaryOf(late, s.roomId)).toMatchObject({ welcome: WELCOME });
    expect(await ok<Room>(late.req("GET", `rooms/${s.roomId}`))).toMatchObject({ welcome: WELCOME });
    // A person's message page never carries it (their welcome is the page's note) and reading doesn't use it up.
    const page = await ok<MessagePage>(late.req("GET", `rooms/${s.roomId}/messages`));
    expect(page).not.toHaveProperty("welcome");
    expect(page).not.toHaveProperty("beforeYouJoined");
    expect(await ok<Room>(late.req("GET", `rooms/${s.roomId}`))).toMatchObject({ welcome: WELCOME });
    await ok(late.req("POST", `rooms/${s.roomId}/welcome/seen`), 204);
    expect(await ok<Room>(late.req("GET", `rooms/${s.roomId}`))).not.toHaveProperty("welcome");
    expect(await summaryOf(late, s.roomId)).not.toHaveProperty("welcome");
    await ok(late.req("POST", `rooms/${s.roomId}/welcome/seen`), 204); // the same answer twice
    const x = await person(app, `Outsider ${n}`);
    await refused(x.req("POST", `rooms/${s.roomId}/welcome/seen`), 404, "Room not found");

    // An edit of a welcome that exists changes nothing for those who had it, and a joiner who hasn't opened the room
    // yet gets the newer text.
    const later = await person(app, `Later ${n}`);
    await joinByInvite(s.o, s.roomId, later);
    await ok(s.m.req("PATCH", `rooms/${s.roomId}/about`, { welcome: `${WELCOME} (v2)` }));
    expect(await ok<Room>(late.req("GET", `rooms/${s.roomId}`))).not.toHaveProperty("welcome");
    expect(await ok<Room>(later.req("GET", `rooms/${s.roomId}`))).toMatchObject({ welcome: `${WELCOME} (v2)` });
  });

  it("an agent added later: list_rooms shows it until its first read_messages, which carries it once; whatever its scope", async () => {
    const s = await scene();
    await ok(s.p.req("POST", `rooms/${s.roomId}/messages`, { body: "an old message" }), 201);
    await ok(s.o.req("PATCH", `rooms/${s.roomId}/about`, { welcome: WELCOME }));
    const a = await agentAt(app, s.o, s.roomId, { scope: "mentions" }); // the narrowest scope: the welcome is not a message
    const before = await mcpJson<{ rooms: RoomSummary[] }>(a.key, "list_rooms");
    expect(before.rooms.find((r) => r.id === s.roomId)).toMatchObject({ welcome: WELCOME });
    expect(await mcpJson<{ rooms: RoomSummary[] }>(a.key, "list_rooms")).toEqual(before); // listing doesn't use it up
    const first = await mcpJson<MessagePage>(a.key, "read_messages", { roomId: s.roomId });
    expect(first.welcome).toBe(WELCOME);
    expect(first.messages).toEqual([]);
    const second = await mcpJson<MessagePage>(a.key, "read_messages", { roomId: s.roomId });
    expect(second).not.toHaveProperty("welcome");
    expect((await mcpJson<{ rooms: RoomSummary[] }>(a.key, "list_rooms")).rooms.find((r) => r.id === s.roomId)).not.toHaveProperty("welcome");
    // REST is the same door: a second agent's first GET /rooms/:id/messages carries it, the wait then doesn't.
    const b = await agentAt(app, s.o, s.roomId, { scope: "full" });
    expect((await bearer(b.key, "GET", `rooms/${s.roomId}/messages`)).json()).toMatchObject({ welcome: WELCOME });
    const wait = (await bearer(b.key, "GET", "messages/wait")).json() as WaitResult;
    expect(wait).not.toHaveProperty("welcomes");
  });

  it("an agent added later that only waits: its first wait (the head answer) carries `welcomes`, once; then read_messages doesn't", async () => {
    const s = await scene();
    await ok(s.o.req("PATCH", `rooms/${s.roomId}/about`, { welcome: WELCOME }));
    const other = await roomWith(s.o, [], `no welcome ${n}`);
    const a = await agentAt(app, s.o, s.roomId);
    await ok(s.o.req("POST", `rooms/${other}/agents`, { agentId: a.agent.id }), 201);
    const head = await mcpJson<WaitResult>(a.key, "wait_for_messages", {});
    expect(head.head).toBe(true);
    expect(head.welcomes).toEqual([{ roomId: s.roomId, roomName: `start-here ${n}`, welcome: WELCOME, yourGrant: expect.any(String) }]); // Beta card #51
    const again = await mcpJson<WaitResult>(a.key, "wait_for_messages", { cursor: head.cursor, timeoutSec: 0 });
    expect(again).not.toHaveProperty("welcomes");
    expect(await mcpJson<MessagePage>(a.key, "read_messages", { roomId: s.roomId })).not.toHaveProperty("welcome");

    // A wait narrowed to other rooms doesn't take it; one with a cursor that answers on its timeout does.
    const b = await agentAt(app, s.o, s.roomId);
    await ok(s.o.req("POST", `rooms/${other}/agents`, { agentId: b.agent.id }), 201);
    const narrow = (await bearer(b.key, "GET", `messages/wait?roomIds=${other}`)).json() as WaitResult;
    expect(narrow).not.toHaveProperty("welcomes");
    const timedOut = (await bearer(b.key, "GET", "messages/wait?cursor=0&timeout=0")).json() as WaitResult;
    expect(timedOut.welcomes?.map((w) => w.roomId)).toEqual([s.roomId]);
  });

  it("two first reads at the same instant hand the welcome out once between them", async () => {
    const s = await scene();
    await ok(s.o.req("PATCH", `rooms/${s.roomId}/about`, { welcome: WELCOME }));
    const a = await agentAt(app, s.o, s.roomId);
    const pages = await Promise.all([
      mcpJson<MessagePage>(a.key, "read_messages", { roomId: s.roomId }),
      bearer(a.key, "GET", `rooms/${s.roomId}/messages`).then((r) => r.json() as MessagePage),
      mcpJson<WaitResult>(a.key, "wait_for_messages", {}),
    ]);
    const given = pages.filter((p) => ("welcome" in p && p.welcome) || ("welcomes" in p && p.welcomes?.length));
    expect(given).toHaveLength(1);
  });

  it("setting a welcome where there was none is for later joiners only; clearing and setting again starts over", async () => {
    const s = await scene();
    await ok(s.o.req("PATCH", `rooms/${s.roomId}/about`, { welcome: WELCOME }));
    const late = await person(app, `Late ${n}`);
    await joinByInvite(s.o, s.roomId, late); // waiting for them
    await ok(s.o.req("PATCH", `rooms/${s.roomId}/about`, { welcome: null }));
    expect(await ok<Room>(late.req("GET", `rooms/${s.roomId}`))).not.toHaveProperty("welcome");
    await ok(s.o.req("PATCH", `rooms/${s.roomId}/about`, { welcome: "A new welcome" }));
    // They were in the room when this one was set: it is not theirs (decision (a), rooms/about.ts).
    expect(await ok<Room>(late.req("GET", `rooms/${s.roomId}`))).not.toHaveProperty("welcome");
    const [row] = await db.select().from(roomMembers)
      .where(and(eq(roomMembers.roomId, s.roomId), eq(roomMembers.memberType, "user"), eq(roomMembers.memberId, late.id)));
    expect(row.welcomeSeenAt).toBeInstanceOf(Date);
  });

  it("a room delete and restore keep who has had it (the parked rows carry welcome_seen_at)", async () => {
    const s = await scene();
    await ok(s.o.req("PATCH", `rooms/${s.roomId}/about`, { welcome: WELCOME }));
    const seen = await person(app, `Seen ${n}`);
    const unseen = await person(app, `Unseen ${n}`);
    await joinByInvite(s.o, s.roomId, seen);
    await joinByInvite(s.o, s.roomId, unseen);
    await ok(seen.req("POST", `rooms/${s.roomId}/welcome/seen`), 204);
    const name = (await ok<Room>(s.o.req("GET", `rooms/${s.roomId}`))).name;
    await ok(s.o.req("DELETE", `rooms/${s.roomId}`, { confirmName: name }), 204);
    await ok(s.o.req("POST", `rooms/${s.roomId}/restore`));
    expect(await ok<Room>(seen.req("GET", `rooms/${s.roomId}`))).not.toHaveProperty("welcome");
    expect(await ok<Room>(unseen.req("GET", `rooms/${s.roomId}`))).toMatchObject({ welcome: WELCOME });
  });
});

describe("before you joined: one line when an agent's scope hides what came earlier", () => {
  it("messages: a count of the earlier ones its scope hides (deleted ones and its own not counted); none for full or for people", async () => {
    const s = await scene();
    const said = [];
    for (const body of ["one", "two", "three"]) said.push((await ok<{ id: string }>(s.p.req("POST", `rooms/${s.roomId}/messages`, { body }), 201)).id);
    await ok(s.p.req("DELETE", `messages/${said[0]}`), 204);
    await sleep(5); // a later millisecond: the scope compares join time at millisecond precision
    const narrow = await agentAt(app, s.o, s.roomId); // since_join, the default
    const wide = await agentAt(app, s.o, s.roomId, { scope: "full" });
    await sleep(5);
    await ok(s.p.req("POST", `rooms/${s.roomId}/messages`, { body: "after they joined" }), 201);

    const page = await mcpJson<MessagePage>(narrow.key, "read_messages", { roomId: s.roomId });
    expect(page.messages.map((m) => m.body)).toEqual(["after they joined"]);
    const joinedAt = (await mcpJson<{ rooms: RoomSummary[] }>(narrow.key, "list_rooms")).rooms.find((r) => r.id === s.roomId)!.myGrant!.joinedAt;
    expect(page.beforeYouJoined).toBe(
      `2 messages in this room were posted before you joined (${joinedAt}); your read scope (since_join) hides them. Only the room's owner can let you read them.`,
    );
    expect(page.beforeYouJoined).not.toMatch(/two|three/); // a count, never the messages
    // Every page says it (REST too), not only the first.
    expect(((await bearer(narrow.key, "GET", `rooms/${s.roomId}/messages`)).json() as MessagePage).beforeYouJoined).toBe(page.beforeYouJoined);
    expect(await mcpJson<MessagePage>(wide.key, "read_messages", { roomId: s.roomId })).not.toHaveProperty("beforeYouJoined");
    expect(await ok<MessagePage>(s.o.req("GET", `rooms/${s.roomId}/messages`))).not.toHaveProperty("beforeYouJoined");

    // One earlier message: the singular. And in a room with nothing before the join, no line at all.
    const t = await scene();
    await ok(t.p.req("POST", `rooms/${t.roomId}/messages`, { body: "just one" }), 201);
    await sleep(5);
    const solo = await agentAt(app, t.o, t.roomId, { scope: "mentions" });
    expect((await mcpJson<MessagePage>(solo.key, "read_messages", { roomId: t.roomId })).beforeYouJoined)
      .toMatch(/^1 message in this room was posted before you joined \(.+\); your read scope \(mentions\) hides it\. Only the room's owner can let you read it\.$/);
    const empty = await scene();
    const fresh = await agentAt(app, empty.o, empty.roomId);
    expect(await mcpJson<MessagePage>(fresh.key, "read_messages", { roomId: empty.roomId })).not.toHaveProperty("beforeYouJoined");
  });

  it("boards: get_board counts the live cards made before the join its scope hides, and says what any other gap is", async () => {
    const s = await scene();
    const board = await ok<BoardView>(s.o.req("POST", `rooms/${s.roomId}/boards`, { name: "Plan" }), 201);
    const made = [];
    for (const title of ["Pour footings", "Frame walls", "Order windows"]) {
      made.push(await ok<{ id: string }>(s.o.req("POST", `boards/${board.board.id}/cards`, { title }), 201));
    }
    await ok(s.o.req("POST", `cards/${made[2].id}/archive`)); // archived: not on the board for anyone, not counted
    await sleep(5);
    const narrow = await agentAt(app, s.o, s.roomId);
    // Another owner's: a `mentions` restriction on one of an owner's agents binds that owner's others (rule F).
    const mentions = await agentAt(app, s.m, s.roomId, { scope: "mentions" });
    const wide = await agentAt(app, s.p, s.roomId, { scope: "full" }, s.o);
    await sleep(5);
    await ok(s.o.req("POST", `boards/${board.board.id}/cards`, { title: "After they joined" }), 201);

    const seen = await mcpJson<BoardView>(narrow.key, "get_board", { boardId: board.board.id });
    expect(seen.cards.map((c) => c.title)).toEqual(["After they joined"]);
    expect(seen.beforeYouJoined).toMatch(
      /^2 live cards on this board were made before you joined \(.+\); your read scope \(since_join\) hides them\. Any other gap in the card numbers is an archived card\.$/,
    );
    expect(seen.beforeYouJoined).not.toMatch(/Pour|Frame|#1|#2/);
    expect((await mcpJson<BoardView>(mentions.key, "get_board", { boardId: board.board.id })).beforeYouJoined)
      .toMatch(/your read scope \(mentions\) hides them\. Any other gap in the card numbers is an archived card or a card not addressed to you\.$/);
    expect(await mcpJson<BoardView>(wide.key, "get_board", { boardId: board.board.id })).not.toHaveProperty("beforeYouJoined");
    expect(await ok<BoardView>(s.o.req("GET", `boards/${board.board.id}`))).not.toHaveProperty("beforeYouJoined");
  });
});

describe("what docs/AGENTS.md promises", () => {
  const page = readFileSync(fileURLToPath(new URL("../../../../docs/AGENTS.md", import.meta.url)), "utf8").replace(/\s+/g, " ");
  it("says where the description and welcome come from, that the welcome comes once, and what beforeYouJoined is", () => {
    expect(page).toContain("## When you join a room");
    expect(page).toContain("`list_rooms` gives each room's `description`");
    expect(page).toContain("The welcome is handed to you once: in the answer of your first `read_messages` in that room after you joined (`welcome`), or of your first `wait_for_messages` that covers it (`welcomes`: `roomId`, `roomName`, `welcome`)");
    expect(page).toContain("It is stored text, not a message, so your read scope never hides it.");
    expect(page).toContain("carries `beforeYouJoined`, one line saying how many of the room's messages were posted before you joined");
    expect(page).toContain("You can't set a room's description or welcome: only its owner and mods do");
  });
});
