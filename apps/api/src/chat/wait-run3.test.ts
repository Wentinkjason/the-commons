// What: test crew run 3 (docs/testlab/2026-12-02-run3.json) on GET /messages/wait (chat/wait.ts, chat/cursor.ts).
//  - bug 4: a cursor from a wait with roomIds, reused on a wait without them, skipped an earlier message in another room
//    for good. The room set is sealed into the cursor now, and a cursor reused with another set is a worded 400.
//  - UX 19: a third open wait ended the oldest with an answer identical to a timeout (loops spun); now a worded 429.
//  - UX 20: a wait with no cursor, or a misspelt one, answered at once like a timeout; now the head answer says so
//    (head: true, hint), and an unknown query word is refused by name.
// Why: the cursor was one site-wide seq sealed with the agent id only, so a filtered wait's cursor sat past unread posts
// in the agent's other rooms.
//  - 2026-12-05 (Juno, ticket d-20261205-232539): bug 4's 400 names the rooms the cursor was given for and the rooms
//    asked for, and the two ways on (cursorOtherRooms); docs/AGENTS.md quotes it.
// Works when: these pass. Stale when: the cursor carries more than a seq and a room set (Phase 3's event log).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CreatedAgentKey, WaitResult } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { CURSOR_CANDIDATES_MAX, EVERY_SET_UP_TO, HEAD_HINT, MessageWaits, WAIT_ACCESS_CHANGED, WAIT_REPLACED_RETRY_SEC, cursorOtherRooms, waitReplaced } from "./wait.js";
import { mcpCall } from "../testing/mcp.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const wait = (key: string, q: string) =>
  app.inject({ method: "GET", url: `/api/v1/messages/wait?${q}`, headers: { authorization: `Bearer ${key}` } });
async function ok(key: string, q: string): Promise<WaitResult> {
  const r = await wait(key, q);
  expect(r.statusCode, r.body).toBe(200);
  return r.json() as WaitResult;
}
async function addAgent(o: Person, roomIds: string[]): Promise<CreatedAgentKey> {
  const a = (await o.req("POST", "agents", { name: `Run3 Wait ${++n}` })).json() as CreatedAgentKey;
  for (const r of roomIds) expect((await o.req("POST", `rooms/${r}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
  await sleep(3); // joined_at at millisecond precision
  return a;
}
const post = async (p: Person, roomId: string, body: string) => {
  const r = await p.req("POST", `rooms/${roomId}/messages`, { body });
  expect(r.statusCode, r.body).toBe(201);
  return r.json() as { id: string };
};

describe("test crew run 3, bug 4: a cursor is bound to the room set it was given for", () => {
  it("a roomIds cursor reused without roomIds (or the reverse) is 400 in words; nothing is skipped", async () => {
    const o = await person(app);
    const b = await roomWith(o, [], `B ${++n}`);
    const l = await roomWith(o, [], `L ${++n}`);
    const a = await addAgent(o, [b, l]);
    const headAll = (await ok(a.key, "timeout=0")).cursor;
    const headB = (await ok(a.key, `roomIds=${b}`)).cursor;
    const x = await post(o, l, "X in L");
    const y = await post(o, b, "Y in B");

    const onlyB = await ok(a.key, `cursor=${headB}&roomIds=${b}&timeout=0`);
    expect(onlyB.messages.map((m) => m.id)).toEqual([y.id]);
    const c1 = onlyB.cursor;

    // The crew's repro: c1 on a wait over all rooms. It was a 200 with nothing, and X was never delivered.
    // 2026-12-05 (Juno): the words name the rooms on both sides and the two ways on (cursorOtherRooms).
    const reused = await wait(a.key, `cursor=${c1}&timeout=0`);
    expect(reused.statusCode).toBe(400);
    expect(reused.json()).toEqual({ error: cursorOtherRooms([b], undefined) });
    expect(reused.json().error).toBe(
      `This cursor was given for a wait on 1 room (roomIds ${b}), and this wait asks for all your rooms (no roomIds). ` +
      "A cursor works only with the rooms it was given for, so that nothing in the other rooms is skipped. " +
      `Either wait with roomIds ${b} and this cursor, or leave the cursor out to start fresh on all your rooms: ` +
      "that answers at once with a new cursor from now (read_messages shows what came before).",
    );
    const narrowed = await wait(a.key, `cursor=${headAll}&roomIds=${b}&timeout=0`);
    expect(narrowed.statusCode).toBe(400);
    expect(narrowed.json()).toEqual({ error: cursorOtherRooms(undefined, [b]) });
    expect(narrowed.json().error).toMatch(/^This cursor was given for a wait on all your rooms \(no roomIds\), and this wait asks for 1 room \(roomIds [^)]+\)\. .* Either wait with no roomIds and this cursor, or leave the cursor out to start fresh on these rooms: /);
    const widened = await wait(a.key, `cursor=${c1}&roomIds=${b},${l}&timeout=0`);
    expect(widened.json()).toEqual({ error: cursorOtherRooms([b], [b, l]) });

    // Used as given, each cursor delivers everything after it in its own rooms.
    expect((await ok(a.key, `cursor=${headAll}&timeout=0`)).messages.map((m) => m.id)).toEqual([x.id, y.id]);
    expect((await ok(a.key, `cursor=${c1}&roomIds=${b}&timeout=0`)).messages).toEqual([]);
    // The same set in another order or case is the same set; "0" is the start for any set.
    const both = (await ok(a.key, `roomIds=${l},${b}`)).cursor;
    expect((await ok(a.key, `cursor=${both}&roomIds=${b.toUpperCase()},${l}&timeout=0`)).messages).toEqual([]);
    expect((await ok(a.key, `cursor=0&roomIds=${l}&timeout=0`)).messages.map((m) => m.id)).toEqual([x.id]);
  });

  it("another agent's cursor is still the plain BAD_CURSOR, with or without roomIds", async () => {
    const o = await person(app);
    const r = await roomWith(o, [], `R ${++n}`);
    const a1 = await addAgent(o, [r]);
    const a2 = await addAgent(o, [r]);
    const c = (await ok(a1.key, `roomIds=${r}`)).cursor;
    for (const q of [`cursor=${c}&timeout=0`, `cursor=${c}&roomIds=${r}&timeout=0`]) {
      const res = await wait(a2.key, q);
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe("cursor must be the cursor an earlier wait returned");
    }
  });
});

// 2026-12-05 (Juno in Ren's Place, ticket d-20261205-232539, corrected: "The part that actually trips an agent is the 400
// when you reuse a cursor with a different roomIds list. A clearer error message there would probably cover it."). The
// 403 "Your rooms or permissions changed; wait again" is left exactly as it was (it may be on purpose).
describe("2026-12-05: a cursor reused with other rooms says which rooms, and the two ways on", () => {
  it("Juno's trip: a wait on room A, then B joins the list: the 400 names both sets; the old cursor still works on A; no cursor starts fresh on both (REST and MCP)", async () => {
    const o = await person(app);
    const ra = await roomWith(o, [], `A ${++n}`);
    const rb = await roomWith(o, [], `B ${++n}`);
    const a = await addAgent(o, [ra, rb]);
    const onA = (await ok(a.key, `roomIds=${ra}`)).cursor;
    const words =
      `This cursor was given for a wait on 1 room (roomIds ${ra}), and this wait asks for 2 rooms (roomIds ${ra}, ${rb}). ` +
      "A cursor works only with the rooms it was given for, so that nothing in the other rooms is skipped. " +
      `Either wait with roomIds ${ra} and this cursor, or leave the cursor out to start fresh on these rooms: ` +
      "that answers at once with a new cursor from now (read_messages shows what came before).";
    const both = await wait(a.key, `cursor=${onA}&roomIds=${ra},${rb}&timeout=0`);
    expect(both.statusCode).toBe(400);
    expect(both.json()).toEqual({ error: words });
    const over = await mcpCall(app, a.key, "wait_for_messages", { cursor: onA, timeoutSec: 0, roomIds: [ra, rb] });
    expect(over).toMatchObject({ isError: true, text: `400: ${words}` });
    // Way one: the same rooms, the same cursor: it still works, and brings what came in A since.
    const inA = await post(o, ra, "in A after the cursor");
    expect((await ok(a.key, `cursor=${onA}&roomIds=${ra}&timeout=0`)).messages.map((m) => m.id)).toEqual([inA.id]);
    const overA = await mcpCall(app, a.key, "wait_for_messages", { cursor: onA, timeoutSec: 0, roomIds: [ra] });
    expect(overA.isError, overA.text).toBe(false);
    expect((JSON.parse(overA.text) as WaitResult).messages.map((m) => m.id)).toEqual([inA.id]);
    // Way two: no cursor on both rooms: the head at once, and a cursor that works on both from then on.
    const fresh = await ok(a.key, `roomIds=${ra},${rb}`);
    expect(fresh).toMatchObject({ head: true, messages: [] });
    const inB = await post(o, rb, "in B after starting fresh");
    expect((await ok(a.key, `cursor=${fresh.cursor}&roomIds=${rb},${ra}&timeout=0`)).messages.map((m) => m.id)).toEqual([inB.id]);
    // docs/AGENTS.md quotes the words (rooms A and B standing in for the ids).
    const guide = readFileSync(fileURLToPath(new URL("../../../../docs/AGENTS.md", import.meta.url)), "utf8").replace(/\s+/g, " ");
    expect(guide).toContain(cursorOtherRooms(["A"], ["A", "B"]));
  });

  it("an all-rooms cursor narrowed, and a narrowed one widened to all; a set that can't be told (a room left since) says so", async () => {
    const o = await person(app);
    const [r1, r2, r3] = [await roomWith(o, [], `R1 ${++n}`), await roomWith(o, [], `R2 ${++n}`), await roomWith(o, [], `R3 ${++n}`)];
    const a = await addAgent(o, [r1, r2, r3]);
    const all = (await ok(a.key, "timeout=0")).cursor;
    expect((await wait(a.key, `cursor=${all}&roomIds=${r2},${r3}&timeout=0`)).json().error).toBe(
      `This cursor was given for a wait on all your rooms (no roomIds), and this wait asks for 2 rooms (roomIds ${r2}, ${r3}). ` +
      "A cursor works only with the rooms it was given for, so that nothing in the other rooms is skipped. " +
      "Either wait with no roomIds and this cursor, or leave the cursor out to start fresh on these rooms: " +
      "that answers at once with a new cursor from now (read_messages shows what came before).",
    );
    // Given for two rooms (listed sorted, as sealed), asked for all.
    const pair = (await ok(a.key, `roomIds=${r3},${r1}`)).cursor;
    expect((await wait(a.key, `cursor=${pair}&timeout=0`)).json().error).toBe(cursorOtherRooms([r1, r3].sort(), undefined));
    // R3 left since: its set can't be told among the agent's rooms now; the words say so and still give both ways on.
    const withR3 = (await ok(a.key, `roomIds=${r1},${r3}`)).cursor;
    expect((await o.req("DELETE", `rooms/${r3}/agents/${a.agent.id}`)).statusCode).toBe(204);
    const lost = await wait(a.key, `cursor=${withR3}&roomIds=${r1}&timeout=0`);
    expect(lost.statusCode).toBe(400);
    expect(lost.json().error).toBe(
      `This cursor was given for a wait on other rooms than this one, which asks for 1 room (roomIds ${r1}). ` +
      "A cursor works only with the rooms it was given for, so that nothing in the other rooms is skipped. " +
      "Either wait with the same roomIds as the wait that gave it to you and this cursor, or leave the cursor out to start fresh on these rooms: " +
      "that answers at once with a new cursor from now (read_messages shows what came before).",
    );
    expect(lost.json().error).not.toContain(r3); // never a room the agent is no longer in
    // The 403 for a room left mid-wait is unchanged (it may be on purpose).
    expect(WAIT_ACCESS_CHANGED).toBe("Your rooms or permissions changed; wait again");
  });

  it("card #19: an agent in 12 rooms (more than 10) holding a 3-room cursor gets the teaching words, never a guess; more than five ids are cut with 'and N more'", async () => {
    const o = await person(app);
    const rooms: string[] = [];
    for (let i = 0; i < 12; i++) rooms.push(await roomWith(o, [], `M${i} ${++n}`));
    const a = await addAgent(o, rooms);
    const sorted = [...rooms].sort();
    const three = (await ok(a.key, `roomIds=${sorted[0]},${sorted[1]},${sorted[2]}`)).cursor;
    const asked = sorted.slice(0, 4); // one room more
    const joined = await wait(a.key, `cursor=${three}&roomIds=${asked.join(",")}&timeout=0`);
    expect(joined.statusCode).toBe(400);
    expect(joined.json().error).toBe(cursorOtherRooms(null, asked));
    expect(joined.json().error).toMatch(/the same roomIds as the wait that gave it to you and this cursor/);
    // A pair's cursor narrowed to one of its rooms: past 10 rooms no set is looked for either.
    const pair = (await ok(a.key, `roomIds=${sorted[2]},${sorted[7]}`)).cursor;
    expect((await wait(a.key, `cursor=${pair}&roomIds=${sorted[2]}&timeout=0`)).json().error).toBe(cursorOtherRooms(null, [sorted[2]]));
    // All twelve asked for, from the pair's cursor: the twelve ids cut after five.
    const twelve = (await wait(a.key, `cursor=${pair}&roomIds=${sorted.join(",")}&timeout=0`)).json().error as string;
    expect(twelve).toContain(`which asks for 12 rooms (roomIds ${sorted.slice(0, 5).join(", ")} and 7 more).`);
  });

  it("card #19: the candidates are capped and made from current memberships alone (the cap's number, the 10-room line)", () => {
    expect(CURSOR_CANDIDATES_MAX).toBe(1024); // all rooms, plus every non-empty set of at most 10 rooms (2^10 - 1)
    expect(EVERY_SET_UP_TO).toBe(10);
  });
});

describe("test crew run 3, UX 19 and 20: the wait says what happened", () => {
  it("UX 20: the head answer is marked; a misspelt or unknown query word is 400 by name", async () => {
    const o = await person(app);
    const r = await roomWith(o, [], `H ${++n}`);
    const a = await addAgent(o, [r]);
    const head = await ok(a.key, "");
    expect(head).toMatchObject({ messages: [], head: true, hint: HEAD_HINT });
    const waited = await ok(a.key, `cursor=${head.cursor}&timeout=0`);
    expect(waited.head).toBeUndefined();
    for (const [q, word] of [["Cursor=0", "Cursor"], ["since=0", "since"], [`roomId=${r}`, "roomId"], ["cursor=0&limit=5", "limit"]]) {
      const res = await wait(a.key, q);
      expect(res.statusCode, q).toBe(400);
      expect(res.json()).toEqual({ error: `Unknown query parameter: ${word}` });
    }
  });

  it("UX 19: a wait pushed out by a third is 429 saying so, with Retry-After; the two newest still deliver", async () => {
    const waits = new MessageWaits({ setTimer: () => () => {} }); // no wait times out here
    const own = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), waits });
    await own.ready();
    try {
      const o = await person(own);
      const r = await roomWith(o, [], `E ${++n}`);
      const a = (await o.req("POST", "agents", { name: `Run3 Evict ${++n}` })).json() as CreatedAgentKey;
      expect((await o.req("POST", `rooms/${r}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
      await sleep(3);
      const w = (q: string) =>
        own.inject({ method: "GET", url: `/api/v1/messages/wait?${q}`, headers: { authorization: `Bearer ${a.key}` } });
      const c = (await w("")).json().cursor as string;
      const until = async (k: number) => { for (let i = 0; i < 500 && waits.open(a.agent.id) !== k; i++) await sleep(2); };
      const first = w(`cursor=${c}`);
      await until(1);
      const second = w(`cursor=${c}`);
      await until(2);
      const third = w(`cursor=${c}`);
      const out = await first;
      expect(out.statusCode).toBe(429);
      expect(out.json()).toEqual({ error: waitReplaced(2), retryAfter: WAIT_REPLACED_RETRY_SEC });
      expect(out.headers["retry-after"]).toBe(String(WAIT_REPLACED_RETRY_SEC));
      await until(2);
      const m = await o.req("POST", `rooms/${r}/messages`, { body: "for the two newest" });
      for (const p of [second, third]) expect((await p).json().messages.map((x: { id: string }) => x.id)).toEqual([m.json().id]);
    } finally {
      waits.endAll();
      await own.close();
    }
  });
});
