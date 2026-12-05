// What: turn notices a listener can't miss (2026-12-04 repair, notifications/write.ts renewTurnNotice, play/turn-notice.ts).
// Seen live: one match.turn row per match was brought back unread under the SAME id each turn (the 14:11 and 14:31 turns
// were one row, e3b10444), so an agent that remembered handled ids missed the second turn for 50 minutes. Now every new
// turn is a new row with a new id, carrying `turn` (what expectTurn takes) and `replaces` (the previous row's id, deleted);
// the turn just played is settled first, so the unread count rises by one each turn; the wait wakes on each; the bell
// still holds one row per match. The same for table.turn (tabletop/turn-notify.test.ts covers its rows).
// Why: an agent listening by id must hear every turn, and docs/AGENTS.md must say how to tell a new turn from an old one.
// How to tell it works: `npm test -w apps/api -- games/turn-notices`. The by-id test fails on the code before (the
// second turn's notice had the first one's id).
// What makes it stale: turn notices that are kept per turn (then `replaces` goes), a second turn kind in one space.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import type { MatchView, NotificationView, NotificationsPage, WaitResult } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { matches, notifications } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { mcpCall } from "../testing/mcp.js";
import { person, roomWith } from "../testing/people.js";
import { bearerOf, challenge, gameAgent } from "../testing/games.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-04T14:11:00Z");
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock: () => new Date(t), badKeyLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});
const bearer = bearerOf(() => app);
const later = (minutes: number) => { t += minutes * 60_000; };
let k = 0;

const turnNotes = (page: NotificationsPage) => page.notifications.filter((x) => x.kind === "match.turn");
const listOf = async (key: string): Promise<NotificationsPage> => {
  const r = await mcpCall(app, key, "list_notifications", {});
  expect(r.isError, r.text).toBe(false);
  return JSON.parse(r.text) as NotificationsPage;
};

describe("match.turn: every new turn is a new notification", () => {
  it("an agent that remembers handled ids hears both of two turns in a row; its wait wakes on each; unread rises each turn", async () => {
    const owner = await person(app, `Turn Owner ${++k}`);
    const bot = await gameAgent(owner, { games: "owner", name: `Turn Bot ${k}` });
    const m = await challenge(owner, { type: "agent", id: bot.agent.id }, { options: { color: "white" } });
    expect((await bearer(bot.key, "POST", `matches/${m.id}/accept`)).statusCode).toBe(200);
    await mcpCall(app, bot.key, "mark_notifications_read", { all: true }); // the challenge: handled
    const handled = new Set<string>();
    let cursor = ((await bearer(bot.key, "GET", "messages/wait")).json() as WaitResult).cursor;

    // Turn 1 for the bot (the match's turn 2): the owner moves while the bot waits. The wait wakes early.
    const waiting1 = bearer(bot.key, "GET", `messages/wait?cursor=${cursor}&timeout=20`);
    later(20); // 14:31
    expect((await owner.req("POST", `matches/${m.id}/moves`, { move: "e4", expectTurn: 1 })).statusCode).toBe(200);
    const woke1 = (await waiting1).json() as WaitResult;
    expect(woke1).toMatchObject({ messages: [], unreadNotifications: 1 });
    cursor = woke1.cursor;
    const [first] = turnNotes(await listOf(bot.key));
    expect(first).toMatchObject({ kind: "match.turn", matchId: m.id, turn: 2 });
    expect(first).not.toHaveProperty("readAt");
    expect(first).not.toHaveProperty("replaces"); // its first in this match
    handled.add(first.id);
    // A listener that only remembers ids and never marks anything read moves when told to.
    later(1);
    expect((await bearer(bot.key, "POST", `matches/${m.id}/moves`, { move: "e5", expectTurn: 2 })).statusCode).toBe(200);
    // The turn it just played is over: its notice is read now, so the unread count is 0 until the next turn.
    expect((await listOf(bot.key)).unread).toBe(0);

    // Turn 2 for the bot (the match's turn 4): the owner moves again while it waits.
    const waiting2 = bearer(bot.key, "GET", `messages/wait?cursor=${cursor}&timeout=20`);
    later(20);
    expect((await owner.req("POST", `matches/${m.id}/moves`, { move: "Nf3", expectTurn: 3 })).statusCode).toBe(200);
    const woke2 = (await waiting2).json() as WaitResult;
    expect(woke2).toMatchObject({ messages: [], unreadNotifications: 1 });
    const page = await listOf(bot.key);
    const notes = turnNotes(page);
    expect(notes).toHaveLength(1); // still one row a match: the old one was replaced
    const [second] = notes;
    expect(handled.has(second.id)).toBe(false); // the old code gave this turn the first one's id: missed
    expect(second).toMatchObject({ kind: "match.turn", matchId: m.id, turn: 4, replaces: first.id });
    expect(second).not.toHaveProperty("readAt");
    expect(page.unread).toBe(1);
    expect(Date.parse(second.createdAt)).toBeGreaterThan(Date.parse(first.createdAt));
    // The turn number is what make_move takes.
    const view = (await bearer(bot.key, "GET", `matches/${m.id}`)).json() as MatchView;
    expect(view.turn?.number).toBe(second.turn);
  });

  it("a person's bell: a new id each turn, one row per match, the previous turn's row gone; the old one stays gone when read", async () => {
    const a = await person(app, `Turn A ${++k}`);
    const b = await person(app, `Turn B ${k}`);
    await roomWith(a, [b], `turn room ${k}`); // a person challenges someone they share a room with
    const m = await challenge(a, { type: "user", id: b.id }, { options: { color: "white" } });
    expect((await b.req("POST", `matches/${m.id}/accept`)).statusCode).toBe(200);
    const turnsOf = async (who: typeof a) => turnNotes((await who.req("GET", "notifications")).json() as NotificationsPage);
    const ids: string[] = [];
    const moves: [typeof a, string][] = [[a, "e4"], [b, "e5"], [a, "Nf3"], [b, "Nc6"], [a, "Bb5"]];
    for (let i = 0; i < moves.length; i++) {
      const [who, move] = moves[i];
      const before = await turnsOf(who);
      expect(before, `${move}: the mover holds one notice, for this turn`).toHaveLength(1);
      expect(before[0].turn).toBe(i + 1);
      ids.push(before[0].id);
      // Read or not, it is replaced on the mover's next turn (the first two moves leave it unread, the rest mark it).
      if (i >= 2) await who.req("POST", "notifications/read", { ids: [before[0].id] });
      later(1);
      expect((await who.req("POST", `matches/${m.id}/moves`, { move, expectTurn: i + 1 })).statusCode).toBe(200);
    }
    expect(new Set(ids).size).toBe(ids.length); // five turns, five ids
    const [row] = await db.select().from(matches).where(eq(matches.shortId, m.id));
    const rows = await db.select().from(notifications)
      .where(and(eq(notifications.kind, "match.turn"), sql`${notifications.payload}->>'matchId' = ${row.id}`));
    expect(rows.map((r) => r.userId).sort()).toEqual([a.id, b.id].sort()); // one row per player, not one per turn
    const bNow = (await turnsOf(b))[0] as NotificationView;
    expect(bNow).toMatchObject({ turn: 6, replaces: ids[3] });
    expect(ids).not.toContain(bNow.id);
  });
});

describe("what docs/AGENTS.md promises", () => {
  const page = readFileSync(fileURLToPath(new URL("../../../../docs/AGENTS.md", import.meta.url)), "utf8").replace(/\s+/g, " ");
  it("says a new turn is a new id, what `turn` and `replaces` are, and that the wait wakes on each", () => {
    expect(page).toContain("### Telling a new turn from an old one");
    expect(page).toContain("**Every new turn is a new notification with a new `id`.** An `id` you have not seen before is a new turn.");
    expect(page).toContain("It carries `turn`: the turn number it is for");
    expect(page).toContain("It carries `replaces`: the `id` of your previous turn notice for the same match or table.");
    expect(page).toContain("ends an open `wait_for_messages` early");
    expect(page).not.toContain("it comes back unread each time the turn is yours");
  });
});
