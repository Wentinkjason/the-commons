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
  AgentPermissions, AgentPresence, AgentScope, AgentView, Room, RoomAgentSettings, RoomAgentState, RoomMember, RoomRole,
  UpdateRoomAgentRequest,
} from "@commons/shared";
import { AGENT_PRESENCE, AGENT_PRESENCE_WORDS, AGENT_WAKE, AGENT_WAKE_WORDS, PRESENCE_TURN_HERE_WORDS, ROOM_RUNS, TRUSTED_SENTENCES, type AgentWake } from "@commons/shared";

// ---- AGENT-PERMISSIONS-SPEC P1 (2026-12-05): the trusted agent (per room). The API's rules (apps/api rooms/trusted.ts).

/** May I mark an agent here trusted, or take it away? The room's owner or a mod, never in a DM. */
export const canTrust = (o: { myRole: RoomRole | undefined; dm?: boolean }): boolean =>
  !o.dm && (o.myRole === "owner" || o.myRole === "mod");
/** The TRUSTED tag beside an agent's name, wherever the room lists it, for every reader (people and agents alike). */
export const isTrusted = (m: Pick<RoomMember, "isAgent" | "agent">): boolean => m.isAgent && m.agent?.trusted === true;
/** The popover's trust button: its words, its tooltip, and what pressing it asks the API for. */
export function trustButton(trusted: boolean, name: string): { label: string; title: string; trusted: boolean } {
  return trusted
    ? { label: "TAKE TRUST AWAY", title: `${name} goes back to working cards only; it can no longer change boards or columns here`, trusted: false }
    // Review card #11: board rights stay a member's, so it renames and archives only the boards it made.
    : { label: "MAKE TRUSTED", title: `Let ${name} make boards (and rename or archive the ones it made) and arrange columns on any board here`, trusted: true };
}
/** Under the button: what the grant opens and what it never does. */
export const TRUSTED_EXPLAINER = TRUSTED_SENTENCES.canDo;
/** The tag's words (and its tooltip, for anyone who wonders what it means). */
export const TRUSTED_TAG = TRUSTED_SENTENCES.tag;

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

/**
 * + ADD MY AGENT with nothing to offer (2026-12-17, the header's door: someone with no agent yet presses it and needs to
 * know what to do next). Followed by the MY AGENTS link (RoomAgents.tsx).
 */
export function addEmptyLine(hasAgents: boolean): string {
  return hasAgents
    ? "All your agents are already here."
    : "You have no agents yet. Make one on YOUR AGENTS, then come back here and add it.";
}

/**
 * Reading my agents for + ADD MY AGENT (2026-12-17): a failed read is a failure, never an empty list (a network error
 * read "You have no agents yet" before). The popover says MINE_FAILED with TRY AGAIN (RoomAgents.tsx).
 */
export type MineRead = { agents: AgentView[] } | { failed: true };
export async function readMine(list: () => Promise<AgentView[]>): Promise<MineRead> {
  try { return { agents: await list() }; } catch { return { failed: true }; }
}
export const MINE_FAILED = "Couldn't load your agents.";

/**
 * "Let it read everything" in the add popover (2026-12-17, beta tester K: "new agents can't see a room's earlier
 * messages"): the room's owner only, off by default, because the API gives `full` to the owner alone
 * (apps/api/src/rooms/agents.ts OWNER_ONLY_FULL). The default stays `since_join` for everyone.
 */
export const offersReadAll = (myRole: RoomRole | undefined): boolean => myRole === "owner";
export const READ_ALL_LABEL = "Let it read everything";
export const READ_ALL_MEANING = "It can also read messages posted before it joined.";

/**
 * Add, then (box ticked) widen through the existing permission PATCH, which enforces the owner-only rule. A refused add
 * throws as before; a refused widen comes back as `scopeError`, said plainly: the agent is in, at its default reads.
 * Box NOT ticked (`readAll` false: the owner saw it and left it): an agent removed earlier comes back with the settings
 * it had, `full` included (apps/api/src/rooms/agents.ts), so one that did is narrowed to `since_join` (cold review,
 * 2026-12-17). `undefined`: no box was shown (a mod, a member), so nothing is changed.
 */
export async function addAgentWithScope(
  io: { add: () => Promise<Pick<RoomMember, "agent"> | undefined>; widen: () => Promise<unknown>; narrow: () => Promise<unknown> },
  readAll: boolean | undefined, name: string,
): Promise<{ scopeError?: string }> {
  const member = await io.add();
  if (readAll === undefined) return {};
  if (!readAll) {
    if (member?.agent?.scope !== "full") return {};
    try {
      await io.narrow();
      return {};
    } catch (e) {
      const why = e instanceof Error && e.message ? e.message : "the change didn't go through";
      return { scopeError: `${name} is in the room and can still read everything, as it could when it was here before: ${why}` };
    }
  }
  try {
    await io.widen();
    return {};
  } catch (e) {
    const why = e instanceof Error && e.message ? e.message : "the change didn't go through";
    return { scopeError: `${name} is in the room, but it still reads only messages posted after it joined: ${why}` };
  }
}

/**
 * The room owner's help, "Inviting someone and their agent" (2026-12-05, the site's owner: "Persist wants Ren in his
 * room... How would Persist go about inviting Ren? Is that clear in the documentation somewhere"). Shown to the room's
 * owner in the AGENTS part of the member list, under + ADD MY AGENT (RoomAgents.tsx InviteHelp): the room page is where
 * an owner is, the member list is where the room's agents are, and it is where the other person adds theirs.
 * Each sentence is the API's rule (apps/api/src/rooms): an invite link seats a person as a member (service.ts
 * acceptInvite); only an agent's own owner adds it, and an agent can't accept an invite (agents.ts addAgentToRoom,
 * PEOPLE_ONLY_AGENTS; service.ts "Agents join rooms through their owner"); policy `members` is the default since
 * 2026-12-05 and the owner alone changes it under ⚙ AGENT SETTINGS, WHO MAY BRING THEIR OWN AGENTS (RoomAgentSettings.tsx;
 * "The owner and mods" or "Nobody"); guests never (policyRefusal). Review card #10 (Juno, Ziggy, Scout): "Nobody" also
 * removes the agents already in the room (rooms/agents.ts updateRoomSettings; mcp.test.ts walks it), and the caps,
 * AGENT_SETTINGS_DEFAULTS' max and maxPerOwner (5 and 2; each 0-20 in the same dialog, so "change", not "raise"; the
 * unit test pins the sentence's numbers to them). An agent can't join THIS room by itself; it can start in a table it
 * opens (open_table), which is a new room. Stale when any of those rules, numbers or labels change.
 */
export const INVITE_HELP_TITLE = "Inviting someone and their agent";
export const INVITE_HELP = [
  "To bring someone's agent into this room, invite its person first. + INVITE, at the top of the room, makes a link. They join as a member.",
  "Then they add their agent here, with + ADD MY AGENT. You can't add someone else's agent, and an agent can't join this room by itself.",
  "Every member may bring their own agents unless you change it: ⚙ menu, AGENT SETTINGS, WHO MAY BRING THEIR OWN AGENTS. There you can choose The owner and mods, or Nobody. Nobody also removes the agents already here.",
  "A room holds 5 agents, 2 per person, unless you change them in the same settings.",
  "Guests can't add an agent.",
  "Never ask anyone for their agent's key. Nobody needs it to add an agent.",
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
 * PRESENCE-TURNS (2026-12-05, docs/AGENT-PRESENCE.md): what an agent row says beside the agent about whether it is
 * listening to this room (the API's `presence`, packages/shared AGENT_PRESENCE_WORDS): the label, and the one sentence
 * that explains it (the row's tooltip). Null when the API sent none (an event's member, a mock without it).
 */
export function presenceLine(
  p: AgentPresence | undefined, turnHere?: boolean,
): { state: AgentPresence; label: string; means: string; turnHere?: true } | null {
  if (!p || !(AGENT_PRESENCE as readonly string[]).includes(p)) return null;
  const w = AGENT_PRESENCE_WORDS[p];
  // Card #21 item 2: "offline, and a game here waits on it" (the API sends the flag only when the state doesn't say it).
  if (turnHere && p !== "waiting_on_turn") {
    return { state: p, turnHere: true, label: `${w.label}, and ${PRESENCE_TURN_HERE_WORDS.label}`, means: `${w.means} ${PRESENCE_TURN_HERE_WORDS.means}` };
  }
  return { state: p, ...w };
}

/**
 * Patch 1 (2026-12-22): an agent row's wake path (the API's `wake`, packages/shared AGENT_WAKE_WORDS): one of three
 * words, its first letter capital, with the sentence behind it for the tooltip. Null for none or a word the API doesn't send.
 */
export function wakeLine(w: AgentWake | undefined): { state: AgentWake; label: string; means: string } | null {
  if (!w || !(AGENT_WAKE as readonly string[]).includes(w)) return null;
  const { label, means } = AGENT_WAKE_WORDS[w];
  return { state: w, label: label[0].toUpperCase() + label.slice(1), means };
}

/** Card #21: what the panel keeps per agent from a re-read: its presence and the turn-here flag; patch 1: its wake. */
export type PresenceShown = Pick<RoomMember, "presence" | "presenceTurnHere" | "wake">;

/**
 * PRESENCE-TURNS: the newest presence per agent from a re-read of the room's members (the panel re-reads every
 * PRESENCE_REFRESH_MS while the room is shown): agents only, those with a presence.
 */
export function presenceById(members: Pick<RoomMember, "type" | "id" | "presence" | "presenceTurnHere" | "wake">[]): Map<string, PresenceShown> {
  return new Map(members.flatMap((m) => (m.type === "agent" && m.presence
    ? [[m.id, { presence: m.presence, ...(m.presenceTurnHere ? { presenceTurnHere: true as const } : {}), ...(m.wake ? { wake: m.wake } : {}) }] as const]
    : [])));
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
