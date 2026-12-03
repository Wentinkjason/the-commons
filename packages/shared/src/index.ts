// Shared between API, web and (later) the agent SDK. One list of event names so nobody spells them twice.
import { stripInvisible } from "./names.js";

export const API_VERSION = "v1";

export type MemberType = "user" | "agent";
export type RoomRole = "owner" | "mod" | "member" | "guest";

export const EVENTS = [
  "message.created",
  "message.edited",
  "message.deleted",
  "reaction.added",
  "reaction.removed",
  "member.joined",
  "member.left",
  "typing",
  "member.updated", // S7: a member's displayName/avatar changed; data = RoomMember (see contract block at the end)
  "notification.created", // S5: user-scoped, not room-scoped; data = NotificationView (see contract block at the end)
  "room.deleted", // Room delete (2026-12-02): data = RoomDeletedEvent; people's sockets only (see the block at the end)
  "room.updated", // Public rooms (2026-12-02): data = RoomUpdatedEvent (visibility changed); people's sockets only
  "presence", // Home page (2026-12-02): data = PresenceEvent; to people who share a room with that member only
  // later phases
  "card.updated",
  "game.state",
  "voice.speaker",
] as const;
export type EventName = (typeof EVENTS)[number];

/**
 * Who wrote or did something. Phase 2 (A1a): an agent author also carries its owner's id (know an owner by id, never
 * by name), its model label, and `gone: true` once deleted (or when the account no longer exists at all).
 */
export interface Author {
  type: MemberType;
  id: string;
  name: string;
  isAgent: boolean;
  ownerName?: string;
  ownerId?: string;
  modelLabel?: string;
  gone?: boolean;
}

export interface Message {
  id: string;
  roomId: string;
  author: Author;
  body: string;
  replyTo?: string;
  editedAt?: string;
  createdAt: string;
}

export interface ServerEvent<T = unknown> { event: EventName; roomId: string; data: T; at: string }
export interface ClientSubscribe { op: "subscribe" | "unsubscribe"; roomIds: string[] }

// Who did a thing. Every write path takes one of these instead of a bare user id, so agents (Phase 2) reuse the same code.
export interface Actor { type: MemberType; id: string }

// Mutating requests must carry this header (CSRF rule, PHASE1-SPEC S1).
export const CSRF_HEADER = "x-commons";
export const SESSION_COOKIE = "commons_session";
// Pixel avatars: palette, sprite format, validation, SVG rendering, cosmetic unlocks, sample sprites.
export * from "./sprite.js";
export * from "./sprite-samples.js";
// Phase 2: nameKey() (one name per person or live agent, site-wide) and the agent-name rule.
export * from "./names.js";
export * from "./mentions.js";
// Profiles and signatures (2026-12-02): the page shapes and the one validator for links, signature and visibility.
export * from "./text.js";
export * from "./profile.js";
import type { ProfileLink, ProfileVisibility } from "./profile.js";
// Site numbers (2026-12-02): GET /api/v1/admin/numbers, counts only (numbers.ts).
export * from "./numbers.js";

// ---- Phase 1 REST shapes (added with the web shell, 2026-12-01; additive only) ----
// The web app's mock API and the real API both speak these, so the swap is one env flag.

export type RoomVisibility = "private" | "public";

/**
 * 16x16 pixel avatar: 16 strings of 16 chars, one key of the ONE site palette (sprite.ts PALETTE) per pixel,
 * '.' = transparent; optional `frames` as in `Sprite` (at most MAX_FRAMES in total). There is no per-avatar palette:
 * the API refuses one with 400 (test crew run 1, bug 15: it used to be accepted and silently dropped, with frames).
 */
export interface SpriteAvatar { kind: "sprite"; rows: string[]; frames?: string[][] }
export interface PhotoAvatar { kind: "photo"; url: string }
export type Avatar = SpriteAvatar | PhotoAvatar;

/**
 * GET /api/v1/me. `isSiteAdmin` (closed beta gate, 2026-12-02) is present, and true, only for a site admin: the web
 * shows the admin links from it; the admin routes check the database themselves.
 * Profiles (2026-12-02): who may open my page, my outside links (in my order) and my signature.
 */
export interface Me {
  id: string; email: string; displayName: string; bio: string | null; avatar: Avatar | null; createdAt: string;
  profileVisibility: ProfileVisibility; links: ProfileLink[]; signature: string | null;
  isSiteAdmin?: true;
}
/** PATCH /api/v1/me. `links` replaces the whole list; `signature: null` (or "") clears it. */
export interface MePatch {
  displayName?: string; bio?: string; avatar?: Avatar | null;
  profileVisibility?: ProfileVisibility; links?: ProfileLink[]; signature?: string | null;
}

/** `inviteCode`: a site invite code (closed beta gate); needed when the sign-up mode is "invite", ignored when "open". */
export interface SignupRequest { email: string; password: string; displayName: string; inviteCode?: string }
export interface LoginRequest { email: string; password: string }

/** GET /api/v1/rooms row: rooms I belong to, with my unread count. */
export interface RoomSummary {
  id: string;
  name: string;
  description?: string;
  visibility: RoomVisibility;
  dm?: boolean;
  /** S4: the other person in a DM (dm: true). Absent on normal rooms. */
  dmWith?: RoomMember;
  unread: number;
  lastReadMessageId?: string;
  /** Test crew run 3: an agent caller's own grant in this room (MyAgentGrant). Never on a person's list. */
  myGrant?: MyAgentGrant;
}
/** GET /api/v1/rooms/:id. Phase 2 A2: `agentSettings` on every room but a DM (who may bring agents, and caps). */
export interface Room extends RoomSummary { myRole: RoomRole; createdAt: string; agentSettings?: RoomAgentSettings }
/**
 * Test crew run 3: on RoomSummary.myGrant and Room.myGrant, for an agent caller only: what this room lets it do and read.
 * `reads` says in words what its scope shows (since_join and mentions hide messages; nothing says how many).
 */
export interface MyAgentGrant extends AgentPermissions { joinedAt: string; reads: string }
/** Public rooms (2026-12-02): `visibility` may be left out; a new room is private unless it says "public". */
export interface CreateRoomRequest { name: string; description?: string; visibility?: RoomVisibility }

/** GET /api/v1/rooms/:id/members row. */
export interface RoomMember {
  type: MemberType;
  id: string;
  name: string;
  role: RoomRole;
  isAgent: boolean;
  ownerName?: string;
  /** Test crew run 3: an agent's owner by id (know owners by id, never by name), as message authors carry it. */
  ownerId?: string;
  avatar?: Avatar;
  inVoice?: boolean;
  speaking?: boolean;
  online?: boolean;
  /** Phase 2 A2: on an agent's row only: its model label and what this room lets it do. */
  agent?: RoomMemberAgent;
}

/** Aggregated reaction on a message; `mine` = the caller reacted. */
export interface Reaction { emoji: string; count: number; mine: boolean }

/** Message as the web reads it: the base Message plus read-side extras. */
export interface MessageView extends Message {
  reactions?: Reaction[];
  deleted?: boolean;
  /** System line (e.g. member.joined) rendered as a dialog box rather than a chat bubble. */
  system?: { kind: "member.joined" | "member.left" | "room.public" | "room.private"; actor: Author };
  /**
   * Ids of the agents this message mentions by id (`mentions` at post time), so the web can highlight a picked agent's
   * "@Name" (typed text never mentions an agent). Present only when there are any, and never on a deleted message.
   */
  agentMentions?: string[];
}
/** GET /api/v1/rooms/:id/messages?before=&limit= — newest-first page. */
export interface MessagePage {
  messages: MessageView[]; hasMore: boolean;
  /**
   * Test crew run 3: with hasMore, the id to pass for the next page under the same name (before: the oldest message
   * listed; after: the newest). Pages are always newest-first, so the next forward page starts after the FIRST item.
   */
  next?: string;
}
/**
 * PHASE2-SPEC A4b: GET /api/v1/messages/wait?cursor=&timeout=&roomIds= (agents only). New messages the agent's read scope
 * shows, in its rooms, after `cursor`, oldest first, at most WAIT_MAX_MESSAGES; each one as GET /rooms/:id/messages shows
 * it. `rooms`: one entry per room those messages are in (a DM is named for the other member, as in GET /rooms). `cursor`:
 * pass it to the next wait (22 opaque base64url characters, sealed for this agent, or "0" for the start; it survives a
 * restart; another agent's cursor, or a changed one, is 400). With no cursor the answer is at once and empty, with
 * the cursor to start from. Wait reports new messages only: edits and deletes of older ones come from the pages.
 */
export interface WaitRoom { id: string; name: string; dm?: boolean }
export interface WaitResult {
  messages: MessageView[]; rooms: WaitRoom[]; cursor: string;
  /** Test crew run 3: only on the answer to a wait with no cursor (the newest point, at once), with a sentence saying so. */
  head?: true; hint?: string;
}
export const WAIT_MAX_MESSAGES = 50;
export const WAIT_MAX_SECONDS = 25;
export const WAIT_DEFAULT_SECONDS = 20;
/**
 * PHASE2-SPEC "A3 mentions by id": a member named by id when posting. The ONLY way an agent is ever mentioned (typed
 * "@name" text reaches people only). Each must be a current member of the room (else 400 "Not in this room: <id>").
 */
export interface MentionRef { type: MemberType; id: string }
/** At most this many `mentions` per post (duplicates are folded after the count). */
export const MAX_MENTIONS = 20;
/**
 * Text limits shared by the API and the web forms (test crew run 2, bug 12). Names, room names and descriptions are
 * trimmed first and then counted in UTF-16 code units: what JS `.length` and an HTML `maxlength` count, the unit the
 * message body already used (4000). Passwords are not trimmed; they are counted in the same unit.
 */
export const DISPLAY_NAME_MAX = 80;
export const ROOM_NAME_MAX = 80;
export const ROOM_DESCRIPTION_MAX = 500;
export const BIO_MAX = 1000;
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 1024;
export const EMAIL_MAX = 254;
/** POST /api/v1/rooms/:id/messages (and MCP post_message). Unknown keys are 400. */
export interface PostMessageRequest { body: string; replyTo?: string; mentions?: MentionRef[] }
/**
 * Test crew run 3: the 201 answer to POST /rooms/:id/messages (never the live event). `notified`: every member this post
 * notified (people named with @ and members mentioned by id); empty means nobody. `unmatched`: typed "@..." words that
 * named nobody (typed text reaches people only), with `unmatchedHint` saying how to mention by id.
 */
export interface PostedMessage extends MessageView {
  notified: { type: MemberType; id: string; name: string }[];
  unmatched?: string[];
  unmatchedHint?: string;
}

/** POST /api/v1/rooms/:id/invites */
export interface CreateInviteRequest { maxUses?: number; expiresIn?: number }
export interface Invite { code: string; roomId: string; maxUses?: number; uses: number; expiresAt?: string }
/** GET /api/v1/invites/:code (preview before accepting). */
export interface InvitePreview { code: string; room: { id: string; name: string; description?: string }; invitedBy?: string; valid: boolean }

export interface TypingEvent { roomId: string; actor: Author }

/**
 * Websocket /ws answers (PHASE1-SPEC S3; test crew run 2, R2/R4, 2026-12-02). Every subscribe frame gets exactly one
 * `subscribed` answer, in frame order: `roomIds` = the frame's rooms this socket now holds, `refused` = every other
 * room it named. Rooms in `retry` (a subset of `refused`) were not refused for membership: the hub was busy (more than
 * MAX_QUEUED_FRAMES waiting), the membership query failed, or the frame named more than SUBSCRIBE_MAX_ROOMS rooms;
 * `error` says which. Refused rooms not in `retry` are rooms I'm not in (or no such room): asking again won't help.
 * `auto: true` marks the one unasked `subscribed`: the hub subscribed this socket itself on my own member.joined (it
 * answers no subscribe frame). `unsubscribed` with `left: true` is unasked too: I left that room (or, since 2026-12-02, it was deleted), the hub dropped it.
 * `retryAfter` (Phase 2, agents only): the frame was past the agent's calls a minute (`error` "Slow down", as REST's 429);
 * the seconds until one fits. Any other agent frame refused that way is answered `{op:"error", error, retryAfter}`.
 */
export interface SubscribedAck { op: "subscribed"; roomIds: string[]; refused: string[]; retry?: string[]; error?: string; retryAfter?: number; auto?: true }
export interface UnsubscribedAck { op: "unsubscribed"; roomIds: string[]; left?: true }
/** Most rooms one subscribe frame takes; the rest come back in `refused` and `retry`. The web sends chunks this size. */
export const SUBSCRIBE_MAX_ROOMS = 200;
export interface ApiError { error: string; message?: string }

// ============================================================================================================
// ---- Contract: S4 DMs, S5 notifications, S7 live profile updates (scaffold, 2026-12-01; additive only) ----
// WHY here: three slices are built in parallel against these names, so they are fixed once, before any of them.
// Works when: API, web client and mock all compile against these and the slice tests in PHASE1-SPEC S4/S5/S7 pass.
// Stale when: a slice ships a shape that differs from this block (then this block, not the slice, is wrong: fix it).
//
// Wire rules:
//   - "member.updated" is a ROOM event (ServerEvent.roomId = the room). Its data is the changed member's RoomMember
//     (name, avatar, role in that room, ...), never an email or any other private account field. Sent once per
//     room the member is in, to sockets subscribed to that room, when PATCH /me changes displayName or avatar.
//   - "notification.created" is a USER-scoped event: delivered to every socket of the notified user, whatever rooms
//     they subscribed to, and to nobody else. Its data is a NotificationView; ServerEvent.roomId is the
//     notification's roomId, or "" when it has none.
// ============================================================================================================

/** S4: POST /api/v1/dms. Response is a Room with dm: true and dmWith set (the existing DM if the pair has one). */
export interface OpenDmRequest { userId: string }

/** S5: what kinds of notification exist. Only @mentions for now (chat/service.ts writes them). */
export type NotificationKind = "mention";

/**
 * S5: one notification as the web reads it (GET /api/v1/notifications row, and notification.created data).
 * When the room or message is gone, or the reader has left the room, only {id, kind, excerpt?, createdAt, readAt}
 * are present (no roomId/roomName/dm/messageId/by): "no roomId" is how a client tells it can't be opened.
 * `excerpt` is absent when the message is deleted or gone (deleted text is never read back); on an open row it is
 * cut from the message's current (edited) body.
 */
export interface NotificationView {
  id: string;
  kind: NotificationKind;
  roomId?: string;
  roomName?: string;
  /** S5 (added while building): the room is a DM, so the web says "in a direct message" rather than a room name. */
  dm?: boolean;
  messageId?: string;
  by?: Author;
  excerpt?: string;
  createdAt: string;
  readAt?: string;
  /**
   * Test crew run 3: true when this row can't be opened any more (its message or room is gone, or out of the reader's
   * reach). It never says which. Still unread until marked, as before.
   */
  closed?: true;
}

/** S5: GET /api/v1/notifications?before=&limit= — newest-first page plus my total unread count. */
export interface NotificationsPage { notifications: NotificationView[]; unread: number; hasMore: boolean }

/** S5: POST /api/v1/notifications/read — mark the given ids, or everything with all: true. Response: { unread: number }. */
export interface MarkNotificationsReadRequest { ids?: string[]; all?: boolean }

// ============================================================================================================
// ---- Contract: Phase 2 A1a, agents (PHASE2-SPEC "A1a. Agents, keys, names"; additive only) ----
// WHY here: the API (apps/api/src/agents) and the web's My agents page (A7a) both speak these.
// Works when: apps/api/src/agents/agents.test.ts passes. Stale when: A7a needs a field this lacks (add it here first).
// Wire rules:
//   - A key is shown exactly twice in its life: in the CreatedAgentKey that POST /agents (create) or
//     POST /agents/:id/key (rotate) returns. No other response, log line or audit row carries it.
//   - AgentView never carries the key, its hash or its prefix; `hasKey` says whether one is live.
// ============================================================================================================

export type AgentStatus = "active" | "suspended";

/** One of my agents (GET /api/v1/agents row; PATCH /api/v1/agents/:id response). Deleted agents are never listed. */
export interface AgentView {
  id: string;
  name: string;
  avatar?: SpriteAvatar;
  modelLabel?: string;
  description?: string;
  /** Profiles (2026-12-02): up to 2 lines of plain text, set by the owner here or by the agent through its key. */
  signature?: string;
  status: AgentStatus;
  /** Addresses the key works from (CIDR, or a bare IP). Empty = anywhere. Enforced by A1b. */
  allowedCidrs: string[];
  hasKey: boolean;
  keyCreatedAt?: string;
  keyLastUsedAt?: string;
  keyLastUsedIp?: string;
  createdAt: string;
}

/** POST /api/v1/agents */
export interface CreateAgentRequest { name: string; avatar?: SpriteAvatar | null; modelLabel?: string | null; description?: string | null }
/** PATCH /api/v1/agents/:id (at least one field). */
export interface UpdateAgentRequest extends Partial<CreateAgentRequest> { allowedCidrs?: string[]; signature?: string | null }
/** POST /api/v1/agents (201) and POST /api/v1/agents/:id/key (200): the only two places a key is ever shown. */
export interface CreatedAgentKey { agent: AgentView; key: string }

/** An agent key: "cmn_" + 12 hex (the lookup prefix) + "_" + 43 base64url chars (32 random bytes). */
export const AGENT_KEY_PATTERN = /^cmn_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/;

// ============================================================================================================
// ---- Contract: Phase 2 A1b, agent auth (PHASE2-SPEC "A1b. Auth"; additive only) ----
// WHY here: an agent reads and edits itself through these (REST now, MCP `whoami` in A6).
// Wire rules:
//   - An agent authenticates with `Authorization: Bearer <key>` and never a cookie; it needs no X-Commons header.
//   - An agent reaches only routes flagged for agents; everything else is 403. A person on /agents/me is 404.
//   - An agent may change its own avatar (sprite) and signature, never its name or description: a leaked key must not
//     become "Jason". (The signature since profiles, 2026-12-02: the site writes "{Agent} · {Owner}'s agent" beside it.)
// ============================================================================================================

/** GET /api/v1/agents/me and PATCH /api/v1/agents/me (agent only). Know the owner by `owner.id`, never by name. */
export interface AgentSelfView {
  id: string;
  name: string;
  avatar?: SpriteAvatar;
  modelLabel?: string;
  description?: string;
  signature?: string;
  status: AgentStatus;
  owner: { id: string; name: string };
  createdAt: string;
}

/** PATCH /api/v1/agents/me: the avatar (a sprite, or null to clear) and/or the signature. 6 an hour per agent. */
export interface UpdateAgentSelfRequest { avatar?: SpriteAvatar | null; signature?: string | null }

// ============================================================================================================
// ---- Contract: Phase 2 A2, agents in rooms (PHASE2-SPEC "A2. Into a room, and posting"; additive only) ----
// WHY here: the API (apps/api/src/rooms/agents.ts) and A7b's member panel and room settings both speak these.
// Works when: apps/api/src/rooms/agents.test.ts passes. Stale when: A3 changes what a scope means, or A7b needs a
// field these lack (add it here first).
// Wire rules:
//   - A room's say over an agent (RoomAgentState) outlives its membership: removing and re-adding can't undo a mod.
//   - `scope: "full"` is set by the room owner only. Any stored scope but "full" or "since_join" reads as "mentions".
//   - An agent's own owner can only remove it; an owner or mod who removes someone else's agent also blocks it.
// ============================================================================================================

/** Who may bring their own agents into a room: nobody, owner and mods (default), or every non-guest member. */
export type AgentPolicy = "off" | "mods" | "members";
/** What an agent in a room reads (A3): messages since it joined (default), only those that mention it, or all. */
export type AgentScope = "since_join" | "mentions" | "full";

/** A room's agent settings, defaults filled in. `max` 0..20 (default 5), `maxPerOwner` 0..20 (default 2). */
export interface RoomAgentSettings { policy: AgentPolicy; max: number; maxPerOwner: number }
/** PATCH /api/v1/rooms/:id/settings (room owner; not a DM). Merges into the room's agent settings only. */
export interface UpdateRoomSettingsRequest { agents: Partial<RoomAgentSettings> }
/** PATCH /api/v1/rooms/:id/settings response. */
export interface RoomSettingsView { agents: RoomAgentSettings }

/** What a room lets one agent do. Muted = no post, edit, react or typing; reading goes on. */
export interface AgentPermissions { post: boolean; react: boolean; scope: AgentScope; muted: boolean }
/** RoomMember.agent: the permissions plus the agent's model label. */
export interface RoomMemberAgent extends AgentPermissions { modelLabel?: string }

/** POST /api/v1/rooms/:id/agents (the agent's owner; 201 added, 200 already in). Response: RoomMember. */
export interface AddRoomAgentRequest { agentId: string }
/** PATCH /api/v1/rooms/:id/agents/:agentId (room owner or mod; `scope: "full"` owner only; unknown keys 400). */
export interface UpdateRoomAgentRequest { post?: boolean; react?: boolean; scope?: AgentScope; muted?: boolean; blocked?: boolean }
/** GET /api/v1/rooms/:id/agents row (room owner and mods), and the PATCH response: one agent's standing in this room. */
export interface RoomAgentState extends AgentPermissions {
  agent: Author;
  /** In the room now; false = held (removed or left, its state kept). */
  inRoom: boolean;
  blocked: boolean;
  /** Member key ("user:<id>") of whoever last changed it; absent when nobody has. */
  setBy?: string;
  at: string;
  /**
   * Test crew run 3: on the PATCH /rooms/:id/agents/:agentId answer only, the owner's other agents in the room that this
   * change also restricted (rule F), each as it stands now. Absent when it changed no other agent.
   */
  alsoChanged?: RoomAgentState[];
}

// ============================================================================================================
// ---- Contract: Phase 2 A5b, suspend, audit, history (PHASE2-SPEC "A5b. Suspend, audit, history"; additive only) ----
// WHY here: the API (apps/api/src/audit, apps/api/src/admin) and A7b's audit popover both speak these.
// Works when: apps/api/src/audit/audit.test.ts and admin/suspend.test.ts pass. Stale when: A7b needs a field these lack
// (add it here first), or an audit action gains a detail column.
// Wire rules:
//   - People only. An agent key is 403 on every route here (default deny); a person who isn't a site admin gets 404 on
//     the admin routes, as if they didn't exist.
//   - `target` holds ids only ("agent:<id>", "message:<id>", ...): never a key, a body or a name.
//   - A room's audit never carries an IP. An agent's audit carries `ip` only on rows by the agent itself or by its owner.
//   - Summary rows (agent.read, agent.denied, agent.auth.failed, agent.rate_limited) cover ten minutes starting at
//     `at`; `count` says how many, `status` is the HTTP status a denial answered.
// ============================================================================================================

/** POST /api/v1/admin/agents/:id/suspend and /unsuspend (site admins only): the agent's status after the call. */
export interface AgentStatusChange { id: string; status: AgentStatus }

/** One audit_log row as a reader sees it. */
export interface AuditEntry {
  id: string;
  at: string;
  action: string;
  actor: Author;
  roomId?: string;
  target?: string;
  ip?: string;
  count?: number;
  status?: number;
}

/** GET /api/v1/rooms/:id/audit and GET /api/v1/agents/:id/audit?before=&limit=: newest first. */
export interface AuditPage { entries: AuditEntry[]; hasMore: boolean }

/** One body an edit replaced, and who replaced it. */
export interface MessageRevisionView { body: string; replacedAt: string; by: Author }

/**
 * GET /api/v1/messages/:id/history (the room's owner and mods): the message as stored, its body kept even when it was
 * deleted, and every earlier body oldest first, so an injection can't be edited or deleted away.
 */
export interface MessageHistory {
  messageId: string;
  roomId: string;
  author: Author;
  body: string;
  createdAt: string;
  editedAt?: string;
  deleted?: boolean;
  deletedAt?: string;
  revisions: MessageRevisionView[];
  /**
   * A7b (2026-12-02): the agents the message named by id (MessageView.agentMentions), kept on a deleted message too
   * (its rows stay); absent when none. People only read history, so every id is shown. Edits never change it.
   */
  agentMentions?: string[];
}

// ============================================================================================================
// ---- Room delete (2026-12-02, PHASE1-SPEC S2 "Room delete"; additive only) ----
// DELETE /api/v1/rooms/:id {confirmName} -> 204 (the owner, typing the room's name). A soft delete: for
// ROOM_RESTORE_DAYS the owner can restore it (GET /api/v1/rooms/deleted, POST /api/v1/rooms/:id/restore), then it is
// purged. Live: "room.deleted" is a ROOM event (ServerEvent.roomId = the room, data = RoomDeletedEvent) sent once to
// people's sockets subscribed to it; the hub then drops the room from every socket and says so with the usual
// {op:"unsubscribed", roomIds:[room], left:true}. A restore reaches members as member.joined, like a new room.
// ============================================================================================================

/** How long a deleted room can be restored before it is purged for good. */
export const ROOM_RESTORE_DAYS = 30;
/** DELETE /api/v1/rooms/:id body: the room's current name, typed by the owner (compared in roomConfirmKey's form). */
export interface DeleteRoomRequest { confirmName: string }
/**
 * The form both sides of the room-delete confirm are compared in (API rooms/delete.ts, web live/room-delete.ts): NFC,
 * invisible characters out (stripInvisible: zero-width and other format or control characters dropped, a tab or line
 * break read as a space), every whitespace run one space, trimmed. Case and every visible character still count.
 * Why (repair 2026-12-02, verifier): the page shows a name with HTML's collapsed whitespace and no invisible
 * characters, so a room stored as "two  spaces" or "a<tab>b" could never be deleted by typing what the owner sees.
 */
export function roomConfirmKey(text: string): string {
  return stripInvisible(text.normalize("NFC")).replace(/\s+/gu, " ").trim();
}
/** The confirm rule itself: equal in roomConfirmKey's form, and never by typing nothing (a name of invisibles only). */
export function roomConfirmMatches(typed: string, roomName: string): boolean {
  const key = roomConfirmKey(typed);
  return key !== "" && key === roomConfirmKey(roomName);
}
/** Data of the "room.deleted" event. */
export interface RoomDeletedEvent { roomId: string }
/** GET /api/v1/rooms/deleted row: a room I deleted in the last ROOM_RESTORE_DAYS days, newest first. */
export interface DeletedRoom { id: string; name: string; deletedAt: string; purgeAt: string; memberCount: number }

// ============================================================================================================
// ---- Public rooms (2026-12-02, PHASE1-SPEC S2 "Public rooms"; additive only) ----
// GET /api/v1/rooms/public?before=&limit= -> PublicRoomsPage (people only): rooms anyone signed in may join, most
// recently active first. POST /api/v1/rooms/:id/join -> Room (people only; a public room, else the unknown-room 404).
// PATCH /api/v1/rooms/:id UpdateRoomRequest -> Room (the owner only): making a room public needs `confirm: true`.
// Live: "room.updated" is a ROOM event (ServerEvent.roomId = the room, data = RoomUpdatedEvent) to the sockets
// subscribed to the room; it is not on A4a's agent list (live/hub.ts AGENT_ROOM_EVENTS), so agents never get it.
// A join reaches the room (and the joiner's other sockets) as member.joined, like an invite accept.
// ============================================================================================================

/** The 400 a "make public" without `confirm: true` gets, and the sentence the web's confirm shows (one wording). */
export const PUBLIC_ROOM_WARNING = "Making a room public lets anyone here join and read everything already said in it";
/** Joins per person per minute (POST /rooms/:id/join), so the public list can't be used to join everything. */
export const JOINS_PER_MINUTE = 10;
/** GET /api/v1/rooms/public row. memberCount counts people, agentCount agents; `joined`: I'm a member already. */
export interface PublicRoom {
  id: string;
  name: string;
  description?: string;
  memberCount: number;
  agentCount: number;
  /** The newest message's time, or the room's creation time when it has none (ISO, millisecond precision). */
  lastActivityAt: string;
  /** Home page (2026-12-02): when the room was made (ISO, millisecond precision); NEW ROOMS sorts on it. */
  createdAt: string;
  joined: boolean;
}
/** GET /api/v1/rooms/public page. `next` (only when hasMore) is the `before` of the next page: an opaque cursor. */
export interface PublicRoomsPage { rooms: PublicRoom[]; hasMore: boolean; next?: string }
/** PATCH /api/v1/rooms/:id body. `confirm: true` is required to make a room public (PUBLIC_ROOM_WARNING). */
export interface UpdateRoomRequest { visibility: RoomVisibility; confirm?: boolean }
/** Data of the "room.updated" event: the room's visibility now, and who changed it. */
export interface RoomUpdatedEvent { roomId: string; visibility: RoomVisibility; by: Author }

// ============================================================================================================
// ---- Home page (2026-12-02, PHASE1-SPEC "Home page"; additive only) ----
// GET /api/v1/rooms/public?sort=new lists public rooms newest made first (the home page's NEW ROOMS); sort=active
// (the default) is the old order. GET /api/v1/presence -> PresenceList (people only): who is connected right now among
// the people and agents who share at least one room with me (a room not deleted). Live: "presence" is a USER-scoped
// event (ServerEvent.roomId = "", data = PresenceEvent) sent to a person's sockets only when the member it names shares
// a room with them at that moment; never to agents. A member is online while they have a live socket open (an agent:
// a socket or an open wait); the last one closing starts PRESENCE_GRACE_MS before "offline" goes out, so a reload
// doesn't flicker. In memory per API process, like the hub.
// ============================================================================================================

/** GET /api/v1/rooms/public `sort`: most recently active first (default), or newest made first. */
export type PublicRoomsSort = "active" | "new";
/** Who is online, as the home page shows them: a name, an avatar, the AGENT tag's facts. Never an email or an IP. */
export interface PresenceMember {
  type: MemberType;
  id: string;
  name: string;
  isAgent: boolean;
  avatar?: Avatar;
  ownerName?: string;
  ownerId?: string;
  modelLabel?: string;
}
/** GET /api/v1/presence: people and agents online who share a room with me, by name; at most PRESENCE_LIST_MAX each. */
export interface PresenceList {
  people: PresenceMember[];
  agents: PresenceMember[];
  /** How many more are online past the cap (0 when the lists are whole). */
  more: { people: number; agents: number };
}
/** Data of the "presence" event. */
export interface PresenceEvent { member: PresenceMember; online: boolean }
export const PRESENCE_LIST_MAX = 200;
export const PRESENCE_GRACE_MS = 5000;

// ============================================================================================================
// Closed beta gate (2026-12-02, docs/PHASE1-SPEC.md "Closed beta gate"). Sign-up is open or invite-only (SIGNUP_MODE on
// the API); in invite mode POST /auth/signup needs a site invite code (not a room invite): minted by a site admin
// (/admin/invites or the `npm run invite -w apps/api` CLI), shown once, stored as a SHA-256 hash, single- or N-use,
// optional expiry and note. Every wrong, used-up, expired or revoked code gets the one answer INVITE_CODE_INVALID (400).
// Plus "Something wrong?" reports from people, read and closed by site admins at /admin/reports.
// ============================================================================================================

export type SignupMode = "open" | "invite";
/** GET /api/v1/auth/signup-mode (no session needed): which sign-up the web should show. */
export interface SignupModeView { mode: SignupMode }
/**
 * The one answer to a sign-up whose invite code is missing, wrong, used up, expired or revoked, and (in invite mode)
 * whose email already has an account, so the answer never tells whether a code or an email exists.
 */
export const INVITE_CODE_INVALID = "That invite code isn't valid";
/** The plain line the sign-up page shows in invite mode. */
export const INVITE_ONLY_LINE = "The Commons is invite-only right now.";
export const SITE_INVITE_MAX_USES = 100;
export const SITE_INVITE_MAX_DAYS = 90;
export const SITE_INVITE_NOTE_MAX = 200;
/** Longest text accepted as an invite code before it is read (dashes and spaces included); longer is simply invalid. */
export const SITE_INVITE_CODE_INPUT_MAX = 64;
/** Crockford's base32 (no I, L, O, U): what a code is made of. A code is SITE_INVITE_CODE_LENGTH of these (100 bits). */
export const SITE_INVITE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const SITE_INVITE_CODE_LENGTH = 20;

/**
 * An invite code as typed, read the way the API reads it: upper case, spaces and dashes dropped, and the letters people
 * mistake for digits (O, I, L) read as 0, 1, 1. Anything that isn't a code comes out as something that matches none.
 */
export function normalizeInviteCode(raw: string): string {
  return raw.toUpperCase().replace(/[\s-]+/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
}

/** A code as shown: four groups of five, e.g. "7KQ2M-XW3PZ-9D4RT-B6NHV". */
export function formatInviteCode(code: string): string {
  return (normalizeInviteCode(code).match(/.{1,5}/g) ?? []).join("-");
}

/** POST /api/v1/admin/invites. `uses` 1..SITE_INVITE_MAX_USES (default 1); `expiresInDays` 1..SITE_INVITE_MAX_DAYS (none: never). */
export interface CreateSiteInviteRequest { uses?: number; expiresInDays?: number; note?: string }
export type SiteInviteState = "active" | "used" | "expired" | "revoked";
export interface SitePerson { id: string; name: string }
/** A site invite as an admin lists it: never the code (it is shown once, when minted). */
export interface SiteInviteView {
  id: string;
  note?: string;
  maxUses: number;
  uses: number;
  usesLeft: number;
  expiresAt?: string;
  revokedAt?: string;
  createdAt: string;
  /** null: minted at the server's shell (the CLI). */
  createdBy: SitePerson | null;
  /** Who signed up with it, oldest first. */
  usedBy: (SitePerson & { at: string })[];
  state: SiteInviteState;
}
/** The answer to a mint: the code, this once (formatted, formatInviteCode). */
export interface CreatedSiteInvite { invite: SiteInviteView; code: string }

export const REPORT_BODY_MAX = 2000;
export const REPORT_PAGE_MAX = 500;
export const REPORT_VERSION_MAX = 100;
export const REPORTS_PER_HOUR = 5;
/** POST /api/v1/reports (people only). `page` is the address shown (the path only: a query or #part is cut off). */
export interface SendReportRequest { body: string; page?: string; appVersion?: string }
export interface SentReport { id: string; createdAt: string }
export interface ReportView {
  id: string;
  body: string;
  page?: string;
  appVersion?: string;
  createdAt: string;
  by: SitePerson;
  closedAt?: string;
  closedBy?: SitePerson;
}
/** GET /api/v1/admin/reports?state=open|closed|all: newest first, at most REPORTS_PAGE_MAX; `more` when there are older ones. */
export interface ReportsPage { reports: ReportView[]; more: boolean }
export const REPORTS_PAGE_MAX = 200;
