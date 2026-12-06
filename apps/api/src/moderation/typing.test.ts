// What: MOD-CONTROLS-SPEC section 5's typing gate (live/hub.ts typingRefusal): a muted person's typing is refused in the
// mute's words, and an agent whose owner is muted in the agent's own words; the database is asked at most once per 3
// seconds per socket and room (the gate used to run on every frame, before the throttle); and a socket whose member row
// is gone (a removal whose member.left never reached it) loses the room on its next typing frame (`unsubscribed`).
// Why: typing is a write the room sees, so a mute must stop it; and a per-frame read let one socket make the database
// work for every keystroke.
// How to tell it works: `npm test -w apps/api -- moderation/typing` (PGlite with a query log, a fake socket, a fake
// clock; no port).
// What makes it stale: the typing op moving out of live/hub.ts, or TYPING_THROTTLE_MS changing (the counts below use it).
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { MOD_SENTENCES as S } from "@commons/shared";
import { schema, type Db } from "../db/index.js";
import { agents, roomMembers, roomSanctions, rooms, users } from "../db/schema.js";
import { AgentLimits } from "../core/limits.js";
import { CANT_POST } from "../core/access.js";
import type { Ctx } from "../core/common.js";
import { InProcessBus } from "../live/bus.js";
import { LiveHub, TYPING_THROTTLE_MS } from "../live/hub.js";

class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readonly CLOSED = 3;
  readyState = 1;
  sent: any[] = [];
  send(s: string) { this.sent.push(JSON.parse(s)); }
  ping() { this.emit("pong"); }
  close() { this.readyState = 3; this.emit("close"); }
  terminate() { this.readyState = 3; this.emit("close"); }
  frame(o: unknown) { this.emit("message", Buffer.from(JSON.stringify(o))); }
}

const log: string[] = [];
let client: PGlite;
let db: Db;
let t = Date.UTC(2031, 2, 1, 9);
beforeAll(async () => {
  client = new PGlite();
  const d = drizzle(client, { schema, logger: { logQuery: (q: string) => void log.push(q) } });
  await migrate(d, { migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)) });
  db = d as unknown as Db;
}, 60_000);
afterAll(async () => client?.close());

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5)); };
let n = 0;

async function setup() {
  const bus = new InProcessBus();
  const typed: unknown[] = [];
  bus.subscribe((ev) => { if (ev.event === "typing") typed.push(ev); });
  const ctx = { db, bus, names: { ready: true }, limits: new AgentLimits(), now: () => new Date(t) } as unknown as Ctx;
  const hub = new LiveHub(ctx, undefined, undefined, 0);
  const [u] = await db.insert(users).values({ email: `typing-${++n}@example.com`, passwordHash: "x", displayName: `Typist ${n}` }).returning();
  const [room] = await db.insert(rooms).values({ name: `typing ${n}`, createdBy: u.id }).returning();
  await db.insert(roomMembers).values({ roomId: room.id, memberType: "user", memberId: u.id, role: "member" });
  const sock = new FakeSocket();
  hub.attach(sock as never, { type: "user", id: u.id });
  bus.publish({ event: "member.joined", roomId: room.id, data: { type: "user", id: u.id }, at: new Date(t).toISOString() });
  return { hub, sock, typed, userId: u.id, roomId: room.id };
}

const sanctionReads = () => log.filter((q) => /from "room_sanctions"/i.test(q)).length;

describe("the typing gate (MC-A1)", () => {
  it("reads the database at most once in 3 seconds per socket and room, and reuses the answer between", async () => {
    const { hub, sock, typed, roomId } = await setup();
    try {
      log.length = 0;
      for (let i = 0; i < 10; i++) { sock.frame({ op: "typing", roomId }); await settle(); }
      expect(typed).toHaveLength(1); // the throttle, as before
      expect(sanctionReads()).toBe(1); // ten frames, one read (the relay's second look reuses it too)
      t += TYPING_THROTTLE_MS - 1;
      sock.frame({ op: "typing", roomId });
      await settle();
      expect(sanctionReads()).toBe(1);
      t += 1;
      sock.frame({ op: "typing", roomId });
      await settle();
      expect(sanctionReads()).toBe(2);
      expect(typed).toHaveLength(2);
    } finally {
      hub.close();
    }
  });

  it("B-07 (security review): the DM block check is asked at most once per 3 seconds, not on every frame", async () => {
    const { hub, sock, typed, roomId } = await setup();
    const blockReads = () => log.filter((q) => /user_blocks/i.test(q)).length;
    try {
      log.length = 0;
      for (let i = 0; i < 10; i++) { sock.frame({ op: "typing", roomId }); await settle(); }
      expect(typed).toHaveLength(1);
      expect(blockReads()).toBe(1); // ten frames, one read (was one a frame, before the throttle)
      t += TYPING_THROTTLE_MS;
      for (let i = 0; i < 3; i++) { sock.frame({ op: "typing", roomId }); await settle(); }
      expect(blockReads()).toBe(2);
      expect(typed).toHaveLength(2);
    } finally {
      hub.close();
    }
  });

  it("a muted person's typing is refused in the mute's words; an agent whose owner is muted, in its own", async () => {
    const { hub, sock, typed, userId, roomId } = await setup();
    try {
      const until = new Date(t + 3_600_000);
      await db.insert(roomSanctions).values({
        roomId, roomName: "typing", targetType: "user", targetId: userId, kind: "mute", reason: "Cool off", byRole: "owner",
        createdAt: new Date(t), expiresAt: until,
      });
      sock.frame({ op: "typing", roomId });
      await settle();
      expect(typed).toHaveLength(0);
      expect(sock.sent.at(-1)).toEqual({ op: "error", error: S.mutedUntil(until.toISOString()) });
      // The owner's agent in the same room: the words of post switched off, never the mute.
      const [bot] = await db.insert(agents).values({ ownerUserId: userId, name: `Typing Bot ${n}` }).returning();
      await db.insert(roomMembers).values({
        roomId, memberType: "agent", memberId: bot.id, role: "member", permissions: { post: true, react: true, work: true, scope: "full", muted: false },
      });
      const botSock = new FakeSocket();
      hub.attach(botSock as never, { type: "agent", id: bot.id });
      botSock.frame({ op: "subscribe", roomIds: [roomId] });
      await settle();
      botSock.frame({ op: "typing", roomId });
      await settle();
      expect(botSock.sent.at(-1)).toEqual({ op: "error", error: CANT_POST });
      expect(typed).toHaveLength(0);
    } finally {
      hub.close();
    }
  });

  it("a socket whose member row is gone loses the room on its next typing frame", async () => {
    const { hub, sock, typed, userId, roomId } = await setup();
    try {
      await db.delete(roomMembers).where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberId, userId))); // no member.left sent
      sock.frame({ op: "typing", roomId });
      await settle();
      expect(typed).toHaveLength(0);
      expect(sock.sent.at(-1)).toEqual({ op: "unsubscribed", roomIds: [roomId], left: true });
      sock.frame({ op: "typing", roomId });
      await settle();
      expect(sock.sent.at(-1)).toEqual({ op: "error", error: "Subscribe to a room before typing in it" });
    } finally {
      hub.close();
    }
  });
});
