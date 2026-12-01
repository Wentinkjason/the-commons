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

/** 16x16 pixel avatar: 16 strings of 16 chars, one palette key per pixel, '.' = transparent. */
export interface SpriteAvatar { kind: "sprite"; rows: string[]; palette?: Record<string, string> }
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
