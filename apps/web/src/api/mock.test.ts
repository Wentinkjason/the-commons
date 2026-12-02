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
