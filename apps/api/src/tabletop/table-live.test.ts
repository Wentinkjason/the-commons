// What: TABLETOP-SPEC T2a "Live" as SPACES-SPEC 2.2 changed rule 6: every table change publishes `game.state` {roomId,
// data: TableView} to the room, with the table's unit meta beside it; people's sockets get it, and so does every agent
// member's socket whatever its scope (a `full` agent, a person-seated `mentions` agent, an unseated `mentions` agent, a
// `since_join` agent added after the table was made), through the hub's "game." hook (tabletop/live.ts); never an
// outsider (who can't subscribe the room) and never an agent when the event carries no meta (a hand-published one: the
// case live/agents-live.test.ts used to hold). The event's data is what GET /tables/:tid answers; no frame carries `meta`.
// Plus a dropped member's table (an exit, tabletop/seats.ts announceDropped) and the turn notice on the member channel.
// Why: an open table page and an agent player follow the game without polling, and nothing reaches a socket the rule
// doesn't allow.
// How to tell it works: `npm test -w apps/api -- tabletop/table-live` (a real port 0 listener, ws clients).
// What makes it stale: T3's sheet revs in the view, a second `game.` event.
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { SESSION_COOKIE, type TableView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person } from "../testing/people.js";
import { agentAt, ok, tableScene, uniqueName } from "../testing/tables.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { InProcessBus } from "../live/bus.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let port: number;
const bus = new InProcessBus();
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus, badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000), docSweepMs: 0 });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Frame = any;
interface Sock { ws: WebSocket; received: Frame[]; next: (p: (m: Frame) => boolean, ms?: number) => Promise<Frame> }
function open(headers: Record<string, string>): Promise<Sock> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    const received: Frame[] = [];
    const waiters: { pred: (m: Frame) => boolean; resolve: (m: Frame) => void }[] = [];
    ws.on("message", (data) => {
      const m = JSON.parse(data.toString());
      received.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
    });
    ws.on("error", reject);
    ws.on("open", () => resolve({
      ws, received,
      next: (pred, ms = 5000) => {
        const hit = received.find(pred);
        if (hit) return Promise.resolve(hit);
        return new Promise((res, rej) => {
          const w = { pred, resolve: (m: Frame) => { clearTimeout(to); res(m); } };
          const to = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error(`timed out; got ${JSON.stringify(received).slice(0, 600)}`)); }, ms);
          waiters.push(w);
        });
      },
    }));
  });
}
async function subscribe(s: Sock, roomId: string): Promise<Frame> {
  s.ws.send(JSON.stringify({ op: "subscribe", roomIds: [roomId] }));
  return s.next((m) => m.op === "subscribed" && !m.auto && (m.roomIds.includes(roomId) || m.refused.includes(roomId)));
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const states = (s: Sock) => s.received.filter((m) => m.event === "game.state");

describe("game.state (TABLETOP-SPEC T2a Live, SPACES-SPEC 2.2's rule 6)", () => {
  it("to people and to every agent member whatever its scope, with GET's view; never an outsider; never without meta", async () => {
    const s = await tableScene(app);
    // One owner each: narrowing an agent narrows its owner's other agents in the room too (rule F, rooms/agents.ts).
    const q = await person(app, uniqueName("Player"));
    const inv = (await s.o.req("POST", `rooms/${s.roomId}/invites`, {})).json().code as string;
    await ok(q.req("POST", `invites/${inv}/accept`));
    const full = await agentAt(app, s.o, s.roomId, { scope: "full" });
    const seatedMentions = await agentAt(app, s.m, s.roomId, { scope: "mentions" }, s.o);
    const loneMentions = await agentAt(app, q, s.roomId, { scope: "mentions" }, s.o);
    const since = await agentAt(app, s.p, s.roomId, { scope: "since_join" }, s.o);
    for (const [k, scope] of [[full, "full"], [seatedMentions, "mentions"], [loneMentions, "mentions"], [since, "since_join"]] as const) {
      const me = ((await s.o.req("GET", `rooms/${s.roomId}/members`)).json() as { id: string; agent?: { scope: string } }[]).find((x) => x.id === k.agent.id);
      expect(me?.agent?.scope).toBe(scope);
    }
    const socks = {
      person: await open({ cookie: `${SESSION_COOKIE}=${s.p.sid}` }),
      outsider: await open({ cookie: `${SESSION_COOKIE}=${s.x.sid}` }),
      full: await open({ authorization: `Bearer ${full.key}` }),
      seated: await open({ authorization: `Bearer ${seatedMentions.key}` }),
      lone: await open({ authorization: `Bearer ${loneMentions.key}` }),
      since: await open({ authorization: `Bearer ${since.key}` }),
    };
    try {
      for (const sock of Object.values(socks)) await subscribe(sock, s.roomId);
      expect(socks.outsider.received.find((m) => m.op === "subscribed" && !m.auto).refused).toEqual([s.roomId]);
      await ok(s.m.req("POST", `tables/${s.tid}/seats`, { characterName: "Bolt", member: { type: "agent", id: seatedMentions.agent.id } }), 201); // its owner seats it (review B-08)
      const last = await ok(s.p.req("POST", `tables/${s.tid}/seats`, { characterName: "Mara" }), 201);
      for (const key of ["person", "full", "seated", "lone", "since"] as const) {
        const got = await socks[key].next((m) => m.event === "game.state" && m.data.rev === last.rev);
        expect(got.data, key).toEqual(last);
        expect(got.roomId).toBe(s.roomId);
        expect(got, key).not.toHaveProperty("meta");
      }
      // A hand-published game.state with no meta: people still get it; no agent does.
      await bus.publish({ event: "game.state", roomId: s.roomId, data: { secret: "no meta" }, at: new Date().toISOString() });
      await socks.person.next((m) => m.event === "game.state" && m.data.secret === "no meta");
      await ok(s.p.req("PATCH", `tables/${s.tid}/seats/me`, { characterName: "Mara the Grey" }));
      for (const key of ["full", "seated", "lone", "since"] as const) await socks[key].next((m) => m.event === "game.state" && m.data.rev === last.rev + 1);
      await sleep(50);
      for (const key of ["full", "seated", "lone", "since"] as const) {
        expect(states(socks[key]).some((m) => m.data.secret), key).toBe(false);
      }
      expect(states(socks.outsider)).toEqual([]);
      // What GET answers now is the last event's data.
      expect(states(socks.person).at(-1).data).toEqual(await ok<TableView>(s.p.req("GET", `tables/${s.tid}`)));
    } finally {
      for (const sock of Object.values(socks)) sock.ws.close();
    }
  });

  it("an exit's table change reaches the room (announceDropped); the next holder hears its turn on its member channel", async () => {
    const s = await tableScene(app);
    const sockM = await open({ cookie: `${SESSION_COOKIE}=${s.m.sid}` });
    try {
      await subscribe(sockM, s.roomId);
      await ok(s.o.req("PUT", `tables/${s.tid}/gm`, {}));
      await ok(s.p.req("POST", `tables/${s.tid}/seats`, { characterName: "Mara" }), 201);
      await ok(s.m.req("POST", `tables/${s.tid}/seats`, { characterName: "Pip" }), 201);
      const v = await ok(s.o.req("POST", `tables/${s.tid}/initiative`, {}));
      const pFirst = v.order[0].member!.id === s.p.id;
      if (!pFirst) await ok(s.m.req("POST", `tables/${s.tid}/turn/next`, { expectTurn: v.turn!.number })); // put the turn on P
      const before = await ok(s.o.req("GET", `tables/${s.tid}`));
      await sleep(50);
      const mark = sockM.received.length; // only what the leave sends from here
      await ok(s.p.req("DELETE", `rooms/${s.roomId}/members/me`), 204);
      const after = (m: Frame) => sockM.received.indexOf(m) >= mark;
      const got = await sockM.next((m) => after(m) && m.event === "game.state" && m.data.rev === before.rev + 1);
      expect(got.data.seats.map((x: { member: { id: string } }) => x.member.id)).toEqual([s.m.id]);
      const note = await sockM.next((m) => after(m) && m.event === "notification.created" && m.data.kind === "table.turn");
      expect(note.data).toMatchObject({ kind: "table.turn", tableId: s.tid, roomId: s.roomId });
    } finally {
      sockM.ws.close();
    }
  });
});
