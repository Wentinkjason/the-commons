// Unit tests for the in-memory mock API (mock.ts) where it must behave like the real API for the UI to be honest.
// WHY: after a rename on /profile, rooms the mock created or joined afterwards listed me under the OLD name, and
// S7's author lookup (member list first) then headed my own new messages with it (repair, 2026-12-01). The seeded
// mention also sat in the future before 19:12 local, so the bell said "in 9 hours".
// Works when: `npm test -w apps/web` passes. Stale when: the mock is retired for a fixture-backed real API.
import { describe, expect, it, vi } from "vitest";
import { mockApi } from "./mock";

describe("mock API", () => {
  it("rooms created, joined or DM'd after a rename list me under my CURRENT name and avatar", async () => {
    await mockApi.login({ email: "jason@example.com", password: "long enough password" });
    const me = await mockApi.updateMe({ displayName: "Jay", avatar: { kind: "sprite", rows: ["#"] } as never });

    const created = await mockApi.createRoom({ name: "after-rename", visibility: "private" });
    const mine = (await mockApi.listMembers(created.id)).find((x) => x.id === me.id)!;
    expect(mine.name).toBe("Jay");
    expect(mine.avatar).toEqual(me.avatar);

    // (acceptInvite builds my row with the same helper; every seeded room already has me, so the public mock API
    // offers no room to join fresh, and it isn't exercised here.)
    const fresh = await mockApi.openDm("a_ren"); // no seeded DM with Ren: a brand-new DM room
    const meInDm = (await mockApi.listMembers(fresh.id)).find((x) => x.id === me.id)!;
    expect(meInDm.name).toBe("Jay");
  });

  // PHASE2-SPEC "A3 mentions by id": the mock answers like the API: a `mentions` id must be a member of the room, and
  // only an id (never the agent's name typed by hand) makes the mock agent reply.
  it("postMessage: a mentions id outside the room is 400; an agent replies only when mentioned by id", async () => {
    await mockApi.login({ email: "jason@example.com", password: "long enough password" });
    const room = (await mockApi.listRooms()).find((r) => !r.dm)!;
    const agent = (await mockApi.listMembers(room.id)).find((m) => m.isAgent)!;
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      // Run the mock's timers, and hold the outcome (a rejection caught at once, so it is never unhandled).
      const settle = async <T>(p: Promise<T>): Promise<{ value?: T; error?: unknown }> => {
        const outcome = p.then((value) => ({ value }), (error: unknown) => ({ error }));
        await vi.advanceTimersByTimeAsync(3000);
        return outcome;
      };
      const refused = await settle(mockApi.postMessage(room.id, { body: "hi", mentions: [{ type: "user", id: "u_nobody" }] }));
      expect(refused.error).toMatchObject({ status: 400, message: "Not in this room: u_nobody" });
      const typed = (await settle(mockApi.postMessage(room.id, { body: `@${agent.name} typed by hand` }))).value!;
      const picked = (await settle(mockApi.postMessage(room.id, { body: `@${agent.name} picked`, mentions: [{ type: "agent", id: agent.id }] }))).value!;
      await vi.advanceTimersByTimeAsync(3000);
      vi.useRealTimers();
      const page = await mockApi.listMessages(room.id);
      const repliesTo = (id: string) => page.messages.filter((m) => m.author.id === agent.id && m.replyTo === id);
      expect(repliesTo(typed.id)).toEqual([]);
      expect(repliesTo(picked.id)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the seeded mention is never in the future (loaded at 10:00 local, before the 19:12 seed time)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(2026, 11, 1, 10, 0, 0));
      vi.resetModules();
      const { mockApi: fresh } = await import("./mock");
      await fresh.login({ email: "jason@example.com", password: "long enough password" });
      const page = await fresh.listNotifications();
      expect(page.notifications.length).toBeGreaterThan(0);
      for (const n of page.notifications) expect(Date.parse(n.createdAt)).toBeLessThanOrEqual(Date.now());
    } finally {
      vi.useRealTimers();
    }
  });
});
