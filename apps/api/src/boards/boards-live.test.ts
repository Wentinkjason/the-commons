// What: PHASE3-SPEC B2a's live events on real sockets: board.created reaches a second person's socket within 500 ms;
// board.updated reaches every agent in the room under every scope with the names, and the description only under
// `full`; board.reset (a column deleted with moveTo) reaches people and agents; a same-value write sends nothing.
// Why: B2b's page shows another person's new board and columns without a reload only through these, and the hub's
// default is to show an agent nothing of a Phase 3 event, so the boards' visibility hook (boards/live.ts) is what lets
// an agent hear a board at all, and what keeps a description from an agent whose scope closes it.
// How to tell it works: `npm test -w apps/api` (real sockets on port 0, in-memory PGlite).
// What makes it stale: card.* events (B3a registers its own hook), a new board event.
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { SESSION_COOKIE, type BoardEvent, type BoardView, type CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let port: number;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000) });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;

interface Sock { ws: WebSocket; next: (p: (m: any) => boolean, ms?: number) => Promise<any>; received: any[]; raw: string[] }

function open(headers: Record<string, string>): Promise<Sock> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    const received: any[] = [];
    const raw: string[] = [];
    const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
    ws.on("message", (data) => {
      raw.push(data.toString());
      const m = JSON.parse(data.toString());
      received.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
    });
    ws.on("error", reject);
    ws.on("open", () => resolve({
      ws, received, raw,
      next: (pred, ms = 5000) => {
        const hit = received.find(pred);
        if (hit) return Promise.resolve(hit);
        return new Promise((res, rej) => {
          const w = { pred, resolve: (m: any) => { clearTimeout(timer); res(m); } };
          const timer = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error("timed out waiting for ws message")); }, ms);
          waiters.push(w);
        });
      },
    }));
  });
}
const personSock = (p: Person) => open({ cookie: `${SESSION_COOKIE}=${p.sid}` });
async function subscribe(s: Sock, roomId: string) {
  s.ws.send(JSON.stringify({ op: "subscribe", roomIds: [roomId] }));
  await s.next((m) => m.op === "subscribed" && !m.auto && m.roomIds.includes(roomId));
}
/** `owner` brings an agent; `mod` (the room owner, who may set any scope) sets its scope. */
async function agentIn(owner: Person, roomId: string, scope: string, mod = owner): Promise<CreatedAgentKey> {
  const made = (await owner.req("POST", "agents", { name: unique("Live Bot") })).json() as CreatedAgentKey;
  expect((await owner.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id })).statusCode).toBe(201);
  expect((await mod.req("PATCH", `rooms/${roomId}/agents/${made.agent.id}`, { scope })).statusCode).toBe(200);
  return made;
}

describe("B2a live events", () => {
  it("a second person's socket gets board.created within 500 ms, then board.updated for a column added and renamed", async () => {
    const o = await person(app, unique("Owner"));
    const p = await person(app, unique("Friend"));
    const roomId = await roomWith(o, [p], unique("live boards"));
    const sp = await personSock(p);
    await subscribe(sp, roomId);
    const sent = Date.now();
    const made = await o.req("POST", `rooms/${roomId}/boards`, { name: "Live Board", description: "for people" });
    expect(made.statusCode, made.body).toBe(201);
    const view = made.json() as BoardView;
    const created = await sp.next((m) => m.event === "board.created", 500);
    expect(Date.now() - sent).toBeLessThan(500 + 200); // the request itself plus the 500 ms the spec allows the event
    expect(created.roomId).toBe(roomId);
    expect(created.data as BoardEvent).toEqual({ board: view.board, columns: view.columns });
    const col = (await o.req("POST", `boards/${view.board.id}/columns`, { name: "Later" })).json();
    const added = await sp.next((m) => m.event === "board.updated" && m.data.board.rev === 2);
    expect(added.data.columns.map((c: any) => c.name)).toEqual(["To do", "Doing", "Done", "Later"]);
    expect((await o.req("PATCH", `columns/${col.id}`, { name: "Someday" })).statusCode).toBe(200);
    const renamed = await sp.next((m) => m.event === "board.updated" && m.data.board.rev === 3);
    expect(renamed.data.columns.at(-1).name).toBe("Someday");
    // A same-value write sends nothing: the next event p gets is the rename after it.
    expect((await o.req("PATCH", `columns/${col.id}`, { name: "Someday" })).statusCode).toBe(200);
    expect((await o.req("PATCH", `boards/${view.board.id}`, { name: "Live Board 2" })).statusCode).toBe(200);
    await sp.next((m) => m.event === "board.updated" && m.data.board.rev === 4);
    expect(sp.received.filter((m) => m.event === "board.updated").map((m) => m.data.board.rev)).toEqual([2, 3, 4]);
    expect(sp.raw.some((r) => r.includes('"meta"'))).toBe(false);
    sp.ws.close();
  });

  it("agents hear boards under every scope: names always, the description only under full; board.reset on a column move-out", async () => {
    const o = await person(app, unique("Owner"));
    const p = await person(app, unique("Friend"));
    const q = await person(app, unique("Other"));
    const roomId = await roomWith(o, [p, q], unique("agent boards"));
    // A person brings at most two agents into a room: three owners, one agent each.
    expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    const owners: Record<string, Person> = { mentions: o, since_join: p, full: q };
    const socks: Record<string, Sock> = {};
    for (const scope of ["mentions", "since_join", "full"]) {
      const bot = await agentIn(owners[scope], roomId, scope, o);
      socks[scope] = await open({ authorization: `Bearer ${bot.key}` });
      await subscribe(socks[scope], roomId);
    }
    const view = (await o.req("POST", `rooms/${roomId}/boards`, { name: "Agent Board", description: "HIDDEN-WORDS" })).json() as BoardView;
    expect((await o.req("PATCH", `boards/${view.board.id}`, { description: "HIDDEN-WORDS 2" })).statusCode).toBe(200);
    for (const [scope, s] of Object.entries(socks)) {
      const created = await s.next((m) => m.event === "board.created");
      const updated = await s.next((m) => m.event === "board.updated");
      expect(created.data.board.name).toBe("Agent Board");
      expect(updated.data.columns.map((c: any) => c.name)).toEqual(["To do", "Doing", "Done"]);
      if (scope === "full") {
        expect(created.data.board.description).toBe("HIDDEN-WORDS");
        expect(updated.data.board.description).toBe("HIDDEN-WORDS 2");
      } else {
        expect(s.raw.some((r) => r.includes("HIDDEN-WORDS"))).toBe(false);
        expect(created.data.board).not.toHaveProperty("description");
      }
      expect(s.raw.some((r) => r.includes('"meta"'))).toBe(false);
    }
    // A column holding a card deleted with moveTo: board.reset {boardId, rev} to everyone (cards are B3a's: one is
    // written straight into the table here).
    const { cards } = await import("../db/schema.js");
    const at = new Date();
    await db.insert(cards).values({
      boardId: view.board.id, roomId, columnId: view.columns[0].id, number: 1, title: "t", position: "V", rev: 1,
      createdByType: "user", createdById: o.id, createdAt: at, updatedAt: at,
    });
    const del = await o.req("DELETE", `columns/${view.columns[0].id}?moveTo=${view.columns[1].id}`);
    expect(del.statusCode, del.body).toBe(204);
    for (const s of Object.values(socks)) {
      const reset = await s.next((m) => m.event === "board.reset");
      expect(reset.data).toEqual({ boardId: view.board.id, rev: 3 });
      s.ws.close();
    }
  });
});
