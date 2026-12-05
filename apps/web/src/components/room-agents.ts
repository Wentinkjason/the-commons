// What: the rules the member panel's agent rows follow (PHASE2-SPEC A7b), as pure functions: the plain-words sentence
// each agent row carries (what it reads, whether it can post, react and work, MUTED), the popover's switches, which
// controls each role gets on an agent row, the API's "no loosening someone else's restriction on your own agent" said up front, who may bring an
// agent in (the API's own sentences), which of my agents can still be added, the line a permission change draws for
// everyone watching (from member.updated), and what a held agent's row says.
// Why: an agent is a member with a named human owner, and the room decides how far it reaches; the people in the room
// should read that in words, and the room's owner and mods need the controls the API already has. The house has no
// DOM test runner, so every rule is here and tested (room-agents.test.ts); RoomAgents.tsx only renders them.
// How to tell it works: room-agents.test.ts; in the browser, e2e/agents-in-rooms.mjs.
// What makes it stale: the API's add rule (apps/api/src/rooms/agents.ts policyRefusal and its sentences), a new
// permission on RoomMemberAgent, roles above member for agents, or member.updated starting to carry who set a change
// (then permissionLine can name them).
import type {
  AgentPermissions, AgentScope, AgentView, Room, RoomAgentSettings, RoomAgentState, RoomMember, RoomRole, UpdateRoomAgentRequest,
} from "@commons/shared";
import { ROOM_RUNS } from "@commons/shared";

/** The three scopes in words, lower case (a row capitalises the first). */
export function scopeWords(scope: AgentScope): string {
  if (scope === "full") return "reads everything";
  if (scope === "since_join") return "reads since it joined";
  return "reads only when mentioned"; // the API reads any other stored scope as `mentions`
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * What a scope means for what the agent can see, in a sentence for someone who has never heard of read scopes (test
 * crew run 3: "reads since it joined" alone didn't say that the room's earlier messages are hidden from it).
 */
export function scopeMeaning(scope: AgentScope): string {
  if (scope === "full") return "It can read every message in this room, including ones from before it joined.";
  if (scope === "since_join") return "It can read messages posted after it joined, but nothing from before.";
  return "It can read only messages that mention it (picked from the @ list), not the rest of the conversation.";
}

/** The + ADD MY AGENT popover's few lines for an owner about to bring an agent in (test crew run 3). */
export const ADD_EXPLAINER = [
  "An agent you add starts by reading only messages posted after it joins; the room's owner can let it read everything.",
  "If you leave this room, your agents leave with you.",
] as const;

/** What the `work` permission lets an agent do, in the row's words (PHASE3-SPEC C0b: board, card, doc and canvas writes). */
const WORK_WORDS = "work on boards and docs";

/**
 * "Reads since it joined · can post · can react · can work on boards and docs"; muted: "MUTED · reads since it joined ·
 * can't post, react or work". C0b repair (checker finding 1): `work` is said here because the API counts it as a
 * restriction (rule 10 and loosenLock below); a row that hid it read as unrestricted while its owner was told otherwise.
 */
export function abilitySentence(a: AgentPermissions): string {
  if (a.muted) return `MUTED · ${scopeWords(a.scope)} · can't post, react or work`;
  return [
    cap(scopeWords(a.scope)), a.post ? "can post" : "can't post", a.react ? "can react" : "can't react",
    a.work ? `can ${WORK_WORDS}` : `can't ${WORK_WORDS}`,
  ].join(" · ");
}

/** One on/off switch in the agent popover: its words, its state, the PATCH a press sends, and an optional hover title. */
export interface Toggle {
  label: string;
  on: boolean;
  patch: { post: boolean } | { react: boolean } | { work: boolean };
  title?: string;
}

/**
 * The popover's three switches, POSTS, REACTS and WORK, in that order (mute is its own button). C0b repair (checker
 * finding 1): WORK is here so whoever can see a work restriction can also lift it from the page.
 */
export function toggles(a: Pick<AgentPermissions, "post" | "react" | "work">): Toggle[] {
  return [
    { label: `POSTS ${a.post ? "ON" : "OFF"}`, on: a.post, patch: { post: !a.post } },
    { label: `REACTS ${a.react ? "ON" : "OFF"}`, on: a.react, patch: { react: !a.react } },
    { label: `WORK ${a.work ? "ON" : "OFF"}`, on: a.work, patch: { work: !a.work }, title: "Work on boards and docs" },
  ];
}

export interface RowActions {
  /** The row has a popover at all. */
  open: boolean;
  /** Post, react, read scope and mute/unmute (the room owner and mods). */
  manage: boolean;
  /** The read scopes this role may choose (`full` is the room owner's to give). */
  scopes: AgentScope[];
  /** "remove": its own owner takes it out (no block). "block": an owner or mod removing someone else's agent blocks it. */
  remove: "remove" | "block" | null;
  /** The room's AGENT ACTIVITY (GET /rooms/:id/audit: the owner and mods). */
  activity: boolean;
}

const NONE: RowActions = { open: false, manage: false, scopes: [], remove: null, activity: false };

/**
 * What I may do to one agent row, by my role in the room and whether the agent is mine (the API's rules,
 * apps/api/src/rooms/agents.ts): owner and mods manage any agent (full scope the owner only) and see the activity;
 * removing someone else's agent blocks it; an agent's own owner removes it (never a block); anyone else nothing.
 */
export function rowActions(o: { myRole: RoomRole | undefined; ownsAgent: boolean; dm?: boolean }): RowActions {
  if (o.dm || !o.myRole) return NONE;
  const mod = o.myRole === "owner" || o.myRole === "mod";
  if (mod) {
    return {
      open: true, manage: true, scopes: o.myRole === "owner" ? ["since_join", "mentions", "full"] : ["since_join", "mentions"],
      remove: o.ownsAgent ? "remove" : "block", activity: true,
    };
  }
  if (o.ownsAgent) return { ...NONE, open: true, remove: "remove" };
  return NONE;
}

/** The API's sentence (rooms/agents.ts OWN_AGENT_HELD). */
export const OWN_AGENT_HELD = "Someone else restricted your agent here; only the room owner or another mod can lift it";

/**
 * Open question 10, as the API decides it: a mod who owns this agent, while someone else last set its standing and it
 * is still restricted, may only tighten. Returns the API's sentence to show beside the controls (the API still answers
 * 403 with it if a loosening is tried), or null.
 */
export function loosenLock(state: RoomAgentState | undefined, me: { myRole: RoomRole | undefined; meId: string }): string | null {
  if (!state || me.myRole === "owner" || state.agent.ownerId !== me.meId) return null;
  if (!state.setBy || state.setBy === `user:${me.meId}`) return null;
  const restricted = !state.post || !state.react || !state.work || state.muted || state.blocked || state.scope === "mentions"; // C0b: work, as the API
  return restricted ? OWN_AGENT_HELD : null;
}

/**
 * API defaults (rooms/agents.ts AGENT_SETTINGS_DEFAULTS), for a room whose answer carried none. Policy `members` since
 * the owner's decision of 2026-12-05 (any member may bring their own agent; it was `mods`).
 */
export const AGENT_SETTINGS_DEFAULTS: RoomAgentSettings = {
  policy: "members", max: 5, maxPerOwner: 2,
  // The room's brakes (decided 2026-12-05, the owner in Ren's Place): packages/shared ROOM_RUNS' defaults, 15 and 4.
  postsInARow: ROOM_RUNS.postsInARow.default, cardCommentsInARow: ROOM_RUNS.cardCommentsInARow.default,
};

/**
 * Why my role may not bring one of my agents here, in the API's words (rooms/agents.ts policyRefusal), or null. The
 * caps (409) and a muted or blocked sibling (403) are only known to the API: their sentences come back on the add.
 */
export function addRefusal(settings: RoomAgentSettings | undefined, role: RoomRole | undefined, dm?: boolean): string | null {
  if (dm) return "A direct message has no agents";
  const policy = (settings ?? AGENT_SETTINGS_DEFAULTS).policy;
  if (policy === "off") return "This room doesn't allow agents";
  if (role === "guest" || !role) return "Guests can't bring agents";
  if (policy === "mods" && role !== "owner" && role !== "mod") return "Only the owner and mods can bring agents here";
  return null;
}

/**
 * + ADD MY AGENT's refusal, judged by the room as just re-read (`fresh`, GET /rooms/:id when the popover opens) when
 * there is one: its settings AND my role in it (A7b review, finding 6: the fresh settings were paired with the page's
 * old role, so a member made a mod since the page loaded was refused what the API would allow).
 */
export function addPanelRefusal(room: Pick<Room, "agentSettings" | "myRole" | "dm">, fresh?: Pick<Room, "agentSettings" | "myRole" | "dm">): string | null {
  const r = fresh ?? room;
  return addRefusal(r.agentSettings, r.myRole, r.dm);
}

/** My agents (GET /agents never lists deleted ones) that aren't in this room. Suspended ones stay: the API says why. */
export function addableAgents(mine: AgentView[], members: Pick<RoomMember, "type" | "id">[]): AgentView[] {
  const inRoom = new Set(members.filter((m) => m.type === "agent").map((m) => m.id));
  return mine.filter((a) => !inRoom.has(a.id));
}

/**
 * The line everyone watching draws when an agent's permissions change (member.updated carries the agent's RoomMember;
 * `before` is the member list's copy from before the event). member.updated carries no "set by", so the line names
 * nobody (PHASE2-SPEC A7b: no API field added for it). Null when nothing an agent may do changed (a rename, an avatar,
 * a person, an agent the panel didn't know).
 */
export function permissionLine(before: RoomMember | undefined, after: RoomMember): string | null {
  const a = before?.agent;
  const b = after.agent;
  if (!after.isAgent || !a || !b) return null;
  const parts: string[] = [];
  if (a.muted !== b.muted) parts.push(b.muted ? "is muted" : "is no longer muted");
  if (a.scope !== b.scope) parts.push(`now ${scopeWords(b.scope)}`);
  if (a.post !== b.post) parts.push(b.post ? "can post again" : "can no longer post");
  if (a.react !== b.react) parts.push(b.react ? "can react again" : "can no longer react");
  if (a.work !== b.work) parts.push(b.work ? `can ${WORK_WORDS} again` : `can no longer ${WORK_WORDS}`);
  return parts.length ? `${after.name} ${parts.join(", ")}` : null;
}

/** Does this standing hold an agent back at all (the API's restricts(), rooms/agents.ts; `work` too since Phase 3 C0b)? */
export function holdsBack(s: Pick<RoomAgentState, "post" | "react" | "work" | "muted" | "blocked" | "scope">): boolean {
  return !s.post || !s.react || !s.work || s.muted || s.blocked || s.scope === "mentions";
}

/**
 * The HELD HERE list: agents the room holds standing for that aren't in it. A deleted agent's row is kept by the API on
 * purpose (deleting a restricted agent must not free its owner's next one) and comes back with agent.gone. A deleted
 * agent whose row restricts nothing is left out (A7b review, finding 10: tombstones piled up there). Test crew run 3
 * (2026-12-02): one whose row still restricts IS listed, because that row keeps binding its owner's other agents (and
 * a muted or blocked one refuses every add by that owner); before, nothing in the page could lift it.
 * Merge seam (2026-12-02, int-1202c): the API merged beside this no longer lets a deleted agent's row bind anyone
 * (rooms/agents.ts, run 3 bug 6). The row is still listed and can be lifted (it is the only place the leftover can be
 * seen and cleared), and heldSentence now says it holds nobody; it used to say "Its limits here still count", which
 * was untrue against that API. See PHASE2-SPEC A7b "Merge seam".
 */
export function heldAgents(states: RoomAgentState[]): RoomAgentState[] {
  return states.filter((s) => !s.inRoom && (!s.agent.gone || holdsBack(s)));
}

/** What a held row says, lower case, without MUTED (the sentence leads with it). */
function limitsWords(s: RoomAgentState): string {
  const parts = [
    s.muted ? "muted" : "", s.post ? "" : "can't post", s.react ? "" : "can't react", s.work ? "" : `can't ${WORK_WORDS}`,
    s.scope === "mentions" ? "reads only when mentioned" : "",
  ];
  return parts.filter(Boolean).join(", ");
}

/** A held agent (GET /rooms/:id/agents row with inRoom false): blocked, out with its standing kept, or deleted. */
export function heldSentence(s: RoomAgentState): string {
  if (s.agent.gone) {
    // A deleted agent's row binds nobody (the API's add reads live agents' rows only), so say so: no "still count".
    return `Deleted. Its limits here (${[s.blocked ? "blocked" : "", limitsWords(s)].filter(Boolean).join(", ")}) hold nobody now: its owner's other agents are not bound by them. LIFT ITS LIMITS clears this row.`;
  }
  if (s.blocked) return "Blocked: its owner can't add it back until it is unblocked";
  const what = abilitySentence(s);
  const out = `Out of the room; if it comes back: ${s.muted ? what : what.charAt(0).toLowerCase() + what.slice(1)}`;
  return s.muted ? `${out}. While it is muted, its owner can't bring another agent here.` : out;
}

/**
 * The one change that lifts everything a held row holds back (test crew run 3): for a deleted agent's row, its block,
 * mute, post, react, work (Phase 3 C0b) and a `mentions` scope; `full` is never given (it is the room owner's, agent by
 * agent). Null when there is nothing to lift.
 */
export function liftPatch(s: Pick<RoomAgentState, "post" | "react" | "work" | "muted" | "blocked" | "scope">): UpdateRoomAgentRequest | null {
  const p: UpdateRoomAgentRequest = {};
  if (s.blocked) p.blocked = false;
  if (s.muted) p.muted = false;
  if (!s.post) p.post = true;
  if (!s.react) p.react = true;
  if (!s.work) p.work = true;
  if (s.scope === "mentions") p.scope = "since_join";
  return Object.keys(p).length ? p : null;
}

/**
 * The popover's line for an agent whose owner has other agents in the room (test crew run 3, UX "Changing one agent's
 * permission also changes its owner's other agents"): the rule F binding, said before the click. Null when it has none.
 */
export function siblingNote(agent: Pick<RoomMember, "id" | "ownerName">, siblingNames: string[]): string | null {
  if (!siblingNames.length) return null;
  const who = agent.ownerName ? `${agent.ownerName}'s` : "its owner's";
  return `Turning posts, reactions or work off, or "only when mentioned", also applies to ${who} other agents here (${siblingNames.join(", ")}). Turning them back on is done one agent at a time.`;
}
