// What: beta card #8 (2026-12-10), "card move, edit, comment and archive post no room activity line". Each of the four
// acts, done right after the card was made (the case the old skip rule swallowed), writes exactly one line in the room;
// a no-op edit (the same values) and a no-op move (where it is) write none; a burst of one act by one member on one
// card within 60 s is one line; and no line names a card to an agent whose scope hides that card, on REST and in the
// wait.
// Why: the skip rule held off ANY second line for a card from the same actor for a minute, so "make a card, then move
// it" put only "created" in the room, and edits and comments had no line at all. Lines carry ids and the card's
// number only, so the room's words never carry a title or a comment.
// How to tell it works: `npm test -w apps/api` (in-memory PGlite, app.inject, a fake app clock, no port).
// What makes it stale: a new card act with a line, a change to boards/lines.ts's skip rule or window, or to
// core/access.ts's cardLine.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import type { BoardView, CardView, CreatedAgentKey, MessagePage, WaitResult } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { messages } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { CARD_LINE_SKIP_MS } from "./lines.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-10T09:00:00Z");
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock: () => new Date(t), badKeyLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
type Res = { statusCode: number; body: string; json: () => any };
const ok = <T = any>(res: Res, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return (res.body ? res.json() : undefined) as T;
};
const bearer = (key: string, url: string) =>
  app.inject({ method: "GET", url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` } });

/** A room (owner O, member A), its board, a minute's fresh line window, and one card O just made. */
async function world() {
  t += 120_000; // a fresh minute for the room's line window
  const o = await person(app, unique("Owner"));
  const a = await person(app, unique("Member"));
  const roomId = await roomWith(o, [a], unique("line room"));
  ok(await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } }));
  const board = ok<BoardView>(await o.req("POST", `rooms/${roomId}/boards`, { name: unique("Board") }), 201);
  const card = ok<CardView>(await o.req("POST", `boards/${board.board.id}/cards`, { title: "Fix login", body: "it hangs" }), 201);
  return { o, a, roomId, board, card };
}

/** The card lines stored for this card, oldest first: kind and body. */
async function linesFor(roomId: string, cardId: string) {
  const rows = await db.select().from(messages)
    .where(and(eq(messages.roomId, roomId), eq(messages.kind, "system")))
    .orderBy(asc(messages.seq));
  return rows.filter((r) => (r.system as { cardId?: string }).cardId === cardId)
    .map((r) => ({ kind: (r.system as { kind: string }).kind, body: r.body }));
}

describe("beta card #8: card acts put one line in the room", () => {
  it("a move to another column, seconds after the card was made: one card.moved line", async () => {
    const { o, roomId, board, card } = await world();
    t += 5_000;
    const done = board.columns[board.columns.length - 1];
    ok(await o.req("POST", `cards/${card.id}/move`, { columnId: done.id }));
    expect(await linesFor(roomId, card.id)).toEqual([
      { kind: "card.created", body: `card #${card.number} created` },
      { kind: "card.moved", body: `card #${card.number} moved` },
    ]);
    // A move that lands where the card is writes nothing, so no line.
    t += 5_000;
    ok(await o.req("POST", `cards/${card.id}/move`, { columnId: done.id }));
    expect((await linesFor(roomId, card.id)).length).toBe(2);
  });

  it("an edit: one card.edited line; a no-op edit writes none; ten quick edits are one line", async () => {
    const { o, roomId, card } = await world();
    t += 5_000;
    const edited = ok<CardView>(await o.req("PATCH", `cards/${card.id}`, { version: card.version, title: "Fix login (Safari)" }));
    expect(await linesFor(roomId, card.id)).toEqual([
      { kind: "card.created", body: `card #${card.number} created` },
      { kind: "card.edited", body: `card #${card.number} edited` },
    ]);
    // The same values: nothing written, no line.
    t += CARD_LINE_SKIP_MS + 1_000; // past the skip window, so only the no-op rule can hold the line back
    const same = ok<CardView>(await o.req("PATCH", `cards/${card.id}`, { version: edited.version, title: "Fix login (Safari)", body: "it hangs" }));
    expect(same.version).toBe(edited.version);
    expect((await linesFor(roomId, card.id)).map((l) => l.kind)).toEqual(["card.created", "card.edited"]);
    // A burst of real edits by one member: one line for the burst.
    let v = same.version;
    for (let i = 0; i < 10; i++) {
      t += 1_000;
      v = ok<CardView>(await o.req("PATCH", `cards/${card.id}`, { version: v, body: `draft ${i}` })).version;
    }
    expect((await linesFor(roomId, card.id)).map((l) => l.kind)).toEqual(["card.created", "card.edited", "card.edited"]);
    // No line carries the title or the text.
    for (const l of await linesFor(roomId, card.id)) expect(l.body).not.toMatch(/Fix login|draft|hangs/);
  });

  it("a comment: one card.commented line naming the card, never the comment", async () => {
    const { o, a, roomId, card } = await world();
    t += 5_000;
    ok(await a.req("POST", `cards/${card.id}/comments`, { body: "SECRET-WORDS in a comment" }), 201);
    const lines = await linesFor(roomId, card.id);
    expect(lines).toEqual([
      { kind: "card.created", body: `card #${card.number} created` },
      { kind: "card.commented", body: `commented on card #${card.number}` },
    ]);
    const stored = await db.select().from(messages).where(and(eq(messages.roomId, roomId), eq(messages.kind, "system")));
    for (const r of stored) expect(JSON.stringify(r)).not.toContain("SECRET-WORDS");
    // The line's author is the commenter.
    const line = stored.find((r) => (r.system as { kind: string }).kind === "card.commented")!;
    expect({ type: line.authorType, id: line.authorId }).toEqual({ type: "user", id: a.id });
    // A second comment by the same member within the minute: still one line; the owner's comment: its own line.
    t += 5_000;
    ok(await a.req("POST", `cards/${card.id}/comments`, { body: "and another" }), 201);
    t += 1_000;
    ok(await o.req("POST", `cards/${card.id}/comments`, { body: "thanks" }), 201);
    expect((await linesFor(roomId, card.id)).map((l) => l.kind)).toEqual(["card.created", "card.commented", "card.commented"]);
  });

  it("an archive, seconds after the card was made: one card.archived line; a repeat archive writes none", async () => {
    const { o, roomId, card } = await world();
    t += 5_000;
    ok(await o.req("POST", `cards/${card.id}/archive`));
    t += 1_000;
    ok(await o.req("POST", `cards/${card.id}/archive`)); // already archived: nothing written
    expect(await linesFor(roomId, card.id)).toEqual([
      { kind: "card.created", body: `card #${card.number} created` },
      { kind: "card.archived", body: `card #${card.number} archived` },
    ]);
  });

  it("all four in a row by one member: each act once, in order", async () => {
    const { o, roomId, board, card } = await world();
    t += 2_000;
    ok(await o.req("POST", `cards/${card.id}/move`, { columnId: board.columns[1].id }));
    t += 2_000;
    ok(await o.req("PATCH", `cards/${card.id}`, { version: card.version, body: "it hangs on Safari" }));
    t += 2_000;
    ok(await o.req("POST", `cards/${card.id}/comments`, { body: "repro attached" }), 201);
    t += 2_000;
    ok(await o.req("POST", `cards/${card.id}/archive`));
    expect((await linesFor(roomId, card.id)).map((l) => l.kind)).toEqual([
      "card.created", "card.moved", "card.edited", "card.commented", "card.archived",
    ]);
  });

  it("a move to a second column within the minute gets its own line; back to the same column does not", async () => {
    const { o, roomId, board, card } = await world();
    const [, doing, done] = board.columns;
    t += 2_000;
    ok(await o.req("POST", `cards/${card.id}/move`, { columnId: doing.id }));
    t += 2_000;
    ok(await o.req("POST", `cards/${card.id}/move`, { columnId: done.id }));
    t += 2_000;
    ok(await o.req("POST", `cards/${card.id}/move`, { columnId: doing.id })); // to Doing again within 60 s: skipped
    expect((await linesFor(roomId, card.id)).map((l) => l.kind)).toEqual(["card.created", "card.moved", "card.moved"]);
  });

  it("no line names a card to an agent whose scope hides it (REST pages and the wait); people and a full agent read them", async () => {
    const { o, a, roomId, board, card: hidden } = await world(); // made before any agent joined
    t += 1_000;
    const addAgent = async (scope: string): Promise<CreatedAgentKey> => {
      const made = ok<CreatedAgentKey>(await o.req("POST", "agents", { name: unique("Line Bot") }), 201);
      ok(await o.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id }), 201);
      ok(await o.req("PATCH", `rooms/${roomId}/agents/${made.agent.id}`, { scope }));
      return made;
    };
    const since = await addAgent("since_join");
    const full = await addAgent("full");
    t += 1_000;
    const head = ok<WaitResult>(await bearer(since.key, `messages/wait?roomIds=${roomId}`)).cursor;
    t += 1_000;
    // Four acts on the hidden card, and one on a card made after the agent joined (which it may see).
    ok(await o.req("POST", `cards/${hidden.id}/move`, { columnId: board.columns[1].id }));
    ok(await o.req("PATCH", `cards/${hidden.id}`, { version: hidden.version, body: "HIDE-ME edit" }));
    ok(await a.req("POST", `cards/${hidden.id}/comments`, { body: "HIDE-ME comment" }), 201);
    ok(await o.req("POST", `cards/${hidden.id}/archive`));
    const seen = ok<CardView>(await o.req("POST", `boards/${board.board.id}/cards`, { title: "seen" }), 201);
    t += 2_000;
    ok(await o.req("PATCH", `cards/${seen.id}`, { version: seen.version, body: "an edit it may read" }));

    const hiddenKinds = ["card.moved", "card.edited", "card.commented", "card.archived"];
    const cardLinesOf = (page: { messages: { system?: unknown }[] }, cardId: string) =>
      page.messages.map((m) => m.system as { kind?: string; cardId?: string } | undefined)
        .filter((s) => s?.cardId === cardId).map((s) => s!.kind!).sort(); // as a set: pages and waits differ in order
    // The since_join agent: nothing about the hidden card; the card it may see, both its lines.
    const sincePage = ok<MessagePage>(await bearer(since.key, `rooms/${roomId}/messages?limit=100`));
    expect(cardLinesOf(sincePage, hidden.id)).toEqual([]);
    expect(cardLinesOf(sincePage, seen.id)).toEqual(["card.created", "card.edited"]);
    const waited = ok<WaitResult>(await bearer(since.key, `messages/wait?cursor=${encodeURIComponent(head)}&timeout=0&roomIds=${roomId}`));
    expect(cardLinesOf(waited, hidden.id)).toEqual([]);
    expect(cardLinesOf(waited, seen.id)).toEqual(["card.created", "card.edited"]);
    expect(JSON.stringify(waited)).not.toContain("HIDE-ME");
    // The full agent and a person read every line.
    for (const page of [
      ok<MessagePage>(await bearer(full.key, `rooms/${roomId}/messages?limit=100`)),
      ok<MessagePage>(await a.req("GET", `rooms/${roomId}/messages?limit=100`)),
    ]) {
      expect(cardLinesOf(page, hidden.id)).toEqual(["card.created", ...hiddenKinds].sort());
      expect(JSON.stringify(page)).not.toContain("HIDE-ME");
    }
  });
});
