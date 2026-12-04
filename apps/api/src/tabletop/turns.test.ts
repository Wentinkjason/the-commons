// What: TABLETOP-SPEC T2a's turn order, built on the shared play core (apps/api/src/play/): initiative rolled by the
// server (a seeded draw injected in tests only, play/random.ts) and sorted high to low, ties by the higher modifier,
// then seats before NPCs, then a server roll-off; the `table.initiative` line's three arrays match the turn rows; a hand
// reorder posts `table.order` (stale rev 409, every entry once); an NPC added without a roll goes last with no
// initiative, one with a roll is sorted in with its own line; END TURN and NEXT TURN with `expectTurn` (missing 400,
// stale 409 "The turn has already moved on."), round rollover, two END TURNs at once (one advance, one 409); who runs the
// turns (the GM; the owner and mods while the GM seat is empty; the seat whose turn it is ends it); END FIGHT; a seat
// or an NPC leaving on its turn; the NPC sentences; and that tabletop/service.ts is the one builder of table.* lines.
// Why: "two taps or two people never skip a player", and the immutable line is the record of every die.
// How to tell it works: `npm test -w apps/api -- tabletop/turns`.
// What makes it stale: T3 (each seat's DEX modifier when none is given), T5 (an agent GM runs these over MCP).
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import { PLAY_SENTENCES, TABLE_SENTENCES as S, type MessagePage, type MessageView, type TableView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { messageMentions, tableTurns } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { racingCtx } from "../testing/race.js";
import { agentAt, bearerOf, ok, refused, tableScene, type TableScene } from "../testing/tables.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits } from "../core/limits.js";
import { InProcessBus } from "../live/bus.js";
import type { Ctx } from "../core/common.js";
import { injectPlayRandom } from "../play/random.js";
import { nextTurn } from "./service.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();
const limits = new AgentLimits();
let ctx: Ctx;
let bearer: ReturnType<typeof bearerOf>;

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus, agentLimits: limits, badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000) });
  ctx = { db, bus, names: { ready: true }, limits, now: () => new Date() };
  await app.ready();
  bearer = bearerOf(app);
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});
afterEach(() => injectPlayRandom(null));

/** Draws in order: each value is the d20 face (1..20) or a roll-off draw, as playRandomInt answers them (0-based). */
function draws(...faces: number[]): void {
  const queue = [...faces];
  injectPlayRandom((n) => {
    if (!queue.length) throw new Error("the test ran out of draws");
    const v = queue.shift()!;
    return n === 20 ? v - 1 : v; // a d20 is playRandomInt(20) + 1
  });
}

const tableLines = async (s: TableScene) =>
  ((await s.o.req("GET", `rooms/${s.roomId}/messages?limit=100`)).json() as MessagePage).messages
    .filter((m) => m.system && "kind" in m.system && String(m.system.kind).startsWith("table.")).reverse();
const kindOf = (m: MessageView) => (m.system && "kind" in m.system ? m.system.kind : "");

/** A table with the owner as GM and members P (Mara) and M (Pip) seated. */
async function fightScene() {
  const s = await tableScene(app);
  await ok(s.o.req("PUT", `tables/${s.tid}/gm`, {}));
  await ok(s.p.req("POST", `tables/${s.tid}/seats`, { characterName: "Mara" }), 201);
  await ok(s.m.req("POST", `tables/${s.tid}/seats`, { characterName: "Pip" }), 201);
  return s;
}

describe("initiative (POST /tables/:tid/initiative)", () => {
  it("rolls 1d20 + modifier for every seat and NPC, sorts high to low, starts round 1 on the first; one line with every die", async () => {
    const s = await fightScene();
    // Draws: Mara (P) 15, Pip (M) 9, Goblin 12, Orc 3. Totals with modifiers: Mara 15+2=17, Pip 9+0=9, Goblin 12+1=13, Orc 3-1=2.
    draws(15, 9, 12, 3);
    const v = await ok(s.o.req("POST", `tables/${s.tid}/initiative`, {
      npcs: [{ label: "Goblin", modifier: 1 }, { label: "Orc", modifier: -1 }], modifiers: { [`user:${s.p.id}`]: 2 },
    }));
    expect(v.order.map((e) => [e.kind, e.member?.id ?? e.label, e.roll, e.modifier, e.initiative])).toEqual([
      ["seat", s.p.id, 15, 2, 17], ["npc", "Goblin", 12, 1, 13], ["seat", s.m.id, 9, 0, 9], ["npc", "Orc", 3, -1, 2],
    ]);
    expect(v).toMatchObject({ round: 1, turn: { entryId: v.order[0].id, number: 1 } });
    const [init, turn] = (await tableLines(s)).slice(-2); // after the GM's table.gm line
    expect(init.body).toBe("rolled initiative for 4");
    expect(init.system).toEqual({
      kind: "table.initiative", tableId: s.tid, count: 4, entries: v.order.map((e) => e.id), faces: [15, 12, 9, 3], mods: [2, 1, 0, -1],
    });
    // The line is the record; the turn rows keep a copy that agrees with it.
    const rows = await db.select().from(tableTurns).where(eq(tableTurns.tableId, (await db.select().from(tableTurns).where(eq(tableTurns.id, v.order[0].id)))[0].tableId));
    for (const [i, id] of (init.system as { entries: string[] }).entries.entries()) {
      const row = rows.find((r) => r.id === id)!;
      expect([row.position, row.roll, row.modifier]).toEqual([i, [15, 12, 9, 3][i], [2, 1, 0, -1][i]]);
    }
    expect(turn.system).toEqual({ kind: "table.turn", tableId: s.tid, count: 1, assignee: { type: "user", id: s.p.id } });
    expect(turn.body).toBe("turn: round 1");
  });

  it("ties: the higher modifier, then seats before NPCs, then a server roll-off", async () => {
    const s = await fightScene();
    // Mara 10+2=12, Pip 12+0=12 (Mara's modifier wins); Goblin 12+0=12 (seats first, so after Pip); Bat 5, Rat 5: a
    // roll-off (one Fisher-Yates draw over the two tied NPCs: 1 keeps them, 0 swaps them).
    draws(10, 12, 12, 5, 5, 1);
    const v = await ok(s.o.req("POST", `tables/${s.tid}/initiative`, {
      npcs: [{ label: "Goblin" }, { label: "Bat" }, { label: "Rat" }], modifiers: { [`user:${s.p.id}`]: 2 },
    }));
    expect(v.order.map((e) => e.member?.id ?? e.label)).toEqual([s.p.id, s.m.id, "Goblin", "Bat", "Rat"]);
    draws(10, 12, 12, 5, 5, 0);
    const again = await ok(s.o.req("POST", `tables/${s.tid}/initiative`, {
      npcs: [{ label: "Goblin" }, { label: "Bat" }, { label: "Rat" }], modifiers: { [`user:${s.p.id}`]: 2 },
    }));
    expect(again.order.map((e) => e.member?.id ?? e.label)).toEqual([s.p.id, s.m.id, "Goblin", "Rat", "Bat"]);
    expect(again.turn!.number).toBe(v.turn!.number + 1); // a new fight moves the turn pointer on
    expect(again.order.some((e) => v.order.some((o) => o.id === e.id))).toBe(false); // the old order is gone
  });

  it("who: the GM; the owner and mods only while the GM seat is empty; refusals and their sentences", async () => {
    const s = await fightScene();
    await refused(s.p.req("POST", `tables/${s.tid}/initiative`, {}), 403, S.onlyGm);
    await refused(s.m.req("POST", `tables/${s.tid}/initiative`, {}), 403, S.onlyGm); // a mod, while the GM seat is held
    await refused(s.o.req("POST", `tables/${s.tid}/initiative`, { npcs: [{ label: "" }] }), 400, S.npcLabel);
    await refused(s.o.req("POST", `tables/${s.tid}/initiative`, { npcs: [{ label: "x".repeat(41) }] }), 400, S.npcLabel);
    await refused(s.o.req("POST", `tables/${s.tid}/initiative`, { npcs: [{ label: "Orc", modifier: 11 }] }), 400, S.npcModifier);
    await refused(s.o.req("POST", `tables/${s.tid}/initiative`, { npcs: [{ label: "Orc", modifier: 1.5 }] }), 400, S.npcModifier);
    await refused(s.o.req("POST", `tables/${s.tid}/initiative`, { npcs: Array.from({ length: 21 }, (_, i) => ({ label: `Orc ${i}` })) }), 400, S.npcCount);
    await refused(s.o.req("POST", `tables/${s.tid}/initiative`, { npcs: "Orc" }), 400, S.npcsList);
    await refused(s.o.req("POST", `tables/${s.tid}/initiative`, { npcs: [{ label: "Orc", hp: 3 }] }), 400, "Unknown field: npcs.hp");
    await refused(s.o.req("POST", `tables/${s.tid}/initiative`, { modifiers: { [`user:${s.p.id}`]: -11 } }), 400, S.modifiers);
    await refused(s.o.req("POST", `tables/${s.tid}/initiative`, { modifiers: { [`user:${s.g.id}`]: 1 } }), 400, S.modifierSeat); // not seated
    await refused(s.o.req("POST", `tables/${s.tid}/initiative`, { modifiers: { mara: 1 } }), 400, S.modifierSeat);
    await refused(s.o.req("POST", `tables/${s.tid}/initiative`, { modifiers: [1] }), 400, S.modifierSeat);
    await ok(s.o.req("DELETE", `tables/${s.tid}/gm`), 204);
    await ok(s.m.req("POST", `tables/${s.tid}/initiative`, {})); // the seat is empty: a mod runs it
    const empty = await tableScene(app);
    await refused(empty.o.req("POST", `tables/${empty.tid}/initiative`, {}), 409, S.nobodyToRoll);
  });
});

describe("the turn (POST /tables/:tid/turn/next, END TURN and NEXT TURN)", () => {
  it("the seat whose turn it is ends it, the GM moves it; others 403; expectTurn required and current; round rollover", async () => {
    const s = await fightScene();
    draws(18, 4); // Mara, then Pip
    const v = await ok(s.o.req("POST", `tables/${s.tid}/initiative`, {}));
    expect(v.order.map((e) => e.member!.id)).toEqual([s.p.id, s.m.id]);
    await refused(s.p.req("POST", `tables/${s.tid}/turn/next`, {}), 400, PLAY_SENTENCES.expectTurnRequired);
    await refused(s.p.req("POST", `tables/${s.tid}/turn/next`, { expectTurn: "1" }), 400, PLAY_SENTENCES.expectTurnWhole);
    await refused(s.m.req("POST", `tables/${s.tid}/turn/next`, { expectTurn: 1 }), 403, S.notYourTurn); // Pip: not his turn
    await refused(s.g.req("POST", `tables/${s.tid}/turn/next`, { expectTurn: 1 }), 403, S.notYourTurn);
    await refused(s.p.req("POST", `tables/${s.tid}/turn/next`, { expectTurn: 0 }), 409, PLAY_SENTENCES.staleTurn);
    const second = await ok(s.p.req("POST", `tables/${s.tid}/turn/next`, { expectTurn: 1 })); // Mara: END TURN
    expect(second).toMatchObject({ round: 1, turn: { entryId: v.order[1].id, number: 2 } });
    await refused(s.p.req("POST", `tables/${s.tid}/turn/next`, { expectTurn: 2 }), 403, S.notYourTurn);
    const third = await ok(s.o.req("POST", `tables/${s.tid}/turn/next`, { expectTurn: 2 })); // the GM: NEXT TURN
    expect(third).toMatchObject({ round: 2, turn: { entryId: v.order[0].id, number: 3 } }); // past the last: round + 1
    const turns = (await tableLines(s)).filter((m) => kindOf(m) === "table.turn");
    expect(turns.map((m) => [m.body, (m.system as { assignee?: { id: string } }).assignee?.id, m.author.id])).toEqual([
      ["turn: round 1", s.p.id, s.o.id], ["turn: round 1", s.m.id, s.p.id], ["turn: round 2", s.p.id, s.o.id],
    ]);
  });

  it("no fight: 409 Roll initiative first; END FIGHT (the GM only) clears the turn and keeps the order", async () => {
    const s = await fightScene();
    await refused(s.o.req("POST", `tables/${s.tid}/turn/next`, { expectTurn: 0 }), 409, S.rollFirst);
    await refused(s.p.req("POST", `tables/${s.tid}/turn/next`, { expectTurn: 0 }), 409, S.rollFirst);
    await refused(s.o.req("POST", `tables/${s.tid}/turn/clear`), 409, S.rollFirst);
    const v = await ok(s.o.req("POST", `tables/${s.tid}/initiative`, {}));
    await refused(s.p.req("POST", `tables/${s.tid}/turn/clear`), 403, S.onlyGm);
    const cleared = await ok(s.o.req("POST", `tables/${s.tid}/turn/clear`));
    expect(cleared).not.toHaveProperty("turn");
    expect(cleared.order).toEqual(v.order);
    await refused(s.o.req("POST", `tables/${s.tid}/turn/next`, { expectTurn: v.turn!.number }), 409, S.rollFirst);
    expect(kindOf((await tableLines(s)).at(-1)!)).toBe("table.cleared");
  });

  it("two END TURNs at once: one advance and one 409 (the play core's stale check under the table lock)", async () => {
    const s = await fightScene();
    draws(18, 4);
    const v = await ok(s.o.req("POST", `tables/${s.tid}/initiative`, {}));
    const me = { type: "user" as const, id: s.p.id };
    let first: TableView | undefined;
    const racing = { ...ctx, ...racingCtx(db, bus, async () => { first = await nextTurn(ctx, me, { tid: s.tid }, { expectTurn: 1 }, {}); }) };
    await expect(nextTurn(racing, me, { tid: s.tid }, { expectTurn: 1 }, {})).rejects.toMatchObject({ status: 409, message: PLAY_SENTENCES.staleTurn });
    expect(first).toMatchObject({ turn: { entryId: v.order[1].id, number: 2 } });
    expect((await ok(s.o.req("GET", `tables/${s.tid}`))).turn).toEqual({ entryId: v.order[1].id, number: 2 });
    // And over HTTP, one after the other: the second tap is stale.
    await ok(s.m.req("POST", `tables/${s.tid}/turn/next`, { expectTurn: 2 }));
    await refused(s.m.req("POST", `tables/${s.tid}/turn/next`, { expectTurn: 2 }), 409, PLAY_SENTENCES.staleTurn);
  });

  it("a seat leaving on its turn: the turn moves to the next entry (a line by the leaver); the last one wraps to round + 1", async () => {
    const s = await fightScene();
    await ok(s.g.req("POST", `tables/${s.tid}/seats`, { characterName: "Wren" }), 201);
    draws(18, 10, 4); // Mara, Pip, Wren
    const v = await ok(s.o.req("POST", `tables/${s.tid}/initiative`, {}));
    await ok(s.p.req("DELETE", `tables/${s.tid}/seats/me`), 204);
    const after = await ok(s.o.req("GET", `tables/${s.tid}`));
    expect(after.order.map((e) => e.member!.id)).toEqual([s.m.id, s.g.id]);
    expect(after).toMatchObject({ round: 1, turn: { entryId: v.order[1].id, number: v.turn!.number + 1 } });
    const last = (await tableLines(s)).at(-1)!;
    expect([kindOf(last), last.author.id, (last.system as { assignee?: { id: string } }).assignee?.id]).toEqual(["table.turn", s.p.id, s.m.id]);
    await ok(s.m.req("POST", `tables/${s.tid}/turn/next`, { expectTurn: after.turn!.number })); // Wren's turn now
    await ok(s.o.req("DELETE", `tables/${s.tid}/seats/user/${s.g.id}`), 204); // the GM unseats the last entry on its turn
    const wrapped = await ok(s.o.req("GET", `tables/${s.tid}`));
    expect(wrapped).toMatchObject({ round: 2, turn: { entryId: v.order[1].id } });
    // Seated mid-fight, a seat joins the order last with no initiative; leaving when it isn't your turn moves nothing.
    const joined = await ok(s.o.req("POST", `tables/${s.tid}/seats`, { characterName: "Late" }), 201);
    expect(joined.order.at(-1)).toMatchObject({ kind: "seat", member: { type: "user", id: s.o.id }, modifier: 0 });
    expect(joined.order.at(-1)).not.toHaveProperty("initiative");
    await ok(s.o.req("DELETE", `tables/${s.tid}/seats/me`), 204);
    const still = await ok(s.o.req("GET", `tables/${s.tid}`));
    expect(still.turn).toEqual(wrapped.turn);
    expect(still.order.map((e) => e.id)).toEqual(wrapped.order.map((e) => e.id));
  });

  it("the table.turn line names the seat's agent, so an agent player of any scope reads it", async () => {
    const s = await fightScene();
    const a = await agentAt(app, s.o, s.roomId, { scope: "mentions" });
    await ok(s.o.req("POST", `tables/${s.tid}/seats`, { characterName: "Bolt", member: { type: "agent", id: a.agent.id } }), 201);
    draws(1, 2, 20); // Mara 1, Pip 2, Bolt 20: Bolt first
    await ok(s.o.req("POST", `tables/${s.tid}/initiative`, {}));
    const page = (await bearer(a.key, "GET", `rooms/${s.roomId}/messages?limit=100`)).json() as MessagePage;
    const seen = page.messages.map((m) => kindOf(m));
    expect(seen).toContain("table.turn");
    expect(seen).toContain("table.initiative"); // the initiative line names every seated agent
    expect(seen).not.toContain("table.gm"); // a line that doesn't name it stays out of its mentions scope
    const turnLine = page.messages.find((m) => kindOf(m) === "table.turn")!;
    expect(await db.select().from(messageMentions).where(and(eq(messageMentions.messageId, turnLine.id), eq(messageMentions.memberId, a.agent.id)))).toHaveLength(1);
    const view = await ok(bearer(a.key, "GET", `tables/${s.tid}`));
    await ok(bearer(a.key, "POST", `tables/${s.tid}/turn/next`, { expectTurn: view.turn!.number })); // END TURN as an agent
  });
});

describe("the order by hand and NPCs mid-fight", () => {
  it("PUT /order: every entry once, the current rev; a line `table.order`; the turn stays on its entry", async () => {
    const s = await fightScene();
    draws(18, 4, 10);
    const v = await ok(s.o.req("POST", `tables/${s.tid}/initiative`, { npcs: [{ label: "Goblin" }] }));
    const ids = v.order.map((e) => e.id);
    await refused(s.p.req("PUT", `tables/${s.tid}/order`, { order: [...ids].reverse(), expectRev: v.rev }), 403, S.onlyGm);
    await refused(s.o.req("PUT", `tables/${s.tid}/order`, { order: [...ids].reverse() }), 400, S.expectRevRequired);
    await refused(s.o.req("PUT", `tables/${s.tid}/order`, { order: ids.slice(1), expectRev: v.rev }), 400, S.everyTurnOnce);
    await refused(s.o.req("PUT", `tables/${s.tid}/order`, { order: [ids[0], ids[0], ids[1]], expectRev: v.rev }), 400, S.everyTurnOnce);
    await refused(s.o.req("PUT", `tables/${s.tid}/order`, { order: "nope", expectRev: v.rev }), 400, S.everyTurnOnce);
    const stale = await s.o.req("PUT", `tables/${s.tid}/order`, { order: [...ids].reverse(), expectRev: v.rev - 1 });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({ error: S.stale, table: v });
    expect((await ok(s.o.req("PUT", `tables/${s.tid}/order`, { order: ids, expectRev: v.rev }))).rev).toBe(v.rev); // same order
    const moved = await ok(s.o.req("PUT", `tables/${s.tid}/order`, { order: [...ids].reverse(), expectRev: v.rev }));
    expect(moved.order.map((e) => e.id)).toEqual([...ids].reverse());
    expect(moved.turn).toEqual(v.turn);
    expect(kindOf((await tableLines(s)).at(-1)!)).toBe("table.order");
  });

  it("an NPC without a roll goes last with no initiative and no line; with a roll it is sorted in with its own line", async () => {
    const s = await fightScene();
    draws(18, 4);
    await ok(s.o.req("POST", `tables/${s.tid}/initiative`, {}));
    const plain = await ok(s.o.req("POST", `tables/${s.tid}/npcs`, { label: "Bat", modifier: 3 }));
    expect(plain.order.at(-1)).toMatchObject({ kind: "npc", label: "Bat", modifier: 3 });
    expect(plain.order.at(-1)).not.toHaveProperty("initiative");
    const linesBefore = (await tableLines(s)).length;
    draws(9); // 9 + 2 = 11: after Mara (18), before Pip (4)
    const rolled = await ok(s.o.req("POST", `tables/${s.tid}/npcs`, { label: "Goblin", modifier: 2, roll: true }));
    expect(rolled.order.map((e) => e.member?.id ?? e.label)).toEqual([s.p.id, "Goblin", s.m.id, "Bat"]);
    const all = await tableLines(s);
    expect(all.length).toBe(linesBefore + 1);
    expect(all.at(-1)!.system).toEqual({
      kind: "table.initiative", tableId: s.tid, count: 1, entries: [rolled.order[1].id], faces: [9], mods: [2],
    });
    await refused(s.o.req("POST", `tables/${s.tid}/npcs`, { label: "Orc", roll: "yes" }), 400, S.rollWord);
    await refused(s.o.req("POST", `tables/${s.tid}/npcs`, { label: " " }), 400, S.npcLabel);
    await refused(s.o.req("POST", `tables/${s.tid}/npcs`, { label: "Orc", modifier: -11 }), 400, S.npcModifier);
    await refused(s.p.req("POST", `tables/${s.tid}/npcs`, { label: "Orc" }), 403, S.onlyGm);
  });

  it("20 NPCs at most; removing one (its turn moves on); a seat's entry or an unknown id is 404", async () => {
    const s = await fightScene();
    draws(...Array.from({ length: 22 }, (_, i) => 20 - (i % 20)));
    const v = await ok(s.o.req("POST", `tables/${s.tid}/initiative`, { npcs: Array.from({ length: 20 }, (_, i) => ({ label: `Orc ${i}` })) }));
    expect(v.order).toHaveLength(22);
    await refused(s.o.req("POST", `tables/${s.tid}/npcs`, { label: "One too many" }), 400, S.npcCount);
    const seatEntry = v.order.find((e) => e.kind === "seat")!;
    await refused(s.o.req("DELETE", `tables/${s.tid}/npcs/${seatEntry.id}`), 404, S.noSuchTurn);
    await refused(s.o.req("DELETE", `tables/${s.tid}/npcs/11111111-1111-4111-8111-111111111111`), 404, S.noSuchTurn);
    await refused(s.o.req("DELETE", `tables/${s.tid}/npcs/nope`), 404, S.noSuchTurn);
    // Move the turn onto an NPC, then remove it: the turn goes to the entry after it.
    let view = v;
    while (view.order.find((e) => e.id === view.turn!.entryId)!.kind !== "npc") {
      view = await ok(s.o.req("POST", `tables/${s.tid}/turn/next`, { expectTurn: view.turn!.number }));
    }
    const at = view.order.findIndex((e) => e.id === view.turn!.entryId);
    const after = await ok(s.o.req("DELETE", `tables/${s.tid}/npcs/${view.turn!.entryId}`));
    expect(after.order).toHaveLength(21);
    expect(after.turn).toEqual({ entryId: view.order[at + 1].id, number: view.turn!.number + 1 });
  });
});

describe("the one writer of table lines", () => {
  it("only tabletop/service.ts builds a table.* line", () => {
    const SRC = fileURLToPath(new URL("..", import.meta.url));
    const sources = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return name === "testing" ? [] : sources(path);
      return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
    });
    // A line is built as `system: { kind: "table.<kind>", ... }` (or the pause's two kinds by status); the notification
    // kind `table.turn` (tabletop/seats.ts, play/turn-notice.ts) is not a line.
    const builders = sources(SRC)
      .filter((f) => /system:\s*\{\s*kind:\s*(["']table\.|p\.status === "paused" \? "table\.)/.test(readFileSync(f, "utf8")))
      .map((p) => p.slice(SRC.length).replace(/\\/g, "/"));
    expect(builders).toEqual(["tabletop/service.ts"]);
    // And they reach the room only through insertSystemLine there, never postSystemLine (no best-effort table line).
    expect(readFileSync(join(SRC, "tabletop/service.ts"), "utf8")).not.toContain("postSystemLine(");
  });
});
