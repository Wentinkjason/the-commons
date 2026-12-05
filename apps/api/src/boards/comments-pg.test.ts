// What: card comments on real PostgreSQL (PG_TEST_URL; skipped, never passed, without it): a comment written while the
// recipient's mark-read of its unread card notice is still in flight (its UPDATE done, not committed). Two cases: the
// recipient is named in the new comment (the unread row would be moved to the new mention), and the recipient only
// follows the card (the unread row would stand for the new comment).
// Why: a card's comment notices keep one unread row per member and card (boards/comments.ts alreadyTold). That rule is
// only right while the row it found unread stays unread until the comment commits. A mark-read takes no board lock, so
// one committing in between left a moved mention written into a row already read (the new mention never showed
// unread), and left a follower who read in between with no row for the new comment. The fix reads those rows FOR
// UPDATE: an in-flight mark-read is waited for and its row seen as read, so the comment writes a fresh unread row.
// PGlite (the normal test database) runs one transaction at a time, so only two real connections can place the read
// inside the comment's transaction: here a transaction holds the mark-read's row lock while the comment is posted, and
// commits once the comment is waiting on it (pg_stat_activity) or has finished.
// How to tell it works: `PG_TEST_URL=postgres://user:pass@host:5432/postgres npm test -w apps/api` (the role needs
// CREATEDB; testing/pg.ts). Without the fix, both cases end with no unread row for the card.
// What makes it stale: the one-unread-row rule changing, markNotificationsRead taking a lock that orders it with
// comments, or the pool size in testing/pg.ts dropping under three connections.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { BoardView, CardView, CommentView } from "@commons/shared";
import { buildApp } from "../app.js";
import { notifications } from "../db/schema.js";
import { hasPg, pgTestDb, rowsOf } from "../testing/pg.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

type Res = { statusCode: number; body: string; json: () => any };
const ok = <T = any>(res: Res, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return (res.body ? res.json() : undefined) as T;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const unique = (s: string) => `${s} ${++n}`;

describe.skipIf(!hasPg)("card comments on PostgreSQL: a mark-read in flight while a comment is written (skipped without PG_TEST_URL)", () => {
  let pg: Awaited<ReturnType<typeof pgTestDb>>;
  let app: ReturnType<typeof buildApp>;
  beforeAll(async () => {
    pg = await pgTestDb();
    app = buildApp({ db: pg.db, badKeyLimiter: new LoginLimiter(100_000) });
    await app.ready();
  }, 120_000);
  afterAll(async () => {
    await app?.close();
    await pg?.close();
  });

  /** The card's unread card.mention / card.comment rows of one person. */
  const unreadOn = (p: Person, cardId: string) => pg.db
    .select({ id: notifications.id, kind: notifications.kind, payload: notifications.payload })
    .from(notifications)
    .where(and(eq(notifications.userId, p.id), isNull(notifications.readAt), sql`${notifications.payload}->>'cardId' = ${cardId}`));

  /** Owner O, follower F (F made the card); O's first comment gives F one unread card.comment. Returns its row id. */
  async function scene() {
    const o = await person(app, unique("Owner"));
    const f = await person(app, unique("Follower"));
    const roomId = await roomWith(o, [f], unique("read race room"));
    const board = ok<BoardView>(await o.req("POST", `rooms/${roomId}/boards`, { name: unique("Board") }), 201);
    const card = ok<CardView>(await f.req("POST", `boards/${board.board.id}/cards`, { title: unique("F's card") }), 201);
    ok(await o.req("POST", `cards/${card.id}/comments`, { body: "a first comment" }), 201);
    const [row] = await unreadOn(f, card.id);
    expect(row?.kind).toBe("card.comment");
    return { o, f, card, rowId: row.id };
  }

  /**
   * F's mark-read of `rowId`, held open (its UPDATE done, not committed) while `post` starts; committed once the post is
   * waiting on a lock or has finished. Returns the post's answer.
   */
  async function postWhileReadInFlight(rowId: string, post: () => Promise<Res>): Promise<Res> {
    let posted!: Promise<Res>;
    await pg.db.transaction(async (tx) => {
      await tx.update(notifications).set({ readAt: sql`now()` }).where(eq(notifications.id, rowId));
      let settled = false;
      posted = post();
      posted.then(() => { settled = true; }, () => { settled = true; });
      for (const end = Date.now() + 15_000; !settled; await sleep(10)) {
        const [w] = rowsOf<{ n: number }>(await pg.db.execute(sql`
          select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`));
        if (w && Number(w.n) > 0) break;
        if (Date.now() > end) throw new Error("the comment neither finished nor waited on a lock");
      }
    });
    return posted;
  }

  it("named while the read is in flight: a fresh unread card.mention, not a mention written into the read row", async () => {
    const { o, f, card, rowId } = await scene();
    const res = await postWhileReadInFlight(rowId, () =>
      o.req("POST", `cards/${card.id}/comments`, { body: "can you look?", mentions: [{ type: "user", id: f.id }] }));
    const said = ok<CommentView>(res, 201);
    const unread = await unreadOn(f, card.id);
    expect(unread.map((r) => [r.kind, (r.payload as { commentId?: string }).commentId])).toEqual([["card.mention", said.id]]);
    expect(unread[0].id).not.toBe(rowId); // the read row stays read, as F left it
    const bell = ok<{ unread: number }>(await f.req("GET", "notifications"));
    expect(bell.unread).toBe(1);
  }, 60_000);

  it("following while the read is in flight: a fresh unread card.comment for the new comment", async () => {
    const { o, f, card, rowId } = await scene();
    const res = await postWhileReadInFlight(rowId, () => o.req("POST", `cards/${card.id}/comments`, { body: "a second comment" }));
    const said = ok<CommentView>(res, 201);
    const unread = await unreadOn(f, card.id);
    expect(unread.map((r) => [r.kind, (r.payload as { commentId?: string }).commentId])).toEqual([["card.comment", said.id]]);
  }, 60_000);
});
