// What: test crew run 3, bug 2 (docs/testlab/2026-12-02-run3.json): photo avatars no longer leave their owner. A new
// photo is refused with a sentence; a photo stored before is never in any view of another person (room list's DM
// peer, member list, presence), only in its owner's GET /me, who can clear it; avatar changes are rate limited.
// Why: a photo avatar was a URL on any https host, hot-linked by every browser that drew it, so a DM partner who
// shared no room with me learned my address and when I had the site open, on demand (12 changes in a row accepted).
// Works when: these pass. Stale when: uploads arrive (photos on our own host may then be shared again).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { PHOTO_AVATARS_OFF } from "./avatar.js";
import { AVATAR_TOO_FAST } from "./routes.js";
import { LoginLimiter } from "./rate-limit.js";

const sprite = (ch: string) => ({ kind: "sprite", rows: Array.from({ length: 16 }, () => ch.repeat(16)) });

describe("test crew run 3, bug 2: no photo avatar reaches anyone but its owner", () => {
  let db: Db;
  let close: () => Promise<void>;
  let app: ReturnType<typeof buildApp>;
  let clock = 0;
  beforeAll(async () => {
    ({ db, close } = await testDb());
    app = buildApp({ db, avatarLimiter: new LoginLimiter(3, 60_000, () => clock) });
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await close?.();
  });

  it("a new photo avatar is 400 with a sentence; a sprite and null still save", async () => {
    const p = await person(app);
    const res = await p.req("PATCH", "me", { avatar: { kind: "photo", url: "https://tracker.example/t.png" } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: PHOTO_AVATARS_OFF });
    expect((await p.req("GET", "me")).json().avatar).toBeNull();
    expect((await p.req("PATCH", "me", { avatar: sprite("k") })).statusCode).toBe(200);
    expect((await p.req("PATCH", "me", { avatar: null })).statusCode).toBe(200);
  });

  it("a photo stored before: the DM peer, the member list and presence carry no URL; the owner's /me does, and can clear it", async () => {
    const t = await person(app);
    const v = await person(app);
    const roomId = await roomWith(t, [v]);
    const dm = await v.req("POST", "dms", { userId: t.id });
    expect([200, 201]).toContain(dm.statusCode);
    // As a row written before run 3 (both stored forms).
    for (const stored of [JSON.stringify({ kind: "photo", url: "https://tracker.example/t.png" }), "https://tracker.example/old.png"]) {
      await db.update(users).set({ avatar: stored }).where(eq(users.id, t.id));
      const rooms = (await v.req("GET", "rooms")).json() as { dm?: boolean; dmWith?: { id: string; avatar?: unknown } }[];
      const peer = rooms.find((r) => r.dm && r.dmWith?.id === t.id)!.dmWith!;
      expect(peer).toBeDefined();
      expect(peer.avatar).toBeUndefined();
      const members = (await v.req("GET", `rooms/${roomId}/members`)).json() as { id: string; avatar?: unknown }[];
      expect(members.find((m) => m.id === t.id)!.avatar).toBeUndefined();
      const dmRoom = (await v.req("GET", `rooms/${dm.json().id}`)).json() as { dmWith?: { avatar?: unknown } };
      expect(dmRoom.dmWith?.avatar).toBeUndefined();
      const pres = await v.req("GET", "presence");
      expect(pres.body).not.toContain("tracker.example");
      expect((await t.req("GET", "me")).json().avatar).toMatchObject({ kind: "photo" });
      // Merge seam (profiles, 2026-12-02): the profile page a room-mate opens carries no URL either; the owner's own does.
      const page = await v.req("GET", `users/${t.id}/profile`);
      expect(page.statusCode).toBe(200);
      expect(page.json().avatar).toBeUndefined();
      expect(page.body).not.toContain("tracker.example");
      expect((await t.req("GET", `users/${t.id}/profile`)).json().avatar).toMatchObject({ kind: "photo" });
    }
    expect((await t.req("PATCH", "me", { avatar: null })).json().avatar).toBeNull();
  });

  it("avatar changes are rate limited per person (real changes only); the 429 says so with Retry-After", async () => {
    const p = await person(app);
    clock = 0;
    for (const ch of ["k", "n", "m"]) expect((await p.req("PATCH", "me", { avatar: sprite(ch) })).statusCode).toBe(200);
    const again = await p.req("PATCH", "me", { avatar: sprite("w") });
    expect(again.statusCode).toBe(429);
    expect(again.json()).toEqual({ error: AVATAR_TOO_FAST });
    expect(Number(again.headers["retry-after"])).toBeGreaterThan(0);
    // Other fields still save.
    expect((await p.req("PATCH", "me", { bio: "still here" })).statusCode).toBe(200);
    clock = 61_000;
    expect((await p.req("PATCH", "me", { avatar: sprite("w") })).statusCode).toBe(200);
    expect((await p.req("PATCH", "me", { avatar: sprite("w") })).statusCode).toBe(200); // same value: not counted
    expect((await p.req("PATCH", "me", { avatar: sprite("h") })).statusCode).toBe(200);
    expect((await p.req("PATCH", "me", { avatar: sprite("d") })).statusCode).toBe(200);
    expect((await p.req("PATCH", "me", { avatar: sprite("t") })).statusCode).toBe(429);
  });
});
