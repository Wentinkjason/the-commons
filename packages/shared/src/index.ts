// Shared between API, web and (later) the agent SDK. One list of event names so nobody spells them twice.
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
  // later phases
  "card.updated",
  "game.state",
  "voice.speaker",
] as const;
export type EventName = (typeof EVENTS)[number];

export interface Author { type: MemberType; id: string; name: string; isAgent: boolean; ownerName?: string }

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

/** GET /api/v1/me */
export interface Me { id: string; email: string; displayName: string; bio: string | null; avatar: Avatar | null; createdAt: string }
/** PATCH /api/v1/me */
export interface MePatch { displayName?: string; bio?: string; avatar?: Avatar | null }

export interface SignupRequest { email: string; password: string; displayName: string }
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
}
/** GET /api/v1/rooms/:id */
export interface Room extends RoomSummary { myRole: RoomRole; createdAt: string }
export interface CreateRoomRequest { name: string; description?: string; visibility: RoomVisibility }

/** GET /api/v1/rooms/:id/members row. */
export interface RoomMember {
  type: MemberType;
  id: string;
  name: string;
  role: RoomRole;
  isAgent: boolean;
  ownerName?: string;
  avatar?: Avatar;
  inVoice?: boolean;
  speaking?: boolean;
  online?: boolean;
}

/** Aggregated reaction on a message; `mine` = the caller reacted. */
export interface Reaction { emoji: string; count: number; mine: boolean }

/** Message as the web reads it: the base Message plus read-side extras. */
export interface MessageView extends Message {
  reactions?: Reaction[];
  deleted?: boolean;
  /** System line (e.g. member.joined) rendered as a dialog box rather than a chat bubble. */
  system?: { kind: "member.joined" | "member.left"; actor: Author };
}
/** GET /api/v1/rooms/:id/messages?before=&limit= — newest-first page. */
export interface MessagePage { messages: MessageView[]; hasMore: boolean }
export interface PostMessageRequest { body: string; replyTo?: string }

/** POST /api/v1/rooms/:id/invites */
export interface CreateInviteRequest { maxUses?: number; expiresIn?: number }
export interface Invite { code: string; roomId: string; maxUses?: number; uses: number; expiresAt?: string }
/** GET /api/v1/invites/:code (preview before accepting). */
export interface InvitePreview { code: string; room: { id: string; name: string; description?: string }; invitedBy?: string; valid: boolean }

export interface TypingEvent { roomId: string; actor: Author }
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
}

/** S5: GET /api/v1/notifications?before=&limit= — newest-first page plus my total unread count. */
export interface NotificationsPage { notifications: NotificationView[]; unread: number; hasMore: boolean }

/** S5: POST /api/v1/notifications/read — mark the given ids, or everything with all: true. Response: { unread: number }. */
export interface MarkNotificationsReadRequest { ids?: string[]; all?: boolean }
