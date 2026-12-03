// What: PHASE3-SPEC B5's live half, on real sockets and through every other way a member hears of an assignment: the
// card.updated an assignment sends (to people, and to an agent only when it may see the card), the assignee's own
// notification.created, the room line on an agent's wait route and its MCP reads, the last card.updated an unassigned
// member gets, and an assignee leaving the room (a second socket sees the assignee go with a higher rev).
// Why: an assignment changes what an agent may read, and it travels five ways at once (the event, the notification, the
// line, the wait, MCP). The hidden-card rule must hold on each: the agent that was assigned hears all of it, an agent
// whose scope hides the card hears nothing that carries its title, and only the ids and fixed words of the line reach
// an agent whose message scope shows the line. No frame on any socket carries `meta`.
// How to tell it works: `npm test -w apps/api` (real sockets on port 0, in-memory PGlite).
// B6 (2026-12-03): comment events walk the same doors in boards/comments-live.test.ts, and the wait route waking on
// a notification is in chat/wait-notifications.test.ts.
// X1 (2026-12-03): take_card and list_my_cards are tested through MCP in mcp/boards.test.ts.
// What makes it stale: a new way an assignment is announced.
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  SESSION_COOKIE, type BoardView, type CardView, type CreatedAgentKey, type WaitResult,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let port: number;
let t = Date.parse("2026-12-03T14:00:00Z");
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock: () => new Date(t), badKeyLimiter: new LoginLimiter(100_000) });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const tick = (ms = 1000) => { t += ms; };
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
const agentSock = (k: CreatedAgentKey) => open({ authorization: `Bearer ${k.key}` });
async function subscribe(s: Sock, roomId: string) {
  s.ws.send(JSON.stringify({ op: "subscribe", roomIds: [roomId] }));
  await s.next((m) => m.op === "subscribed" && !m.auto && m.roomIds.includes(roomId));
}
const bearer = (key: string, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
const done = (res: { statusCode: number; body: string }, status = 200) => expect(res.statusCode, res.body).toBe(status);

async function agentIn(owner: Person, roomId: string, scope: string, mod = owner): Promise<CreatedAgentKey> {
  const made = (await owner.req("POST", "agents", { name: unique("Hand Bot") })).json() as CreatedAgentKey;
  done(await owner.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id }), 201);
  done(await mod.req("PATCH", `rooms/${roomId}/agents/${made.agent.id}`, { scope }));
  return made;
}

/**
 * The room: owner O and members P and Q; a board; a HIDDEN card made before any agent joined (title and body carry the
 * marker HIDE-ME); then four agents: `ment` and `other` under mentions, `since` under since_join, `full`; each on an
 * open socket, with O's and P's sockets beside them.
 */
async function world() {
  const [o, p, q] = [await person(app, unique("Owner")), await person(app, unique("Member")), await person(app, unique("Third"))];
  const roomId = await roomWith(o, [p, q], unique("hand room"));
  done(await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } }));
  const board = (await o.req("POST", `rooms/${roomId}/boards`, { name: "Hands" })).json() as BoardView;
  tick();
  const made = await o.req("POST", `boards/${board.board.id}/cards`, { title: "HIDE-ME title", body: "HIDE-ME body" });
  done(made, 201);
  const hidden = made.json() as CardView;
  tick();
  const ment = await agentIn(o, roomId, "mentions");
  const since = await agentIn(o, roomId, "since_join");
  const other = await agentIn(p, roomId, "mentions", o);
  const full = await agentIn(p, roomId, "full", o);
  tick();
  const socks = {
    ment: await agentSock(ment), other: await agentSock(other), since: await agentSock(since), full: await agentSock(full),
    owner: await personSock(o), member: await personSock(p),
  };
  for (const s of Object.values(socks)) await subscribe(s, roomId);
  return { o, p, q, roomId, board, hidden, ment, since, other, full, socks };
}
type World = Awaited<ReturnType<typeof world>>;

/** A column rename: board.updated reaches every socket under every scope, so once it arrives every earlier frame has. */
async function marker(w: World, socks: Sock[] = Object.values(w.socks)) {
  const name = unique("Marker");
  done(await w.o.req("PATCH", `columns/${w.board.columns[2].id}`, { name }));
  for (const s of socks) await s.next((m) => m.event === "board.updated" && m.data.columns.some((c: any) => c.name === name));
}
const cardFrames = (s: Sock, cardId: string) => s.received.filter((m) => m.event?.startsWith("card.") && m.data.id === cardId);
const notices = (s: Sock) => s.received.filter((m) => m.event === "notification.created");
const lines = (s: Sock) => s.received.filter((m) => m.event === "message.created" && m.data.system?.kind === "card.assigned");
const shut = (w: World) => { for (const s of Object.values(w.socks)) s.ws.close(); };
const noMeta = (w: World) => { for (const s of Object.values(w.socks)) for (const f of s.raw) expect(f).not.toMatch(/"meta"/); };

describe("B5 live", () => {
  it("assign a person: card.updated on a second socket with the assignee and a higher rev; notification.created on the assignee's sockets only", async () => {
    const w = await world();
    const { o, p, socks, hidden } = w;
    const res = await o.req("PUT", `cards/${hidden.id}/assignees/user/${p.id}`);
    done(res);
    const card = res.json() as CardView;
    expect(card.rev).toBeGreaterThan(hidden.rev);
    await marker(w);
    // The second person's socket (and the assigner's own) see the assignee arrive, with no reload and no body.
    for (const s of [socks.member, socks.owner]) {
      const frames = cardFrames(s, hidden.id);
      expect(frames.map((f) => f.event)).toEqual(["card.updated"]);
      expect(frames[0].data.assignees.map((a: any) => a.id)).toEqual([p.id]);
      expect(frames[0].data.rev).toBe(card.rev);
      expect(frames[0].data).not.toHaveProperty("body");
    }
    // The notification: the assignee's sockets, nobody else's.
    expect(notices(socks.member)).toHaveLength(1);
    expect(notices(socks.member)[0].data).toMatchObject({
      kind: "card.assigned", roomId: w.roomId, boardId: w.board.board.id, cardId: hidden.id, cardNumber: hidden.number,
      cardTitle: "HIDE-ME title", by: { id: o.id },
    });
    for (const s of [socks.owner, socks.ment, socks.other, socks.since, socks.full]) expect(notices(s)).toEqual([]);
    // Agents: the card is hidden from the three narrow ones, so only `full` hears card.updated. The line (ids and fixed
    // words) reaches the agents whose message scope shows it (since_join, full), never the two under mentions.
    expect(cardFrames(socks.full, hidden.id).map((f) => f.event)).toEqual(["card.updated"]);
    for (const s of [socks.ment, socks.other, socks.since]) expect(cardFrames(s, hidden.id)).toEqual([]);
    for (const s of [socks.since, socks.full, socks.owner, socks.member]) {
      expect(lines(s).map((m) => [m.data.body, m.data.system])).toEqual([[`card #${hidden.number} assigned`, {
        kind: "card.assigned", boardId: w.board.board.id, cardId: hidden.id, cardNumber: hidden.number, assignee: { type: "user", id: p.id },
      }]]);
    }
    for (const s of [socks.ment, socks.other]) expect(lines(s)).toEqual([]);
    for (const s of [socks.ment, socks.other, socks.since]) for (const f of s.raw) expect(f).not.toContain("HIDE-ME");
    noMeta(w);
    shut(w);
  });

  it("assign an agent under mentions: its GET card goes 404 to 200, its wait returns the line, its socket gets notification.created", async () => {
    const w = await world();
    const { o, ment, other, since, socks, hidden, roomId } = w;
    const heads: Record<string, string> = {};
    for (const k of [ment, other, since]) {
      heads[k.key] = ((await bearer(k.key, "GET", `messages/wait?roomIds=${roomId}`)).json() as WaitResult).cursor;
    }
    done(await bearer(ment.key, "GET", `cards/${hidden.id}`), 404);
    done(await o.req("PUT", `cards/${hidden.id}/assignees/agent/${ment.agent.id}`));
    done(await bearer(ment.key, "GET", `cards/${hidden.id}`));
    await marker(w);
    // Its socket: the notification (open: it may see the card now), the card.updated that carries it as an assignee,
    // and the line that names it.
    expect(notices(socks.ment)).toHaveLength(1);
    expect(notices(socks.ment)[0].data).toMatchObject({ kind: "card.assigned", cardId: hidden.id, cardTitle: "HIDE-ME title", by: { id: o.id } });
    expect(cardFrames(socks.ment, hidden.id).map((f) => f.data.assignees.map((a: any) => a.id))).toEqual([[ment.agent.id]]);
    expect(lines(socks.ment).map((m) => m.data.system.assignee)).toEqual([{ type: "agent", id: ment.agent.id }]);
    // Its wait returns the line (how an agent with no socket hears it), as ids and fixed words.
    const wait = (k: CreatedAgentKey) => bearer(k.key, "GET", `messages/wait?cursor=${encodeURIComponent(heads[k.key])}&timeout=0&roomIds=${roomId}`);
    const mine = (await wait(ment)).json() as WaitResult;
    expect(mine.messages.map((m) => [m.body, m.system])).toEqual([[`card #${hidden.number} assigned`, {
      kind: "card.assigned", boardId: w.board.board.id, cardId: hidden.id, cardNumber: hidden.number, assignee: { type: "agent", id: ment.agent.id },
    }]]);
    expect(mine.messages[0].agentMentions).toEqual([ment.agent.id]);
    // MCP: the same line on its reads, and its notification with the card it was handed.
    const read = await mcpCall(app, ment.key, "wait_for_messages", { cursor: heads[ment.key], timeoutSec: 0, roomIds: [roomId] });
    expect(read.isError, read.text).toBe(false);
    expect(read.text).toContain(`card #${hidden.number} assigned`);
    const told = await mcpCall(app, ment.key, "list_notifications", {});
    expect(told.isError, told.text).toBe(false);
    expect(told.text).toContain("card.assigned");
    expect(told.text).toContain("HIDE-ME title");
    // The other agent under mentions: nothing at all. No event, no notification, no line, on its socket, its wait, its
    // MCP reads or its notifications; and the card is still unknown to it.
    expect(cardFrames(socks.other, hidden.id)).toEqual([]);
    expect(notices(socks.other)).toEqual([]);
    expect(socks.other.received.filter((m) => m.event === "message.created")).toEqual([]);
    expect(((await wait(other)).json() as WaitResult).messages).toEqual([]);
    for (const [tool, args] of [["read_messages", { roomId, limit: 50 }], ["list_notifications", {}]] as [string, object][]) {
      const r = await mcpCall(app, other.key, tool, args);
      expect(r.isError, r.text).toBe(false);
      expect(r.text).not.toContain("HIDE-ME");
      expect(r.text).not.toContain("assigned");
    }
    done(await bearer(other.key, "GET", `cards/${hidden.id}`), 404);
    // The since_join agent: the card is still hidden (made before it joined), so no card event and no notification;
    // its message scope shows the line, which is a fixed sentence and ids.
    expect(cardFrames(socks.since, hidden.id)).toEqual([]);
    expect(notices(socks.since)).toEqual([]);
    const sinceWait = (await wait(since)).json() as WaitResult;
    expect(sinceWait.messages.map((m) => m.body)).toEqual([`card #${hidden.number} assigned`]);
    expect(sinceWait.messages[0].agentMentions).toBeUndefined(); // which other agent a line names is not shown to it
    done(await bearer(since.key, "GET", `cards/${hidden.id}`), 404);
    for (const s of [socks.other, socks.since]) for (const f of s.raw) expect(f).not.toContain("HIDE-ME");
    // An agent never gets its owner's notifications, nor the owner the agent's.
    expect(notices(socks.owner)).toEqual([]);
    noMeta(w);
    shut(w);
  });

  it("unassign: the member taken off gets that last card.updated and nothing of the card after it", async () => {
    const w = await world();
    const { o, ment, socks, hidden } = w;
    done(await o.req("PUT", `cards/${hidden.id}/assignees/agent/${ment.agent.id}`));
    tick();
    const res = await o.req("DELETE", `cards/${hidden.id}/assignees/agent/${ment.agent.id}`);
    done(res);
    await marker(w);
    const frames = cardFrames(socks.ment, hidden.id);
    expect(frames.map((f) => f.data.assignees.map((a: any) => a.id))).toEqual([[ment.agent.id], []]); // on, then off: the last one
    expect(frames[1].data.rev).toBe((res.json() as CardView).rev);
    // From here the card is hidden from it again: an edit, a move and a second person's assignment never reach it.
    tick();
    done(await o.req("PATCH", `cards/${hidden.id}`, { version: 1, title: "HIDE-ME retitled" }));
    done(await o.req("POST", `cards/${hidden.id}/move`, { columnId: w.board.columns[1].id }));
    done(await o.req("PUT", `cards/${hidden.id}/assignees/user/${w.p.id}`));
    await marker(w);
    expect(cardFrames(socks.ment, hidden.id)).toHaveLength(2);
    for (const f of socks.ment.raw) expect(f).not.toContain("HIDE-ME retitled");
    expect(cardFrames(socks.full, hidden.id)).toHaveLength(5); // `full` heard every one
    // The other mentions agent never heard any of it.
    expect(cardFrames(socks.other, hidden.id)).toEqual([]);
    for (const f of socks.other.raw) expect(f).not.toContain("HIDE-ME");
    noMeta(w);
    shut(w);
  });

  it("an assignee leaves and a second socket sees the assignee go with a higher rev", async () => {
    const w = await world();
    const { o, p, q, ment, socks, hidden } = w;
    done(await o.req("PUT", `cards/${hidden.id}/assignees/user/${q.id}`));
    done(await o.req("PUT", `cards/${hidden.id}/assignees/agent/${ment.agent.id}`));
    const before = (await o.req("GET", `cards/${hidden.id}`)).json() as CardView;
    expect(before.assignees.map((a) => a.id)).toEqual([q.id, ment.agent.id]);
    await marker(w);
    const heard = cardFrames(socks.member, hidden.id).length;
    // A person leaves the room.
    tick();
    done(await q.req("DELETE", `rooms/${w.roomId}/members/me`), 204);
    await marker(w);
    const afterPerson = cardFrames(socks.member, hidden.id);
    expect(afterPerson).toHaveLength(heard + 1);
    expect(afterPerson.at(-1).event).toBe("card.updated");
    expect(afterPerson.at(-1).data.assignees.map((a: any) => a.id)).toEqual([ment.agent.id]);
    expect(afterPerson.at(-1).data.rev).toBeGreaterThan(before.rev);
    // An agent is removed from the room by its owner: the same for it, and its own socket hears no more of the card.
    const mentHeard = cardFrames(socks.ment, hidden.id).length;
    tick();
    done(await o.req("DELETE", `rooms/${w.roomId}/agents/${ment.agent.id}`), 204);
    const stillIn = [socks.owner, socks.member, socks.full, socks.since, socks.other];
    await marker(w, stillIn);
    await pause(150);
    const afterAgent = cardFrames(socks.member, hidden.id);
    expect(afterAgent).toHaveLength(heard + 2);
    expect(afterAgent.at(-1).data.assignees).toEqual([]);
    expect(afterAgent.at(-1).data.rev).toBeGreaterThan(afterPerson.at(-1).data.rev);
    expect(cardFrames(socks.owner, hidden.id).at(-1).data.assignees).toEqual([]);
    expect(cardFrames(socks.ment, hidden.id)).toHaveLength(mentHeard);
    // The one who read the card over REST reads the same: nobody assigned, the newest rev.
    const now = (await p.req("GET", `cards/${hidden.id}`)).json() as CardView;
    expect([now.assignees, now.rev]).toEqual([[], afterAgent.at(-1).data.rev]);
    for (const s of [socks.other, socks.since]) for (const f of s.raw) expect(f).not.toContain("HIDE-ME");
    noMeta(w);
    shut(w);
  });
});
