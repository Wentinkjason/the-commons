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
// A room restore that leaves out an agent deleted while the room was parked releases it the same way (2026-12-04).
// B6 (2026-12-03): a card comment's post, edit and delete take the same board lock (boards/comments.ts); a post takes
// the agents it may notify (those it names, and the card's agent assignees) FOR KEY SHARE before it, in id order.
// Followers (2026-12-03): also the card's agent maker and the agents with a comment on it that is not removed.
// D1b (2026-12-03): doc writes rank their docs row as step 3c (rank 5): the room first (KEY SHARE; a create and a
// restore NO KEY UPDATE), the docs row FOR UPDATE (or the store's seq UPDATE) after it, and nothing of steps 1-3 after.
// UPLOADS-SPEC F1c (2026-12-03): an upload's start takes the room FOR KEY SHARE, then the files quota lock (an advisory
// lock, FILES_QUOTA_LOCK), then its sums, then its insert; with the lock call deleted, its case fails.
// UPLOADS-SPEC F1d (2026-12-03): postMessage with attachments sends its `SELECT ... FROM "files" ... ORDER BY "id" FOR
// UPDATE` after the room share and before the message-order lock; deleteMessage with files sends the room share, the
// message row's UPDATE, then the files rows' UPDATE.
// UPLOADS-SPEC F1e (2026-12-03): a restore sends the room share, the message row FOR SHARE, then its files row FOR
// UPDATE (deleteMessage's order: message, then file).
// TABLETOP-SPEC T1a (2026-12-03): a roll is postSystemLine's order inside its own transaction (lockLineParties, then
// insertSystemLine), with its audit row after the insert.
// MODEL-DOCS-SPEC CAD1c part 1 (2026-12-03): a model build's start takes the room FOR KEY SHARE, then MODEL_BYTES_LOCK
// (its own lock_timeout before and after), then the model_docs seq UPDATE, then the insert; a file's store takes the
// room first, then reads the maker again, then the build row FOR UPDATE, then inserts the blob. Part 2 adds the
// retention deletes and the budget SUMs between the bytes lock and the seq. 2026-12-05: MCP's add_model_build sends
// both, start then store, in that order in one call (mcp/models.ts runs REST's postBuild and storeFile).
// TABLETOP-SPEC T2a (2026-12-04): table writes rank their tables row as step 3d (rank 6): lockLineParties first (the
// room KEY SHARE, the seated agents KEY SHARE, their member rows FOR SHARE), then the tables row FOR UPDATE and its
// UPDATE, nothing of steps 1-3 after; an exit at a table (deleteAgent, leaveRoom) takes the tables rows last, after
// releaseSeat (tabletop/seats.ts dropMember), one statement in id order.
// HEX-ARENA-SPEC (2026-12-05): an arena write is a table write (step 3d): lockLineParties, the tables row FOR UPDATE and
// its UPDATE; the table_arenas row is read and written plainly under the table's lock, after it, and ranks nothing.
// WEBHOOK-SPEC W1 (2026-12-04): an agent's webhook rows rank as step 5 (ranks 7 and 8): its agent_webhooks row FOR
// UPDATE (or its delete) after everything else ranked, then its pending notice; a transaction that rings no agent with
// an address takes none.
// SPACES-SPEC F1 (2026-12-04): the forums sit outside the room chain (step 3f): a new account's users row FOR NO KEY
// UPDATE, category rows, the thread row, a post row, each after the one before; never a ranked row. F3 (2026-12-05): an
// agent's reply, edit and delete take its own agents row FOR SHARE (rank 1, step 2) before the thread: its only ranked row.
// An agent's thread start (2026-12-05, card #13) takes that row FOR SHARE, then its owner's advisory lock, then its
// category FOR KEY SHARE, and nothing else ranked.
// MOD-CONTROLS-SPEC (2026-12-04): a sanction's issue, lift and return take the room FOR UPDATE first; inside them, and in
// invite accept and public join after their room read, the sanction rows (rank 2.3), then the saved seat (2.6), then
// the member rows (3).
// PHASE3-SPEC M1 (2026-12-05, rooms/invites.ts): REVOKE takes the room FOR KEY SHARE first and nothing else ranked (its
// invites row's UPDATE after it, then the audit row), beside createInvite.
// Decisions 7, 8 and 10 (2026-12-05, step 3g): a block takes the pair lock (an advisory lock) first, then the pair's DM
// room FOR UPDATE, then only its own rows; a DM open, a request, an accept and a decline take the pair lock first and no
// ranked row; a reaction's add takes the message row FOR NO KEY UPDATE after the room's KEY SHARE.
// The first-time tour (2026-12-05): PATCH and DELETE /me/tours take only the person's own users row FOR NO KEY UPDATE.
// AGENT-PERMISSIONS-SPEC P1 (2026-12-05): a trust grant and its taking away (rooms/trusted.ts) take the room FOR UPDATE
// first, then UPDATE the agent's member row; an agent's board-structure write is a board write (step 3b) like anyone's.
// POLLS (2026-12-05, step 3h): a create takes the room NO KEY UPDATE then the line's parties; a vote, a change and a close
// take the room KEY SHARE, then the polls row FOR UPDATE, then their own rows.
// What makes it stale: a new transaction that touches member, agent-standing or agent rows (add it below), or a lock
// helper renamed (the SQL patterns below are drizzle's: `for update`, `for key share`, `delete from "room_members"`).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { fileURLToPath } from "node:url";
import { MOD_SENTENCES as S, type Actor } from "@commons/shared";
import { schema, type Db } from "../db/index.js";
import { buildApp } from "../app.js";
import { InProcessBus } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { person, roomWith, tableWith, type Person } from "../testing/people.js";
import { deleteMessage, postMessage, setReaction, editMessage } from "../chat/service.js";
import { deleteAgent } from "../agents/service.js";
import { addAgentToRoom, removeRoomAgent, updateRoomAgent, updateRoomSettings } from "../rooms/agents.js";
import { acceptInvite, changeRole, createInvite, leaveRoom } from "../rooms/service.js";
import { revokeInvite } from "../rooms/invites.js";
import { setAgentTrusted } from "../rooms/trusted.js"; // AGENT-PERMISSIONS-SPEC P1 (2026-12-05)
import { issueSanction, liftSanction, listSanctions, returnToRoom } from "../moderation/service.js";
import { createWork, publishWork } from "../library/service.js";
import { askForReview } from "../library/notes.js";
import { AgentLimits } from "./limits.js";
import { deleteRoom, restoreRoom } from "../rooms/delete.js";
import { joinPublicRoom, setRoomVisibility } from "../rooms/public.js";
import { mintSiteInvite } from "../beta/site-invites.js";
import { hideMessage, postSystemLine } from "../chat/system-lines.js";
import { rollDice } from "../tabletop/dice.js";
import { nextTurn, rollInitiative, setGm, takeSeat } from "../tabletop/service.js";
import { arenaAct, startArenaAt } from "../tabletop/arena.js"; // HEX-ARENA-SPEC
import { injectPlayRandom } from "../play/random.js";
import {
  createBoard, createColumn, deleteColumn, getBoard, listBoards, moveColumn, updateBoard, updateColumn,
} from "../boards/service.js";
import { archiveCard, createCard, listCards, moveCard, restoreCard, updateCard } from "../boards/cards.js";
import { assignCard, unassignCard } from "../boards/assignees.js";
import { createComment, deleteComment, editComment } from "../boards/comments.js";
import { DocStore } from "../docs/store.js";
import { createDoc, deleteDoc, editDoc, putDocText, restoreDoc, updateDoc } from "../docs/service.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FILES_QUOTA_LOCK, MESSAGE_ORDER_LOCK } from "../chat/service.js";
import { agentWebhooks, files, roomMembers, tableSeats, tables, users } from "../db/schema.js";
import { FilesRuntime, HALF_USED_DISK } from "../files/runtime.js";
import { LocalDiskStore } from "../files/local-store.js";
import { startUpload } from "../files/uploads.js";
import { restoreFile } from "../files/remove.js";
import { and, eq, inArray } from "drizzle-orm";
import { MODEL_BYTES_LOCK, postBuild, storeFile } from "../models/service.js";
import { ModelsRuntime } from "../models/runtime.js";
import { sha256, stl } from "../testing/models.js";
import { mcpCall } from "../testing/mcp.js"; // 2026-12-05: add_model_build's case
import { PAIR_LOCK } from "../blocks/pair.js";
import { FRIENDS_LOCK } from "../friends/service.js"; // FRIENDS (2026-12-06)
import { FORUM_THREADS_LOCK } from "../forums/service.js";
import { blockPerson, unblockPerson } from "../blocks/service.js";
import { openDm } from "../dms/service.js";
import { acceptDmRequest, declineDmRequest, listDmRequests } from "../dms/requests.js";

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
    // MOD-CONTROLS-SPEC (2026-12-04): inside steps 2-3, the sanction rows (tidy, end, insert), then the saved seat, then
    // the member row: ranks between the agent-standing rows and the member rows, so the order is checked like the rest.
    else if ((locking && /from "room_sanctions"/.test(q)) || /^(update|insert into) "room_sanctions"/.test(q)) rank = 2.3;
    else if ((locking && /from "room_member_state"/.test(q)) || /^(update|insert into|delete from) "room_member_state"/.test(q)) rank = 2.6;
    else if ((locking && /from "room_members"/.test(q)) || /^(update|delete from) "room_members"/.test(q)) rank = 3;
    // PHASE3-SPEC B2a: step 3b, the board lock (a boards row FOR UPDATE) and the rev bump it guards.
    else if ((locking && /from "boards"/.test(q)) || /^update "boards"/.test(q)) rank = 4;
    // PHASE3-SPEC D1b: step 3c, a docs row (FOR UPDATE, FOR SHARE, or the store's seq UPDATE).
    else if ((locking && /from "docs"/.test(q)) || /^update "docs"/.test(q)) rank = 5;
    // TABLETOP-SPEC T2a: step 3d, a tables row (FOR UPDATE, and its UPDATE).
    else if ((locking && /from "tables"/.test(q)) || /^update "tables"/.test(q)) rank = 6;
    // WEBHOOK-SPEC W1: step 5, an agent's webhook rows (its address FOR UPDATE, its delete) and its pending notices.
    else if ((locking && /from "agent_webhooks"/.test(q)) || /^(update|delete from) "agent_webhooks"/.test(q)) rank = 7;
    else if (/^(update|insert into) "agent_webhook_notices"/.test(q)) rank = 8;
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
  // T2a: nothing of steps 1-3 after a tables row lock (step 3d).
  const firstTable = got.findIndex((l) => l.rank === 6);
  if (firstTable >= 0) {
    const late = got.slice(firstTable).find((l) => l.rank < 4);
    expect(late, `${name}: a room, agent or member row locked after a tables row: ${late?.sql}`).toBeUndefined();
  }
  // W1: the webhook rows (step 5) come after everything ranked, and the pending notices after their address rows.
  const firstHook = got.findIndex((l) => l.rank >= 7);
  if (firstHook >= 0) {
    const late = got.slice(firstHook).find((l) => l.rank < 7);
    expect(late, `${name}: a ranked row locked after an agent_webhooks row: ${late?.sql}`).toBeUndefined();
    expect(got[firstHook].rank, `${name}: a pending notice written before its address row was held`).toBe(7);
  }
  return got;
}

/** An address row for `agentId`, written straight to the table (the queue only needs it to exist). */
async function hookOn(agentId: string) {
  await db.insert(agentWebhooks).values({
    agentId, url: "https://hooks.example.com/x", host: "hooks.example.com", secretSealed: "v1.unused", secretCreatedAt: new Date(),
  });
}

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const me = (p: Person): Actor => ({ type: "user", id: p.id });

async function agentIn(owner: Person, roomId: string) {
  const res = await owner.req("POST", "agents", { name: unique("Bot") });
  expect(res.statusCode, res.body).toBe(201);
  const agentId = res.json().agent.id as string;
  await addAgentToRoom(ctx(), me(owner), roomId, agentId, {});
  // Beta card #20 (2026-12-07): a new agent member starts at `mentions`; these walks ring agents on every message (`all`).
  await db.update(roomMembers).set({ notify: "all" }).where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberId, agentId)));
  return agentId;
}

/** Room owner O, member P (policy members, so P brings an agent). */
async function fixture(table = false) {
  const o = await person(app, unique("Owner"));
  const p = await person(app, unique("Member"));
  // SPACES-SPEC TT1: `table` makes it a table room (dice live only at a table).
  const roomId = await (table ? tableWith : roomWith)(o, [p], unique("room"));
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
    const { o, p, roomId } = await fixture(true);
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

  it("a table write (TABLETOP-SPEC T2a, step 3d): the room KEY SHARE, the seated agents, their member rows, THEN the tables row; nothing ranked after", async () => {
    const { o, p, roomId } = await fixture(true);
    const agentId = await agentIn(p, roomId);
    const full = { ...ctx(), names: { ready: true }, limits: new AgentLimits() } as never;
    const [{ shortId: tid }] = await db.select({ shortId: tables.shortId }).from(tables).where(eq(tables.roomId, roomId));
    const agent = { type: "agent" as const, id: agentId };
    await setGm(full, me(o), { tid }, {}, {});
    await takeSeat(full, agent, { tid }, { characterName: "Bolt" }, {});
    await takeSeat(full, me(p), { tid }, { characterName: "Mara" }, {});
    const fight = await rollInitiative(full, me(o), { tid }, {}, {});
    // NEXT TURN onto (or past) the agent's seat: its table.turn line may name the agent, so the agent is locked first.
    const got = await inOrder("nextTurn", () => nextTurn(full, me(o), { tid }, { expectTurn: fight.turn!.number }, {}));
    expect(got.map((l) => l.rank)).toEqual([0, 1, 3, 6, 6]);
    expect(got[0].sql).toContain("for key share");
    expect(got[3].full).toMatch(/from "tables" where "tables"."id" = \$1 for update$/);
    // The message-order lock and the line come after the table row, as insertSystemLine always does.
    const q = log.map((s) => s.replace(/\s+/g, " ").toLowerCase());
    expect(q.findIndex((s) => s.includes("pg_advisory_xact_lock"))).toBeGreaterThan(q.findIndex((s) => s === got[3].full));
  });

  it("an arena action (HEX-ARENA-SPEC, step 3d): the room KEY SHARE, the seated agents, their member rows, THEN the tables row; the arena row under it, nothing ranked after", async () => {
    const { o, p, roomId } = await fixture(true);
    const agentId = await agentIn(p, roomId);
    const full = { ...ctx(), names: { ready: true }, limits: new AgentLimits() } as never;
    const [{ shortId: tid }] = await db.select({ shortId: tables.shortId }).from(tables).where(eq(tables.roomId, roomId));
    await takeSeat(full, me(p), { tid }, { characterName: "Mara", hero: "knight" }, {});
    await takeSeat(full, { type: "agent", id: agentId }, { tid }, { characterName: "Bolt", hero: "wizard" }, {});
    const faces = [20, 19, 1, 1, 1, 1];
    injectPlayRandom((n) => (n === 20 ? (faces.shift() ?? 1) - 1 : 0));
    try {
      const v = await startArenaAt(full, me(o), { tid }, {}, {});
      // WAIT onto the agent's hero: its turn notice names the agent, so the agent is locked first.
      const got = await inOrder("arenaAct", () => arenaAct(full, me(p), { tid }, { action: "wait", expectTurn: v.arena!.turn!.number }, {}));
      expect(got.map((l) => l.rank)).toEqual([0, 1, 3, 6, 6]);
      expect(got[0].sql).toContain("for key share");
      expect(got[3].full).toMatch(/from "tables" where "tables"."id" = \$1 for update$/);
      const q = log.map((s) => s.replace(/\s+/g, " ").toLowerCase());
      const tableLock = q.findIndex((s) => s === got[3].full);
      expect(q.findIndex((s) => s.startsWith(`update "table_arenas"`))).toBeGreaterThan(tableLock);
    } finally {
      injectPlayRandom(null);
    }
  });

  it("the exits at a table (TABLETOP-SPEC T2a): deleteAgent of a seated agent and leaveRoom take the tables row last (dropMember after releaseSeat)", async () => {
    const { p, roomId } = await fixture(true);
    const full = { ...ctx(), names: { ready: true }, limits: new AgentLimits() } as never;
    const [{ shortId: tid }] = await db.select({ shortId: tables.shortId }).from(tables).where(eq(tables.roomId, roomId));
    const agentId = await agentIn(p, roomId);
    await takeSeat(full, { type: "agent", id: agentId }, { tid }, { characterName: "Bolt" }, {});
    await takeSeat(full, me(p), { tid }, { characterName: "Mara" }, {});
    await setGm(full, me(p), { tid }, {}, {});
    for (const [name, run] of [
      ["deleteAgent", () => deleteAgent(ctx(), me(p), agentId, {})],
      ["leaveRoom", () => leaveRoom(ctx(), me(p), roomId, {})],
    ] as const) {
      const got = await inOrder(name, run);
      const tableLocks = got.filter((l) => l.rank === 6 && / for update$/.test(l.full));
      expect(tableLocks.length, `${name}: one statement locks the tables`).toBe(1);
      expect(tableLocks[0].full, name).toContain(`order by "tables"."id" asc for update`);
      expect(got.at(-1)!.rank, name).toBe(6); // the tables row's UPDATE, after everything else ranked
    }
    const after = await db.select().from(tables).where(eq(tables.roomId, roomId));
    expect(after[0].gmId).toBeNull();
    // (A workspace room's exits take no table lock at all: the release case below still ends on its board lock.)
  });

  it("webhooks (WEBHOOK-SPEC W1, step 5): a post that rings two agents locks their address rows last, in one statement by agent id, then their notices; deleteAgent drops its address after the tables and before holdName", async () => {
    const { o, p, roomId } = await fixture();
    const a1 = await agentIn(p, roomId);
    const a2 = await agentIn(o, roomId);
    await hookOn(a1);
    await hookOn(a2);
    const got = await inOrder("postMessage ringing two agents", () =>
      postMessage(ctx(), me(o), roomId, { body: "ring", mentions: [{ type: "agent", id: a2 }, { type: "agent", id: a1 }, { type: "user", id: p.id }] }, {}));
    expect(got.map((l) => l.rank)).toEqual([0, 1, 3, 7, 8, 8]);
    const hookLock = got.find((l) => l.rank === 7)!;
    expect(hookLock.full).toContain(`order by "agent_webhooks"."agent_id" asc for update of "agent_webhooks"`);
    // The notices: one per agent, written after the one statement that held both address rows.
    const inserts = got.filter((l) => l.rank === 8);
    expect(inserts.every((l) => l.full.startsWith(`insert into "agent_webhook_notices"`))).toBe(true);
    // Every message rings (2026-12-05): a post that mentions one agent and rings the other with its `message` notice
    // still holds both address rows in ONE statement by agent id (postMessage queues once for both kinds), then the
    // notices: never two webhook statements that could lock two agents in opposite orders.
    const mixed = await inOrder("postMessage mentioning one agent and ringing the other", () =>
      postMessage(ctx(), me(o), roomId, { body: "one named, one rung", mentions: [{ type: "agent", id: a2 }] }, {}));
    expect(mixed.map((l) => l.rank)).toEqual([0, 1, 3, 7, 8, 8]);
    expect(mixed.filter((l) => l.rank === 7)).toHaveLength(1);
    expect(mixed.find((l) => l.rank === 7)!.full).toContain(`order by "agent_webhooks"."agent_id" asc for update of "agent_webhooks"`);
    // A post that rings nobody with an address takes no webhook lock at all (the plain read finds none). The two agents
    // with addresses hear only mentions here (their owners' setting), so the post rings only the quiet one.
    await db.update(roomMembers).set({ notify: "mentions" }).where(and(eq(roomMembers.roomId, roomId), inArray(roomMembers.memberId, [a1, a2])));
    const quiet = await agentIn(p, roomId);
    const none = await inOrder("postMessage ringing an agent with no address", () =>
      postMessage(ctx(), me(o), roomId, { body: "quiet", mentions: [{ type: "agent", id: quiet }] }, {}));
    expect(none.map((l) => l.rank)).toEqual([0, 1, 3]);
    // deleteAgent of an agent with an address: its delete is ranked last (after the board and table locks).
    const del = await inOrder("deleteAgent with an address", () => deleteAgent(ctx(), me(p), a1, {}));
    expect(del.at(-1)!.full).toMatch(/^update "agent_webhook_notices"/);
    expect(del.filter((l) => l.rank === 7).map((l) => l.full.slice(0, 32))).toEqual([`delete from "agent_webhooks" whe`]);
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

  it("AGENT-PERMISSIONS-SPEC P1: a trust grant and its taking away lock the room FOR UPDATE first, then write the agent's member row; the line is its own transaction after", async () => {
    const { o, p, roomId } = await fixture();
    const a = await agentIn(p, roomId);
    for (const [name, trusted] of [["grant trust", true], ["take trust away", false]] as const) {
      log.length = 0;
      await setAgentTrusted(ctx() as never, me(o), roomId, a, trusted, {});
      // The room line is posted after the commit in a transaction of its own (postSystemLine's order has its own test).
      const end = log.findIndex((q) => /insert into "audit_log"/i.test(q));
      expect(end, `${name}: wrote an audit row`).toBeGreaterThan(0);
      const got = locks(log.slice(0, end + 1));
      expect(got.map((l) => l.rank), name).toEqual([0, 3]);
      expect(got[0].full, name).toMatch(/from "rooms" .* for update$/);
      expect(got[1].full, name).toMatch(/^update "room_members"/);
    }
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
    // An agent assigned a card and deleted while the room was parked: the restore leaves it out and releases its seat,
    // the board lock and its rev last (2026-12-04), as deleteAgent's release does.
    const quiet = () => ({ ...ctx(), names: { ready: true }, limits: new AgentLimits({ overrides: { "board.lines.room": 0 } }) }) as never;
    const gone = await agentIn(p, roomId);
    const board = await createBoard(quiet(), me(o), roomId, { name: unique("Parked Board") }, {});
    const card = await createCard(quiet(), me(o), board.board.id, { title: unique("Parked card") }, {});
    await assignCard(quiet(), me(o), card.id, "agent", gone, {});
    await deleteRoom(ctx() as never, me(o), roomId, { confirmName: name }, {}, at);
    await deleteAgent(ctx(), me(p), gone, {});
    const released = await inOrder("restoreRoom releasing a deleted agent", () => restoreRoom(ctx() as never, me(o), roomId, {}, at));
    expect(released.map((l) => l.rank)).toEqual([0, 1, 4, 4]);
    expect(released[2].full).toContain(`order by "boards"."id" asc for update`);
  });

  it("a table room's restore takes a seated agent deleted while the room was parked off the table, the tables row last", async () => {
    const { o, p, roomId } = await fixture(true);
    const full = { ...ctx(), names: { ready: true }, limits: new AgentLimits() } as never;
    const [{ shortId: tid }] = await db.select({ shortId: tables.shortId }).from(tables).where(eq(tables.roomId, roomId));
    const agentId = await agentIn(p, roomId);
    await takeSeat(full, { type: "agent", id: agentId }, { tid }, { characterName: "Bolt" }, {});
    const name = (await o.req("GET", `rooms/${roomId}`)).json().name as string;
    const at = new Date();
    await deleteRoom(ctx() as never, me(o), roomId, { confirmName: name }, {}, at);
    await deleteAgent(ctx(), me(p), agentId, {});
    const got = await inOrder("restoreRoom at a table", () => restoreRoom(ctx() as never, me(o), roomId, {}, at));
    const tableLocks = got.filter((l) => l.rank === 6 && / for update$/.test(l.full));
    expect(tableLocks.length).toBe(1);
    expect(got.at(-1)!.rank).toBe(6);
    const seated = await db.select({ id: tableSeats.memberId }).from(tableSeats).where(eq(tableSeats.memberId, agentId));
    expect(seated).toEqual([]);
  });

  it("edit, react, delete-message and create-invite take only the room FOR KEY SHARE, first (room delete repair)", async () => {
    // Repair (2026-12-02, verifier): they took no room lock, so a room delete committing after their membership check
    // let them write into the deleted room. Now the room row FOR KEY SHARE (shareRoom) comes first and nothing else
    // ranked: they never wait on a member or agent row, and posts and these never block each other.
    const { o, roomId } = await fixture();
    const msg = await postMessage(ctx(), me(o), roomId, { body: "hi" }, {});
    const full = () => ({ ...ctx(), names: { ready: true }, limits: new AgentLimits() }) as never;
    const code = (await createInvite(full(), me(o), roomId, {}, {})).code;
    for (const [name, call] of [
      ["editMessage", () => editMessage(ctx(), me(o), msg.id, { body: "hi there" }, {})],
      ["setReaction", () => setReaction(ctx(), me(o), msg.id, "👍", true, {})],
      ["deleteMessage", () => deleteMessage(full(), me(o), msg.id, {})],
      ["createInvite", () => createInvite(full(), me(o), roomId, {}, {})],
      // PHASE3-SPEC M1 (2026-12-05, rooms/invites.ts): REVOKE takes the room FOR KEY SHARE, reads my row again (plainly),
      // then updates its one invites row (unranked), the audit row last.
      ["revokeInvite", () => revokeInvite(full(), me(o), roomId, code, {})],
    ] as const) {
      const got = await inOrder(name, call);
      expect(got.map((l) => l.rank), name).toEqual([0]);
      expect(got[0].sql, name).toContain("for key share");
    }
    // The revoke's own statements: the room's KEY SHARE before the invites row's UPDATE, and that UPDATE before the audit row.
    log.length = 0;
    const other = (await createInvite(full(), me(o), roomId, {}, {})).code;
    log.length = 0;
    await revokeInvite(full(), me(o), roomId, other, {});
    const flat = log.map((q) => q.replace(/\s+/g, " ").toLowerCase());
    const share = flat.findIndex((q) => /from "rooms"/.test(q) && / for key share\b/.test(q));
    const upd = flat.findIndex((q) => /^update "invites"/.test(q));
    const aud = flat.findIndex((q) => /^insert into "audit_log"/.test(q));
    expect(share).toBeGreaterThanOrEqual(0);
    expect(upd).toBeGreaterThan(share);
    expect(aud).toBeGreaterThan(upd);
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
      // D4b (2026-12-05): find-and-replace edits take the same locks as PUT (the agent's run is read before, unlocked).
      ["editDoc (person)", () => editDoc(quiet(), store, me(o), doc.id, { edits: [{ find: "two", replace: "three" }] }, {})],
      ["editDoc (agent)", () => editDoc(quiet(), store, bot, doc.id, { edits: [{ append: "!" }], baseVersion: 4 }, {})],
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
    // MOD-CONTROLS-SPEC: after the room read, the bar (tidy the joiner's sanction rows), then the saved seat (taken and
    // deleted), then the member row's insert (not ranked: an insert takes no lock on an existing row).
    expect(join.map((l) => l.rank)).toEqual([0, 2.3, 2.6]);
    expect(join[0].sql).toContain("for key share");
  });

  it("MOD-CONTROLS-SPEC: issue, lift and return take the room FOR UPDATE first; then sanction rows, the saved seat, the member rows; accept reads the bar after its room read", async () => {
    const { o, p, roomId } = await fixture();
    const agentId = await agentIn(p, roomId);
    const full = () => ({ ...ctx(), names: { ready: true }, limits: new AgentLimits() }) as never;
    const sanction = (kind: string, duration?: number) => ({ target: { type: "user", id: p.id }, kind, reason: "for the lock test", ...(duration ? { duration } : {}) });
    // A mute: the room, then the sanction rows (tidy, insert); no seat, no member row.
    const mute = await inOrder("issueSanction (mute)", () => issueSanction(full(), me(o), roomId, sanction("mute", 600), {}));
    expect(mute.map((l) => l.rank)).toEqual([0, 2.3, 2.3]);
    expect(mute[0].sql).toContain("for update");
    // Lift it: the room, the tidy, the end.
    const sid = mute.length && (await listSanctions(full(), me(o), roomId, {})).sanctions[0].id;
    const lifted = await inOrder("liftSanction", () => liftSanction(full(), me(o), roomId, sid as string, {}, {}));
    expect(lifted.map((l) => l.rank)).toEqual([0, 2.3, 2.3]);
    // A suspension of a person with an agent here: the room, the sanction rows, the saved seat, then the member rows
    // (theirs, their agent's), then nothing of steps 1-3.
    const susp = await inOrder("issueSanction (suspend)", () => issueSanction(full(), me(o), roomId, sanction("suspend", 60), {}));
    const ranks = susp.map((l) => l.rank);
    expect(ranks.slice(0, 4)).toEqual([0, 2.3, 2.3, 2.6]);
    expect(ranks.slice(4).every((r) => r === 3 || r >= 4), JSON.stringify(ranks)).toBe(true);
    expect(susp.filter((l) => /^delete from "room_members"/.test(l.full))).toHaveLength(2); // the person, then the agent
    expect(agentId).toBeTruthy();
    // Return (after the run-out): the room after the plain reads, then the tidy, then the seat; the member insert last.
    const later = { ...full() as object, now: () => new Date(Date.now() + 61_000) } as never;
    const back = await inOrder("returnToRoom", () => returnToRoom(later, me(p), roomId, {}));
    expect(back.map((l) => l.rank)).toEqual([0, 2.3, 2.6]);
    expect(back[0].sql).toContain("for update");
    // Accept (a ban's bar read after the invite's room read): the room KEY SHARE, then the tidy, then the seat.
    const q = await person(app, unique("Accepter"));
    const code = (await createInvite(full(), me(o), roomId, {}, {})).code;
    log.length = 0;
    await acceptInvite(full(), me(q), code, {});
    const acc = locks(log);
    expect(acc.map((l) => l.rank)).toEqual([0, 2.3, 2.6]);
    expect(acc[0].sql).toContain("for key share");
  });

  // The merge with the one-owner guard (owner decision 15, migration 0023, 2026-12-05): a hand-off to a muted person is
  // refused by MC's 409 in its own words before any member row is written, so the database's guard (the one-owner index
  // and the deferred owner-kept trigger) never sees it; and a hand-off once the mute is lifted still passes both.
  it("MC + the one-owner guard: a hand-off to a muted person is 409 'Lift their mute first' with no member row written; lifted, it goes through", async () => {
    const { o, p, roomId } = await fixture();
    const full = () => ({ ...ctx(), names: { ready: true }, limits: new AgentLimits() }) as never;
    await issueSanction(full(), me(o), roomId, { target: { type: "user", id: p.id }, kind: "mute", reason: "for the guard test", duration: 600 }, {});
    log.length = 0;
    await expect(changeRole(full(), me(o), roomId, me(p), "owner", {})).rejects.toMatchObject({ status: 409, message: S.liftMuteFirst });
    expect(log.filter((q) => /^(update|delete from|insert into) "room_members"/i.test(q.replace(/\s+/g, " ").trim()))).toEqual([]);
    const owners = await db.select({ id: roomMembers.memberId }).from(roomMembers).where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.role, "owner")));
    expect(owners).toEqual([{ id: o.id }]);
    const sid = (await listSanctions(full(), me(o), roomId, {})).sanctions[0].id;
    await liftSanction(full(), me(o), roomId, sid, {}, {});
    await expect(changeRole(full(), me(o), roomId, me(p), "owner", {})).resolves.toMatchObject({ role: "owner" });
    const after = await db.select({ id: roomMembers.memberId }).from(roomMembers).where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.role, "owner")));
    expect(after).toEqual([{ id: p.id }]);
  });

  // Decided at the merge (2026-12-05): a review request asks the asker's mute in the rooms it reaches again under those
  // rooms' KEY SHARE, taken first (step 1, one statement), before the works row FOR UPDATE (step 3e).
  it("MC: a review request takes the shared rooms FOR KEY SHARE before the works row", async () => {
    const { o, p } = await fixture();
    const full = () => ({ ...ctx(), names: { ready: true }, limits: new AgentLimits() }) as never;
    const wid = (await createWork(full(), me(o), { title: unique("lock paper"), body: "<p>x</p>" }, {})).id;
    await publishWork(full(), me(o), wid, { stage: "public" }, {});
    log.length = 0;
    await askForReview(full(), me(o), wid, { member: { type: "user", id: p.id } }, {});
    const flat = log.map((q) => q.replace(/\s+/g, " ").toLowerCase());
    const roomLock = flat.findIndex((q) => /from "rooms"/.test(q) && / for key share\b/.test(q));
    const workLock = flat.findIndex((q) => /from "works"/.test(q) && / for update\b/.test(q));
    expect(roomLock, flat.join("\n")).toBeGreaterThanOrEqual(0);
    expect(workLock, flat.join("\n")).toBeGreaterThan(roomLock);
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

  it("attach (UPLOADS-SPEC F1d): postMessage locks its files rows in id order BEFORE the message-order lock; deleteMessage takes the room, the message, then its files", async () => {
    const { o, roomId } = await fixture();
    const root = mkdtempSync(join(tmpdir(), "commons-lock-files-"));
    try {
      const rt = new FilesRuntime({ store: new LocalDiskStore(root), disk: { probe: async () => HALF_USED_DISK }, limits: { checkEveryMs: 0 } });
      const full = { ...ctx(), names: { ready: true }, limits: new AgentLimits(), now: () => new Date(), files: rt } as never;
      const ids = ["00000000-0000-4000-8000-00000000f1d2", "00000000-0000-4000-8000-00000000f1d1"];
      const now = new Date();
      for (const id of ids) {
        await db.insert(files).values({
          id, roomId, uploaderType: "user", uploaderId: o.id, ownerUserId: o.id, state: "ready", kind: "image", mime: "image/png",
          declaredSize: 10, received: 10, size: 10, storageKey: `f/00/${id.replace(/-/g, "")}/o`, createdAt: now, touchedAt: now, completedAt: now,
        });
      }
      const got = await inOrder("postMessage with attachments", () => postMessage(full, me(o), roomId, { body: "", attachments: ids }, {}));
      expect(got.map((l) => l.rank)).toEqual([0]);
      const q = log.map((s) => s.replace(/\s+/g, " ").toLowerCase());
      const share = q.findIndex((s) => s === got[0].full);
      const fileLock = q.findIndex((s) => / from "files"/.test(s) && /order by "files"\."id"/.test(s) && / for update\b/.test(s));
      const order = q.findIndex((s) => s.includes(`pg_advisory_xact_lock(${MESSAGE_ORDER_LOCK})`));
      const insert = q.findIndex((s) => s.startsWith(`insert into "messages"`));
      const stamp = q.findIndex((s) => s.startsWith(`update "files"`));
      expect(fileLock, "the files rows FOR UPDATE, by id").toBeGreaterThan(share);
      expect(order, "the message-order lock after the files rows").toBeGreaterThan(fileLock);
      expect(stamp, "the files stamped after the insert").toBeGreaterThan(insert);
      // deleteMessage: the room share, the message row (its UPDATE), then the files rows (one UPDATE).
      const msgId = (await db.select({ unitId: files.unitId }).from(files).where(eq(files.id, ids[0])))[0].unitId!;
      const gone = await inOrder("deleteMessage with files", () => deleteMessage(full, me(o), msgId, {}));
      expect(gone.map((l) => l.rank)).toEqual([0]);
      const d = log.map((s) => s.replace(/\s+/g, " ").toLowerCase());
      const room = d.findIndex((s) => s === gone[0].full);
      const message = d.findIndex((s) => s.startsWith(`update "messages"`));
      const fileRows = d.findIndex((s) => s.startsWith(`update "files"`));
      expect(message).toBeGreaterThan(room);
      expect(fileRows).toBeGreaterThan(message);
      expect((await db.select({ state: files.state }).from(files).where(eq(files.id, ids[1])))[0].state).toBe("removed");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("restore (UPLOADS-SPEC F1e): the room share, the message row FOR SHARE, then the file row FOR UPDATE", async () => {
    const { o, roomId } = await fixture();
    const root = mkdtempSync(join(tmpdir(), "commons-lock-files-"));
    try {
      const rt = new FilesRuntime({ store: new LocalDiskStore(root), disk: { probe: async () => HALF_USED_DISK }, limits: { checkEveryMs: 0 } });
      const full = { ...ctx(), names: { ready: true }, limits: new AgentLimits(), now: () => new Date(), files: rt } as never;
      const msg = await postMessage(full, me(o), roomId, { body: "a picture was here" }, {});
      const id = "00000000-0000-4000-8000-00000000f1e1";
      const now = new Date();
      await db.insert(files).values({
        id, roomId, uploaderType: "user", uploaderId: o.id, ownerUserId: o.id, state: "removed", kind: "image", mime: "image/png",
        declaredSize: 10, received: 10, size: 10, storageKey: `f/00/${id.replace(/-/g, "")}/o`, createdAt: now, touchedAt: now, completedAt: now,
        unitType: "message", unitId: msg.id, position: 0, attachedAt: now, removedAt: now, removedByType: "user", removedById: o.id,
        removedHow: "uploader", restoreUntil: new Date(now.getTime() + 60 * 60 * 1000), purgeAt: new Date(now.getTime() + 60 * 60 * 1000),
      });
      const got = await inOrder("restoreFile", () => restoreFile(full, rt, me(o), id, {}));
      expect(got.map((l) => l.rank)).toEqual([0]);
      expect(got[0].sql).toContain("for key share");
      const q = log.map((s) => s.replace(/\s+/g, " ").toLowerCase());
      const share = q.findIndex((s) => s === got[0].full);
      const message = q.findIndex((s) => / from "messages"/.test(s) && / for share\b/.test(s));
      const file = q.findIndex((s) => / from "files"/.test(s) && / for update\b/.test(s));
      const update = q.findIndex((s) => s.startsWith(`update "files"`));
      expect(message, "the message row FOR SHARE after the room").toBeGreaterThan(share);
      expect(file, "the file row FOR UPDATE after the message").toBeGreaterThan(message);
      expect(update).toBeGreaterThan(file);
      expect((await db.select({ state: files.state }).from(files).where(eq(files.id, id)))[0].state).toBe("ready");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("a model build's start and its file's store (MODEL-DOCS-SPEC CAD1c): the room first, then the bytes lock, then the seq", async () => {
    const { o, roomId } = await fixture();
    const store = new DocStore({ db });
    const full = { ...ctx(), names: { ready: true }, limits: new AgentLimits({ overrides: { "doc.lines.room": 0 } }), now: () => new Date() } as never;
    const doc = await createDoc(full, store, me(o), roomId, { kind: "model", title: unique("Locked model"), lang: "cadquery" }, {}, undefined, { models: true });
    const rt = new ModelsRuntime();
    const file = stl([[0, 0, 0, 10, 0, 0, 0, 10, 0]]);
    const q = () => log.map((s) => s.replace(/\s+/g, " ").toLowerCase());

    // The start: shareRoom, the doc read again under it, the bytes lock with its own lock_timeout around it, then the
    // retention pass and the budget SUMs (CAD1c part 2), then the model_docs seq UPDATE, then the build's insert.
    const got = await inOrder("postBuild", () => postBuild(full, rt, me(o), doc.id, {
      source: doc.text, sourceVersion: doc.version, files: [{ format: "stl", size: file.length, sha256: sha256(file) }],
    }, {}));
    expect(got[0].sql).toContain("for key share");
    const start = q();
    const share = start.findIndex((s) => s === got[0].full);
    const lock = start.findIndex((s) => s.includes(`pg_advisory_xact_lock(${MODEL_BYTES_LOCK})`));
    const seq = start.findIndex((s) => s.startsWith(`update "model_docs"`));
    const insert = start.findIndex((s) => s.startsWith(`insert into "model_builds"`));
    expect(lock, "the bytes lock after the room").toBeGreaterThan(share);
    expect(start[lock - 1]).toContain("set_config('lock_timeout'");
    expect(start[lock + 1]).toContain("set_config('lock_timeout'");
    expect(seq, "the seq UPDATE after the bytes lock").toBeGreaterThan(lock);
    expect(insert, "the build's insert after the seq").toBeGreaterThan(seq);
    // Part 2: the retention pass's read of the model's ready builds and the budgets' SUMs (model, room, site) sit
    // between the bytes lock and the seq, so one model's byte totals can't move under a start.
    const retention = start.findIndex((s, i) => i > lock && /from "model_builds"/.test(s) && /"state" = \$/.test(s));
    const sums = start.map((s, i) => (i > lock && i < seq && /sum\(/.test(s) ? i : -1)).filter((i) => i >= 0);
    expect(retention, "the retention pass after the bytes lock").toBeGreaterThan(lock);
    expect(retention, "the retention pass before the seq").toBeLessThan(seq);
    expect(sums.length, "the budget SUMs between the bytes lock and the seq").toBeGreaterThanOrEqual(4);
    expect(got.slice(1).some((l) => l.rank < 4), "nothing of steps 1-3 after the room").toBe(false);

    // The store: shareRoom before the maker's re-check and before the build row FOR UPDATE and the blob's insert.
    const [build] = await db.select().from(schema.modelBuilds).where(eq(schema.modelBuilds.docId, doc.id));
    const put = await inOrder("storeFile", () => storeFile(full, rt, me(o), build, "stl", file, {}));
    expect(put[0].sql).toContain("for key share");
    const stored = q();
    const room = stored.findIndex((s) => s === put[0].full);
    const recheck = stored.findIndex((s, i) => i > room && /"room_members"/.test(s) && /"docs"/.test(s));    const row = stored.findIndex((s) => / from "model_builds"/.test(s) && / for update$/.test(s));
    const blob = stored.findIndex((s) => s.startsWith(`insert into "model_blobs"`));
    expect(recheck, "the maker read again after the room").toBeGreaterThan(room);
    expect(row, "the build row after the re-check").toBeGreaterThan(recheck);
    expect(blob, "the blob after the build row").toBeGreaterThan(row);
    await store.shutdown();
  });

  // 2026-12-05 (models on the MCP door, mcp/models.ts): add_model_build is REST's postBuild then storeFile, so one call
  // sends both transactions in REST's order: the start (room, bytes lock, seq, insert), then the store (room, the maker
  // read again, the build row FOR UPDATE, the blob).
  it("add_model_build over MCP: the start's order, then the store's, in one call", async () => {
    const modelsApp = buildApp({
      db, bus, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, models: { enabled: true, runtime: new ModelsRuntime({ limits: { sweepEveryMs: 0 } }) },
    });
    await modelsApp.ready();
    try {
      const o = await person(modelsApp, unique("Owner"));
      const roomId = await roomWith(o, [], unique("room"));
      const made = await o.req("POST", "agents", { name: unique("Door Maker") });
      const key = made.json().key as string;
      expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: made.json().agent.id })).statusCode).toBe(201);
      const doc = await mcpCall(modelsApp, key, "create_doc", { roomId, kind: "model", title: unique("Door model"), lang: "cadquery" });
      expect(doc.isError, doc.text).toBe(false);
      const file = stl([[0, 0, 0, 10, 0, 0, 0, 10, 0]]);
      const got = await inOrder("add_model_build", async () => {
        const r = await mcpCall(modelsApp, key, "add_model_build", { docId: JSON.parse(doc.text).id, source: null, stlBase64: Buffer.from(file).toString("base64") });
        expect(r.isError, r.text).toBe(false);
      });
      expect(got[0].sql).toContain("for key share");
      const all = log.map((s) => s.replace(/\s+/g, " ").toLowerCase());
      const shares = all.map((s, i) => (/from "rooms"/.test(s) && / for key share\b/.test(s) ? i : -1)).filter((i) => i >= 0);
      const lock = all.findIndex((s) => s.includes(`pg_advisory_xact_lock(${MODEL_BYTES_LOCK})`));
      const seq = all.findIndex((s) => s.startsWith(`update "model_docs"`));
      const insert = all.findIndex((s) => s.startsWith(`insert into "model_builds"`));
      const store = shares.find((i) => i > insert)!;
      const row = all.findIndex((s, i) => i > store && / from "model_builds"/.test(s) && / for update$/.test(s));
      const blob = all.findIndex((s) => s.startsWith(`insert into "model_blobs"`));
      expect(shares[0], "the start's room first").toBeLessThan(lock);
      expect(seq, "the seq after the bytes lock").toBeGreaterThan(lock);
      expect(insert, "the build after the seq").toBeGreaterThan(seq);
      expect(store, "the store's room after the start's insert").toBeGreaterThan(insert);
      expect(row, "the build row FOR UPDATE after the store's room").toBeGreaterThan(store);
      expect(blob, "the blob after the build row").toBeGreaterThan(row);
    } finally {
      await modelsApp.close();
    }
  });
});

/** The name_keys statements of one call, in the order sent: lock (SELECT ... FOR UPDATE), delete, insert. */
function nameKeyStatements(statements: string[]) {
  return statements
    .map((raw) => raw.replace(/\s+/g, " ").toLowerCase())
    .filter((q) => /"name_keys"/.test(q) && (/ for update\b/.test(q) || /^(delete from|insert into|update) "name_keys"/.test(q)));
}

describe("lock order: blocks, DM requests and the reaction cap (core/common.ts step 3g, decisions 7, 8 and 10)", () => {
  const normal = () => log.map((raw) => raw.replace(/\s+/g, " ").toLowerCase());
  const pairLockAt = (q: string[]) => q.findIndex((s) => s.includes("pg_advisory_xact_lock") && s.includes(String(PAIR_LOCK)));

  it("a block takes the pair lock first, then the DM's room FOR UPDATE, then only its own rows", async () => {
    const a = await person(app, unique("Blocker"));
    const b = await person(app, unique("Blocked"));
    await roomWith(a, [b], unique("shared"));
    const dm = await openDm(ctx() as never, me(a), me(b), {});
    log.length = 0;
    expect(await blockPerson(ctx() as never, me(a), b.id, {})).toBe(true);
    const q = normal();
    const pair = pairLockAt(q);
    const room = q.findIndex((s) => /from "rooms"/.test(s) && / for update$/.test(s));
    expect(pair, "the pair lock").toBeGreaterThanOrEqual(0);
    expect(room, "the DM's room FOR UPDATE").toBeGreaterThan(pair);
    expect(q[room]).toContain(`"rooms"."id" = $1`);
    expect(locks(log).map((l) => l.rank)).toEqual([0]); // the DM's room, and no agent, standing or member row
    expect(dm.room?.dm).toBe(true);
    // An unblock is one DELETE and its audit row: no lock at all.
    log.length = 0;
    expect(await unblockPerson(ctx() as never, me(a), b.id, {})).toBe(true);
    expect(pairLockAt(normal())).toBe(-1);
    expect(locks(log)).toEqual([]);
  });

  it("an open that makes a DM, a request, an accept and a decline take the pair lock first and no ranked row", async () => {
    const a = await person(app, unique("Opener"));
    const b = await person(app, unique("Other"));
    await roomWith(a, [b], unique("private"));
    log.length = 0;
    expect((await openDm(ctx() as never, me(a), me(b), {})).created).toBe(true);
    expect(pairLockAt(normal()), "openDm").toBeGreaterThanOrEqual(0);
    expect(locks(log), "openDm").toEqual([]);
    // Two who share only a public room: a request, then its answers.
    const c = await person(app, unique("Asker"));
    const d = await person(app, unique("Asked"));
    const pub = await roomWith(c, [d], unique("public"));
    expect((await c.req("PATCH", `rooms/${pub}`, { visibility: "public", confirm: true })).statusCode).toBe(200);
    for (const [name, call] of [
      ["request", () => openDm(ctx() as never, me(c), me(d), {})],
      ["decline", async () => declineDmRequest(ctx() as never, me(d), (await listDmRequests(ctx() as never, me(d))).requests[0].id, {})],
    ] as const) {
      log.length = 0;
      await call();
      expect(pairLockAt(normal()), name).toBe(normal().findIndex((s) => s.includes("pg_advisory_xact_lock")));
      expect(locks(log), name).toEqual([]);
    }
    const e = await person(app, unique("Asker 2"));
    const pub2 = await roomWith(e, [], unique("public 2"));
    expect((await e.req("PATCH", `rooms/${pub2}`, { visibility: "public", confirm: true })).statusCode).toBe(200);
    expect((await d.req("POST", `rooms/${pub2}/join`)).statusCode).toBe(200);
    expect((await openDm(ctx() as never, me(e), me(d), {})).requested).toBeTruthy();
    const id = (await listDmRequests(ctx() as never, me(d))).requests[0].id;
    log.length = 0;
    expect((await acceptDmRequest(ctx() as never, me(d), id, {})).created).toBe(true);
    expect(pairLockAt(normal()), "accept").toBeGreaterThanOrEqual(0);
    expect(locks(log), "accept").toEqual([]);
  });

  it("a reaction's add takes the room KEY SHARE, then the message row FOR NO KEY UPDATE; a removal takes no message lock", async () => {
    const { o, roomId } = await fixture();
    const msg = await postMessage(ctx(), me(o), roomId, { body: "react to me" }, {});
    log.length = 0;
    await setReaction(ctx(), me(o), msg.id, "👍", true, {});
    const q = normal();
    const room = q.findIndex((s) => /from "rooms"/.test(s) && / for key share$/.test(s));
    const message = q.findIndex((s) => /from "messages"/.test(s) && / for no key update$/.test(s));
    expect(room).toBeGreaterThanOrEqual(0);
    expect(message, "the message row lock").toBeGreaterThan(room);
    expect(locks(log).map((l) => l.rank)).toEqual([0]);
    log.length = 0;
    await setReaction(ctx(), me(o), msg.id, "👍", false, {});
    expect(normal().some((s) => /from "messages"/.test(s) && / for no key update$/.test(s))).toBe(false);
  });
});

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

describe("lock order: the forums (SPACES-SPEC F1, step 3f)", () => {
  // Outside the room chain (core/common.ts step 3f): a new account's own users row FOR NO KEY UPDATE, then category rows
  // FOR UPDATE (ascending id), then the thread row FOR UPDATE, then a post row FOR NO KEY UPDATE; never a room, agent,
  // standing, member, board, doc or table row.
  const forumLocks = () => log.map((raw) => raw.replace(/\s+/g, " ").toLowerCase()).flatMap((q) => {
    const mode = / for (update|no key update|share|key share)( of "[a-z_]+")?$/.exec(q);
    const table = /from "([a-z_]+)"/.exec(q)?.[1];
    return mode && table ? [`${table} ${mode[1]}`] : [];
  });
  const call = async (p: Person, method: "POST" | "PATCH", url: string, payload: object) => {
    log.length = 0;
    const res = await p.req(method, url, payload);
    expect(res.statusCode, res.body).toBeLessThan(300);
    expect(locks(log), `${method} ${url}: a ranked room-chain row`).toEqual([]);
    return { res, got: forumLocks() };
  };

  it("start, reply, edit, hide, pin with a move, a category's change: each in the order", async () => {
    const a = await person(app, unique("Forum A"));
    const b = await person(app, unique("Forum B"));
    const mod = await person(app, unique("Forum Mod"));
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, mod.id));
    const started = await call(a, "POST", "forums/c/general/threads", { title: "Lock order", body: "first" });
    expect(started.got).toEqual(["users no key update"]); // a new account's first-day count; the thread is new
    const th = started.res.json() as { id: string; posts: { id: string }[] };
    expect((await call(b, "POST", `forums/t/${th.id}/posts`, { body: "second" })).got).toEqual(["users no key update", "forum_threads update"]);
    expect((await call(a, "PATCH", `forums/posts/${th.posts[0].id}`, { body: "first, edited" })).got).toEqual(["forum_threads update", "forum_posts no key update"]);
    expect((await call(mod, "POST", `admin/forums/posts/${th.posts[0].id}/hide`, { reason: "test" })).got).toEqual(["forum_threads update", "forum_posts no key update"]);
    expect((await call(mod, "PATCH", `admin/forums/t/${th.id}`, { category: "help-and-feedback", pinned: true })).got).toEqual(["forum_categories update", "forum_threads update"]);
    expect((await call(mod, "PATCH", "admin/forums/categories/general", { position: 3 })).got).toEqual(["forum_categories update"]);
  });

  // SPACES-SPEC F3 (2026-12-05): an agent's reply, edit and delete take its own agents row FOR SHARE first (step 2's rank:
  // its owner's setting holds while it writes), then the thread FOR UPDATE (and the post); the only ranked row they take.
  it("an agent's reply, edit and delete: its own agents row FOR SHARE, then the thread (and the post)", async () => {
    const owner = await person(app, unique("Forum Owner"));
    const started = await call(owner, "POST", "forums/c/general/threads", { title: "Agents' lock order", body: "first" });
    const th = started.res.json() as { id: string };
    const made = (await owner.req("POST", "agents", { name: unique("Forum Lock Bot") })).json() as { key: string; agent: { id: string } };
    expect((await owner.req("PUT", `agents/${made.agent.id}/forums`, { access: "reply" })).statusCode).toBe(200);
    const bearer = (method: "POST" | "PATCH" | "DELETE", url: string, payload?: object) =>
      app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${made.key}` }, ...(payload ? { payload } : {}) });
    expect((await app.inject({ method: "GET", url: "/api/v1/forums", headers: { authorization: `Bearer ${made.key}` } })).statusCode).toBe(200); // the key's stamp, written now
    const steps: [() => ReturnType<typeof bearer>, string[]][] = [];
    let postId = "";
    steps.push([() => bearer("POST", `forums/t/${th.id}/posts`, { body: "from the agent" }), ["agents share", "forum_threads update"]]);
    steps.push([() => bearer("PATCH", `forums/posts/${postId}`, { body: "edited" }), ["agents share", "forum_threads update", "forum_posts no key update"]]);
    steps.push([() => bearer("DELETE", `forums/posts/${postId}`), ["agents share", "forum_threads update", "forum_posts no key update"]]);
    for (const [run, want] of steps) {
      log.length = 0;
      const res = await run();
      expect(res.statusCode, res.body).toBeLessThan(300);
      if (!postId) postId = res.json().id as string;
      const ranked = locks(log);
      expect(ranked.map((l) => l.rank), ranked.map((l) => l.sql).join(" | ")).toEqual([1]);
      expect(forumLocks()).toEqual(want);
    }
  });

  // 2026-12-05 (agents start threads at their owner's word) and card #13: an agent's thread start takes its own agents
  // row FOR SHARE (step 2's rank), then its owner's FORUM_THREADS_LOCK (one owner's starts queue there, so the day's
  // counts are exact), then its category FOR KEY SHARE (the switch holds: a category change takes every category FOR
  // UPDATE first), and nothing else ranked; the thread is new.
  it("an agent's thread start: its own agents row FOR SHARE, its owner's lock, its category FOR KEY SHARE", async () => {
    const owner = await person(app, unique("Forum Thread Owner"));
    const mod = await person(app, unique("Forum Thread Mod"));
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, mod.id));
    expect((await mod.req("PATCH", "admin/forums/categories/general", { agentsStart: true })).statusCode).toBe(200);
    const made = (await owner.req("POST", "agents", { name: unique("Forum Thread Bot") })).json() as { key: string; agent: { id: string } };
    expect((await owner.req("PUT", `agents/${made.agent.id}/forums`, { access: "threads" })).statusCode).toBe(200);
    const headers = { authorization: `Bearer ${made.key}` };
    expect((await app.inject({ method: "GET", url: "/api/v1/forums", headers })).statusCode).toBe(200); // the key's stamp, written now
    log.length = 0;
    const res = await app.inject({ method: "POST", url: "/api/v1/forums/c/general/threads", headers, payload: { title: "An agent's thread", body: "first" } });
    expect(res.statusCode, res.body).toBe(201);
    const ranked = locks(log);
    expect(ranked.map((l) => l.rank), ranked.map((l) => l.sql).join(" | ")).toEqual([1]);
    expect(forumLocks()).toEqual(["agents share", "forum_categories key share"]);
    const q = log.map((raw) => raw.replace(/\s+/g, " ").toLowerCase());
    const agentRow = q.findIndex((s) => /from "agents" .* for share$/.test(s));
    const ownerLock = q.findIndex((s) => s.includes(`pg_advisory_xact_lock(${FORUM_THREADS_LOCK}, hashtext(`));
    const category = q.findIndex((s) => /from "forum_categories" .* for key share$/.test(s));
    expect(agentRow, "the agents row").toBeGreaterThanOrEqual(0);
    expect(ownerLock, "the owner's lock after the agents row").toBeGreaterThan(agentRow);
    expect(category, "the category after the owner's lock").toBeGreaterThan(ownerLock);
  });
});

describe("lock order: passwords and sessions (owner decision 2026-12-04 item 11)", () => {
  // Outside the chain (core/common.ts): CHANGE PASSWORD updates its own users row, then deletes its sessions rows; SIGN
  // OUT EVERYWHERE deletes sessions rows; a reset by code takes its password_resets row (the conditional UPDATE), then
  // the person's users row, then their sessions rows; making a code deletes and inserts password_resets rows (and since
  // review B-11 inserts the person's notifications row). No room,
  // agent, standing or member row, and no explicit lock at all.
  const writes = () => log.map((raw) => raw.replace(/\s+/g, " ").toLowerCase()).filter((s) => /^(update|delete|insert)/.test(s))
    .map((s) => /^(update|delete from|insert into) "([a-z_]+)"/.exec(s)!.slice(1).join(" "));
  it("change, sign out everywhere, make a code and use it: own rows only, in one order, no ranked row", async () => {
    const email = `lock-pw-${Date.now()}@example.com`;
    const up = await app.inject({
      method: "POST", url: "/api/v1/auth/signup", headers: { "x-commons": "1" },
      payload: { email, password: "correct horse battery", displayName: unique("Pw") },
    });
    const sid = up.cookies.find((c) => c.name === "commons_session")!.value;
    const as = (url: string, payload?: object) => app.inject({
      method: "POST", url: `/api/v1/${url}`, headers: { "x-commons": "1" }, cookies: { commons_session: sid }, ...(payload ? { payload } : {}),
    });
    log.length = 0;
    expect((await as("me/password", { currentPassword: "correct horse battery", newPassword: "another horse battery" })).statusCode).toBe(204);
    expect(writes()).toEqual(["update users", "delete from sessions", "insert into audit_log"]);
    expect(locks(log)).toEqual([]);
    const admin = await person(app, unique("Lock Admin"));
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, admin.id));
    log.length = 0;
    const made = await admin.req("POST", "admin/password-resets", { email });
    expect(made.statusCode, made.body).toBe(201);
    // Review B-11 (2026-12-06): then the person's bell row (a notifications INSERT, last; it takes no lock).
    expect(writes()).toEqual(["delete from password_resets", "insert into password_resets", "insert into audit_log", "insert into notifications"]);
    expect(locks(log)).toEqual([]);
    log.length = 0;
    const used = await app.inject({
      method: "POST", url: "/api/v1/auth/reset", headers: { "x-commons": "1" },
      payload: { email, code: made.json().code, newPassword: "a third horse battery" },
    });
    expect(used.statusCode, used.body).toBe(204);
    expect(writes()).toEqual(["update password_resets", "update users", "delete from sessions", "insert into audit_log"]);
    expect(locks(log)).toEqual([]);
    log.length = 0;
    expect((await admin.req("POST", "auth/logout-all")).statusCode).toBe(204);
    expect(writes()).toEqual(["delete from sessions", "insert into audit_log"]);
    expect(locks(log)).toEqual([]);
  });

  // Operations (2026-12-05, ops/operators.ts): a grant and a revoke are one conditional UPDATE of the person's users row
  // and their audit row, outside the chain like a site invite's revoke; the same value again writes nothing.
  it("an operator's grant and revoke: the users row, then the audit row; no ranked row", async () => {
    const admin = await person(app, unique("Ops Lock Admin"));
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, admin.id));
    const helper = await person(app, unique("Ops Lock Helper"));
    const [{ email }] = await db.select({ email: users.email }).from(users).where(eq(users.id, helper.id));
    log.length = 0;
    expect((await admin.req("POST", "admin/operators", { email })).statusCode).toBe(201);
    expect(writes()).toEqual(["update users", "insert into audit_log"]);
    expect(locks(log)).toEqual([]);
    log.length = 0;
    expect((await admin.req("POST", "admin/operators", { email })).statusCode).toBe(200);
    expect(writes()).toEqual(["update users"]); // the guarded UPDATE matches no row: nothing changes
    log.length = 0;
    expect((await admin.req("DELETE", `admin/operators/${helper.id}`)).statusCode).toBe(204);
    expect(writes()).toEqual(["update users", "insert into audit_log"]);
    expect(locks(log)).toEqual([]);
  });
});

describe("lock order: the first-time tour (2026-12-05)", () => {
  // Outside the chain (core/common.ts): PATCH and DELETE /me/tours (accounts/tours.ts) take the person's own users row
  // FOR NO KEY UPDATE, update it, then write the audit row; a write that changes nothing updates nothing. No room, agent,
  // standing or member row.
  const tourSteps = () => log.map((raw) => raw.replace(/\s+/g, " ").toLowerCase()).flatMap((q) => {
    const mode = / for (update|no key update|share|key share)( of "[a-z_]+")?$/.exec(q);
    const table = /from "([a-z_]+)"/.exec(q)?.[1];
    if (mode && table) return [`${table} ${mode[1]}`];
    const w = /^(update|delete from|insert into) "([a-z_]+)"/.exec(q);
    return w ? [`${w[1]} ${w[2]}`] : [];
  }).filter((s) => !s.endsWith(" sessions")); // the session's own slide, the auth hook's
  it("mark, a mark that changes nothing, reset: the own users row FOR NO KEY UPDATE first; no ranked row", async () => {
    const p = await person(app, unique("Tour Lock"));
    const steps: [() => ReturnType<Person["req"]>, string[]][] = [
      [() => p.req("PATCH", "me/tours", { home: "done" }), ["users no key update", "update users", "insert into audit_log"]],
      [() => p.req("PATCH", "me/tours", { home: "skipped" }), ["users no key update"]],
      [() => p.req("DELETE", "me/tours"), ["users no key update", "update users", "insert into audit_log"]],
    ];
    for (const [run, want] of steps) {
      log.length = 0;
      const res = await run();
      expect(res.statusCode, res.body).toBe(200);
      expect(locks(log)).toEqual([]);
      expect(tourSteps()).toEqual(want);
    }
  });
});

describe("lock order: polls (POLLS 2026-12-05, step 3h)", () => {
  // A create takes the room FOR NO KEY UPDATE (creates queue for the open-poll cap), then the line's parties (the room's
  // KEY SHARE, the creator's member row FOR SHARE), then only rows it makes: the poll, its options, the line, the bells,
  // the audit row. A vote, a change and a close take the room FOR KEY SHARE, read the member row plainly, then the poll
  // row FOR UPDATE (the poll lock), then the vote row or the poll's UPDATE, then the audit row: nothing ranked after it.
  const pollSteps = () => log.map((raw) => raw.replace(/\s+/g, " ").toLowerCase()).flatMap((q) => {
    const mode = / for (update|no key update|share|key share)( of "[a-z_]+")?$/.exec(q);
    const table = /from "([a-z_]+)"/.exec(q)?.[1];
    if (mode && table) return [`${table} ${mode[1]}`];
    const w = /^(update|delete from|insert into) "([a-z_]+)"/.exec(q);
    return w ? [`${w[1]} ${w[2]}`] : [];
  }).filter((s) => /\b(rooms|room_members|agents|polls|poll_options|poll_votes|messages|notifications|audit_log)( |$)/.test(s));
  it("create, vote, change and close: each in the order", async () => {
    const { o, p, roomId } = await fixture();
    let pollId = "";
    let options: { id: string }[] = [];
    await inOrder("createPoll", async () => {
      const res = await p.req("POST", `rooms/${roomId}/polls`, { question: "In order?", options: ["Yes", "No"] });
      expect(res.statusCode, res.body).toBe(201);
      ({ id: pollId, options } = res.json() as { id: string; options: { id: string }[] });
    });
    expect(pollSteps()).toEqual([
      "rooms no key update", "rooms key share", "room_members share", "insert into polls", "insert into poll_options",
      "insert into messages", "insert into notifications", "insert into audit_log",
    ]);
    const steps: [string, () => ReturnType<Person["req"]>, string[]][] = [
      ["vote", () => o.req("PUT", `polls/${pollId}/vote`, { optionId: options[0].id }), ["rooms key share", "polls update", "insert into poll_votes", "insert into audit_log"]],
      ["change", () => o.req("PUT", `polls/${pollId}/vote`, { optionId: options[1].id }), ["rooms key share", "polls update", "update poll_votes", "insert into audit_log"]],
      ["close", () => p.req("POST", `polls/${pollId}/close`), ["rooms key share", "polls update", "update polls", "insert into audit_log"]],
    ];
    for (const [name, run, want] of steps) {
      await inOrder(name, async () => {
        const res = await run();
        expect(res.statusCode, res.body).toBe(200);
      });
      expect(pollSteps(), name).toEqual(want);
    }
  });
});

describe("lock order: friends (FRIENDS 2026-12-06, step 3i)", () => {
  // Every friends write takes the principals' pair lock first; an ask then the asker's own FRIENDS_LOCK; an agent's ask or
  // accept then its own agents row FOR SHARE; then only step-4 rows. No ranked row (no room, standing or member row).
  const normal = () => log.map((raw) => raw.replace(/\s+/g, " ").toLowerCase());
  const at = (q: string[], cls: number) => q.findIndex((s) => s.includes("pg_advisory_xact_lock") && s.includes(String(cls)));
  it("a person's ask and accept; an agent's ask: the pair lock, then the asker's lock, then its switch FOR SHARE", async () => {
    const a = await person(app, unique("Asker"));
    const b = await person(app, unique("Asked"));
    const roomId = await roomWith(a, [b], unique("friends"));
    log.length = 0;
    const asked = await a.req("POST", "friends/requests", { userId: b.id });
    expect(asked.statusCode, asked.body).toBe(201);
    let q = normal();
    expect(at(q, PAIR_LOCK), "ask: the pair lock").toBeGreaterThanOrEqual(0);
    expect(at(q, FRIENDS_LOCK), "ask: the asker's lock after it").toBeGreaterThan(at(q, PAIR_LOCK));
    expect(locks(log)).toEqual([]);
    log.length = 0;
    expect((await b.req("POST", `friends/requests/${asked.json().request.id}/accept`)).statusCode).toBe(200);
    q = normal();
    expect(at(q, PAIR_LOCK), "accept: the pair lock").toBeGreaterThanOrEqual(0);
    expect(at(q, FRIENDS_LOCK), "accept: no asker's lock").toBe(-1);
    expect(locks(log)).toEqual([]);
    // An agent (ALWAYS) asks: its agents row FOR SHARE after both advisory locks.
    const made = (await a.req("POST", "agents", { name: unique("Kit") })).json();
    await a.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id });
    await a.req("PUT", `agents/${made.agent.id}/friends`, { friends: "always" });
    log.length = 0;
    const r = await app.inject({ method: "POST", url: "/api/v1/friends/requests", headers: { authorization: `Bearer ${made.key}` }, payload: { userId: b.id } });
    expect(r.statusCode, r.body).toBe(201);
    q = normal();
    const share = q.findIndex((s) => /from "agents"/.test(s) && / for share$/.test(s));
    expect(share, "its switch FOR SHARE").toBeGreaterThan(at(q, FRIENDS_LOCK));
    expect(at(q, FRIENDS_LOCK)).toBeGreaterThan(at(q, PAIR_LOCK));
  });
});
