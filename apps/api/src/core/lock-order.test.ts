// What: every transaction that contends for a room's rows takes its locks in THE order written at the top of
// core/common.ts: the room row first (lockRoom / lockRooms FOR UPDATE, or FOR KEY SHARE in postMessage), then agent
// rows, then room_agent_state and room_members rows. Checked from the SQL each service actually sends (drizzle's query
// logger on a PGlite database), one service call at a time.
// Why (verifier finding, MEDIUM, 2026-12-02): postMessage read mentioned members FOR SHARE before anything locked the
// room, then inserted the message (a FOR KEY SHARE on the room through the FK) and agent notifications (a FOR KEY SHARE
// on the agent). removeRoomAgent, updateRoomAgent and leaveRoom lock the room FOR UPDATE and then delete or update
// member rows; deleteAgent locked the agent FOR UPDATE and then deleted member rows. On real Postgres each pair can wait
// on each other: a deadlock (40P01, a 500). PGlite runs one transaction at a time, so no test can show the deadlock
// itself; this test pins the order that rules it out. changeRole updated two member rows with no room lock (the same
// cycle against a post that mentions both people).
// How to tell it works: `npm test -w apps/api`; with the fix reverted, postMessage, deleteAgent and changeRole fail here.
// Integration with main (2026-12-02, verifier): claimName's name_keys rows too (two renames onto each other's old
// names): one SELECT ... ORDER BY key FOR UPDATE of old and new key before any delete or insert; with the lock
// removed, the claimName tests here fail.
// PHASE3-SPEC B2a (2026-12-02): board writes rank their board row as step 3b (rank 4): after the room, and nothing of
// steps 1-3 after it. B3a (2026-12-03): card writes take the same board lock, a person's and an agent's alike.
// B4a (2026-12-03): so does a card move (boards/cards.ts moveCard).
// B5 (2026-12-03): assign and unassign take the same board lock, with an assigned agent's row FOR KEY SHARE before it
// (step 2); and every transaction that takes a member out of a room (leave, remove, block, policy off, agent delete)
// ends with boards/release.ts releaseSeat, whose board locks (one statement, ascending id) come after everything else.
// B6 (2026-12-03): a card comment's post, edit and delete take the same board lock (boards/comments.ts); a post takes
// the agents it may notify (those it names, and the card's agent assignees) FOR KEY SHARE before it, in id order.
// Followers (2026-12-03): also the card's agent maker and the agents with a comment on it that is not removed.
// D1b (2026-12-03): doc writes rank their docs row as step 3c (rank 5): the room first (KEY SHARE; a create and a
// restore NO KEY UPDATE), the docs row FOR UPDATE (or the store's seq UPDATE) after it, and nothing of steps 1-3 after.
// UPLOADS-SPEC F1c (2026-12-03): an upload's start takes the room FOR KEY SHARE, then the files quota lock (an advisory
// lock, FILES_QUOTA_LOCK), then its sums, then its insert; with the lock call deleted, its case fails.
// TABLETOP-SPEC T1a (2026-12-03): a roll is postSystemLine's order inside its own transaction (lockLineParties, then
// insertSystemLine), with its audit row after the insert.
// What makes it stale: a new transaction that touches member, agent-standing or agent rows (add it below), or a lock
// helper renamed (the SQL patterns below are drizzle's: `for update`, `for key share`, `delete from "room_members"`).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { fileURLToPath } from "node:url";
import type { Actor } from "@commons/shared";
import { schema, type Db } from "../db/index.js";
import { buildApp } from "../app.js";
import { InProcessBus } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { deleteMessage, postMessage, setReaction, editMessage } from "../chat/service.js";
import { deleteAgent } from "../agents/service.js";
import { addAgentToRoom, removeRoomAgent, updateRoomAgent, updateRoomSettings } from "../rooms/agents.js";
import { changeRole, createInvite, leaveRoom } from "../rooms/service.js";
import { AgentLimits } from "./limits.js";
import { deleteRoom, restoreRoom } from "../rooms/delete.js";
import { joinPublicRoom, setRoomVisibility } from "../rooms/public.js";
import { mintSiteInvite } from "../beta/site-invites.js";
import { hideMessage, postSystemLine } from "../chat/system-lines.js";
import { rollDice } from "../tabletop/dice.js";
import {
  createBoard, createColumn, deleteColumn, getBoard, listBoards, moveColumn, updateBoard, updateColumn,
} from "../boards/service.js";
import { archiveCard, createCard, listCards, moveCard, restoreCard, updateCard } from "../boards/cards.js";
import { assignCard, unassignCard } from "../boards/assignees.js";
import { createComment, deleteComment, editComment } from "../boards/comments.js";
import { DocStore } from "../docs/store.js";
import { createDoc, deleteDoc, putDocText, restoreDoc, updateDoc } from "../docs/service.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FILES_QUOTA_LOCK } from "../chat/service.js";
import { FilesRuntime, HALF_USED_DISK } from "../files/runtime.js";
import { LocalDiskStore } from "../files/local-store.js";
import { startUpload } from "../files/uploads.js";

const log: string[] = [];
let client: PGlite;
let db: Db;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();
const ctx = () => ({ db, bus });

beforeAll(async () => {
  client = new PGlite();
  const d = drizzle(client, { schema, logger: { logQuery: (q: string) => void log.push(q) } });
  await migrate(d, { migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)) });
  db = d as unknown as Db;
  app = buildApp({ db, bus, badKeyLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await client?.close();
});

type Lock = { rank: number; sql: string; full: string };

/** The statements of one call that lock or change a room, agent, agent-standing or member row, ranked by the order. */
function locks(statements: string[]): Lock[] {
  const out: Lock[] = [];
  for (const raw of statements) {
    const q = raw.replace(/\s+/g, " ").toLowerCase();
    const locking = / for (update|no key update|share|key share)\b/.test(q);
    let rank = -1;
    if (locking && /from "rooms"/.test(q)) rank = 0;
    else if ((locking && /from "agents"/.test(q)) || /^update "agents"/.test(q)) rank = 1;
    else if ((locking && /from "room_agent_state"/.test(q)) || /^(update|insert into) "room_agent_state"/.test(q)) rank = 2;
    else if ((locking && /from "room_members"/.test(q)) || /^(update|delete from) "room_members"/.test(q)) rank = 3;
    // PHASE3-SPEC B2a: step 3b, the board lock (a boards row FOR UPDATE) and the rev bump it guards.
    else if ((locking && /from "boards"/.test(q)) || /^update "boards"/.test(q)) rank = 4;
    // PHASE3-SPEC D1b: step 3c, a docs row (FOR UPDATE, FOR SHARE, or the store's seq UPDATE).
    else if ((locking && /from "docs"/.test(q)) || /^update "docs"/.test(q)) rank = 5;
    if (rank >= 0) out.push({ rank, sql: q.slice(0, 120), full: q });
  }
  return out;
}

/** Runs `f`, then checks THE order: a room lock before anything else ranked, and no agent lock after a member lock. */
async function inOrder(name: string, f: () => Promise<unknown>) {
  log.length = 0;
  await f();
  const got = locks(log);
  expect(got.length, `${name}: takes no ranked lock at all`).toBeGreaterThan(0);
  expect(got[0].rank, `${name}: first ranked statement is not a room lock: ${got[0].sql}`).toBe(0);
  const firstMember = got.findIndex((l) => l.rank === 3);
  if (firstMember >= 0) {
    const lateAgent = got.slice(firstMember).find((l) => l.rank === 1);
    expect(lateAgent, `${name}: agent row locked after a member row`).toBeUndefined();
  }
  // B2a: nothing of steps 1-3 after the board lock (step 3b).
  const firstBoard = got.findIndex((l) => l.rank === 4);
  if (firstBoard >= 0) {
    const late = got.slice(firstBoard).find((l) => l.rank < 4);
    expect(late, `${name}: a room, agent or member row locked after the board lock: ${late?.sql}`).toBeUndefined();
  }
  // D1b: nothing of steps 1-3 after a docs row lock (step 3c).
  const firstDoc = got.findIndex((l) => l.rank === 5);
  if (firstDoc >= 0) {
    const late = got.slice(firstDoc).find((l) => l.rank < 4);
    expect(late, `${name}: a room, agent or member row locked after a docs row: ${late?.sql}`).toBeUndefined();
  }
  return got;
}

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const me = (p: Person): Actor => ({ type: "user", id: p.id });

async function agentIn(owner: Person, roomId: string) {
  const res = await owner.req("POST", "agents", { name: unique("Bot") });
  expect(res.statusCode, res.body).toBe(201);
  const agentId = res.json().agent.id as string;
  await addAgentToRoom(ctx(), me(owner), roomId, agentId, {});
  return agentId;
}

/** Room owner O, member P (policy members, so P brings an agent). */
async function fixture() {
  const o = await person(app, unique("Owner"));
  const p = await person(app, unique("Member"));
  const roomId = await roomWith(o, [p], unique("room"));
  await updateRoomSettings(ctx(), me(o), roomId, { policy: "members" }, {});
  return { o, p, roomId };
}

describe("lock order (core/common.ts): room row first, then agent rows, then agent-standing and member rows", () => {
  it("postMessage mentioning a person and an agent by id", async () => {
    const { o, p, roomId } = await fixture();
    const agentId = await agentIn(p, roomId);
    const got = await inOrder("postMessage", () =>
      postMessage(ctx(), me(o), roomId, { body: "hello", mentions: [{ type: "agent", id: agentId }, { type: "user", id: p.id }] }, {}));
    expect(got.map((l) => l.rank)).toEqual([0, 1, 3]);
    expect(got[0].sql).toContain("for key share"); // posts don't block each other
    // A4b: the message-order lock (one advisory lock, 2 s lock_timeout) comes after every ranked lock and right before
    // the message insert, and the transaction's own lock_timeout is put back before anything else waits.
    const q = log.map((s) => s.replace(/\s+/g, " ").toLowerCase());
    const order = q.findIndex((s) => s.includes("pg_advisory_xact_lock"));
    const lastRanked = q.findIndex((s) => s === got[got.length - 1].full);
    const insert = q.findIndex((s) => s.startsWith(`insert into "messages"`));
    expect(order, "the message-order lock").toBeGreaterThan(lastRanked);
    expect(q[order - 1]).toContain("set_config('lock_timeout'");
    expect(q[order + 1]).toContain("set_config('lock_timeout'");
    expect(insert).toBe(order + 2);
  });

  it("postSystemLine naming a person and an agent: postMessage's order, then the message-order lock (PHASE3-SPEC B1)", async () => {
    const { o, p, roomId } = await fixture();
    const agentId = await agentIn(p, roomId);
    const full = { ...ctx(), names: { ready: true }, limits: new AgentLimits() } as never;
    const fail = { error: (o: object) => { throw new Error(`postSystemLine failed: ${JSON.stringify(o)}`); } };
    const got = await inOrder("postSystemLine", () => postSystemLine(full, {
      roomId, actor: me(o), system: { kind: "doc.created", docId: roomId },
      mentions: [{ type: "agent", id: agentId }, { type: "user", id: p.id }],
    }, fail));
    expect(got.map((l) => l.rank)).toEqual([0, 1, 3]);
    expect(got[0].sql).toContain("for key share");
    const q = log.map((s) => s.replace(/\s+/g, " ").toLowerCase());
    const order = q.findIndex((s) => s.includes("pg_advisory_xact_lock"));
    expect(order).toBeGreaterThan(q.findIndex((s) => s === got[got.length - 1].full));
    expect(q.findIndex((s) => s.startsWith(`insert into "messages"`))).toBe(order + 2);
    // Repair (2026-12-02): the actor's own member row is read too (it must be in the room); an agent actor naming no
    // one still takes room, agent, member rows in that order.
    const byAgent = await inOrder("postSystemLine (agent actor)", () => postSystemLine(full, {
      roomId, actor: { type: "agent", id: agentId }, system: { kind: "doc.edited", docId: roomId, count: 2 },
    }, fail));
    expect(byAgent.map((l) => l.rank)).toEqual([0, 1, 3]);
  });

  it("rollDice (TABLETOP-SPEC T1a): room KEY SHARE, the agent, the member rows, then the message-order lock and the insert, one transaction", async () => {
    const { o, p, roomId } = await fixture();
    const agentId = await agentIn(p, roomId);
    const full = { ...ctx(), names: { ready: true }, limits: new AgentLimits() } as never;
    for (const actor of [me(o), { type: "agent" as const, id: agentId }]) {
      const got = await inOrder(`rollDice (${actor.type})`, () => rollDice(full, actor, roomId, { dice: "2d6+1" }, {}));
      expect(got.map((l) => l.rank), actor.type).toEqual(actor.type === "agent" ? [0, 1, 3] : [0, 3]);
      expect(got[0].sql).toContain("for key share");
      const q = log.map((s) => s.replace(/\s+/g, " ").toLowerCase());
      // (drizzle's logger doesn't log BEGIN/COMMIT; that the line and its audit row land together or not at all is
      // tabletop/dice.test.ts "a failing insert".)
      const order = q.findIndex((s) => s.includes("pg_advisory_xact_lock"));
      const insert = q.findIndex((s) => s.startsWith(`insert into "messages"`));
      const auditRow = q.findIndex((s) => s.startsWith(`insert into "audit_log"`));
      expect(order).toBeGreaterThan(q.findIndex((s) => s === got[got.length - 1].full));
      expect(insert).toBe(order + 2);
      expect(auditRow, "the audit row after the insert").toBeGreaterThan(insert);
    }
  });

  it("hideMessage takes only the room FOR KEY SHARE, first (PHASE3-SPEC B1)", async () => {
    const { o, roomId } = await fixture();
    const full = { ...ctx(), names: { ready: true }, limits: new AgentLimits() } as never;
    const line = await postSystemLine(full, { roomId, actor: me(o), system: { kind: "board.created", boardId: roomId } });
    const got = await inOrder("hideMessage", () => hideMessage(full, me(o), line!.id, { reason: "not needed" }, {}));
    expect(got.map((l) => l.rank)).toEqual([0]);
    expect(got[0].sql).toContain("for key share");
  });

  it("deleteAgent (two rooms, ascending room id), removeRoomAgent, updateRoomAgent", async () => {
    const { o, p, roomId } = await fixture();
    const other = await roomWith(p, [], unique("second room"));
    const a = await agentIn(p, roomId);
    await addAgentToRoom(ctx(), me(p), other, a, {});
    const got = await inOrder("deleteAgent", () => deleteAgent(ctx(), me(p), a, {}));
    // Both rooms in one statement, in ascending id (lockRooms), before the agent row.
    const roomLocks = got.filter((l) => l.rank === 0);
    expect(roomLocks.length).toBe(1);
    expect(roomLocks[0].full).toContain(`"rooms"."id" in ($1, $2)`);
    expect(roomLocks[0].full).toContain(`order by "rooms"."id" asc for update`);
    const b = await agentIn(p, roomId);
    await inOrder("updateRoomAgent", () => updateRoomAgent(ctx(), me(o), roomId, b, { post: false }, {}));
    await inOrder("removeRoomAgent", () => removeRoomAgent(ctx(), me(o), roomId, b, {}));
  });

  it("leaveRoom (a person taking an agent along) and changeRole (owner hand-off: two member rows)", async () => {
    const { o, p, roomId } = await fixture();
    await agentIn(p, roomId);
    await inOrder("changeRole", () => changeRole(ctx(), me(o), roomId, me(p), "owner", {}));
    await inOrder("leaveRoom", () => leaveRoom(ctx(), me(o), roomId, {}));
  });

  it("room delete (moves every member row aside) and restore (agent rows FOR SHARE, then the member rows back)", async () => {
    const { o, p, roomId } = await fixture();
    await agentIn(p, roomId);
    const name = (await o.req("GET", `rooms/${roomId}`)).json().name as string;
    const at = new Date();
    const del = await inOrder("deleteRoom", () => deleteRoom(ctx() as never, me(o), roomId, { confirmName: name }, {}, at));
    expect(del.map((l) => l.rank)).toEqual([0, 3]);
    const back = await inOrder("restoreRoom", () => restoreRoom(ctx() as never, me(o), roomId, {}, at));
    expect(back.map((l) => l.rank)).toEqual([0, 1]);
  });

  it("edit, react, delete-message and create-invite take only the room FOR KEY SHARE, first (room delete repair)", async () => {
    // Repair (2026-12-02, verifier): they took no room lock, so a room delete committing after their membership check
    // let them write into the deleted room. Now the room row FOR KEY SHARE (shareRoom) comes first and nothing else
    // ranked: they never wait on a member or agent row, and posts and these never block each other.
    const { o, roomId } = await fixture();
    const msg = await postMessage(ctx(), me(o), roomId, { body: "hi" }, {});
    const full = () => ({ ...ctx(), names: { ready: true }, limits: new AgentLimits() }) as never;
    for (const [name, call] of [
      ["editMessage", () => editMessage(ctx(), me(o), msg.id, { body: "hi there" }, {})],
      ["setReaction", () => setReaction(ctx(), me(o), msg.id, "👍", true, {})],
      ["deleteMessage", () => deleteMessage(full(), me(o), msg.id, {})],
      ["createInvite", () => createInvite(full(), me(o), roomId, {}, {})],
    ] as const) {
      const got = await inOrder(name, call);
      expect(got.map((l) => l.rank), name).toEqual([0]);
      expect(got[0].sql, name).toContain("for key share");
    }
  });

  it("board writes (PHASE3-SPEC B2a): the room first, then the board row FOR UPDATE, then nothing ranked but its rev", async () => {
    const { o, roomId } = await fixture();
    const full = () => ({ ...ctx(), names: { ready: true }, limits: new AgentLimits() }) as never;
    const fail = { error: (x: object) => { throw new Error(`line failed: ${JSON.stringify(x)}`); } };
    // A create holds the room FOR NO KEY UPDATE (creates queue; posts' KEY SHARE does not wait), then posts its line in
    // its own transaction afterwards (KEY SHARE, the actor's member row).
    log.length = 0;
    const made = await inOrder("createBoard", () => createBoard(full(), me(o), roomId, { name: unique("Lock Board") }, {}, fail));
    expect(made[0].sql).toContain("for no key update");
    expect(made.map((l) => l.rank)).toEqual([0, 0, 3]);
    const view = await getBoard(full(), me(o), (await listBoards(full(), me(o), roomId))[0].id);
    const [todo, doing, done] = view.columns;
    for (const [name, call] of [
      ["updateBoard", () => updateBoard(full(), me(o), view.board.id, { name: unique("Renamed") }, {})],
      ["createColumn", () => createColumn(full(), me(o), view.board.id, { name: "Extra", before: todo.id }, {})],
      ["updateColumn", () => updateColumn(full(), me(o), doing.id, { done: true }, {})],
      ["moveColumn", () => moveColumn(full(), me(o), todo.id, { after: done.id }, {})],
      ["deleteColumn", () => deleteColumn(full(), me(o), doing.id, {}, {})],
    ] as const) {
      const got = await inOrder(name, call);
      expect(got.map((l) => l.rank), name).toEqual([0, 4, 4]); // room, the board FOR UPDATE, the rev bump
      expect(got[0].sql, name).toContain("for key share");
      expect(got[1].full, name).toMatch(/from "boards" .* for update$/);
    }
    // A restore counts live boards, so it queues on the room as a create does.
    await updateBoard(full(), me(o), view.board.id, { archived: true }, {});
    const restore = await inOrder("restore", () => updateBoard(full(), me(o), view.board.id, { archived: false }, {}));
    expect(restore[0].sql).toContain("for no key update");
  });

  it("card writes (PHASE3-SPEC B3a): the room first, then the board row FOR UPDATE, then nothing ranked but its rev", async () => {
    const { o, p, roomId } = await fixture();
    // The lines (card.created, card.archived) post in their own transaction after the write commits, as B2a's
    // board.created does (postSystemLine's order has its own test above); the room's line window at 0 drops them here,
    // so each call below shows its write's one transaction.
    const quiet = () => ({ ...ctx(), names: { ready: true }, limits: new AgentLimits({ overrides: { "board.lines.room": 0 } }) }) as never;
    const board = await createBoard(quiet(), me(o), roomId, { name: unique("Card Lock Board") }, {});
    const agentId = await agentIn(p, roomId);
    const bot = { type: "agent" as const, id: agentId };
    for (const actor of [me(o), bot]) {
      const made = await inOrder("createCard", () => createCard(quiet(), actor, board.board.id, { title: unique("Locked") }, {}));
      expect(made.map((l) => l.rank), "createCard").toEqual([0, 4, 4]); // room KEY SHARE, the board FOR UPDATE, rev and number
      expect(made[0].sql).toContain("for key share");
      expect(made[1].full).toMatch(/from "boards" .* for update$/);
      const card = (await listCards(quiet(), actor, board.board.id)).cards[0];
      for (const [name, call] of [
        ["updateCard", () => updateCard(quiet(), actor, card.id, { version: card.version, body: unique("words") }, {})],
        // B4a: a move to another column and back.
        ["moveCard", () => moveCard(quiet(), actor, card.id, { columnId: board.columns[1].id }, {})],
        ["moveCard back", () => moveCard(quiet(), actor, card.id, { columnId: board.columns[0].id }, {})],
        ["archiveCard", () => archiveCard(quiet(), actor, card.id, {})],
        ["restoreCard", () => restoreCard(quiet(), actor, card.id, {})],
      ] as const) {
        const got = await inOrder(name, call);
        expect(got.map((l) => l.rank), name).toEqual([0, 4, 4]);
        expect(got[1].full, name).toMatch(/from "boards" .* for update$/);
      }
    }
  });

  it("assignments (PHASE3-SPEC B5): the room, an assigned agent's row FOR KEY SHARE, then the board FOR UPDATE and its rev", async () => {
    const { o, p, roomId } = await fixture();
    const quiet = () => ({ ...ctx(), names: { ready: true }, limits: new AgentLimits({ overrides: { "board.lines.room": 0 } }) }) as never;
    const board = await createBoard(quiet(), me(o), roomId, { name: unique("Assign Lock Board") }, {});
    const agentId = await agentIn(p, roomId);
    const bot = { type: "agent" as const, id: agentId };
    const card = await createCard(quiet(), me(o), board.board.id, { title: unique("Handed") }, {});
    // An assignment posts its room line in a transaction of its own after the write commits (postSystemLine's order
    // has its own test above), so the write's transaction is what the log holds up to its audit row.
    const write = async (name: string, f: () => Promise<unknown>) => {
      log.length = 0;
      await f();
      const end = log.findIndex((q) => /insert into "audit_log"/i.test(q));
      expect(end, `${name}: wrote an audit row`).toBeGreaterThan(0);
      return locks(log.slice(0, end + 1));
    };
    // A person assigns a person: nothing of step 2.
    let got = await write("assign a person", () => assignCard(quiet(), me(o), card.id, "user", p.id, {}));
    expect(got.map((l) => l.rank)).toEqual([0, 4, 4]);
    expect(got[0].sql).toContain("for key share");
    expect(got[1].full).toMatch(/from "boards" .* for update$/);
    // A person assigns an agent: the agent's row FOR KEY SHARE after the room and before the board, so the lock its
    // notification's foreign key takes is already held when the board is locked.
    got = await write("assign an agent", () => assignCard(quiet(), me(o), card.id, "agent", agentId, {}));
    expect(got.map((l) => l.rank)).toEqual([0, 1, 4, 4]);
    expect(got[1].full).toMatch(/from "agents" .* for key share$/);
    expect(log.some((q) => /insert into "notifications"/i.test(q))).toBe(true);
    for (const [name, call] of [
      ["unassign an agent", () => unassignCard(quiet(), me(o), card.id, "agent", agentId, {})],
      ["unassign a person", () => unassignCard(quiet(), me(o), card.id, "user", p.id, {})],
    ] as const) {
      got = await write(name, call);
      expect(got.map((l) => l.rank), name).toEqual([0, 4, 4]);
    }
    // An agent takes the card and lets it go: the same chain (its own row is the agent row).
    got = await write("an agent takes a card", () => assignCard(quiet(), bot, card.id, "agent", agentId, {}));
    expect(got.map((l) => l.rank)).toEqual([0, 1, 4, 4]);
    got = await write("an agent lets a card go", () => unassignCard(quiet(), bot, card.id, "agent", agentId, {}));
    expect(got.map((l) => l.rank)).toEqual([0, 4, 4]);
  });

  it("comments (PHASE3-SPEC B6): the room, the agents a post may notify FOR KEY SHARE in id order, then the board FOR UPDATE and its rev", async () => {
    const { o, p, roomId } = await fixture();
    const quiet = () => ({ ...ctx(), names: { ready: true }, limits: new AgentLimits({ overrides: { "board.lines.room": 0 } }) }) as never;
    const board = await createBoard(quiet(), me(o), roomId, { name: unique("Comment Lock Board") }, {});
    const named = await agentIn(p, roomId);
    const holder = await agentIn(o, roomId);
    const card = await createCard(quiet(), me(o), board.board.id, { title: unique("Talked about") }, {});
    await assignCard(quiet(), me(o), card.id, "agent", holder, {});
    /** The write's one transaction: everything up to its audit row. */
    const write = async <T>(name: string, f: () => Promise<T>) => {
      log.length = 0;
      const out = await f();
      const end = log.findIndex((q) => /insert into "audit_log"/i.test(q));
      expect(end, `${name}: wrote an audit row`).toBeGreaterThan(0);
      const got = locks(log.slice(0, end + 1));
      expect(got[0].rank, `${name}: the room first`).toBe(0);
      expect(got[0].sql, name).toContain("for key share");
      const firstBoard = got.findIndex((l) => l.rank === 4);
      expect(got.slice(firstBoard).every((l) => l.rank === 4), `${name}: nothing of steps 1-3 after the board lock`).toBe(true);
      return { got, out };
    };
    // A person's comment naming one agent, on a card another agent holds: both agent rows in ONE statement, by id,
    // after the room and before the board; then the board FOR UPDATE and its rev.
    const posted = await write("post, naming an agent", () =>
      createComment(quiet(), me(o), card.id, { body: "over to you", mentions: [{ type: "agent", id: named }] }, {}));
    expect(posted.got.map((l) => l.rank)).toEqual([0, 1, 4, 4]);
    expect(posted.got[1].full).toMatch(/from "agents" .* order by "agents"\."id" asc for key share$/);
    expect(posted.got[2].full).toMatch(/from "boards" .* for update$/);
    expect(log.filter((q) => /insert into "notifications"/i.test(q)).length).toBe(2); // card.mention, card.comment
    expect(log.some((q) => /insert into "unit_mentions"/i.test(q))).toBe(true);
    // A comment that can notify no agent takes no agent lock at all.
    const plainCard = await createCard(quiet(), me(o), board.board.id, { title: unique("Quiet") }, {});
    const plain = await write("post, nobody named", () => createComment(quiet(), me(p), plainCard.id, { body: "just words" }, {}));
    expect(plain.got.map((l) => l.rank)).toEqual([0, 4, 4]);
    // An agent's comment: the same chain (its own row is not locked: nothing it writes points at it).
    const bot = { type: "agent" as const, id: named };
    const fromBot = await write("an agent posts", () => createComment(quiet(), bot, plainCard.id, { body: "noted" }, {}));
    expect(fromBot.got.map((l) => l.rank)).toEqual([0, 4, 4]);
    // That agent now follows the card (it has a comment on it, B6 as changed 2026-12-03): a person's next comment may
    // notify it, so its row is locked in step 2 as an assignee's is.
    const toFollower = await write("post, an agent follows the card", () => createComment(quiet(), me(o), plainCard.id, { body: "thanks" }, {}));
    expect(toFollower.got.map((l) => l.rank)).toEqual([0, 1, 4, 4]);
    expect(toFollower.got[1].full).toMatch(/from "agents" .* order by "agents"\."id" asc for key share$/);
    // An edit spends no rev: the room and the board lock only. A delete spends one.
    const edited = await write("edit", () => editComment(quiet(), me(o), posted.out.id, { body: "over to you, please" }, {}));
    expect(edited.got.map((l) => l.rank)).toEqual([0, 4]);
    expect(edited.got[1].full).toMatch(/from "boards" .* for update$/);
    const removed = await write("delete", () => deleteComment(quiet(), me(o), posted.out.id, {}));
    expect(removed.got.map((l) => l.rank)).toEqual([0, 4, 4]);
  });

  it("a member leaving releases their cards last (B5, boards/release.ts): the boards in one statement, by id, after every member row", async () => {
    const { o, p, roomId } = await fixture();
    const quiet = () => ({ ...ctx(), names: { ready: true }, limits: new AgentLimits({ overrides: { "board.lines.room": 0 } }) }) as never;
    const boardsMade = [
      await createBoard(quiet(), me(o), roomId, { name: unique("Release A") }, {}),
      await createBoard(quiet(), me(o), roomId, { name: unique("Release B") }, {}),
    ];
    const cardsMade = await Promise.all(boardsMade.map((b) => createCard(quiet(), me(o), b.board.id, { title: unique("Held") }, {})));
    /** `who` on a card of each board; then the way out; the release's board lock must be there and come last. */
    const released = async (name: string, who: Actor, leave: () => Promise<unknown>) => {
      for (const c of cardsMade) await assignCard(quiet(), me(o), c.id, who.type, who.id, {});
      const got = await inOrder(name, leave); // inOrder: nothing of steps 1-3 after the first board lock
      const boardLocks = got.filter((l) => l.rank === 4 && / for update$/.test(l.full));
      expect(boardLocks.length, `${name}: one statement locks every board`).toBe(1);
      expect(boardLocks[0].full, name).toContain(`order by "boards"."id" asc for update`);
      expect(got.filter((l) => l.rank === 4 && /^update "boards"/.test(l.full)).length, `${name}: one rev a board`).toBe(2);
      expect(got.at(-1)!.rank, name).toBe(4);
    };
    const a1 = await agentIn(p, roomId);
    await released("removeRoomAgent", { type: "agent", id: a1 }, () => removeRoomAgent(ctx(), me(o), roomId, a1, {}));
    const p2 = await person(app, unique("Second Member"));
    const code = (await o.req("POST", `rooms/${roomId}/invites`, {})).json().code as string;
    expect((await p2.req("POST", `invites/${code}/accept`)).statusCode).toBe(200);
    const a2 = await agentIn(p2, roomId);
    await released("updateRoomAgent (a block)", { type: "agent", id: a2 }, () => updateRoomAgent(ctx(), me(o), roomId, a2, { blocked: true }, {}));
    const p3 = await person(app, unique("Third Member"));
    expect((await p3.req("POST", `invites/${code}/accept`)).statusCode).toBe(200);
    const a3 = await agentIn(p3, roomId);
    await released("deleteAgent", { type: "agent", id: a3 }, () => deleteAgent(ctx(), me(p3), a3, {}));
    const a4 = await agentIn(p3, roomId);
    await released("leaveRoom (a person and their agent)", { type: "agent", id: a4 }, () => leaveRoom(ctx(), me(p3), roomId, {}));
    await released("leaveRoom (a person)", me(p2), () => leaveRoom(ctx(), me(p2), roomId, {}));
    const p4 = await person(app, unique("Fourth Member"));
    expect((await p4.req("POST", `invites/${code}/accept`)).statusCode).toBe(200);
    const a5 = await agentIn(p4, roomId);
    await released("updateRoomSettings (policy off)", { type: "agent", id: a5 }, () => updateRoomSettings(ctx(), me(o), roomId, { policy: "off" }, {}));
  });

  it("doc writes (PHASE3-SPEC D1b): the room first, then the docs row FOR UPDATE and its UPDATE; nothing ranked after", async () => {
    const { o, p, roomId } = await fixture();
    // The lines post in their own transaction after the write (postSystemLine's order has its own test above); the
    // room's doc line window at 0 drops them here, so each call shows its write's transactions only.
    const quiet = () => ({ ...ctx(), names: { ready: true }, limits: new AgentLimits({ overrides: { "doc.lines.room": 0 } }) }) as never;
    const store = new DocStore({ db });
    const agentId = await agentIn(p, roomId);
    const bot = { type: "agent" as const, id: agentId };
    for (const actor of [me(o), bot]) {
      const made = await inOrder("createDoc", () => createDoc(quiet(), store, actor, roomId, { kind: "markdown", title: unique("Locked doc") }, {}));
      // The room FOR NO KEY UPDATE, then the insert; then the answer's read loads the new doc (its row FOR SHARE, alone).
      expect(made.map((l) => l.rank), "createDoc").toEqual([0, 5]);
      expect(made[0].sql).toContain("for no key update");
      expect(made[1].full).toMatch(/from "docs" .* for share$/);
    }
    const doc = await createDoc(quiet(), store, me(o), roomId, { kind: "markdown", title: unique("Written") }, {});
    await store.read(doc.id); // loaded: the write below is the write's own transaction only
    for (const [name, call] of [
      ["putDocText (person)", () => putDocText(quiet(), store, me(o), doc.id, { text: "one", baseVersion: 1 }, {})],
      ["putDocText (agent)", () => putDocText(quiet(), store, bot, doc.id, { text: "two", baseVersion: 2 }, {})],
      ["updateDoc", () => updateDoc(quiet(), store, me(o), doc.id, { title: unique("Renamed"), agentsWrite: false }, {})],
    ] as const) {
      const got = await inOrder(name, call);
      expect(got.map((l) => l.rank), name).toEqual([0, 5, 5]); // room KEY SHARE, the docs row FOR UPDATE, its UPDATE
      expect(got[0].sql, name).toContain("for key share");
      expect(got[1].full, name).toMatch(/from "docs" .* for update$/);
    }
    // A delete (then the store's fold of the loaded copy: its docs row FOR UPDATE alone, as D1a's fold) and a restore
    // (the room FOR NO KEY UPDATE: restores queue with creates and the caps hold).
    const del = await inOrder("deleteDoc", () => deleteDoc(quiet(), store, me(o), doc.id, {}));
    expect(del.map((l) => l.rank)).toEqual([0, 5, 5, 5, 5]);
    const back = await inOrder("restoreDoc", () => restoreDoc(quiet(), store, me(o), doc.id, {}));
    expect(back.map((l) => l.rank)).toEqual([0, 5, 5, 5]); // ... and the answer's read loads the doc again (FOR SHARE)
    expect(back[0].sql).toContain("for no key update");
    await store.shutdown();
  });

  it("public rooms: the switch locks the room FOR UPDATE first; a join takes it FOR KEY SHARE first (2026-12-02)", async () => {
    // The switch to private and a join must not cross: the join reads visibility under KEY SHARE, the switch writes it
    // under FOR UPDATE, so one waits for the other and a join never lands after the room went private.
    const { o, roomId } = await fixture();
    const full = () => ({ ...ctx(), names: { ready: true }, limits: new AgentLimits() }) as never;
    const sw = await inOrder("setRoomVisibility", () => setRoomVisibility(full(), me(o), roomId, { visibility: "public", confirm: true }, {}));
    expect(sw[0].sql).toContain("for update");
    const q = await person(app, unique("Joiner"));
    const join = await inOrder("joinPublicRoom", () => joinPublicRoom(full(), me(q), roomId, new LoginLimiter(), {}));
    expect(join.map((l) => l.rank)).toEqual([0]);
    expect(join[0].sql).toContain("for key share");
  });

  it("an upload's start (UPLOADS-SPEC F1c): the room FOR KEY SHARE, then the quota lock, then the sums, then the insert", async () => {
    const { o, roomId } = await fixture();
    const root = mkdtempSync(join(tmpdir(), "commons-lock-files-"));
    try {
      const rt = new FilesRuntime({ store: new LocalDiskStore(root), disk: { probe: async () => HALF_USED_DISK }, limits: { checkEveryMs: 0 } });
      const full = { ...ctx(), names: { ready: true }, limits: new AgentLimits(), now: () => new Date() } as never;
      const got = await inOrder("startUpload", () => startUpload(full, rt, me(o), roomId, { size: 1000 }, {}));
      expect(got.map((l) => l.rank)).toEqual([0]);
      expect(got[0].sql).toContain("for key share");
      const q = log.map((s) => s.replace(/\s+/g, " ").toLowerCase());
      const share = q.findIndex((s) => s === got[0].full);
      const lock = q.findIndex((s) => s.includes(`pg_advisory_xact_lock(${FILES_QUOTA_LOCK})`));
      const sums = q.map((s, i) => (/ from "files"/.test(s) && /\bsum\(/.test(s) ? i : -1)).filter((i) => i >= 0);
      const insert = q.findIndex((s) => s.startsWith(`insert into "files"`));
      expect(lock, "the quota lock").toBeGreaterThan(share);
      expect(q[lock - 1]).toContain("set_config('lock_timeout'");
      expect(q[lock + 1]).toContain("set_config('lock_timeout'");
      expect(sums.length, "the sums").toBeGreaterThanOrEqual(2);
      expect(Math.min(...sums), "every sum after the lock").toBeGreaterThan(lock);
      expect(insert, "the insert after every sum").toBeGreaterThan(Math.max(...sums));
      // Nothing that holds the quota lock waits on a file row (core/common.ts): no files row is locked in this call.
      expect(q.some((s) => / from "files"/.test(s) && / for (update|no key update|share|key share)\b/.test(s))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/** The name_keys statements of one call, in the order sent: lock (SELECT ... FOR UPDATE), delete, insert. */
function nameKeyStatements(statements: string[]) {
  return statements
    .map((raw) => raw.replace(/\s+/g, " ").toLowerCase())
    .filter((q) => /"name_keys"/.test(q) && (/ for update\b/.test(q) || /^(delete from|insert into|update) "name_keys"/.test(q)));
}

describe("lock order (core/names.ts claimName): name_keys rows locked in key order before any is changed", () => {
  // Integration with main (2026-12-02, verifier): A renaming X -> Y while B renames Y -> X used to delete its own old
  // row (a lock on X) and then insert Y (waiting on B's lock on Y), and B the reverse: a deadlock on Postgres. Now
  // every claim locks its old and new keys in one SELECT ... ORDER BY key FOR UPDATE before changing either.
  const expectSortedLockFirst = (name: string, keys: number) => {
    const got = nameKeyStatements(log);
    expect(got.length, `${name}: touches no name_keys row`).toBeGreaterThan(1);
    expect(got[0], `${name}: first name_keys statement is not the ordered lock`).toMatch(/ for update$/);
    expect(got[0]).toContain(`"name_keys"."key" in (${Array.from({ length: keys }, (_, i) => `$${i + 1}`).join(", ")})`);
    expect(got[0]).toContain(`order by "name_keys"."key" asc for update`);
    expect(got.slice(1).some((q) => / for update$/.test(q)), `${name}: a second name_keys lock`).toBe(false);
  };

  it("PATCH /me and an agent rename lock old and new key together; signup locks its one new key", async () => {
    const p = await person(app, unique("Swap A"));
    log.length = 0;
    expect((await p.req("PATCH", "me", { displayName: unique("Swap B") })).statusCode).toBe(200);
    expectSortedLockFirst("PATCH /me", 2);

    const made = await p.req("POST", "agents", { name: unique("Swap Bot") });
    expect(made.statusCode).toBe(201);
    log.length = 0;
    expect((await p.req("PATCH", `agents/${made.json().agent.id}`, { name: unique("Swap Bot") })).statusCode).toBe(200);
    expectSortedLockFirst("PATCH /agents/:id", 2);

    log.length = 0;
    await person(app, unique("Swap C"));
    expectSortedLockFirst("signup", 1);
  });

  it("an agent's case-only rename (the key it already holds) locks and changes no name_keys row", async () => {
    const p = await person(app, unique("Same Key"));
    const name = unique("Case Bot");
    const made = await p.req("POST", "agents", { name });
    expect(made.statusCode).toBe(201);
    log.length = 0;
    expect((await p.req("PATCH", `agents/${made.json().agent.id}`, { name: name.toUpperCase() })).statusCode).toBe(200);
    expect(nameKeyStatements(log)).toEqual([]);
  });
});

describe("lock order: an invite-mode sign-up (closed beta gate, 2026-12-02)", () => {
  // Outside the chain (core/common.ts): the site_invites row first (the conditional UPDATE that takes a use), then only
  // claimName's one ordered name_keys lock and leaf rows. No room, agent, standing or member row, so it can't meet the
  // room chain; and nothing that holds a name_keys row ever waits on a site_invites row.
  it("takes the site_invites row first, then its one name_keys lock, and no ranked row", async () => {
    const gate = buildApp({ db, bus, signupMode: "invite", badKeyLimiter: new LoginLimiter(100_000) });
    await gate.ready();
    try {
      const { code } = await mintSiteInvite(db, null, { uses: 1 }, Date.now());
      log.length = 0;
      const res = await gate.inject({
        method: "POST", url: "/api/v1/auth/signup", headers: { "x-commons": "1" },
        payload: { email: `lock-${Date.now()}@example.com`, password: "correct horse battery", displayName: unique("Gate"), inviteCode: code },
      });
      expect(res.statusCode, res.body).toBe(201);
      const q = log.map((raw) => raw.replace(/\s+/g, " ").toLowerCase());
      const invite = q.findIndex((s) => /^update "site_invites"/.test(s));
      const names = q.findIndex((s) => /"name_keys"/.test(s) && / for update$/.test(s));
      expect(invite, "the site_invites row is taken").toBeGreaterThanOrEqual(0);
      expect(names, "the name_keys lock").toBeGreaterThan(invite);
      expect(locks(log)).toEqual([]); // no room, agent, standing or member row
      expect(q.filter((s) => / for (update|no key update|share|key share)$/.test(s) && !/"name_keys"/.test(s))).toEqual([]);
    } finally {
      await gate.close();
    }
  });
});
