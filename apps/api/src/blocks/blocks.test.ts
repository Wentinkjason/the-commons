// What: the personal block (owner decision 2026-12-04 item 7, TG 37223; blocks/service.ts), through the real routes on a
// PGlite database: the three routes and their answers; and after A blocks B, everything B (and B's agents) can no longer
// do toward A (and A's agents): a new DM (the stranger's 404), a post, an edit, a new reaction or typing in their DM, a
// typed or explicit mention, an assignment, a card comment's notice, a DM request; what B still can (read the DM, take a
// reaction back, delete a message, post in rooms they share); that it is one way (A toward B is unchanged); that a
// moderation notice is still written; that B's post answer still names A in `notified`; and that an unblock restores.
// Why: decision 7 ("Personal block (no DMs, no mentions from them)") and its rule that the blocked person is told nothing
// beyond a neutral refusal (the 404s here are byte for byte a stranger's; blocks/twins.test.ts holds their SQL and time).
// How to tell it works: `npm test -w apps/api -- blocks/blocks`.
// What makes it stale: FRIENDS-SPEC FR1b/FR2 (a block also ends a friendship and friend invites), MOD-CONTROLS (a real
// moderation notice replaces the hand-written one below).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import WebSocket from "ws";
import type { AddressInfo } from "node:net";
import {
  BLOCK_SENTENCES, MAX_BLOCKS, SESSION_COOKIE, type BlocksList, type CreatedAgentKey, type MessageView, type PostedMessage, type Room,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, dmRequests, notifications, userBlocks, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { addressMembers } from "../notifications/write.js";
import { DM_NOBODY } from "../dms/service.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let wsUrl: string;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000) });
  await app.listen({ port: 0, host: "127.0.0.1" });
  wsUrl = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}/ws`;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const block = (a: Person, b: Person | string) => a.req("PUT", `blocks/${typeof b === "string" ? b : b.id}`);
const unblock = (a: Person, b: Person) => a.req("DELETE", `blocks/${b.id}`);
const post = (p: Person, roomId: string, body: string, extra: object = {}) => p.req("POST", `rooms/${roomId}/messages`, { body, ...extra });
const notes = async (p: { id: string }, kind?: string) =>
  (await db.select().from(notifications).where(eq(notifications.userId, p.id))).filter((r) => !kind || r.kind === kind);
const agentNotes = async (agentId: string) => db.select().from(notifications).where(eq(notifications.agentId, agentId));

async function agentOf(owner: Person, roomId: string): Promise<CreatedAgentKey> {
  const made = await owner.req("POST", "agents", { name: unique("Bot") });
  expect(made.statusCode, made.body).toBe(201);
  const k = made.json() as CreatedAgentKey;
  const added = await owner.req("POST", `rooms/${roomId}/agents`, { agentId: k.agent.id });
  expect(added.statusCode, added.body).toBe(201);
  return k;
}
const asAgent = (k: CreatedAgentKey, method: "POST" | "PUT", url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${k.key}` }, ...(payload ? { payload } : {}) });

/** A and B in a private room together, and their DM. */
async function pairWithDm() {
  const a = await person(app, unique("Ada"));
  const b = await person(app, unique("Bo"));
  const roomId = await roomWith(a, [b], unique("shared"));
  const dm = (await a.req("POST", "dms", { userId: b.id })).json() as Room;
  return { a, b, roomId, dm };
}

describe("the routes (decision 7)", () => {
  it("PUT and DELETE are 204, again 204 with nothing written; GET lists mine newest first, no photo, nobody else's", async () => {
    const { a, b, roomId } = await pairWithDm();
    const c = await person(app, unique("Cy"));
    const inv = (await a.req("POST", `rooms/${roomId}/invites`, {})).json().code as string;
    expect((await c.req("POST", `invites/${inv}/accept`)).statusCode).toBe(200);
    expect((await block(a, b)).statusCode).toBe(204);
    expect((await block(a, b)).statusCode).toBe(204);
    expect((await block(a, c.id.toUpperCase())).statusCode).toBe(204); // any letter case is the same person
    const list = (await a.req("GET", "blocks")).json() as BlocksList;
    expect(list.blocks.map((x) => x.user.name)).toEqual([c.name, b.name]);
    expect(list.blocks[0]).toEqual({ user: { id: c.id, name: c.name }, at: expect.any(String) });
    expect((await b.req("GET", "blocks")).json()).toEqual({ blocks: [] }); // B can't see A's list
    const audits = async (action: string) => (await db.select().from(auditLog).where(and(eq(auditLog.actorId, a.id), eq(auditLog.action, action))))
      .map((r) => r.target);
    expect(await audits("block.add")).toEqual([`user:${b.id}`, `user:${c.id}`]);
    expect((await unblock(a, b)).statusCode).toBe(204);
    expect((await unblock(a, b)).statusCode).toBe(204);
    expect((await a.req("DELETE", "blocks/not-an-id")).statusCode).toBe(204);
    expect(await audits("block.remove")).toEqual([`user:${b.id}`]);
    expect(((await a.req("GET", "blocks")).json() as BlocksList).blocks.map((x) => x.user.id)).toEqual([c.id]);
  });

  it("self 400; unknown, malformed and unlinked ids the one 404; an agent key 403; the 501st 409", async () => {
    const { a, b, roomId } = await pairWithDm();
    const self = await block(a, a);
    expect([self.statusCode, self.json()]).toEqual([400, { error: BLOCK_SENTENCES.self }]);
    const stranger = await person(app, unique("Stranger"));
    const answers = [await block(a, stranger), await block(a, crypto.randomUUID()), await block(a, "not-an-id")];
    for (const r of answers) expect([r.statusCode, r.json()]).toEqual([404, { error: BLOCK_SENTENCES.nobody }]);
    expect(new Set(answers.map((r) => r.body)).size).toBe(1);
    const k = await agentOf(a, roomId);
    const asKey = await asAgent(k, "PUT", `blocks/${b.id}`);
    expect(asKey.statusCode).toBe(403);
    // 500 already: rows written straight in (500 sign-ups would be slow); the 501st is refused and nothing is written.
    const fillers = await db.insert(users).values(Array.from({ length: MAX_BLOCKS }, (_, i) => ({
      email: `filler-${n}-${i}@example.com`, passwordHash: "x", displayName: `Filler ${i}`,
    }))).returning({ id: users.id });
    await db.insert(userBlocks).values(fillers.map((f) => ({ blockerId: a.id, blockedId: f.id, createdAt: new Date() })));
    const full = await block(a, b);
    expect([full.statusCode, full.json()]).toEqual([409, { error: BLOCK_SENTENCES.full }]);
    expect(await db.select().from(userBlocks).where(and(eq(userBlocks.blockerId, a.id), eq(userBlocks.blockedId, b.id)))).toEqual([]);
  });
});

describe("what a block refuses, one way (decision 7)", () => {
  it("B's new DM is the stranger's 404, byte for byte; their old DM opens and reads, but a post, an edit, a new reaction is 403", async () => {
    const { a, b, dm } = await pairWithDm();
    const bSaid = (await post(b, dm.id, "before the block")).json() as MessageView;
    const aSaid = (await post(a, dm.id, "hello Bo")).json() as MessageView;
    expect((await b.req("PUT", `messages/${aSaid.id}/reactions/${encodeURIComponent("👍")}`)).statusCode).toBe(200);
    expect((await block(a, b)).statusCode).toBe(204);
    // The DM they have opens (200) and reads; a new one with anyone who blocked me is a stranger's 404.
    expect((await b.req("POST", "dms", { userId: a.id })).statusCode).toBe(200);
    expect((await b.req("GET", `rooms/${dm.id}/messages`)).statusCode).toBe(200);
    const refused = { error: BLOCK_SENTENCES.dmRefused };
    const p = await post(b, dm.id, "can you hear me");
    expect([p.statusCode, p.json()]).toEqual([403, refused]);
    const e = await b.req("PATCH", `messages/${bSaid.id}`, { body: "edited after" });
    expect([e.statusCode, e.json()]).toEqual([403, refused]);
    const r = await b.req("PUT", `messages/${aSaid.id}/reactions/${encodeURIComponent("🎉")}`);
    expect([r.statusCode, r.json()]).toEqual([403, refused]);
    // Taking back one's own reaction and deleting one's own message still work; A still writes.
    expect((await b.req("DELETE", `messages/${aSaid.id}/reactions/${encodeURIComponent("👍")}`)).statusCode).toBe(200);
    expect((await b.req("DELETE", `messages/${bSaid.id}`)).statusCode).toBe(204);
    expect((await post(a, dm.id, "I can still write")).statusCode).toBe(201);
    // Nothing B tried was stored.
    const page = (await a.req("GET", `rooms/${dm.id}/messages`)).json() as { messages: MessageView[] };
    expect(page.messages.map((m) => m.body)).not.toContain("can you hear me");
    // A third person who blocked nobody: B's DM to them is unchanged.
    const c = await person(app, unique("Cy"));
    await roomWith(b, [c]);
    expect((await b.req("POST", "dms", { userId: c.id })).statusCode).toBe(201);
    // Unblock: B posts again.
    expect((await unblock(a, b)).statusCode).toBe(204);
    expect((await post(b, dm.id, "back again")).statusCode).toBe(201);
  });

  it("a stranger's DM and a blocker's DM: the same status and the same bytes", async () => {
    const a = await person(app, unique("Ada"));
    const b = await person(app, unique("Bo"));
    await roomWith(a, [b]);
    expect((await block(a, b)).statusCode).toBe(204);
    const blocked = await b.req("POST", "dms", { userId: a.id });
    const unknown = await b.req("POST", "dms", { userId: crypto.randomUUID() });
    expect(blocked.statusCode).toBe(404);
    expect(blocked.body).toBe(unknown.body);
    expect(blocked.json()).toEqual({ error: DM_NOBODY });
    // One way: A may still open a DM with B (and B reads it, and can't answer in it).
    const opened = await a.req("POST", "dms", { userId: b.id });
    expect(opened.statusCode).toBe(201);
    expect((await post(b, (opened.json() as Room).id, "reply")).statusCode).toBe(403);
  });

  it("mentions: typed and by id, from B and from B's agent, write nothing for A or A's agent; B's answer still names A; one way", async () => {
    const a = await person(app, unique("Ada"));
    const b = await person(app, unique("Bo"));
    const c = await person(app, unique("Cy"));
    const roomId = await roomWith(a, [b, c], unique("busy"));
    expect((await a.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    const aBot = await agentOf(a, roomId);
    const bBot = await agentOf(b, roomId);
    expect((await block(a, b)).statusCode).toBe(204);
    const before = (await notes(a)).length;
    const said = await post(b, roomId, `hi @${a.name} and @${c.name}`, {
      mentions: [{ type: "user", id: a.id }, { type: "agent", id: aBot.agent.id }],
    });
    expect(said.statusCode, said.body).toBe(201);
    // Nothing for A or A's agent; C (not blocked) is told; B's answer names everyone it mentioned, A and A's agent too.
    expect((await notes(a)).length).toBe(before);
    expect(await agentNotes(aBot.agent.id)).toEqual([]);
    expect((await notes(c, "mention")).length).toBe(1);
    const answer = said.json() as PostedMessage;
    expect(answer.notified.map((x) => x.id).sort()).toEqual([a.id, aBot.agent.id, c.id].sort());
    // B's agent: the same (a block covers the person's agents both ways round).
    const byBot = await asAgent(bBot, "POST", `rooms/${roomId}/messages`, { body: "for Ada", mentions: [{ type: "user", id: a.id }, { type: "agent", id: aBot.agent.id }] });
    expect(byBot.statusCode, byBot.body).toBe(201);
    expect((await notes(a)).length).toBe(before);
    expect(await agentNotes(aBot.agent.id)).toEqual([]);
    // One way: A (and A's agent) still mention B, and B is told.
    expect((await post(a, roomId, `@${b.name} hello`)).statusCode).toBe(201);
    expect((await notes(b, "mention")).length).toBe(1);
    // A moderation notice is always written, even from someone A blocked (MOD-CONTROLS-SPEC's note for M8).
    const { created } = await db.transaction((tx) => addressMembers(tx, {}, { type: "user", id: b.id }, [{ type: "user", id: a.id }],
      { kind: "moderation", payload: { roomId, sanctionId: crypto.randomUUID() } }));
    expect(created.map((r) => r.userId)).toEqual([a.id]);
    // B's messages still show in the room for A (a block hides nobody from a room).
    const page = (await a.req("GET", `rooms/${roomId}/messages`)).json() as { messages: MessageView[] };
    expect(page.messages.some((m) => m.author.id === b.id)).toBe(true);
    // Unblock: B's mention reaches A again.
    expect((await unblock(a, b)).statusCode).toBe(204);
    expect((await post(b, roomId, `@${a.name} again`)).statusCode).toBe(201);
    expect((await notes(a, "mention")).length).toBe(1);
  });

  it("B assigning A is the stranger's 'No such member'; B's comment on A's card writes A no notice", async () => {
    const a = await person(app, unique("Ada"));
    const b = await person(app, unique("Bo"));
    const c = await person(app, unique("Cy"));
    const outsider = await person(app, unique("Out"));
    const roomId = await roomWith(a, [b, c], unique("board room"));
    const board = await a.req("POST", `rooms/${roomId}/boards`, { name: "Plan" });
    expect(board.statusCode, board.body).toBe(201);
    const card = await a.req("POST", `boards/${board.json().board.id}/cards`, { title: "Ada's card" });
    const cardId = card.json().id as string;
    expect((await a.req("PUT", `cards/${cardId}/assignees/user/${a.id}`)).statusCode).toBe(200);
    expect((await block(a, b)).statusCode).toBe(204);
    const assign = await b.req("PUT", `cards/${cardId}/assignees/user/${a.id}`);
    const nobody = await b.req("PUT", `cards/${cardId}/assignees/user/${outsider.id}`);
    expect(assign.statusCode).toBe(404);
    expect(assign.body).toBe(nobody.body);
    expect((await b.req("POST", `cards/${cardId}/comments`, { body: "a comment from Bo" })).statusCode).toBe(201);
    expect(await notes(a, "card.comment")).toEqual([]);
    expect((await c.req("POST", `cards/${cardId}/comments`, { body: "a comment from Cy" })).statusCode).toBe(201);
    expect((await notes(a, "card.comment")).length).toBe(1); // control: someone A didn't block is heard
  });

  it("DM requests: B's open request to A is declined quietly (B's re-ask answers as before), A's to B withdrawn, both bell rows gone", async () => {
    const a = await person(app, unique("Ada"));
    const b = await person(app, unique("Bo"));
    const roomId = await roomWith(a, [b], unique("lobby"));
    expect((await a.req("PATCH", `rooms/${roomId}`, { visibility: "public", confirm: true })).statusCode).toBe(200);
    const bAsks = await b.req("POST", "dms", { userId: a.id });
    expect(bAsks.statusCode, bAsks.body).toBe(202);
    // (A opening a DM while B's request waits would be A's yes: dms/requests.test.ts. Here A blocks instead.)
    expect((await block(a, b)).statusCode).toBe(204);
    expect((await a.req("GET", "dms/requests")).json()).toEqual({ requests: [] });

    const d = await person(app, unique("Dee"));
    const e = await person(app, unique("Eve"));
    const pub = await roomWith(d, [e], unique("square"));
    expect((await d.req("PATCH", `rooms/${pub}`, { visibility: "public", confirm: true })).statusCode).toBe(200);
    const eAsks = await e.req("POST", "dms", { userId: d.id });
    expect(eAsks.statusCode).toBe(202);
    // D asks someone else E shares a public room with too, so D has an open request of D's own to withdraw: F.
    const f = await person(app, unique("Fay"));
    const sq2 = await roomWith(f, [d], unique("square 2"));
    expect((await f.req("PATCH", `rooms/${sq2}`, { visibility: "public", confirm: true })).statusCode).toBe(200);
    expect((await d.req("POST", "dms", { userId: f.id })).statusCode).toBe(202);
    expect((await notes(d, "dm.request")).length).toBe(1);
    expect((await notes(f, "dm.request")).length).toBe(1);
    // D blocks E (E asked D) and F (D asked F).
    expect((await block(d, e)).statusCode).toBe(204);
    expect((await block(d, f)).statusCode).toBe(204);
    const state = async (from: Person, to: Person) =>
      (await db.select().from(dmRequests).where(and(eq(dmRequests.fromUserId, from.id), eq(dmRequests.toUserId, to.id))))[0]?.state;
    expect(await state(e, d)).toBe("declined");
    expect(await state(d, f)).toBe("cancelled");
    expect(await notes(d, "dm.request")).toEqual([]);
    expect(await notes(f, "dm.request")).toEqual([]);
    expect((await d.req("GET", "dms/requests")).json()).toEqual({ requests: [] });
    // E asks again: the same 202, the same body, as while it waited (a block reads like a decline for the request's life).
    const again = await e.req("POST", "dms", { userId: d.id });
    expect(again.statusCode).toBe(202);
    expect(again.body).toBe(eAsks.body);
  });

  it("typing in their DM from B reaches nobody; after the unblock it does", async () => {
    const { a, b, dm } = await pairWithDm();
    const ca = await connect(a);
    const cb = await connect(b);
    try {
      await subscribed(ca, [dm.id]);
      await subscribed(cb, [dm.id]);
      expect((await block(a, b)).statusCode).toBe(204);
      cb.send({ op: "typing", roomId: dm.id });
      await expect(ca.next((x) => x.event === "typing" && x.roomId === dm.id, 400)).rejects.toThrow(/timed out/);
      expect(cb.received.filter((x) => x.op === "error")).toEqual([]); // B is told nothing
      expect((await unblock(a, b)).statusCode).toBe(204);
      cb.send({ op: "typing", roomId: dm.id }); // the dropped frame set no throttle: this one goes at once
      const typing = await ca.next((x) => x.event === "typing" && x.roomId === dm.id, 1_000);
      expect(typing.data.actor.id).toBe(b.id);
    } finally {
      ca.close();
      cb.close();
    }
  }, 30_000);
});

// ---------------------------------------------------------------- sockets (as dms/dms.test.ts)

interface Client {
  received: any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
  send: (obj: unknown) => void;
  next: (pred: (m: any) => boolean, timeoutMs?: number) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  close: () => void;
}

function connect(p: Person): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { headers: { cookie: `${SESSION_COOKIE}=${p.sid}` } });
    const received: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
    const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      received.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
    });
    ws.on("error", reject);
    ws.on("open", () => resolve({
      received,
      send: (obj) => ws.send(JSON.stringify(obj)),
      next: (pred, timeoutMs = 1000) => {
        const hit = received.find(pred);
        if (hit) return Promise.resolve(hit);
        return new Promise((res, rej) => {
          const w = { pred, resolve: (m: unknown) => { clearTimeout(t); res(m); } };
          const t = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error("timed out waiting for ws message")); }, timeoutMs);
          waiters.push(w);
        });
      },
      close: () => ws.close(),
    }));
  });
}

async function subscribed(c: Client, roomIds: string[]) {
  c.send({ op: "subscribe", roomIds });
  return c.next((m) => m.op === "subscribed" && roomIds.every((id) => m.roomIds.includes(id)));
}
