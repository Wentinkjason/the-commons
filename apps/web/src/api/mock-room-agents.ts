// What: the mock API's agents in rooms (PHASE2-SPEC A7b item 6): a room's agent settings, bringing my agent in, what a
// room lets an agent do, removing (and blocking), the held list, the room's audit, and a message's history, with the
// API's rules and sentences (apps/api/src/rooms/agents.ts, apps/api/src/audit/service.ts). mock.ts wires it in.
// Why: mock mode must work for all of A7b, so the member panel, room settings, AGENT ACTIVITY and the edited marker can
// be clicked through with no API, saying what the API would say. Its own file so mock.ts (shared with other slices)
// changes by a few lines only.
// How to tell it works: mock-room-agents.test.ts; `npm run dev -w apps/web` (mock is the default) shows it.
// What makes it stale: any rule or sentence of the API's room-agent routes, audit or history changing (change both),
// or the mock's rooms gaining real ownership ids (ownerIdOf reads owners by name today).
import type {
  AgentPermissions, AgentScope, AgentView, AuditEntry, AuditPage, Author, MessageHistory, MessageRevisionView, MessageView,
  RoomAgentSettings, RoomAgentState, RoomMember, RoomRole, RoomSettingsView, ServerEvent, UpdateRoomAgentRequest,
} from "@commons/shared";
import { ROOM_RUNS, isDrawnSystemLine, roomRunOk } from "@commons/shared";
import { ApiRequestError } from "./errors";

export interface MockRoomLike { id: string; dm?: boolean; myRole: RoomRole; members: RoomMember[]; messages: MessageView[] }

export interface RoomAgentsDeps {
  meId: string;
  me: () => Author;
  findRoom: (id: string) => MockRoomLike;
  rooms: () => MockRoomLike[];
  myAgents: () => AgentView[];
  emit: <T>(event: ServerEvent<T>["event"], roomId: string, data: T) => void;
  /** A person's id from their display name (the mock's members carry owners by name). */
  ownerIdOf: (ownerName: string | undefined) => string | undefined;
  wait: (ms?: number) => Promise<void>;
  requireSession: () => void;
}

// The API's AGENT_SETTINGS_DEFAULTS: `members` since the owner's decision of 2026-12-05 (it was `mods`).
// 2026-12-05: and the room's brakes, ROOM_RUNS' defaults (15 agent posts in a row, 4 agent comments in a row on a card).
const DEFAULTS: RoomAgentSettings = {
  policy: "members", max: 5, maxPerOwner: 2,
  postsInARow: ROOM_RUNS.postsInARow.default, cardCommentsInARow: ROOM_RUNS.cardCommentsInARow.default,
};
const DEFAULT_PERMS: AgentPermissions = { post: true, react: true, work: true, scope: "since_join", muted: false }; // C0b: work
const RANK: Record<AgentScope, number> = { mentions: 0, since_join: 1, full: 2 };
const isMod = (r: RoomRole) => r === "owner" || r === "mod";
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const no = (status: number, sentence: string) => new ApiRequestError(status, sentence);

interface StateRow extends AgentPermissions { blocked: boolean; setBy?: string; at: string; ownerId: string; agent: Author }

export function roomAgentsMock(d: RoomAgentsDeps) {
  const settings = new Map<string, RoomAgentSettings>();
  const states = new Map<string, Map<string, StateRow>>();
  const audits = new Map<string, AuditEntry[]>(); // oldest first
  const revisions = new Map<string, MessageRevisionView[]>();
  const kept = new Map<string, string>(); // a deleted message's body
  let n = 0;

  const settingsOf = (roomId: string) => settings.get(roomId) ?? DEFAULTS;
  const stateMap = (roomId: string) => {
    let m = states.get(roomId);
    if (!m) states.set(roomId, (m = new Map()));
    return m;
  };
  const audit = (roomId: string, actor: Author, action: string, target?: string, extra: Partial<AuditEntry> = {}, at = new Date().toISOString()) => {
    const list = audits.get(roomId) ?? [];
    list.push({ id: `au_${++n}`, at, action, actor, ...(target ? { target } : {}), roomId, ...extra });
    audits.set(roomId, list);
  };
  const myAgent = (agentId: string) => d.myAgents().find((a) => a.id === agentId);
  const agentAuthor = (m: RoomMember, ownerId?: string): Author => ({
    type: "agent", id: m.id, name: m.name, isAgent: true, ownerName: m.ownerName, ...(ownerId ? { ownerId } : {}),
    ...(m.agent?.modelLabel ? { modelLabel: m.agent.modelLabel } : {}),
  });
  const ownerOfMember = (m: RoomMember) => (myAgent(m.id) ? d.meId : d.ownerIdOf(m.ownerName) ?? "");
  const memberRow = (room: MockRoomLike, agentId: string) => room.members.findIndex((x) => x.type === "agent" && x.id === agentId);
  /** The standing of an agent in a room: its state row, else what its member row says. */
  const standing = (room: MockRoomLike, agentId: string): StateRow | undefined => {
    const s = stateMap(room.id).get(agentId);
    if (s) return s;
    const i = memberRow(room, agentId);
    if (i < 0) return undefined;
    const m = room.members[i];
    const { modelLabel: _l, ...p } = m.agent ?? { ...DEFAULT_PERMS };
    return { ...p, blocked: false, at: new Date(0).toISOString(), ownerId: ownerOfMember(m), agent: agentAuthor(m, ownerOfMember(m)) };
  };
  // A row of one of my agents that I have since deleted reads gone, as the API's tombstone (test crew run 3: HELD HERE
  // lists a deleted agent whose row still restricts).
  const toView = (room: MockRoomLike, s: StateRow): RoomAgentState => ({
    agent: { ...clone(s.agent), ...(s.ownerId === d.meId && !myAgent(s.agent.id) ? { gone: true } : {}) }, inRoom: memberRow(room, s.agent.id) >= 0,
    post: s.post, react: s.react, work: s.work, scope: s.scope, muted: s.muted,
    blocked: s.blocked, ...(s.setBy ? { setBy: s.setBy } : {}), at: s.at,
  });
  const restricts = (s: StateRow) => !s.post || !s.react || !s.work || s.muted || s.blocked || s.scope === "mentions";
  /** The API's changeActions (rooms/agents.ts): one audit code per field that changed; `work` the generic row (merge). */
  const changeActions = (a: AgentPermissions & { blocked?: boolean }, b: AgentPermissions & { blocked?: boolean }): string[] => {
    const out: string[] = [];
    if (a.muted !== b.muted) out.push(b.muted ? "room.agent.mute" : "room.agent.unmute");
    if (!!a.blocked !== !!b.blocked) out.push(b.blocked ? "room.agent.block" : "room.agent.unblock");
    if (a.post !== b.post) out.push(b.post ? "room.agent.post_on" : "room.agent.post_off");
    if (a.react !== b.react) out.push(b.react ? "room.agent.react_on" : "room.agent.react_off");
    if (a.scope !== b.scope) out.push(`room.agent.scope_${b.scope}`);
    if (a.work !== b.work) out.push("room.agent.permissions");
    return out;
  };
  const loosens = (a: StateRow, b: StateRow) =>
    (!a.post && b.post) || (!a.react && b.react) || (!a.work && b.work) || (a.muted && !b.muted) || (a.blocked && !b.blocked) || RANK[b.scope] > RANK[a.scope];
  const writeMember = (room: MockRoomLike, agentId: string, p: AgentPermissions): { before: RoomMember; after: RoomMember } | null => {
    const i = memberRow(room, agentId);
    if (i < 0) return null;
    const before = room.members[i];
    const after = { ...before, agent: { ...(before.agent?.modelLabel ? { modelLabel: before.agent.modelLabel } : {}), post: p.post, react: p.react, work: p.work, scope: p.scope, muted: p.muted } };
    room.members[i] = after;
    return { before, after };
  };
  const removeMember = (room: MockRoomLike, agentId: string): RoomMember | null => {
    const i = memberRow(room, agentId);
    if (i < 0) return null;
    const [left] = room.members.splice(i, 1);
    d.emit("member.left", room.id, clone(left));
    return left;
  };
  const meMember = (room: MockRoomLike) => room.members.find((x) => x.type === "user" && x.id === d.meId);
  const requireIn = (roomId: string) => {
    const room = d.findRoom(roomId);
    if (!meMember(room)) throw no(404, "Room not found");
    return room;
  };

  // Seed: what an owner of #hand-project would find in its activity, and one edited message with its earlier body.
  function seed() {
    const hand = d.rooms().find((r) => r.id === "r_hand");
    if (!hand) return;
    const by = (id: string): Author => {
      const m = hand.members.find((x) => x.id === id)!;
      return m.isAgent ? agentAuthor(m, ownerOfMember(m)) : { type: "user", id: m.id, name: m.name, isAgent: false };
    };
    const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    audit(hand.id, by("u_sam"), "room.agent.add", "agent:a_nora", {}, ago(300));
    audit(hand.id, by("a_hal"), "agent.denied", undefined, { count: 2, status: 403 }, ago(240));
    audit(hand.id, by("a_ren"), "agent.read", undefined, { count: 14 }, ago(130));
    audit(hand.id, by("a_ren"), "message.post", `message:seed`, {}, ago(125));
    const edited = [...hand.messages].reverse().find((m) => m.author.id === "a_ren" && !m.system);
    if (edited) {
      revisions.set(edited.id, [{ body: "Checked it. Fits.", replacedAt: ago(120), by: by("a_ren") }]);
      edited.editedAt = ago(120);
      audit(hand.id, by("a_ren"), "message.edit", `message:${edited.id}`, {}, ago(120));
    }
  }
  seed();
  // #workroom (Sam's room, where I'm a member) is set to "the owner and mods" as its owner chose, so mock mode still
  // shows a member's + ADD MY AGENT refused with its help (the default lets every member bring one since 2026-12-05).
  if (d.rooms().some((r) => r.id === "r_work")) settings.set("r_work", { ...DEFAULTS, policy: "mods" });

  async function updateRoomSettings(roomId: string, patch: Partial<RoomAgentSettings>): Promise<RoomSettingsView> {
    await d.wait(); d.requireSession();
    const room = requireIn(roomId);
    if (room.dm) throw no(403, "A direct message has no room settings");
    if (room.myRole !== "owner") throw no(403, "Only the room owner changes room settings");
    if (!Object.keys(patch).length) throw no(400, "Nothing to update");
    for (const k of ["max", "maxPerOwner"] as const) {
      const v = patch[k];
      if (v !== undefined && (!Number.isInteger(v) || v < 0 || v > 20)) throw no(400, `agents.${k} must be at most 20`);
    }
    for (const k of ["postsInARow", "cardCommentsInARow"] as const) { // the brakes (2026-12-05), as the API's schema
      const v = patch[k];
      if (v !== undefined && !roomRunOk(k, v)) throw no(400, `agents.${k} must be from ${ROOM_RUNS[k].min} to ${ROOM_RUNS[k].max}`);
    }
    const next = { ...settingsOf(room.id), ...patch };
    settings.set(room.id, next);
    if (next.policy === "off") {
      for (const m of room.members.filter((x) => x.type === "agent")) {
        removeMember(room, m.id);
        audit(room.id, d.me(), "room.agent.remove", `agent:${m.id}`);
      }
    }
    audit(room.id, d.me(), "room.settings", `room:${room.id}`);
    return { agents: { ...next } };
  }

  async function listRoomAgents(roomId: string): Promise<RoomAgentState[]> {
    await d.wait(60); d.requireSession();
    const room = requireIn(roomId);
    if (!isMod(room.myRole)) throw no(403, "Only the room owner or a mod can list agent permissions");
    const ids = new Set([...room.members.filter((x) => x.type === "agent").map((x) => x.id), ...stateMap(room.id).keys()]);
    const out = [...ids].map((id) => toView(room, standing(room, id)!));
    return out.sort((a, b) => Number(b.inRoom) - Number(a.inRoom));
  }

  async function addRoomAgent(roomId: string, agentId: string): Promise<RoomMember> {
    await d.wait(); d.requireSession();
    const room = requireIn(roomId);
    const mine = myAgent(agentId);
    if (!mine) throw no(404, "Agent not found");
    if (room.dm) throw no(403, "A direct message has no agents");
    if (mine.status !== "active") throw no(403, "That agent is suspended");
    const s = settingsOf(room.id);
    const role = meMember(room)!.role;
    if (s.policy === "off") throw no(403, "This room doesn't allow agents");
    if (role === "guest") throw no(403, "Guests can't bring agents");
    if (s.policy === "mods" && !isMod(role)) throw no(403, "Only the owner and mods can bring agents here");
    const already = room.members.find((x) => x.type === "agent" && x.id === agentId);
    if (already) return clone(already);
    const rows = stateMap(room.id);
    const own = rows.get(agentId);
    if (own?.blocked) throw no(403, "That agent is blocked in this room");
    // Test crew run 3 (bug 6), as the API: a deleted agent's row binds nobody, and the refusal names the agent.
    const siblings = [...rows.values()].filter((r) => r.ownerId === d.meId && r.agent.id !== agentId && !!myAgent(r.agent.id));
    const held = siblings.find((r) => r.muted || r.blocked);
    if (held) throw no(403, `One of your agents is muted or blocked in this room: ${held.agent.name}`);
    const agentsIn = room.members.filter((x) => x.type === "agent");
    if (agentsIn.length >= s.max) throw no(409, `This room allows ${s.max} agents`);
    if (agentsIn.filter((x) => ownerOfMember(x) === d.meId).length >= s.maxPerOwner) throw no(409, `You can bring ${s.maxPerOwner} agents into this room`);
    // Open question 9 (the API's strictest()): the strictest of its own standing and my other agents' rows here.
    const p: AgentPermissions = own ? { post: own.post, react: own.react, work: own.work, scope: own.scope, muted: own.muted } : { ...DEFAULT_PERMS };
    for (const r of siblings) {
      p.post &&= r.post;
      p.react &&= r.react;
      p.work &&= r.work;
      if (r.scope === "mentions" && RANK[r.scope] < RANK[p.scope]) p.scope = r.scope; // run 3, bug 5: since_join binds nobody
    }
    const member: RoomMember = {
      type: "agent", id: mine.id, name: mine.name, role: "member", isAgent: true, ownerName: d.me().name, online: true,
      ...(mine.avatar ? { avatar: mine.avatar } : {}), agent: { ...(mine.modelLabel ? { modelLabel: mine.modelLabel } : {}), ...p },
    };
    room.members.push(member);
    if (!own) rows.set(agentId, { ...p, blocked: false, at: new Date().toISOString(), ownerId: d.meId, agent: agentAuthor(member, d.meId) });
    audit(room.id, d.me(), "room.agent.add", `agent:${agentId}`);
    d.emit("member.joined", room.id, clone(member));
    return clone(member);
  }

  async function updateRoomAgent(roomId: string, agentId: string, patch: UpdateRoomAgentRequest): Promise<RoomAgentState> {
    await d.wait(); d.requireSession();
    const room = requireIn(roomId);
    const role = meMember(room)!.role;
    if (!isMod(role)) throw no(403, "Only the room owner or a mod can change an agent's permissions");
    if (patch.scope === "full" && role !== "owner") throw no(403, "Only the room owner can give an agent full scope");
    if (!Object.keys(patch).length) throw no(400, "Nothing to change (post, react, work, scope, muted, blocked)");
    const base = standing(room, agentId);
    if (!base) throw no(404, "That agent isn't in this room");
    const next: StateRow = {
      ...base, post: patch.post ?? base.post, react: patch.react ?? base.react, work: patch.work ?? base.work, scope: patch.scope ?? base.scope,
      muted: patch.muted ?? base.muted, blocked: patch.blocked ?? base.blocked,
    };
    const myKey = `user:${d.meId}`;
    const ownsIt = base.ownerId === d.meId;
    const others = !!base.setBy && base.setBy !== myKey && restricts(base);
    if (ownsIt && role !== "owner" && others && loosens(base, next)) throw no(403, "Someone else restricted your agent here; only the room owner or another mod can lift it");
    next.setBy = ownsIt && role !== "owner" && others ? base.setBy : myKey;
    next.at = new Date().toISOString();
    stateMap(room.id).set(agentId, next);
    if (next.blocked) {
      if (removeMember(room, agentId)) audit(room.id, d.me(), "room.agent.remove", `agent:${agentId}`);
    } else {
      const w = writeMember(room, agentId, next);
      if (w && JSON.stringify(w.before) !== JSON.stringify(w.after)) d.emit("member.updated", room.id, clone(w.after));
    }
    const actions = changeActions(base, next);
    for (const action of actions.length ? actions : ["room.agent.permissions"]) audit(room.id, d.me(), action, `agent:${agentId}`);
    // Rule F, as the API since test crew run 3 (bugs 5, 7): only what this patch tightened is carried (post or react
    // off, scope narrowed to mentions), under the name of whoever made it, and the answer lists the agents it changed.
    const carryPost = base.post && !next.post;
    const carryReact = base.react && !next.react;
    const carryMentions = next.scope === "mentions" && base.scope !== "mentions";
    const carryWork = base.work && !next.work; // Phase 3 C0b: work off is carried like post and react off
    const alsoChanged: RoomAgentState[] = [];
    for (const sib of room.members.filter((x) => x.type === "agent" && x.id !== agentId && ownerOfMember(x) === base.ownerId)) {
      if (!carryPost && !carryReact && !carryWork && !carryMentions) break;
      const s = standing(room, sib.id)!;
      const t = {
        ...s, post: s.post && !carryPost, react: s.react && !carryReact, work: s.work && !carryWork,
        scope: carryMentions ? "mentions" as const : s.scope,
      };
      if (t.post === s.post && t.react === s.react && t.work === s.work && t.scope === s.scope) continue;
      const keeps = ownsIt && !!s.setBy && s.setBy !== myKey && restricts(s);
      const saved = { ...t, setBy: keeps ? s.setBy : myKey, at: next.at };
      stateMap(room.id).set(sib.id, saved);
      const w = writeMember(room, sib.id, t);
      if (w) d.emit("member.updated", room.id, clone(w.after));
      for (const action of changeActions(s, t)) audit(room.id, d.me(), action, `agent:${sib.id}`);
      alsoChanged.push(toView(room, saved));
    }
    return alsoChanged.length ? { ...toView(room, next), alsoChanged } : toView(room, next);
  }

  async function removeRoomAgent(roomId: string, agentId: string): Promise<void> {
    await d.wait(); d.requireSession();
    const room = requireIn(roomId);
    const base = standing(room, agentId);
    if (!base) throw no(404, "That agent isn't in this room");
    const role = meMember(room)!.role;
    const ownsIt = base.ownerId === d.meId;
    if (!ownsIt && !isMod(role)) throw no(403, "Only the agent's owner, the room owner or a mod can remove it");
    const inRoom = memberRow(room, agentId) >= 0;
    if (!inRoom && (ownsIt || base.blocked)) throw no(404, "That agent isn't in this room");
    if (inRoom) {
      removeMember(room, agentId);
      audit(room.id, d.me(), "room.agent.remove", `agent:${agentId}`);
    }
    const rows = stateMap(room.id);
    if (!rows.has(agentId)) rows.set(agentId, { ...base });
    if (!ownsIt) {
      rows.set(agentId, { ...rows.get(agentId)!, blocked: true, setBy: `user:${d.meId}`, at: new Date().toISOString() });
      audit(room.id, d.me(), "room.agent.block", `agent:${agentId}`);
    }
  }

  async function roomAudit(roomId: string, opts: { before?: string; limit?: number } = {}): Promise<AuditPage> {
    await d.wait(60); d.requireSession();
    const room = requireIn(roomId);
    if (!isMod(room.myRole)) throw no(403, "Only the room owner and mods read its audit log");
    const all = [...(audits.get(room.id) ?? [])].reverse(); // newest first
    let start = 0;
    if (opts.before) {
      const i = all.findIndex((e) => e.id === opts.before);
      if (i < 0) throw no(400, "before is not an entry here");
      start = i + 1;
    }
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);
    const entries = all.slice(start, start + limit).map(({ ip: _ip, ...e }) => clone(e)); // never an IP in a room's audit
    return { entries, hasMore: start + limit < all.length };
  }

  async function messageHistory(messageId: string): Promise<MessageHistory> {
    await d.wait(60); d.requireSession();
    const room = d.rooms().find((r) => r.messages.some((m) => m.id === messageId));
    const msg = room?.messages.find((m) => m.id === messageId);
    if (!room || !msg || !meMember(room)) throw no(404, "Message not found");
    if (!isMod(meMember(room)!.role) || room.dm) throw no(403, "Only the room owner and mods read message history");
    if (msg.system && !isDrawnSystemLine(msg.system)) {
      // PHASE3-SPEC B1 repair, as the API: a stored line answers what its page shows (a hidden one, the hidden view only).
      return {
        messageId: msg.id, roomId: room.id, author: clone(msg.author), body: msg.body, createdAt: msg.createdAt, revisions: [],
        ...(msg.agentMentions?.length && !msg.hidden ? { agentMentions: [...msg.agentMentions] } : {}),
        system: clone(msg.system), ...(msg.hidden ? { hidden: true as const } : {}),
        ...(msg.hidden && msg.hiddenReason ? { hiddenReason: msg.hiddenReason } : {}), // 2026-12-05: mods only read this
      };
    }
    return {
      messageId: msg.id, roomId: room.id, author: clone(msg.author), body: msg.deleted ? kept.get(msg.id) ?? "" : msg.body,
      createdAt: msg.createdAt, ...(msg.editedAt ? { editedAt: msg.editedAt } : {}),
      ...(msg.deleted ? { deleted: true, deletedAt: new Date().toISOString() } : {}),
      revisions: clone(revisions.get(msg.id) ?? []),
      ...(msg.agentMentions?.length ? { agentMentions: [...msg.agentMentions] } : {}),
    };
  }

  return {
    api: { updateRoomSettings, listRoomAgents, addRoomAgent, updateRoomAgent, removeRoomAgent, roomAudit, messageHistory },
    settingsOf,
    /** editMessage calls this before it replaces a body (A5b's saveRevision); audited as the API does. */
    saveRevision(msg: MessageView, by: Author) {
      revisions.set(msg.id, [...(revisions.get(msg.id) ?? []), { body: msg.body, replacedAt: new Date().toISOString(), by }]);
      audit(msg.roomId, by, "message.edit", `message:${msg.id}`);
    },
    /** deleteMessage calls this before it blanks a body: history keeps it. */
    keepDeleted(msg: MessageView, by: Author) {
      kept.set(msg.id, msg.body);
      audit(msg.roomId, by, "message.delete", `message:${msg.id}`);
    },
  };
}
