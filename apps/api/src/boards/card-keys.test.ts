// What: the card key allocator (boards/card-keys.ts placeCards) seen through the routes that use it: create, restore,
// move and the column delete that carries cards. (a) 300 creates into one column, (b) 300 rounds of create, archive
// and restore on one column: after every write each stored LIVE key is a valid key no longer than POSITION_KEY_MAX,
// the live order is the model's, and each rewrite of the column sends board.reset after the card's own event.
// (c) a column holding 400 archived cards beside 5 live ones: every write sends the same statements at the cards
// table, reads the same number of rows and writes the same number of rows as on a twin board with no archived card,
// and a rewrite leaves every archived row exactly as it was (key, rev, updated_at). (d) a restore lands at the end of
// the LIVE cards, and an archived row sharing a key with a live one breaks nothing. (e) the column delete carries
// live cards through the same allocator (250 cards arrive within the limit) and moves archived ones without rekeying.
// (f) a known channel, pinned so it is changed on purpose: a limited-scope agent's own create shows it, by its key,
// that a card it cannot see left the end of the column (the owner's decision 8 in PHASE3-SPEC B4a "Status").
// Why: an outside review (2026-12-03) found that only the move checked the key length (creates and restores grew a
// column's keys without end) and that a move read and rewrote archived rows too, so the 500 live cards cap did not
// bound its work. The fix is one allocator and one rule: an archived card holds no place.
// How to tell it works: `npm test -w apps/api` (in-memory PGlite, app.inject, a fake app clock, no port). The rows
// read and written are counted by wrapping the PGlite client's `query` (and each transaction's), so they are what the
// database answered, not what the code says it asked for.
// What it can't show: PGlite is one connection, so nothing here is about two transactions at once (the board lock is
// pinned by core/lock-order.test.ts); and counting rows returned says nothing of the rows PostgreSQL visits to filter
// archived ones out (there is no partial index on live cards by column: PHASE3-SPEC B4a "Status").
// What makes it stale: a change to POSITION_KEY_MAX or the key scheme (packages/shared position.ts), a new writer of
// cards.position (add it here), drizzle's PGlite session no longer calling client.query / client.transaction.
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import { POSITION_KEY_MAX, isPositionKey, keyBetween, keysSpread, type BoardView, type CardView, type CardsPage, type CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import { schema, type Db } from "../db/index.js";
import { boards, cards } from "../db/schema.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

/** One statement the database ran: its text, the rows it gave back and the rows it changed. */
interface Ran { sql: string; rows: number; affected: number }
const ran: Ran[] = [];

let client: PGlite;
let db: Db;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();
const events: BusEvent[] = [];
let t = Date.parse("2026-12-03T18:00:00Z");

/** Record every statement sent through `q.query` (the client's, and each transaction's). */
function recording<T extends { query: (...a: any[]) => Promise<any> }>(q: T): T {
  const real = q.query.bind(q);
  q.query = async (...a: any[]) => {
    const res = await real(...a);
    ran.push({ sql: String(a[0]), rows: res?.rows?.length ?? 0, affected: res?.affectedRows ?? 0 });
    return res;
  };
  return q;
}

beforeAll(async () => {
  client = new PGlite();
  const d = drizzle(client, { schema });
  await migrate(d, { migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)) });
  recording(client);
  const realTx = client.transaction.bind(client);
  client.transaction = ((fn: (tx: any) => Promise<unknown>) => realTx((tx: any) => fn(recording(tx)))) as typeof client.transaction;
  db = d as unknown as Db;
  // The room's lines are not what this file is about (boards/cards.test.ts has them): a window of 0 drops them all.
  app = buildApp({
    db, bus, clock: () => new Date(t), badKeyLimiter: new LoginLimiter(100_000),
    limits: { "board.lines.room": 0, "board.write.person": 100_000 },
  });
  bus.subscribe((ev) => events.push(ev));
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await client?.close();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
type Res = { statusCode: number; body: string; json: () => any };
const ok = <T = any>(res: Res, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return (res.body ? res.json() : undefined) as T;
};
const newBoard = async (p: Person, roomId: string) => ok<BoardView>(await p.req("POST", `rooms/${roomId}/boards`, { name: unique("Board") }), 201);
const newCard = async (p: Person, boardId: string, body: object = {}) =>
  ok<CardView>(await p.req("POST", `boards/${boardId}/cards`, { title: unique("Card"), ...body }), 201);
const move = (p: Person, cardId: string, body: object) => p.req("POST", `cards/${cardId}/move`, body);
const archive = async (p: Person, cardId: string) => ok<CardView>(await p.req("POST", `cards/${cardId}/archive`));
const restore = async (p: Person, cardId: string) => ok<CardView>(await p.req("POST", `cards/${cardId}/restore`));
const revOf = async (boardId: string) => (await db.select({ rev: boards.rev }).from(boards).where(eq(boards.id, boardId)))[0].rev;
const roomEvents = (roomId: string, from: number) =>
  events.slice(from).filter((e) => e.roomId === roomId && (e.event.startsWith("card.") || e.event.startsWith("board.")));

async function cast() {
  const [o, a] = await Promise.all(["Owner", "Member"].map((s) => person(app, unique(s))));
  const roomId = await roomWith(o, [a], unique("key room"));
  return { o, a, roomId };
}

/** A column's live rows in stored order (position, then id), and its archived rows by number. */
const liveRows = (columnId: string) =>
  db.select().from(cards).where(and(eq(cards.columnId, columnId), isNull(cards.archivedAt))).orderBy(asc(cards.position), asc(cards.id));
const archivedRows = (boardId: string) =>
  db.select().from(cards).where(and(eq(cards.boardId, boardId), isNotNull(cards.archivedAt))).orderBy(asc(cards.number));

/**
 * After one write into `columnId`: the live order is `want`, every live key is a valid key within the limit and no two
 * live cards share one. `heard` are the room's board and card events of that write, `first` the card's own event, `rev`
 * the rev the write's answer carried. A rewrite is `first` then board.reset at that rev, with the column on
 * keysSpread and every live row at that rev; anything else is `first` alone and exactly one row at the new rev.
 * Says whether the column was rewritten, and the longest live key.
 */
async function checkColumn(columnId: string, boardId: string, want: string[], heard: BusEvent[], first: string, rev: number, at: string) {
  const rows = await liveRows(columnId);
  const keys = rows.map((r) => r.position);
  expect(rows.map((r) => r.id), at).toEqual(want);
  expect(keys.every(isPositionKey), `${at}: a key this code would not make`).toBe(true);
  expect(keys.every((k) => k.length <= POSITION_KEY_MAX), `${at}: a key over ${POSITION_KEY_MAX}: ${Math.max(...keys.map((k) => k.length))}`).toBe(true);
  expect(new Set(keys).size, `${at}: two live cards on one key`).toBe(keys.length);
  const rewrote = heard.some((e) => e.event === "board.reset");
  if (rewrote) {
    expect(heard.map((e) => e.event), at).toEqual([first, "board.reset"]);
    expect(heard[1].data, at).toEqual({ boardId, rev });
    expect(keys, at).toEqual(keysSpread(keys.length));
    expect(rows.every((r) => r.rev === rev), `${at}: a rewritten card without the write's rev`).toBe(true);
  } else {
    expect(heard.map((e) => e.event), at).toEqual([first]);
    expect(rows.filter((r) => r.rev === rev).length, `${at}: one row written`).toBe(1);
  }
  return { rewrote, longest: Math.max(0, ...keys.map((k) => k.length)) };
}

describe("card keys: creates and restores stay within the limit (review 2026-12-03, F01)", () => {
  it("300 creates into one column: every live key valid and within the limit, in order, board.reset for each rewrite", async () => {
    const { o, a, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const id = board.board.id;
    const doing = board.columns[1];
    const want: string[] = [];
    let resets = 0;
    let longest = 0;
    let rev = await revOf(id);
    for (let i = 0; i < 300; i++) {
      t += 1_000;
      const mark = events.length;
      const made = await newCard(i % 2 ? o : a, id, { columnId: doing.id });
      want.push(made.id);
      expect(made.rev, `create ${i}`).toBe(++rev); // one rev a create, rewrite or not
      const seen = await checkColumn(doing.id, id, want, roomEvents(roomId, mark), "card.created", made.rev, `create ${i}`);
      if (seen.rewrote) resets++;
      longest = Math.max(longest, seen.longest);
      expect(made.position, `create ${i}`).toBe((await liveRows(doing.id)).at(-1)!.position);
    }
    expect(resets).toBeGreaterThanOrEqual(1); // appends alone do pass the limit: the rewrite is what holds it
    expect(longest).toBeGreaterThan(20);
    expect(await revOf(id)).toBe(rev);
    // What a reader gets is that order.
    const read = ok<BoardView>(await o.req("GET", `boards/${id}`));
    expect(read.cards.filter((c) => c.columnId === doing.id).map((c) => c.id)).toEqual(want);
  }, 300_000);

  it("300 rounds of create, archive, restore on one column: the same, and each restore lands at the end", async () => {
    const { o, a, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const id = board.board.id;
    const todo = board.columns[0];
    const want: string[] = [];
    const resets = { create: 0, restore: 0 };
    let longest = 0;
    for (let i = 0; i < 300; i++) {
      const who = i % 2 ? o : a;
      t += 1_000;
      let mark = events.length;
      const made = await newCard(who, id);
      want.push(made.id);
      const c = await checkColumn(todo.id, id, want, roomEvents(roomId, mark), "card.created", made.rev, `round ${i} create`);
      // The column's first card leaves the board and comes back: at the end, whatever key it had.
      t += 1_000;
      mark = events.length;
      const first = want.shift()!;
      const gone = await archive(who, first);
      expect(roomEvents(roomId, mark).map((e) => e.event), `round ${i} archive`).toEqual(["card.updated"]);
      expect((await liveRows(todo.id)).map((r) => r.id), `round ${i} archive`).toEqual(want);
      t += 1_000;
      mark = events.length;
      const back = await restore(who, first);
      want.push(first);
      expect([back.id, back.archived, back.rev], `round ${i}`).toEqual([first, undefined, gone.rev + 1]);
      const r = await checkColumn(todo.id, id, want, roomEvents(roomId, mark), "card.updated", back.rev, `round ${i} restore`);
      if (c.rewrote) resets.create++;
      if (r.rewrote) resets.restore++;
      longest = Math.max(longest, c.longest, r.longest);
    }
    expect(want).toHaveLength(300);
    expect(resets.create + resets.restore).toBeGreaterThanOrEqual(2); // 600 appends
    expect(longest).toBeGreaterThan(20);
    const read = ok<BoardView>(await o.req("GET", `boards/${id}`));
    expect(read.cards.map((c) => c.id)).toEqual(want);
  }, 300_000);

  it("a key already over the limit at a column's end (written before this fix) is healed by the next create, and by the next restore", async () => {
    const { o, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const id = board.board.id;
    const todo = board.columns[0];
    const [c1, c2, shelved] = [await newCard(o, id), await newCard(o, id), await newCard(o, id)];
    await archive(o, shelved.id);
    const long = `${"z".repeat(POSITION_KEY_MAX)}V`; // a valid key, one character too long
    expect(isPositionKey(long)).toBe(true);
    for (const how of ["create", "restore"] as const) {
      const before = (await liveRows(todo.id)).map((r) => r.id);
      expect(before.slice(0, 2), how).toEqual([c1.id, c2.id]);
      await db.update(cards).set({ position: long }).where(eq(cards.id, before.at(-1)!)); // the column's last live card
      t += 1_000;
      const mark = events.length;
      const placed = how === "create" ? await newCard(o, id) : await restore(o, shelved.id);
      const want = [...before, placed.id];
      const seen = await checkColumn(todo.id, id, want, roomEvents(roomId, mark), how === "create" ? "card.created" : "card.updated", placed.rev, how);
      expect(seen.rewrote, how).toBe(true);
      // The answer carries the key the rewrite gave the card, and its version is untouched.
      expect([placed.position, placed.version], how).toEqual([(await liveRows(todo.id)).at(-1)!.position, 1]);
    }
  });
});

describe("card keys: archived cards hold no place (review 2026-12-03, F02)", () => {
  /** The statements one call sent at the cards table, as the database answered them. */
  async function traced<T>(fn: () => Promise<T>): Promise<{ out: T; stmts: Ran[] }> {
    const mark = ran.length;
    const out = await fn();
    return { out, stmts: ran.slice(mark).filter((s) => /\bcards\b/.test(s.sql)) };
  }

  /**
   * A board whose Doing column holds 5 live cards (made through the route) and `archivedCount` archived ones written
   * straight into the table with keys of every kind: a live card's own key, an ordinary key, a malformed one, one far
   * over the limit that sorts after everything, and one that sorts before everything. One more live card waits in To do.
   */
  async function scene(archivedCount: number) {
    const { o, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const id = board.board.id;
    const [todo, doing] = board.columns;
    const live: CardView[] = [];
    for (let i = 0; i < 5; i++) { t += 1_000; live.push(await newCard(o, id, { columnId: doing.id })); }
    t += 1_000;
    const side = await newCard(o, id, { columnId: todo.id });
    const at = new Date(t - 500);
    const ordinary = keysSpread(Math.max(archivedCount, 1));
    const keyOf = (i: number) => [live[i % 5].position, ordinary[i], "z0", `${"y".repeat(60)}1`, "0001"][i % 5];
    if (archivedCount) {
      await db.insert(cards).values(Array.from({ length: archivedCount }, (_, i) => ({
        boardId: id, roomId, columnId: doing.id, number: i + 7, title: `archived ${i}`, position: keyOf(i),
        rev: 1, createdByType: "user" as const, createdById: o.id, createdAt: at, updatedAt: at, archivedAt: at,
      })));
    }
    await db.update(boards).set({ nextNumber: archivedCount + 7 }).where(eq(boards.id, id));
    return { o, roomId, id, todo, doing, live, side, archivedBefore: await archivedRows(id) };
  }

  /** The same writes on any scene, each with the statements it sent at the cards table. */
  async function script(s: Awaited<ReturnType<typeof scene>>) {
    const { o, id, doing, live, side } = s;
    const steps: { name: string; stmts: Ran[] }[] = [];
    const step = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
      t += 1_000;
      const { out, stmts } = await traced(fn);
      steps.push({ name, stmts });
      return out;
    };
    // A reorder among the live cards, the same move again (it writes nothing), and a card arriving from another column.
    ok(await step("reorder", () => move(o, live[4].id, { columnId: doing.id, before: live[0].id })));
    ok(await step("no-op", () => move(o, live[4].id, { columnId: doing.id, before: live[0].id })));
    ok(await step("arrive", () => move(o, side.id, { columnId: doing.id })));
    // Two live cards on one key: the next move between them rewrites the column's live cards.
    const twins = [live[1], live[2]].sort((x, y) => (x.id < y.id ? -1 : 1));
    await db.update(cards).set({ position: "V" }).where(eq(cards.id, twins[0].id));
    await db.update(cards).set({ position: "V" }).where(eq(cards.id, twins[1].id));
    const mark = events.length;
    const moved = ok<CardView>(await step("rewrite", () => move(o, live[3].id, { columnId: doing.id, before: twins[1].id })));
    const heard = roomEvents(s.roomId, mark);
    const afterRewrite = { live: await liveRows(doing.id), archived: await archivedRows(id) };
    // A create at the end, then that card archived and restored.
    const made = await step("create", () => newCard(o, id, { columnId: doing.id }));
    await step("archive", () => archive(o, made.id));
    const back = await step("restore", () => restore(o, made.id));
    return { steps, moved, heard, afterRewrite, made, back };
  }

  it("400 archived cards beside 5 live ones: a move reads and rewrites live rows only, and costs what it costs with none", async () => {
    const crowded = await scene(400);
    const bare = await scene(0);
    expect(crowded.archivedBefore).toHaveLength(400);
    const withArchive = await script(crowded);
    const without = await script(bare);

    // The rewrite: card.updated then board.reset, the six live cards on fresh keys at the move's rev.
    for (const run of [withArchive, without]) {
      expect(run.heard.map((e) => e.event)).toEqual(["card.updated", "board.reset"]);
      expect(run.afterRewrite.live.map((r) => r.position)).toEqual(keysSpread(6));
      expect(run.afterRewrite.live.every((r) => r.rev === run.moved.rev)).toBe(true);
    }
    // No archived row was touched by the rewrite, or by anything else in the script: the key, the rev, updated_at,
    // the column and the archive stamp are what they were.
    const frozen = (rows: typeof crowded.archivedBefore) => rows.map((r) => [r.id, r.columnId, r.position, r.rev, r.version, r.updatedAt.getTime(), r.archivedAt!.getTime()]);
    expect(frozen(withArchive.afterRewrite.archived)).toEqual(frozen(crowded.archivedBefore));
    expect(frozen(await archivedRows(crowded.id))).toEqual(frozen(crowded.archivedBefore));
    const atMoveRev = await db.select({ id: cards.id }).from(cards).where(and(eq(cards.boardId, crowded.id), eq(cards.rev, withArchive.moved.rev)));
    expect(atMoveRev).toHaveLength(6); // the rows the rewrite wrote: the five others and the mover

    // The cost: with 400 archived cards every write sends the same statements at the cards table, gets the same number
    // of rows back and changes the same number of rows as with none.
    expect(withArchive.steps.map((s) => s.name)).toEqual(without.steps.map((s) => s.name));
    for (const [i, s] of withArchive.steps.entries()) {
      expect(s.stmts.length, s.name).toBeGreaterThan(0);
      expect(s.stmts, s.name).toEqual(without.steps[i].stmts);
    }
    const rewrite = withArchive.steps.find((s) => s.name === "rewrite")!.stmts;
    const rekeyed = rewrite.filter((s) => /update cards set position/.test(s.sql));
    expect(rekeyed.map((s) => s.affected)).toEqual([5]); // one statement, the five other live cards
    expect(Math.max(...rewrite.map((s) => s.rows))).toBeLessThanOrEqual(6); // no read brought an archived row back
    expect(withArchive.steps.find((s) => s.name === "no-op")!.stmts.every((s) => s.affected === 0)).toBe(true);

    // The board still reads right, and the archived list still pages by number with all 400 (and then the rest).
    const read = ok<BoardView>(await crowded.o.req("GET", `boards/${crowded.id}`));
    expect(read.cards.filter((c) => c.columnId === crowded.doing.id).map((c) => c.id)).toEqual((await liveRows(crowded.doing.id)).map((r) => r.id));
    expect(read.cards).toHaveLength(7);
    const page = ok<CardsPage>(await crowded.o.req("GET", `boards/${crowded.id}/cards?archived=1&limit=100`));
    expect(page.cards.map((c) => c.number)).toEqual(Array.from({ length: 100 }, (_, i) => 406 - i));
    expect(page.hasMore).toBe(true);
  }, 120_000);

  it("restore lands at the end among live cards; an archived card sharing a key with a live one breaks nothing", async () => {
    const { o, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const id = board.board.id;
    const todo = board.columns[0];
    const [a, b, c] = [await newCard(o, id), await newCard(o, id), await newCard(o, id)];
    await archive(o, c.id); // the column's last card, with its highest key
    await archive(o, a.id);
    t += 1_000;
    const mark = events.length;
    const backA = await restore(o, a.id);
    // After B, the last LIVE card: the key an append after B gives, which is the key C still holds in the archive.
    expect((await liveRows(todo.id)).map((r) => r.id)).toEqual([b.id, a.id]);
    expect(backA.position).toBe(keyBetween(b.position, null));
    expect(backA.position).toBe(c.position);
    const [cRow] = await db.select().from(cards).where(eq(cards.id, c.id));
    expect([cRow.position, cRow.rev]).toEqual([c.position, c.rev + 1]); // as its archive left it
    expect(roomEvents(roomId, mark).map((e) => e.event)).toEqual(["card.updated"]); // no rewrite: nothing was wrong
    // Two rows of the column on one key, one live and one archived: every read answers, in order.
    expect(ok<BoardView>(await o.req("GET", `boards/${id}`)).cards.map((x) => x.id)).toEqual([b.id, a.id]);
    expect(ok<CardsPage>(await o.req("GET", `boards/${id}/cards?archived=1`)).cards.map((x) => x.id)).toEqual([c.id]);
    expect(ok<CardView>(await o.req("GET", `cards/${c.id}`)).archived).toBe(true);
    // Moves around that key: before A, after A (where it is: nothing written), and a hint naming the archived card.
    const d = await newCard(o, id);
    expect(d.position > backA.position).toBe(true);
    ok(await move(o, d.id, { columnId: todo.id, before: a.id }));
    expect((await liveRows(todo.id)).map((r) => r.id)).toEqual([b.id, d.id, a.id]);
    const rev = await revOf(id);
    ok(await move(o, a.id, { columnId: todo.id, after: d.id }));
    ok(await move(o, a.id, { columnId: todo.id, before: c.id })); // an archived card is not there: the end, where A is
    expect(await revOf(id)).toBe(rev);
    // C comes back at the end of the live cards with a key of its own.
    const backC = await restore(o, c.id);
    expect((await liveRows(todo.id)).map((r) => r.id)).toEqual([b.id, d.id, a.id, c.id]);
    expect(backC.position > backA.position).toBe(true);
    const keys = (await liveRows(todo.id)).map((r) => r.position);
    expect(new Set(keys).size).toBe(4);
    // An archived row with a malformed key, or one far over the limit, never forces a rewrite or an error.
    const e = await newCard(o, id);
    await archive(o, e.id);
    for (const junk of ["z0", `${"z".repeat(80)}1`]) {
      await db.update(cards).set({ position: junk }).where(eq(cards.id, e.id));
      t += 1_000;
      const from = events.length;
      const f = await newCard(o, id);
      ok(await move(o, f.id, { columnId: todo.id, before: b.id }));
      expect(roomEvents(roomId, from).map((x) => x.event)).toEqual(["card.created", "card.updated"]);
      expect((await db.select().from(cards).where(eq(cards.id, e.id)))[0].position).toBe(junk);
    }
    const backE = await restore(o, e.id);
    expect((await liveRows(todo.id)).at(-1)!.id).toBe(e.id);
    expect(isPositionKey(backE.position) && backE.position.length <= POSITION_KEY_MAX).toBe(true);
  });

  it("a column deleted with moveTo: its live cards join the end through the allocator, its archived ones move unkeyed", async () => {
    const { o, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const id = board.board.id;
    const [todo, doing] = board.columns;
    const stay = [await newCard(o, id, { columnId: doing.id }), await newCard(o, id, { columnId: doing.id }), await newCard(o, id, { columnId: doing.id })];
    // 250 live cards and 3 archived ones in To do, written straight in (keys this code makes; the archived ones hold
    // a live card's key, a malformed key and an over-long one).
    const at = new Date(t);
    const spread = keysSpread(250);
    const base = { boardId: id, roomId, rev: 1, createdByType: "user" as const, createdById: o.id, createdAt: at, updatedAt: at };
    const carried = await db.insert(cards).values(Array.from({ length: 250 }, (_, i) => ({
      ...base, columnId: todo.id, number: i + 4, title: `carried ${i}`, position: spread[i],
    }))).returning({ id: cards.id, number: cards.number });
    const junk = [spread[10], "z0", `${"y".repeat(60)}1`];
    const shelved = await db.insert(cards).values(junk.map((position, i) => ({
      ...base, columnId: todo.id, number: 254 + i, title: `shelved ${i}`, position, archivedAt: at,
    }))).returning({ id: cards.id, number: cards.number });
    // And one archived card already in Doing, on a key far past every live one: it is not the column's end.
    const [resting] = await db.insert(cards).values({
      ...base, columnId: doing.id, number: 257, title: "resting", position: `${"z".repeat(60)}1`, archivedAt: at,
    }).returning();
    await db.update(boards).set({ nextNumber: 258 }).where(eq(boards.id, id));
    t += 1_000;
    const rev = await revOf(id);
    const mark = events.length;
    ok(await o.req("DELETE", `columns/${todo.id}?moveTo=${doing.id}`), 204);
    expect(await revOf(id)).toBe(rev + 1);
    expect(roomEvents(roomId, mark).map((e) => e.event)).toEqual(["board.updated", "board.reset"]);
    // After what was there, in their old order; 250 appends would pass the limit, so the column was given fresh keys.
    const rows = await liveRows(doing.id);
    expect(rows.map((r) => r.id)).toEqual([...stay.map((c) => c.id), ...carried.sort((x, y) => x.number - y.number).map((c) => c.id)]);
    expect(rows.map((r) => r.position)).toEqual(keysSpread(253));
    expect(rows.every((r) => r.rev === rev + 1)).toBe(true);
    // The archived ones changed column at the board's new rev and kept the keys they had: they hold no place.
    const moved = (await archivedRows(id)).filter((r) => shelved.some((s) => s.id === r.id));
    expect(moved.map((r) => [r.columnId, r.position, r.rev])).toEqual(junk.map((position) => [doing.id, position, rev + 1]));
    expect(await db.select({ id: cards.id }).from(cards).where(eq(cards.columnId, todo.id))).toEqual([]);
    const [restingNow] = await db.select().from(cards).where(eq(cards.id, resting.id));
    expect([restingNow.position, restingNow.rev, restingNow.updatedAt.getTime()]).toEqual([resting.position, 1, at.getTime()]);
    // A short carry needs no rewrite: three cards after the last live key.
    const more = await newBoard(o, roomId);
    const [x, y] = more.columns;
    const kept = await newCard(o, more.board.id, { columnId: y.id });
    const three = [await newCard(o, more.board.id), await newCard(o, more.board.id), await newCard(o, more.board.id)];
    ok(await o.req("DELETE", `columns/${x.id}?moveTo=${y.id}`), 204);
    const after = await liveRows(y.id);
    expect(after.map((r) => r.id)).toEqual([kept.id, ...three.map((c) => c.id)]);
    expect(after[0].position).toBe(kept.position); // untouched: its key and, below, its rev
    expect(after[0].rev).toBe(kept.rev);
    expect(after.every((r) => isPositionKey(r.position) && r.position.length <= POSITION_KEY_MAX)).toBe(true);
  });
});

// Review 2026-12-03, second pass (PHASE3-SPEC B4a "Status", "Review fix", decision 8). This pins something KNOWN, not
// a rule to protect: `position` goes to every caller, a limited-scope agent included, and a key is made from the
// column's live cards whether the caller can see them or not. So an agent can read from its own create's key that a
// card it cannot see left the end of a column. Before the fix the end was taken over archived rows too, so each probe
// pushed it on and that archive could not be read. Whether to stop sending raw keys to agents whose scope is not
// `full` is the owner's call; a slice that does so should change this test on purpose.
describe("card keys: what a limited-scope agent can read from them (known, owner's decision 8)", () => {
  it("a create's key follows the column's last live card, a hidden one too: the agent's probe changes when a person archives it", async () => {
    const { o, roomId } = await cast();
    const board = await newBoard(o, roomId);
    const id = board.board.id;
    const hidden = await newCard(o, id, { title: "HIDDEN-TITLE" });
    t += 1_000;
    const made = ok<CreatedAgentKey>(await o.req("POST", "agents", { name: unique("Key Bot") }), 201);
    ok(await o.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id }), 201);
    ok(await o.req("PATCH", `rooms/${roomId}/agents/${made.agent.id}`, { scope: "mentions" }));
    t += 1_000;
    const said: string[] = [];
    const bot = async (method: "GET" | "POST", url: string, payload?: object) => {
      const res = await app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${made.key}` }, ...(payload ? { payload } : {}) });
      said.push(res.body);
      return res;
    };
    // The agent cannot see the card: its board read lists none.
    expect(ok<BoardView>(await bot("GET", `boards/${id}`)).cards).toEqual([]);
    // A probe lands after the hidden card. Archived, it holds no place, so the next probe gets the same key.
    const probe = async () => {
      const card = ok<CardView>(await bot("POST", `boards/${id}/cards`, { title: unique("probe") }), 201);
      ok(await bot("POST", `cards/${card.id}/archive`));
      return card.position;
    };
    const behind = keyBetween(hidden.position, null);
    expect([await probe(), await probe()]).toEqual([behind, behind]);
    // A person archives the hidden card. The agent was sent nothing about it, and its next probe's key says it left.
    await archive(o, hidden.id);
    expect(await probe()).toBe(keyBetween(null, null));
    expect(keyBetween(null, null)).not.toBe(behind);
    // What does hold: no answer the agent got names the card or carries its title.
    for (const body of said) {
      expect(body).not.toContain("HIDDEN");
      expect(body).not.toContain(hidden.id);
    }
  });
});
