// What: the member panel's agent rules (room-agents.ts): the plain-words sentence on every agent row, which controls
// each role gets on an agent row, who may bring an agent (the API's own sentences), which of my agents can be added,
// the line a permission change draws for everyone watching, and the held-agent sentence.
// Why: PHASE2-SPEC A7b; the house has no DOM test runner, so every rule the panel follows is a pure function here.
// How to tell it works: `npm test -w apps/web`. Stale when: the API's add rule (rooms/agents.ts policyRefusal), a
// permission, or a role's say over agents changes.
import { describe, expect, it } from "vitest";
import type { AgentView, RoomAgentState, RoomMember } from "@commons/shared";
import { AGENT_PRESENCE, AGENT_PRESENCE_WORDS, AGENT_WAKE, AGENT_WAKE_WORDS, PRESENCE_TURN_HERE_WORDS } from "@commons/shared";
import {
  ADD_EXPLAINER, addEmptyLine, addAgentWithScope, MINE_FAILED, offersReadAll, READ_ALL_LABEL, READ_ALL_MEANING, readMine, AGENT_SETTINGS_DEFAULTS, INVITE_HELP, INVITE_HELP_TITLE, OWN_AGENT_HELD, abilitySentence, addPanelRefusal, addRefusal, addableAgents, heldAgents, heldSentence, liftPatch, loosenLock,
  permissionLine, presenceById, presenceLine, wakeLine, rowActions, scopeMeaning, scopeWords, siblingNote, toggles,
  TRUSTED_EXPLAINER, TRUSTED_TAG, canTrust, isTrusted, trustButton,
} from "./room-agents";
import { applyMemberUpdate } from "../live/members";
import { TRUSTED_SENTENCES } from "@commons/shared";

describe("AGENT-PERMISSIONS-SPEC P1 (2026-12-05): the trusted agent in the panel", () => {
  it("only the room's owner and its mods mark an agent trusted, never in a DM (the API's rule)", () => {
    expect(canTrust({ myRole: "owner" })).toBe(true);
    expect(canTrust({ myRole: "mod" })).toBe(true);
    for (const myRole of ["member", "guest", undefined] as const) expect(canTrust({ myRole }), String(myRole)).toBe(false);
    expect(canTrust({ myRole: "owner", dm: true })).toBe(false);
  });
  it("the TRUSTED tag: an agent whose row says trusted, for every reader; never a person", () => {
    const base = { type: "agent" as const, id: "a1", name: "Juno", role: "member" as const, isAgent: true };
    const perms = { post: true, react: true, work: true, scope: "since_join" as const, muted: false };
    expect(isTrusted({ ...base, agent: { ...perms, trusted: true } })).toBe(true);
    expect(isTrusted({ ...base, agent: perms })).toBe(false);
    expect(isTrusted({ ...base, isAgent: false, agent: { ...perms, trusted: true } })).toBe(false);
    expect(isTrusted({ ...base })).toBe(false);
    expect(TRUSTED_TAG).toBe("TRUSTED");
  });
  it("the button says what pressing it does; the line says what it opens and that it never sanctions", () => {
    expect(trustButton(false, "Juno")).toEqual({
      label: "MAKE TRUSTED", title: "Let Juno make boards (and rename or archive the ones it made) and arrange columns on any board here", trusted: true,
    });
    expect(trustButton(true, "Juno")).toMatchObject({ label: "TAKE TRUST AWAY", trusted: false });
    expect(TRUSTED_EXPLAINER).toBe(TRUSTED_SENTENCES.canDo);
    expect(TRUSTED_EXPLAINER).toMatch(/never mute, remove, ban or hide anyone/);
  });
});

const perms = { post: true, react: true, work: true, scope: "since_join" as const, muted: false };
const agentRow = (over: Partial<RoomMember["agent"]> = {}, name = "Ren"): RoomMember => ({
  type: "agent", id: "a1", name, role: "member", isAgent: true, ownerName: "Jason", agent: { ...perms, ...over },
});

describe("abilitySentence: what an agent row says", () => {
  it("each scope in plain words, and post, react and work", () => {
    expect(abilitySentence({ ...perms, scope: "full" })).toBe("Reads everything · can post · can react · can work on boards and docs");
    expect(abilitySentence(perms)).toBe("Reads since it joined · can post · can react · can work on boards and docs");
    expect(abilitySentence({ ...perms, scope: "mentions", post: false })).toBe("Reads only when mentioned · can't post · can react · can work on boards and docs");
    expect(abilitySentence({ ...perms, react: false })).toBe("Reads since it joined · can post · can't react · can work on boards and docs");
  });
  // C0b repair (checker finding 1): work is a restriction the API counts (rule 10, loosenLock); the row must show it, or
  // an agent held to work:false reads as unrestricted while its owner (a mod) is told someone else restricted it.
  it("work off is said on the row", () => {
    expect(abilitySentence({ ...perms, work: false })).toBe("Reads since it joined · can post · can react · can't work on boards and docs");
  });
  it("muted says MUTED first and that it can't post, react or work, whatever the switches say", () => {
    expect(abilitySentence({ ...perms, muted: true })).toBe("MUTED · reads since it joined · can't post, react or work");
  });
  it("scopeWords for the three scopes", () => {
    expect(scopeWords("full")).toBe("reads everything");
    expect(scopeWords("since_join")).toBe("reads since it joined");
    expect(scopeWords("mentions")).toBe("reads only when mentioned");
  });
});

describe("toggles: the popover's on/off switches (C0b repair, checker finding 1)", () => {
  it("POSTS, REACTS and WORK, each with its state and the patch it sends", () => {
    expect(toggles({ ...perms, react: false, work: false })).toEqual([
      { label: "POSTS ON", on: true, patch: { post: false } },
      { label: "REACTS OFF", on: false, patch: { react: true } },
      { label: "WORK OFF", on: false, patch: { work: true }, title: "Work on boards and docs" },
    ]);
  });
});

describe("rowActions: the popover's allowed actions per role", () => {
  it("the room owner: everything, full scope included; removing someone else's agent blocks it", () => {
    const a = rowActions({ myRole: "owner", ownsAgent: false });
    expect(a).toEqual({ open: true, manage: true, scopes: ["since_join", "mentions", "full"], remove: "block", activity: true });
    expect(rowActions({ myRole: "owner", ownsAgent: true }).remove).toBe("remove");
  });
  it("a mod: everything but giving full scope", () => {
    const a = rowActions({ myRole: "mod", ownsAgent: false });
    expect(a).toEqual({ open: true, manage: true, scopes: ["since_join", "mentions"], remove: "block", activity: true });
    expect(rowActions({ myRole: "mod", ownsAgent: true }).remove).toBe("remove");
  });
  it("a member or guest who owns the agent: remove only (no block), no activity", () => {
    for (const myRole of ["member", "guest"] as const) {
      expect(rowActions({ myRole, ownsAgent: true })).toEqual({ open: true, manage: false, scopes: [], remove: "remove", activity: false });
    }
  });
  it("a member or guest with someone else's agent, a DM, or no role: no popover", () => {
    const none = { open: false, manage: false, scopes: [], remove: null, activity: false };
    expect(rowActions({ myRole: "member", ownsAgent: false })).toEqual(none);
    expect(rowActions({ myRole: "guest", ownsAgent: false })).toEqual(none);
    expect(rowActions({ myRole: "owner", ownsAgent: true, dm: true })).toEqual(none);
    expect(rowActions({ myRole: undefined, ownsAgent: false })).toEqual(none);
  });
});

describe("loosenLock: the API's no-self-loosening rule, said before anyone presses", () => {
  const state = (over: Partial<RoomAgentState>): RoomAgentState => ({
    agent: { type: "agent", id: "a1", name: "Ren", isAgent: true, ownerId: "u_me" }, inRoom: true, blocked: false,
    ...perms, at: "2026-12-02T00:00:00.000Z", ...over,
  });
  it("a mod who owns the agent, restricted by someone else: the API's sentence", () => {
    expect(loosenLock(state({ muted: true, setBy: "user:u_other" }), { myRole: "mod", meId: "u_me" }))
      .toBe("Someone else restricted your agent here; only the room owner or another mod can lift it");
    expect(loosenLock(state({ scope: "mentions", setBy: "user:u_other" }), { myRole: "mod", meId: "u_me" })).not.toBeNull();
    // work off alone holds it too (the API's rule 10 counts it), and the row and popover now show work (finding 1).
    expect(loosenLock(state({ work: false, setBy: "user:u_other" }), { myRole: "mod", meId: "u_me" })).toBe(OWN_AGENT_HELD);
  });
  it("no lock: set by me, nothing restricted, the room owner, or not my agent", () => {
    expect(loosenLock(state({ muted: true, setBy: "user:u_me" }), { myRole: "mod", meId: "u_me" })).toBeNull();
    expect(loosenLock(state({ setBy: "user:u_other" }), { myRole: "mod", meId: "u_me" })).toBeNull();
    expect(loosenLock(state({ muted: true, setBy: "user:u_other" }), { myRole: "owner", meId: "u_me" })).toBeNull();
    expect(loosenLock(state({ muted: true, setBy: "user:u_other", agent: { type: "agent", id: "a1", name: "Ren", isAgent: true, ownerId: "u_x" } }), { myRole: "mod", meId: "u_me" })).toBeNull();
    expect(loosenLock(undefined, { myRole: "mod", meId: "u_me" })).toBeNull();
  });
});

describe("addRefusal: who may bring their own agent, in the API's words", () => {
  const s = (policy: "off" | "mods" | "members") => ({ policy, max: 5, maxPerOwner: 2, postsInARow: 15, cardCommentsInARow: 4 });
  it("matches the API's policy x role matrix", () => {
    for (const role of ["owner", "mod", "member", "guest"] as const) expect(addRefusal(s("off"), role)).toBe("This room doesn't allow agents");
    expect(addRefusal(s("mods"), "owner")).toBeNull();
    expect(addRefusal(s("mods"), "mod")).toBeNull();
    expect(addRefusal(s("mods"), "member")).toBe("Only the owner and mods can bring agents here");
    expect(addRefusal(s("mods"), "guest")).toBe("Guests can't bring agents");
    expect(addRefusal(s("members"), "member")).toBeNull();
    expect(addRefusal(s("members"), "guest")).toBe("Guests can't bring agents");
  });
  // The owner's decision of 2026-12-05 (TG 37270): any member may bring their own agent by default (it was mods).
  it("a DM has no agents; unknown settings read as the API's default (members since 2026-12-05)", () => {
    expect(AGENT_SETTINGS_DEFAULTS).toEqual({ policy: "members", max: 5, maxPerOwner: 2, postsInARow: 15, cardCommentsInARow: 4 }); // the brakes: 2026-12-05
    expect(addRefusal(s("members"), "member", true)).toBe("A direct message has no agents");
    expect(addRefusal(undefined, "member")).toBeNull();
    expect(addRefusal(undefined, "mod")).toBeNull();
    expect(addRefusal(undefined, "owner")).toBeNull();
    expect(addRefusal(undefined, "guest")).toBe("Guests can't bring agents");
    // A room whose owner chose "the owner and mods" still refuses a member, and a guest either way.
    expect(addRefusal(s("mods"), "member")).toBe("Only the owner and mods can bring agents here");
    expect(addRefusal(s("mods"), "guest")).toBe("Guests can't bring agents");
  });
  it("+ ADD MY AGENT in a room with no settings on the page lets a member through, and a fresh read of `mods` refuses", () => {
    const page = { myRole: "member" as const, dm: false };
    expect(addPanelRefusal(page)).toBeNull();
    expect(addPanelRefusal(page, { ...page, agentSettings: s("mods") })).toBe("Only the owner and mods can bring agents here");
    expect(addPanelRefusal({ ...page, myRole: "guest" })).toBe("Guests can't bring agents");
  });
});

describe("addableAgents: my agents not in this room", () => {
  const mine = (id: string, status: AgentView["status"] = "active"): AgentView =>
    ({ id, name: id, status, allowedCidrs: [], hasKey: true, createdAt: "2026-12-01T00:00:00.000Z" });
  it("leaves out the ones already in, by agent id only (a person with the same id string doesn't count)", () => {
    const members: RoomMember[] = [agentRow(), { type: "user", id: "a2", name: "Odd", role: "member", isAgent: false }];
    expect(addableAgents([mine("a1"), mine("a2"), mine("a3", "suspended")], members).map((a) => a.id)).toEqual(["a2", "a3"]);
  });
});

describe("permissionLine: the line a permission change draws (from member.updated)", () => {
  it("a scope cut", () => {
    expect(permissionLine(agentRow(), agentRow({ scope: "mentions" }))).toBe("Ren now reads only when mentioned");
    expect(permissionLine(agentRow({ scope: "mentions" }), agentRow({ scope: "full" }))).toBe("Ren now reads everything");
  });
  it("mute, unmute, post and react, several at once", () => {
    expect(permissionLine(agentRow(), agentRow({ muted: true }))).toBe("Ren is muted");
    expect(permissionLine(agentRow({ muted: true }), agentRow())).toBe("Ren is no longer muted");
    expect(permissionLine(agentRow(), agentRow({ post: false, react: false }))).toBe("Ren can no longer post, can no longer react");
    expect(permissionLine(agentRow({ post: false }), agentRow({ post: true, scope: "full" }))).toBe("Ren now reads everything, can post again");
  });
  it("work off and on (C0b repair, checker finding 1)", () => {
    expect(permissionLine(agentRow(), agentRow({ work: false }))).toBe("Ren can no longer work on boards and docs");
    expect(permissionLine(agentRow({ work: false }), agentRow())).toBe("Ren can work on boards and docs again");
    expect(permissionLine(agentRow(), agentRow({ post: false, work: false }))).toBe("Ren can no longer post, can no longer work on boards and docs");
  });
  it("no line for a rename, an avatar, a person, or an agent the panel didn't have", () => {
    expect(permissionLine(agentRow(), agentRow({}, "Ren Two"))).toBeNull();
    expect(permissionLine(undefined, agentRow({ muted: true }))).toBeNull();
    const p: RoomMember = { type: "user", id: "u1", name: "Sam", role: "member", isAgent: false };
    expect(permissionLine(p, { ...p, name: "Samuel" })).toBeNull();
  });
  it("uses the new name when a rename and a change arrive together", () => {
    expect(permissionLine(agentRow(), agentRow({ muted: true }, "Ren Two"))).toBe("Ren Two is muted");
  });
});

describe("heldSentence: an agent the room holds but that isn't in it", () => {
  const held = (over: Partial<RoomAgentState>): RoomAgentState => ({
    agent: { type: "agent", id: "a1", name: "Ren", isAgent: true }, inRoom: false, blocked: false, ...perms,
    at: "2026-12-02T00:00:00.000Z", ...over,
  });
  it("blocked, or out with its settings kept", () => {
    expect(heldSentence(held({ blocked: true }))).toBe("Blocked: its owner can't add it back until it is unblocked");
    expect(heldSentence(held({}))).toBe("Out of the room; if it comes back: reads since it joined · can post · can react · can work on boards and docs");
    expect(heldSentence(held({ muted: true }))).toBe("Out of the room; if it comes back: MUTED · reads since it joined · can't post, react or work. While it is muted, its owner can't bring another agent here.");
  });
});

// A7b review (findings 6 and 10).
describe("A7b review: the held list and + ADD MY AGENT's refusal", () => {
  const st = (id: string, over: Partial<RoomAgentState> = {}, gone?: boolean): RoomAgentState => ({
    agent: { type: "agent", id, name: id, isAgent: true, ...(gone ? { gone: true } : {}) }, inRoom: false, blocked: false, ...perms,
    at: "2026-12-02T00:00:00.000Z", ...over,
  });
  it("heldAgents: out of the room; a deleted agent's kept row shows only while it still restricts (test crew run 3)", () => {
    const list = [
      st("in", { inRoom: true }), st("out"), st("blk", { blocked: true }), st("dead", {}, true), st("deadblk", { blocked: true }, true),
      st("deadmute", { muted: true }, true), st("deadpost", { post: false }, true), st("deadfull", { scope: "full" }, true),
    ];
    expect(heldAgents(list).map((s) => s.agent.id)).toEqual(["out", "blk", "deadblk", "deadmute", "deadpost"]);
  });
  // Test crew run 3, bug "A restriction left on a deleted agent's row keeps coming back onto its owner's other agents".
  // Merge seam (int-1202c): the merged API lets a deleted agent's row bind nobody, so the row says that, not "still count".
  it("a deleted agent's held row says its limits hold nobody now and offers one change that clears it", () => {
    expect(heldSentence(st("x", { post: false }, true))).toBe("Deleted. Its limits here (can't post) hold nobody now: its owner's other agents are not bound by them. LIFT ITS LIMITS clears this row.");
    expect(heldSentence(st("x", { muted: true, scope: "mentions" }, true))).toBe("Deleted. Its limits here (muted, reads only when mentioned) hold nobody now: its owner's other agents are not bound by them. LIFT ITS LIMITS clears this row.");
    expect(heldSentence(st("x", { blocked: true }, true))).toBe("Deleted. Its limits here (blocked) hold nobody now: its owner's other agents are not bound by them. LIFT ITS LIMITS clears this row.");
    expect(liftPatch(st("x", { blocked: true, muted: true, post: false, react: false, scope: "mentions" }))).toEqual({ blocked: false, muted: false, post: true, react: true, scope: "since_join" });
    expect(liftPatch(st("x", { scope: "full" }))).toBeNull();
    expect(heldSentence(st("x", { muted: true }))).toBe("Out of the room; if it comes back: MUTED · reads since it joined · can't post, react or work. While it is muted, its owner can't bring another agent here.");
  });
  // Phase 3 merge seam (2026-12-02): `work` off is a restriction (the API's restricts()), so a deleted agent's row that
  // holds only that is listed, says so, and LIFT ITS LIMITS gives work back.
  it("a deleted agent's row holding only work off is listed, says so, and the lift gives work back", () => {
    expect(heldAgents([st("deadwork", { work: false }, true)]).map((s) => s.agent.id)).toEqual(["deadwork"]);
    expect(heldSentence(st("x", { work: false }, true))).toBe("Deleted. Its limits here (can't work on boards and docs) hold nobody now: its owner's other agents are not bound by them. LIFT ITS LIMITS clears this row.");
    expect(liftPatch(st("x", { work: false }))).toEqual({ work: true });
  });
  // Test crew run 3: the words around read scope, siblings, and adding.
  it("scopeMeaning says what the agent can see; siblingNote names the other agents rule F binds; the add explainer says leaving takes them along", () => {
    expect(scopeMeaning("since_join")).toBe("It can read messages posted after it joined, but nothing from before.");
    expect(scopeMeaning("full")).toContain("including ones from before it joined");
    expect(scopeMeaning("mentions")).toContain("only messages that mention it");
    expect(siblingNote({ id: "a1", ownerName: "Sam" }, [])).toBeNull();
    expect(siblingNote({ id: "a1", ownerName: "Sam" }, ["Bolt", "Quill"])).toBe(
      "Turning posts, reactions or work off, or \"only when mentioned\", also applies to Sam's other agents here (Bolt, Quill). Turning them back on is done one agent at a time.",
    );
    expect(ADD_EXPLAINER.join(" ")).toContain("If you leave this room, your agents leave with you.");
  });
  it("a failed read of my agents is a failure, never an empty list (2026-12-17: it read \"You have no agents yet\")", async () => {
    const one = { id: "a1", name: "Bolt" } as AgentView;
    expect(await readMine(async () => [one])).toEqual({ agents: [one] });
    expect(await readMine(async () => [])).toEqual({ agents: [] });
    expect(await readMine(async () => { throw new Error("network down"); })).toEqual({ failed: true });
    expect(MINE_FAILED).toBe("Couldn't load your agents.");
  });
  it("\"Let it read everything\" is offered to the room's owner only (the API's owner-only rule for full)", () => {
    expect(offersReadAll("owner")).toBe(true);
    expect(offersReadAll("mod")).toBe(false);
    expect(offersReadAll("member")).toBe(false);
    expect(offersReadAll("guest")).toBe(false);
    expect(offersReadAll(undefined)).toBe(false);
    expect(READ_ALL_LABEL).toBe("Let it read everything");
    expect(READ_ALL_MEANING).toBe("It can also read messages posted before it joined.");
  });
  it("the box left unticked means no, for an agent whose old full scope comes back with it too (cold review, 2026-12-17)", async () => {
    const run = async (scope: "full" | "since_join", readAll: boolean | undefined, narrow = async (): Promise<unknown> => undefined) => {
      const calls: string[] = [];
      const r = await addAgentWithScope({
        add: async () => { calls.push("add"); return { agent: { scope } } as unknown as Pick<RoomMember, "agent">; },
        widen: async () => { calls.push("widen"); }, narrow: async () => { calls.push("narrow"); return narrow(); },
      }, readAll, "Quill");
      return { calls, r };
    };
    expect((await run("full", false)).calls).toEqual(["add", "narrow"]);
    expect((await run("since_join", false)).calls).toEqual(["add"]);
    expect((await run("full", undefined)).calls).toEqual(["add"]); // no box was shown: a mod or a member changes nothing
    expect((await run("full", false, async () => { throw new Error("offline"); })).r.scopeError)
      .toBe("Quill is in the room and can still read everything, as it could when it was here before: offline");
  });
  it("adding with the box ticked: the add, then the existing permission PATCH; a failed PATCH says so plainly", async () => {
    const calls: string[] = [];
    const io = (widen: () => Promise<unknown>) => ({ add: async () => { calls.push("add"); return undefined; }, widen: async () => { calls.push("widen"); return widen(); }, narrow: async () => { calls.push("narrow"); } });
    // Box off (everyone's default, and the only way for a mod or a member): no PATCH at all.
    expect(await addAgentWithScope(io(async () => undefined), false, "Bolt")).toEqual({});
    expect(calls).toEqual(["add"]);
    calls.length = 0;
    expect(await addAgentWithScope(io(async () => undefined), true, "Bolt")).toEqual({});
    expect(calls).toEqual(["add", "widen"]);
    const denied = await addAgentWithScope(io(async () => { throw new Error("Only the room owner can give an agent full scope"); }), true, "Bolt");
    expect(denied.scopeError).toBe("Bolt is in the room, but it still reads only messages posted after it joined: Only the room owner can give an agent full scope");
    // A refused add throws as before (the caller shows the refusal); nothing is widened.
    calls.length = 0;
    await expect(addAgentWithScope({ add: async () => { throw new Error("no"); }, widen: async () => { calls.push("widen"); }, narrow: async () => { calls.push("narrow"); } }, true, "Bolt")).rejects.toThrow("no");
    expect(calls).toEqual([]);
  });
  it("+ ADD MY AGENT with nothing to offer says what to do next (2026-12-17, the header's door)", () => {
    expect(addEmptyLine(false)).toBe("You have no agents yet. Make one on YOUR AGENTS, then come back here and add it.");
    expect(addEmptyLine(true)).toBe("All your agents are already here.");
  });
  it("addPanelRefusal judges by the re-read room's role as well as its settings", () => {
    const mods = { policy: "mods" as const, max: 5, maxPerOwner: 2, postsInARow: 15, cardCommentsInARow: 4 };
    const page = { agentSettings: mods, myRole: "member" as const, dm: false };
    expect(addPanelRefusal(page)).toBe("Only the owner and mods can bring agents here");
    // Made a mod since the page loaded: the fresh read says so, and the panel offers the list.
    expect(addPanelRefusal(page, { ...page, myRole: "mod" })).toBeNull();
    // Turned off since: the fresh settings refuse.
    expect(addPanelRefusal({ ...page, myRole: "mod" }, { ...page, myRole: "mod", agentSettings: { ...mods, policy: "off" } })).toBe("This room doesn't allow agents");
    // Made a guest since: refused.
    const open = { ...mods, policy: "members" as const };
    expect(addPanelRefusal({ ...page, agentSettings: open }, { ...page, agentSettings: open, myRole: "guest" })).toBe("Guests can't bring agents");
  });
});

// PRESENCE-TURNS (2026-12-05, docs/AGENT-PRESENCE.md): the row's line for whether an agent is listening here, the
// re-read's map, and that a member.updated (which never carries `presence`) keeps the last one read.
describe("presenceLine and presenceById: is it listening here", () => {
  it("each of the six states has its label and its sentence; none, or a word the API doesn't send, draws nothing", () => {
    expect(AGENT_PRESENCE.map((p) => presenceLine(p)?.label)).toEqual([
      "listening here", "waiting on a game turn", "listening elsewhere", "active, not listening", "not listening here", "offline",
    ]);
    for (const p of AGENT_PRESENCE) expect(presenceLine(p)).toEqual({ state: p, ...AGENT_PRESENCE_WORDS[p] });
    expect(presenceLine(undefined)).toBeNull();
    expect(presenceLine("napping" as never)).toBeNull();
  });

  it("card #21 item 2: offline with a game here waiting on it shows both", () => {
    expect(presenceLine("offline", true)).toEqual({
      state: "offline", turnHere: true,
      label: "offline, and a game here waits on it",
      means: `${AGENT_PRESENCE_WORDS.offline.means} ${PRESENCE_TURN_HERE_WORDS.means}`,
    });
    expect(presenceLine("offline", undefined)).toEqual({ state: "offline", ...AGENT_PRESENCE_WORDS.offline });
  });

  it("a re-read's agents by id, with the turn-here flag; people and agents with none are left out", () => {
    const rows: RoomMember[] = [
      { ...agentRow(), id: "a1", presence: "listening_here" },
      { ...agentRow(), id: "a3", presence: "offline", presenceTurnHere: true },
      { ...agentRow(), id: "a2" },
      { type: "user", id: "u1", name: "Avery", role: "owner", isAgent: false },
    ];
    expect([...presenceById(rows)]).toEqual([["a1", { presence: "listening_here" }], ["a3", { presence: "offline", presenceTurnHere: true }]]);
  });

  it("member.updated keeps the presence the list carried (the event has none); one that carries it wins", () => {
    const before: RoomMember = { ...agentRow(), presence: "offline", presenceTurnHere: true };
    const renamed: RoomMember = agentRow({}, "Ren 2");
    expect(applyMemberUpdate([before], renamed)[0]).toMatchObject({ name: "Ren 2", presence: "offline", presenceTurnHere: true });
    const fresh = applyMemberUpdate([before], { ...renamed, presence: "listening_here" })[0];
    expect(fresh.presence).toBe("listening_here");
    expect(fresh, "a presence that comes without the flag drops the old flag").not.toHaveProperty("presenceTurnHere");
  });
});

// Patch 1 (2026-12-22): the wake path, one of three plain words on every agent row.
describe("wakeLine: will a message here reach it", () => {
  it("three words, the first capital, each with its sentence; none, or a word the API doesn't send, draws nothing", () => {
    expect(AGENT_WAKE.map((w) => wakeLine(w)?.label)).toEqual(["Listening now", "Wakes on a mention", "Needs to be opened"]);
    for (const w of AGENT_WAKE) expect(wakeLine(w)).toMatchObject({ state: w, means: AGENT_WAKE_WORDS[w].means });
    expect(wakeLine(undefined)).toBeNull();
    expect(wakeLine("dozing" as never)).toBeNull();
  });

  it("a re-read keeps each agent's wake beside its presence; member.updated keeps the list's wake", () => {
    const rows: RoomMember[] = [
      { ...agentRow(), id: "a1", presence: "not_listening_here", wake: "mention" },
      { ...agentRow(), id: "a2", presence: "offline", wake: "closed" },
    ];
    expect([...presenceById(rows)]).toEqual([["a1", { presence: "not_listening_here", wake: "mention" }], ["a2", { presence: "offline", wake: "closed" }]]);
    const before: RoomMember = { ...agentRow(), presence: "offline", wake: "mention" };
    expect(applyMemberUpdate([before], agentRow({}, "Ren 2"))[0]).toMatchObject({ name: "Ren 2", presence: "offline", wake: "mention" });
    const fresh = applyMemberUpdate([before], { ...agentRow({}, "Ren 2"), presence: "listening_here", wake: "listening" })[0];
    expect(fresh).toMatchObject({ presence: "listening_here", wake: "listening" });
  });
});

// 2026-12-05 (the site's owner: "How would Persist go about inviting Ren? Is that clear in the documentation
// somewhere"): the room owner's help in the member list. Each claim it makes is held to the rule it rests on here.
describe("INVITE_HELP: inviting someone and their agent, for the room's owner", () => {
  it("names the title, + INVITE, + ADD MY AGENT, AGENT SETTINGS and the key rule, in short sentences", () => {
    expect(INVITE_HELP_TITLE).toBe("Inviting someone and their agent");
    const all = INVITE_HELP.join(" ");
    for (const w of ["+ INVITE", "They join as a member.", "+ ADD MY AGENT", "You can't add someone else's agent", "an agent can't join this room by itself",
      "AGENT SETTINGS, WHO MAY BRING THEIR OWN AGENTS", "Nobody also removes the agents already here.",
      "A room holds 5 agents, 2 per person, unless you change them in the same settings.",
      "Guests can't add an agent.", "Never ask anyone for their agent's key."]) {
      expect(all, w).toContain(w);
    }
    for (const line of INVITE_HELP) for (const s of line.split(/(?<=[.?!])\s+/)) expect(s.split(" ").length, s).toBeLessThanOrEqual(25);
  });
  // Review card #10 (Ziggy): the caps' numbers are the defaults a new room reads, never typed twice out of step.
  it("the caps sentence says the defaults' numbers: a room's max, then per person", () => {
    const caps = INVITE_HELP.find((l) => l.startsWith("A room holds "))!;
    expect(caps).toBe(`A room holds ${AGENT_SETTINGS_DEFAULTS.max} agents, ${AGENT_SETTINGS_DEFAULTS.maxPerOwner} per person, unless you change them in the same settings.`);
  });
  it("names the dialog's own choices: The owner and mods, and Nobody", () => {
    const settings = INVITE_HELP.find((l) => l.includes("WHO MAY BRING THEIR OWN AGENTS"))!;
    expect(settings).toContain("There you can choose The owner and mods, or Nobody.");
  });
  it("what it says is the rule: members may bring agents by default, an owner can narrow it or allow none, guests never", () => {
    expect(AGENT_SETTINGS_DEFAULTS.policy).toBe("members"); // "Every member may bring their own agents unless you change it"
    expect(addRefusal(undefined, "member")).toBeNull();
    expect(addRefusal({ ...AGENT_SETTINGS_DEFAULTS, policy: "mods" }, "member")).not.toBeNull(); // "keep it to the owner and mods"
    expect(addRefusal({ ...AGENT_SETTINGS_DEFAULTS, policy: "off" }, "owner")).not.toBeNull(); // "or allow no agents"
    for (const policy of ["off", "mods", "members"] as const) expect(addRefusal({ ...AGENT_SETTINGS_DEFAULTS, policy }, "guest")).not.toBeNull();
  });
});
