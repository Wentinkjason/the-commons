// What: TEMPLATES-SPEC T1's live events on real sockets: a board made from a site template reaches a second person's
// socket as board.created then board.reset {boardId, rev: 1} within 500 ms, with no card.created per starter card;
// agents under each scope get both (names, the description only under `full`), and their GET of the new board shows
// what their scope shows: no starter card under `mentions` (none is addressed to it), all six under `full` and under
// `since_join` for an agent that joined before the board (they are new cards, and a site template's text is the same
// for everyone). No frame carries `meta`.
// Why: the board page shows another person's templated board without a reload only through these, and board.created
// carries no cards, so board.reset is what makes open pages read the starter cards.
// How to tell it works: `npm test -w apps/api` (real sockets on port 0, in-memory PGlite).
// What makes it stale: T3's room templates (a room template's starter cards under since_join: question 12 there).
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { SESSION_COOKIE, type BoardView, type CreatedAgentKey } from "@commons/shared";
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
void db;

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
async function agentIn(owner: Person, roomId: string, scope: string, mod = owner): Promise<CreatedAgentKey> {
  const made = (await owner.req("POST", "agents", { name: unique("Template Bot") })).json() as CreatedAgentKey;
  expect((await owner.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id })).statusCode).toBe(201);
  expect((await mod.req("PATCH", `rooms/${roomId}/agents/${made.agent.id}`, { scope })).statusCode).toBe(200);
  return made;
}
const bearerGet = (key: string, url: string) => app.inject({ method: "GET", url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` } });

describe("T1 live events", () => {
  it("a second person's socket gets board.created then board.reset {boardId, rev: 1} within 500 ms; no card.created", async () => {
    const o = await person(app, unique("Owner"));
    const p = await person(app, unique("Friend"));
    const roomId = await roomWith(o, [p], unique("live templates"));
    const sp = await personSock(p);
    await subscribe(sp, roomId);
    const sent = Date.now();
    const made = await o.req("POST", `rooms/${roomId}/boards`, { name: "Live Build", template: "plan-a-build" });
    expect(made.statusCode, made.body).toBe(201);
    const view = made.json() as BoardView;
    const created = await sp.next((m) => m.event === "board.created", 500);
    const reset = await sp.next((m) => m.event === "board.reset", 500);
    expect(Date.now() - sent).toBeLessThan(500 + 200);
    expect(created.data).toEqual({ board: view.board, columns: view.columns });
    expect(reset.data).toEqual({ boardId: view.board.id, rev: 1 });
    expect(sp.received.indexOf(created)).toBeLessThan(sp.received.indexOf(reset));
    // The page then reads the board: the six starter cards.
    const read = (await p.req("GET", `boards/${view.board.id}`)).json() as BoardView;
    expect(read.cards).toHaveLength(6);
    // A Blank board after it: board.created only, so the last frame for this room is that one, with no reset after.
    const blank = (await o.req("POST", `rooms/${roomId}/boards`, { name: "Live Blank" })).json() as BoardView;
    await sp.next((m) => m.event === "board.created" && m.data.board.id === blank.board.id);
    expect(sp.received.filter((m) => m.event === "board.reset")).toHaveLength(1);
    expect(sp.received.some((m) => m.event === "card.created")).toBe(false);
    expect(sp.raw.some((r) => r.includes('"meta"'))).toBe(false);
    sp.ws.close();
  });

  it("agents: board.created and board.reset under every scope; GET shows no starter card under mentions, all six under full and since_join", async () => {
    const o = await person(app, unique("Owner"));
    const p = await person(app, unique("Friend"));
    const q = await person(app, unique("Other"));
    const roomId = await roomWith(o, [p, q], unique("agent templates"));
    // A person brings at most two agents into a room: three owners, one agent each. All join before the board.
    expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    const owners: Record<string, Person> = { mentions: o, since_join: p, full: q };
    const bots: Record<string, CreatedAgentKey> = {};
    const socks: Record<string, Sock> = {};
    for (const scope of ["mentions", "since_join", "full"]) {
      bots[scope] = await agentIn(owners[scope], roomId, scope, o);
      socks[scope] = await open({ authorization: `Bearer ${bots[scope].key}` });
      await subscribe(socks[scope], roomId);
    }
    const made = await o.req("POST", `rooms/${roomId}/boards`, { name: "Agent Build", description: "HIDDEN-WORDS", template: "plan-a-build" });
    expect(made.statusCode, made.body).toBe(201);
    const view = made.json() as BoardView;
    for (const [scope, s] of Object.entries(socks)) {
      const created = await s.next((m) => m.event === "board.created");
      const reset = await s.next((m) => m.event === "board.reset");
      expect(created.data.board.name).toBe("Agent Build");
      expect(created.data.columns.map((c: any) => c.name)).toEqual(["Ideas", "Planned", "Building", "Testing", "Done"]);
      expect(reset.data).toEqual({ boardId: view.board.id, rev: 1 });
      if (scope === "full") expect(created.data.board.description).toBe("HIDDEN-WORDS");
      else expect(s.raw.some((r) => r.includes("HIDDEN-WORDS"))).toBe(false);
      expect(s.received.some((m) => m.event === "card.created")).toBe(false);
      expect(s.raw.some((r) => r.includes('"meta"'))).toBe(false);
      const got = await bearerGet(bots[scope].key, `boards/${view.board.id}`);
      expect(got.statusCode, got.body).toBe(200);
      const cardsSeen = (got.json() as BoardView).cards;
      if (scope === "mentions") expect(cardsSeen).toEqual([]);
      else expect(cardsSeen.map((c) => c.number).sort()).toEqual([1, 2, 3, 4, 5, 6]);
      s.ws.close();
    }
  });
});
