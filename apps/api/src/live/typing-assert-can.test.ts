// What: PHASE3-SPEC C0a repair: the hub's typing gate hands assertCan the room, the member's type and id and its
// permissions, for people as well as agents, so M2b's mute check (openMute(db, roomId, userId, now)) changes
// assertCan's body and never this caller. assertCan is wrapped in a spy that still runs the real function.
// Why: the first C0a cut returned early for every person and passed agents a made-up member with no ids; M2b would
// have had to change the hub and the parameter type after all, which the spec promised it would not.
// How to tell it works: `npm test -w apps/api` (in-memory PGlite, a fake socket, no port). It was red while the hub
// skipped people.
// MOD-CONTROLS-SPEC MC-A1 (2026-12-04): landed; a muted person's typing refused, and the gate's one read per 3 s, are
// moderation/typing.test.ts. This test's person is now a real member (the gate reads the member row).
// What makes it stale: the typing gate moving out of live/hub.ts.
import { EventEmitter } from "node:events";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Db } from "../db/index.js";
import { roomMembers, rooms, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { AgentLimits } from "../core/limits.js";
import type { Ctx } from "../core/common.js";
import { InProcessBus } from "./bus.js";
import { LiveHub } from "./hub.js";

const calls = vi.hoisted(() => [] as unknown[][]);
vi.mock("../core/access.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../core/access.js")>();
  return {
    ...real,
    assertCan: (...args: Parameters<typeof real.assertCan>) => {
      calls.push(args);
      return real.assertCan(...args);
    },
  };
});

class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readonly CLOSED = 3;
  readyState = 1;
  sent: any[] = [];
  send(s: string) { this.sent.push(JSON.parse(s)); }
  ping() { this.emit("pong"); }
  close() { this.readyState = 3; this.emit("close"); }
  terminate() { this.readyState = 3; this.emit("close"); }
}

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDb());
}, 60_000);
afterAll(async () => close?.());

describe("the hub's typing gate calls assertCan with the ids M2b needs", () => {
  it("a person's typing goes through assertCan with room id, member type and id, and is relayed", async () => {
    const bus = new InProcessBus();
    const typed: unknown[] = [];
    bus.subscribe((ev) => { if (ev.event === "typing") typed.push(ev); });
    const now = new Date(Date.UTC(2031, 5, 1));
    const ctx = { db, bus, names: { ready: true }, limits: new AgentLimits(), now: () => now } as unknown as Ctx;
    const hub = new LiveHub(ctx, undefined, undefined, 0);
    try {
      const [u] = await db.insert(users).values({ email: "typing-gate@example.com", passwordHash: "x", displayName: "Typing Gate" }).returning();
      const me = { type: "user" as const, id: u.id };
      const sock = new FakeSocket();
      hub.attach(sock as never, me);
      // MC-A1 (2026-12-04): the gate reads the member row too (a socket whose row is gone loses the room), so the person
      // is a real member of a real room here.
      const [room] = await db.insert(rooms).values({ name: "typing gate", createdBy: u.id }).returning();
      await db.insert(roomMembers).values({ roomId: room.id, memberType: "user", memberId: u.id, role: "owner" });
      const roomId = room.id;
      bus.publish({ event: "member.joined", roomId, data: { ...me }, at: now.toISOString() }); // subscribes the socket
      sock.emit("message", Buffer.from(JSON.stringify({ op: "typing", roomId })));
      for (let i = 0; i < 100 && !typed.length; i++) await new Promise((r) => setTimeout(r, 10));
      expect(typed).toHaveLength(1);
      const typingCalls = calls.filter((c) => c[2] === "typing");
      expect(typingCalls.length).toBeGreaterThanOrEqual(1);
      const [dbArg, member, verb, at] = typingCalls[0];
      expect(dbArg).toBe(db);
      expect(member).toMatchObject({ roomId, memberType: "user", memberId: u.id });
      expect(verb).toBe("typing");
      expect(at).toEqual(now);
    } finally {
      hub.close();
    }
  }, 30_000);
});
