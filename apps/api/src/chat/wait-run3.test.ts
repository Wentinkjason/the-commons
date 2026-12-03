// What: test crew run 3 (docs/testlab/2026-12-02-run3.json) on GET /messages/wait (chat/wait.ts, chat/cursor.ts).
//  - bug 4: a cursor from a wait with roomIds, reused on a wait without them, skipped an earlier message in another room
//    for good. The room set is sealed into the cursor now, and a cursor reused with another set is a worded 400.
//  - UX 19: a third open wait ended the oldest with an answer identical to a timeout (loops spun); now a worded 429.
//  - UX 20: a wait with no cursor, or a misspelt one, answered at once like a timeout; now the head answer says so
//    (head: true, hint), and an unknown query word is refused by name.
// Why: the cursor was one site-wide seq sealed with the agent id only, so a filtered wait's cursor sat past unread posts
// in the agent's other rooms.
// Works when: these pass. Stale when: the cursor carries more than a seq and a room set (Phase 3's event log).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CreatedAgentKey, WaitResult } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { CURSOR_OTHER_ROOMS, HEAD_HINT, MessageWaits, WAIT_REPLACED_RETRY_SEC, waitReplaced } from "./wait.js";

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
    const reused = await wait(a.key, `cursor=${c1}&timeout=0`);
    expect(reused.statusCode).toBe(400);
    expect(reused.json()).toEqual({ error: CURSOR_OTHER_ROOMS });
    const narrowed = await wait(a.key, `cursor=${headAll}&roomIds=${b}&timeout=0`);
    expect(narrowed.statusCode).toBe(400);
    expect(narrowed.json()).toEqual({ error: CURSOR_OTHER_ROOMS });
    const widened = await wait(a.key, `cursor=${c1}&roomIds=${b},${l}&timeout=0`);
    expect(widened.json()).toEqual({ error: CURSOR_OTHER_ROOMS });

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
