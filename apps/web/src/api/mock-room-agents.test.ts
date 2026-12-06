// What: the mock's agents-in-rooms answers (mock-room-agents.ts, wired into mock.ts) follow the API's rules and
// sentences (apps/api/src/rooms/agents.ts, audit/service.ts): settings owner-only with `off` emptying the room, add by
// the agent's owner under the policy and caps, owner and mods change permissions (`full` the owner only; no loosening
// what someone else set on your own agent), remove vs remove-and-block, the held list, the room's audit, and a message's
// history (owner and mods; a deleted message's kept body; a stored system line as its page shows it, B1 repair).
// Why: PHASE2-SPEC A7b item 6: mock mode must work for all of the slice, so the web can be clicked through without an
// API and the screens show the API's own words.
// How to tell it works: `npm test -w apps/web`. Stale when: the API's rules or sentences change (change both).
import { describe, expect, it, vi } from "vitest";
import type { LiveEvent } from "./client";

const fresh = async () => {
  vi.resetModules();
  const { mockApi: api } = await import("./mock");
  await api.login({ email: "jason@example.com", password: "long enough password" });
  return api;
};
const refuse = (p: Promise<unknown>) => p.then(() => { throw new Error("expected a refusal"); }, (e: unknown) => e);

describe("mock API: agents in rooms (A7b)", () => {
  it("rooms carry their agent settings; a DM has none; only the owner changes them; `off` removes every agent", async () => {
    const api = await fresh();
    // The default since 2026-12-05 is `members` (the API's AGENT_SETTINGS_DEFAULTS).
    expect((await api.getRoom("r_hand")).agentSettings).toEqual({ policy: "members", max: 5, maxPerOwner: 2, postsInARow: 15, cardCommentsInARow: 4 });
    expect((await api.getRoom("r_dm_sam")).agentSettings).toBeUndefined();
    expect(await refuse(api.updateRoomSettings("r_work", { policy: "members" }))).toMatchObject({ status: 403, message: "Only the room owner changes room settings" });
    expect(await refuse(api.updateRoomSettings("r_dm_sam", { max: 3 }))).toMatchObject({ status: 403, message: "A direct message has no room settings" });
    expect(await api.updateRoomSettings("r_hand", { max: 9 })).toEqual({ agents: { policy: "members", max: 9, maxPerOwner: 2, postsInARow: 15, cardCommentsInARow: 4 } });
    const seen: LiveEvent[] = [];
    const stop = api.subscribe(["r_hand"], (ev) => seen.push(ev));
    await api.updateRoomSettings("r_hand", { policy: "off" });
    stop();
    expect((await api.listMembers("r_hand")).some((m) => m.isAgent)).toBe(false);
    expect(seen.filter((e) => e.event === "member.left").length).toBe(3);
    expect(await refuse(api.addRoomAgent("r_hand", "a_bench"))).toMatchObject({ status: 403, message: "This room doesn't allow agents" });
  });

  it("add: my own agent only, under the policy for my role and the caps, in the API's words", async () => {
    const api = await fresh();
    expect(await refuse(api.addRoomAgent("r_hand", "a_nora"))).toMatchObject({ status: 404, message: "Agent not found" }); // Sam's
    // A member: refused where the owner chose "the owner and mods" (#workroom), let in where the room has the default.
    expect(await refuse(api.addRoomAgent("r_work", "a_bench"))).toMatchObject({ status: 403, message: "Only the owner and mods can bring agents here" });
    expect(await refuse(api.addRoomAgent("r_dm_sam", "a_bench"))).toMatchObject({ status: 403, message: "A direct message has no agents" });
    // r_hand holds Ren already: maxPerOwner 2 lets Bench Bot in, and the answer is its member row.
    const added = await api.addRoomAgent("r_hand", "a_bench");
    expect(added).toMatchObject({ type: "agent", id: "a_bench", isAgent: true, ownerName: "Jason", agent: { post: true, react: true, scope: "since_join", muted: false } });
    expect((await api.addRoomAgent("r_hand", "a_bench")).id).toBe("a_bench"); // already in: same row
    const third = await api.createAgent({ name: "Third Bot" });
    expect(await refuse(api.addRoomAgent("r_hand", third.agent.id))).toMatchObject({ status: 409, message: "You can bring 2 agents into this room" });
    // The room cap is checked before mine (the API's order): 4 agents in, max 4.
    await api.updateRoomSettings("r_hand", { max: 4, maxPerOwner: 5 });
    expect(await refuse(api.addRoomAgent("r_hand", third.agent.id))).toMatchObject({ status: 409, message: "This room allows 4 agents" });
    // A muted agent of mine here stops me adding another (403), as the API does.
    await api.updateRoomSettings("r_hand", { max: 10 });
    await api.updateRoomAgent("r_hand", "a_bench", { muted: true });
    expect(await refuse(api.addRoomAgent("r_hand", third.agent.id))).toMatchObject({ status: 403, message: expect.stringMatching(/^One of your agents is muted or blocked in this room: /) }); // run 3: names the agent
  });

  // The owner's decision of 2026-12-05 (TG 37270): any member may bring their own agent by default.
  it("the default lets a member bring their own agent: #arcade (Alex's, where I'm a member, settings never saved) takes Bench Bot", async () => {
    const api = await fresh();
    const arcade = await api.getRoom("r_arcade");
    expect(arcade.myRole).toBe("member");
    expect(arcade.agentSettings).toEqual({ policy: "members", max: 5, maxPerOwner: 2, postsInARow: 15, cardCommentsInARow: 4 });
    expect(await api.addRoomAgent("r_arcade", "a_bench")).toMatchObject({ type: "agent", id: "a_bench", isAgent: true, ownerName: "Jason" });
    expect((await api.listMembers("r_arcade")).some((m) => m.id === "a_bench")).toBe(true);
    // #workroom's owner chose "the owner and mods": there I'm refused (the add test above).
    expect((await api.getRoom("r_work")).agentSettings).toEqual({ policy: "mods", max: 5, maxPerOwner: 2, postsInARow: 15, cardCommentsInARow: 4 });
  });

  it("permissions: owner and mods; full is the owner's; a change sends member.updated with the new standing", async () => {
    const api = await fresh();
    const seen: LiveEvent[] = [];
    const stop = api.subscribe(["r_hand"], (ev) => seen.push(ev));
    const s = await api.updateRoomAgent("r_hand", "a_nora", { scope: "mentions" });
    expect(s).toMatchObject({ inRoom: true, scope: "mentions", setBy: "user:u_jason", agent: { id: "a_nora", name: "Bolt" } });
    const upd = seen.find((e) => e.event === "member.updated")!;
    expect((upd.data as { agent: { scope: string } }).agent.scope).toBe("mentions");
    stop();
    expect(await refuse(api.updateRoomAgent("r_work", "a_hal", { muted: true }))).toMatchObject({ status: 403, message: "Only the room owner or a mod can change an agent's permissions" });
    expect(await refuse(api.updateRoomAgent("r_hand", "a_zz", { muted: true }))).toMatchObject({ status: 404, message: "That agent isn't in this room" });
    // The same values again: no event (same-value writes are no-ops).
    const again: LiveEvent[] = [];
    const stop2 = api.subscribe(["r_hand"], (ev) => again.push(ev));
    await api.updateRoomAgent("r_hand", "a_nora", { scope: "mentions" });
    stop2();
    expect(again.filter((e) => e.event === "member.updated")).toEqual([]);
  });

  it("remove: my own agent leaves; someone else's is removed and blocked, then held; unblock lifts it", async () => {
    const api = await fresh();
    await api.removeRoomAgent("r_hand", "a_hal"); // Alex's Pixel: removed and blocked by me (owner)
    const held = (await api.listRoomAgents("r_hand")).find((x) => x.agent.id === "a_hal")!;
    expect(held).toMatchObject({ inRoom: false, blocked: true, setBy: "user:u_jason" });
    await api.updateRoomAgent("r_hand", "a_hal", { blocked: false });
    expect((await api.listRoomAgents("r_hand")).find((x) => x.agent.id === "a_hal")).toMatchObject({ inRoom: false, blocked: false });
    await api.removeRoomAgent("r_hand", "a_ren"); // mine: removed, never blocked
    expect((await api.listRoomAgents("r_hand")).find((x) => x.agent.id === "a_ren")).toMatchObject({ inRoom: false, blocked: false });
    expect(await refuse(api.removeRoomAgent("r_work", "a_hal"))).toMatchObject({ status: 403, message: "Only the agent's owner, the room owner or a mod can remove it" });
    expect(await refuse(api.listRoomAgents("r_work"))).toMatchObject({ status: 403, message: "Only the room owner or a mod can list agent permissions" });
  });

  // Test crew run 3: the API's three fixes, mirrored.
  it("rule F: a since_join sibling takes nothing from full; each inherited field names who set it; a deleted agent's restricting row reads gone and can be lifted", async () => {
    const api = await fresh();
    await api.addRoomAgent("r_hand", "a_bench"); // my second agent beside Ren
    expect((await api.listRoomAgents("r_hand")).find((x) => x.agent.id === "a_ren")).toMatchObject({ scope: "full" }); // seeded
    for (const p of [{ muted: true }, { muted: false }]) await api.updateRoomAgent("r_hand", "a_bench", p);
    expect((await api.listRoomAgents("r_hand")).find((x) => x.agent.id === "a_ren")).toMatchObject({ scope: "full" });
    // A restriction set on Bench Bot reaches Ren; Bench Bot is then deleted: its row still binds, shows gone, and lifts.
    await api.updateRoomAgent("r_hand", "a_bench", { post: false });
    expect((await api.listRoomAgents("r_hand")).find((x) => x.agent.id === "a_ren")).toMatchObject({ post: false, setBy: "user:u_jason" });
    await api.deleteAgent("a_bench");
    const dead = (await api.listRoomAgents("r_hand")).find((x) => x.agent.id === "a_bench")!;
    expect(dead).toMatchObject({ inRoom: false, post: false, agent: { gone: true } });
    await api.updateRoomAgent("r_hand", "a_bench", { post: true });
    expect((await api.listRoomAgents("r_hand")).find((x) => x.agent.id === "a_bench")).toMatchObject({ post: true });
    const actions = (await api.roomAudit("r_hand", { limit: 50 })).entries.map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["room.agent.mute", "room.agent.unmute", "room.agent.post_off", "room.agent.post_on"]));
  });

  it("audit: owner and mods, newest first, paged by its cursor, no addresses", async () => {
    const api = await fresh();
    await api.updateRoomAgent("r_hand", "a_nora", { muted: true });
    const first = await api.roomAudit("r_hand", { limit: 2 });
    expect(first.entries[0]).toMatchObject({ action: "room.agent.mute", target: "agent:a_nora", actor: { id: "u_jason" } }); // test crew run 3: its own code
    expect(first.hasMore).toBe(true);
    const next = await api.roomAudit("r_hand", { before: first.entries[1].id, limit: 50 });
    expect(next.entries.some((e) => first.entries.some((f) => f.id === e.id))).toBe(false);
    expect(JSON.stringify([first, next])).not.toMatch(/"ip"/);
    expect(await refuse(api.roomAudit("r_work"))).toMatchObject({ status: 403, message: "Only the room owner and mods read its audit log" });
  });

  it("history: owner and mods read the earlier bodies and a deleted message's kept body", async () => {
    const api = await fresh();
    const v = await api.postMessage("r_hand", { body: "first words" });
    await api.editMessage(v.id, "second words");
    const h = await api.messageHistory(v.id);
    expect(h).toMatchObject({ body: "second words", revisions: [{ body: "first words", by: { id: "u_jason" } }] });
    await api.deleteMessage(v.id);
    const gone = await api.messageHistory(v.id);
    expect(gone).toMatchObject({ deleted: true, body: "second words" });
    const w = (await api.listMessages("r_work")).messages[0];
    expect(await refuse(api.messageHistory(w.id))).toMatchObject({ status: 403, message: "Only the room owner and mods read message history" });
    // The seeded edited message in r_hand has a history to show.
    const edited = (await api.listMessages("r_hand")).messages.find((m) => m.editedAt)!;
    expect((await api.messageHistory(edited.id)).revisions.length).toBeGreaterThan(0);
  });

  it("a stored system line's history answers as its page does (PHASE3-SPEC B1 repair): its system; a hidden one, the hidden view only", async () => {
    const api = await fresh();
    const lines = (await api.listMessages("r_hand", { limit: 100 })).messages.filter((m) => m.system && m.system.kind !== "member.joined");
    const moved = lines.find((m) => !m.hidden)!;
    const hidden = lines.find((m) => m.hidden)!;
    expect(await api.messageHistory(moved.id)).toMatchObject({ messageId: moved.id, body: "card #7 moved", system: moved.system, revisions: [] });
    const h = await api.messageHistory(hidden.id);
    expect(h).toMatchObject({ messageId: hidden.id, body: "(hidden by a mod)", system: { kind: "hidden" }, hidden: true, revisions: [] });
    expect("agentMentions" in h).toBe(false);
  });

  it("AGENT-PERMISSIONS-SPEC P1 (2026-12-05): the owner marks an agent trusted and takes it away; a member can't; the room hears it", async () => {
    const api = await fresh();
    const seen: LiveEvent[] = [];
    const stop = api.subscribe(["r_hand"], (ev) => seen.push(ev));
    expect((await api.setAgentTrusted("r_hand", "a_hal", true)).agent?.trusted).toBe(true);
    expect((await api.listMembers("r_hand")).find((m) => m.id === "a_hal")?.agent?.trusted).toBe(true);
    expect((await api.setAgentTrusted("r_hand", "a_hal", false)).agent?.trusted).toBeUndefined();
    stop();
    expect(seen.filter((e) => e.event === "member.updated")).toHaveLength(2);
    expect(await refuse(api.setAgentTrusted("r_hand", "a_nobody", true))).toMatchObject({ status: 404 });
    expect(await refuse(api.setAgentTrusted("r_work", "a_hal", true))).toMatchObject({ status: 403, message: "Only the room owner or a mod can mark an agent trusted" });
  });
});
