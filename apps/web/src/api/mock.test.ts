// Unit tests for the in-memory mock API (mock.ts) where it must behave like the real API for the UI to be honest.
// WHY: after a rename on /profile, rooms the mock created or joined afterwards listed me under the OLD name, and
// S7's author lookup (member list first) then headed my own new messages with it (repair, 2026-12-01). The seeded
// mention also sat in the future before 19:12 local, so the bell said "in 9 hours".
// Works when: `npm test -w apps/web` passes. Stale when: the mock is retired for a fixture-backed real API.
import { describe, expect, it, vi } from "vitest";
import type { Room, RoomMember } from "@commons/shared";
import { mockApi, sharedOnline } from "./mock";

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
    const fresh = (await mockApi.openDm("a_ren")) as Room; // no seeded DM with Ren: a brand-new DM room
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

// A7a (2026-12-02): the mock's My agents behave like apps/api/src/agents/service.ts, so the page is honest against it:
// the key comes back only from create and rotate, never from a list or an edit; caps, names and addresses answer with
// the API's own sentences; a rename shows in the rooms the agent is in; a delete takes it out and holds its name.
describe("mock API: my agents", () => {
  const KEY = /^cmn_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/;
  const fresh = async () => {
    vi.resetModules();
    const { mockApi: api } = await import("./mock");
    await api.login({ email: "jason@example.com", password: "long enough password" });
    return api;
  };
  const refuse = (p: Promise<unknown>) => p.then(() => { throw new Error("expected a refusal"); }, (e: unknown) => e);

  it("seeded agents carry no key; create returns one key once, list and edit never do", async () => {
    const api = await fresh();
    const seeded = await api.listAgents();
    expect(seeded.map((a) => a.name)).toEqual(["Ren", "Bench Bot"]);
    expect(seeded[0]).toMatchObject({ hasKey: true, modelLabel: "Claude Opus", keyLastUsedIp: "100.88.12.7" });
    expect(JSON.stringify(seeded)).not.toMatch(/cmn_/);

    const made = await api.createAgent({ name: "Porch Bot", modelLabel: "Haiku" });
    expect(made.key).toMatch(KEY);
    expect(made.agent).toMatchObject({ name: "Porch Bot", modelLabel: "Haiku", hasKey: true, allowedCidrs: [] });
    expect(JSON.stringify(await api.listAgents())).not.toContain(made.key);
    const edited = await api.updateAgent(made.agent.id, { allowedCidrs: ["10.0.0.0/08", "::1"] });
    expect(edited.allowedCidrs).toEqual(["10.0.0.0/8", "::1"]);
    expect(JSON.stringify(edited)).not.toContain(made.key);

    const rotated = await api.rotateAgentKey(made.agent.id);
    expect(rotated.key).toMatch(KEY);
    expect(rotated.key).not.toBe(made.key);
    const revoked = await api.revokeAgentKey(made.agent.id);
    expect(revoked).toMatchObject({ hasKey: false });
    expect(revoked.keyCreatedAt).toBeUndefined();
  });

  it("the API's sentences: names, fields, addresses, caps; delete holds the name", async () => {
    const api = await fresh();
    expect(await refuse(api.createAgent({ name: "" }))).toMatchObject({ status: 400, message: "Agent names are 1-40 characters" });
    expect(await refuse(api.createAgent({ name: "sam" }))).toMatchObject({ status: 409, message: "That name is taken" }); // a person's
    expect(await refuse(api.createAgent({ name: "REN" }))).toMatchObject({ status: 409, message: "That name is taken" }); // an agent's
    expect(await refuse(api.createAgent({ name: "X", modelLabel: "m".repeat(61) }))).toMatchObject({ status: 400, message: "Model labels max out at 60 characters" });
    expect(await refuse(api.createAgent({ name: "X", avatar: { kind: "photo", url: "https://x" } as never }))).toMatchObject({ status: 400, message: "Agent avatars are sprites only" });
    expect(await refuse(api.updateAgent("a_bench", { allowedCidrs: ["nope"] }))).toMatchObject({ status: 400, message: "Not an address or CIDR: nope" });
    expect(await refuse(api.updateAgent("a_nobody", { name: "Y" }))).toMatchObject({ status: 404 });

    // 2 seeded + 8 more = 10 live: the eleventh is the API's 409.
    for (const n of ["One", "Two", "Three", "N4", "N5", "N6", "N7", "N8"]) await api.createAgent({ name: n });
    expect(await refuse(api.createAgent({ name: "Four" }))).toMatchObject({ status: 409, message: "You can have 10 agents; delete one first" });
    // Deleting frees a live slot, but the 24-hour cap counts deleted ones: the ninth and tenth today still fit...
    for (const [del, add] of [["Three", "Four"], ["Four", "Five"]] as const) {
      await api.deleteAgent((await api.listAgents()).find((a) => a.name === del)!.id);
      await api.createAgent({ name: add });
    }
    await api.deleteAgent((await api.listAgents()).find((a) => a.name === "Five")!.id);
    // ...the eleventh today is refused, and a deleted name stays held.
    expect(await refuse(api.createAgent({ name: "Six" }))).toMatchObject({ status: 409, message: "You can create 10 agents a day; try again tomorrow" });
    expect(await refuse(api.updateAgent("a_bench", { name: "Three" }))).toMatchObject({ status: 409, message: "That name is taken" });
  });

  it("renaming Ren shows in its rooms (member.updated); deleting it takes it out and its messages read gone", async () => {
    const api = await fresh();
    const seen: string[] = [];
    const stop = api.subscribe(["r_sage"], (ev) => seen.push(ev.event));
    try {
      await api.updateAgent("a_ren", { name: "Ren Two", modelLabel: "Opus 5" });
      const ren = (await api.listMembers("r_sage")).find((m) => m.id === "a_ren")!;
      expect(ren).toMatchObject({ name: "Ren Two", agent: { modelLabel: "Opus 5" } });
      expect(seen).toContain("member.updated");
      await api.deleteAgent("a_ren");
      expect((await api.listMembers("r_sage")).some((m) => m.id === "a_ren")).toBe(false);
      expect(seen).toContain("member.left");
      const byRen = (await api.listMessages("r_sage")).messages.filter((m) => m.author.id === "a_ren");
      expect(byRen.length).toBeGreaterThan(0);
      expect(byRen.every((m) => m.author.gone === true)).toBe(true);
    } finally {
      stop();
    }
  });

  it("seeded agent authors carry their model label (the badge's hover reads it); Pixel has none; no MCP", async () => {
    const api = await fresh();
    const page = await api.listMessages("r_hand", { limit: 200 });
    expect(page.messages.find((m) => m.author.id === "a_ren")!.author).toMatchObject({ isAgent: true, ownerName: "Jason", modelLabel: "Claude Opus" });
    expect(page.messages.find((m) => m.author.id === "a_hal")!.author.modelLabel).toBeUndefined();
    expect(await api.mcpAvailable()).toBe(false);
  });
});

// Home page (2026-12-02): the mock follows the API's rules for NEW ROOMS and WHO'S ONLINE.
describe("mock API: the home page", () => {
  it("public rooms by sort=new are newest made first with createdAt; sort=active (the default) is unchanged", async () => {
    await mockApi.login({ email: "jason@example.com", password: "long enough password" });
    const fresh = (await mockApi.listPublicRooms({ sort: "new", limit: 100 })).rooms;
    const times = fresh.map((r) => Date.parse(r.createdAt));
    expect(times.every((t) => !Number.isNaN(t))).toBe(true);
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    const plain = (await mockApi.listPublicRooms({ limit: 100 })).rooms.map((r) => r.id);
    expect((await mockApi.listPublicRooms({ sort: "active", limit: 100 })).rooms.map((r) => r.id)).toEqual(plain);
  });

  it("who's online: people and agents online in a room I'm in, never me, never someone offline", async () => {
    await mockApi.login({ email: "jason@example.com", password: "long enough password" });
    const me = await mockApi.me();
    const l = await mockApi.getPresence();
    const all = [...l.people, ...l.agents];
    expect(all.map((m) => m.id)).not.toContain(me.id);
    expect(l.people.every((m) => !m.isAgent)).toBe(true);
    expect(l.agents.every((m) => m.isAgent)).toBe(true);
    expect(all.map((m) => m.name)).not.toContain("Alex"); // offline in the seed
    expect(l.people.map((m) => m.name)).toContain("Sam");
    expect(l.agents.length).toBeGreaterThan(0);
    expect(JSON.stringify(l)).not.toContain("@example.com");
    expect(l.more).toEqual({ people: 0, agents: 0 });
  });

  it("who's online: a DM is no shared room (the API's rule; repair 2026-12-02)", () => {
    const mem = (id: string, online = true): RoomMember =>
      ({ type: "user", id, name: id, isAgent: false, role: "member", online } as unknown as RoomMember);
    const dmOnly = [{ dm: true, members: [mem("me"), mem("dana")] }];
    expect([...sharedOnline(dmOnly, "me").keys()]).toEqual([]);
    const both = [...dmOnly, { members: [mem("me"), mem("dana"), mem("eli", false)] }];
    expect([...sharedOnline(both, "me").keys()]).toEqual(["user:dana"]); // shares a group room; never me; never offline
  });
});
