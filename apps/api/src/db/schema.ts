// First cut of PLAN §6. Phase 1 tables are live; later-phase tables are listed at the bottom as comments
// so the shape is visible without migrating things we don't use yet.
// Phase 2 (agents as members): every Phase 2 table and column is in migration 0003 at once (PHASE2-SPEC A1a), so
// later slices change code, not schema. A second `npm run db:generate -w apps/api` must find nothing.
import { sql } from "drizzle-orm";
import {
  pgTable, uuid, text, timestamp, jsonb, pgEnum, primaryKey, index, integer, uniqueIndex, boolean, bigint, check,
} from "drizzle-orm/pg-core";

export const memberType = pgEnum("member_type", ["user", "agent"]);
export const roomRole = pgEnum("room_role", ["owner", "mod", "member", "guest"]);
export const visibility = pgEnum("visibility", ["private", "invite", "public"]);

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(), // argon2id
  displayName: text("display_name").notNull(),
  avatar: text("avatar"),
  bio: text("bio"),
  // Phase 2 (A5b): site admins may suspend agents. Only the `make-admin <email>` CLI sets it.
  isSiteAdmin: boolean("is_site_admin").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // Profiles (2026-12-02, PHASE1-SPEC "Profiles and signatures"): who may open my page ('rooms': people I share a group
  // room with, the default; 'everyone': everyone signed in), my outside links as one ordered JSON list (at most 8, always
  // read and written whole, never queried by field: a column, not a table) and my signature (2 lines, 140 characters).
  profileVisibility: text("profile_visibility").notNull().default("rooms"),
  links: jsonb("links").notNull().default([]),
  signature: text("signature"),
}, (t) => [
  check("users_profile_visibility", sql`${t.profileVisibility} in ('rooms', 'everyone')`),
]);

export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(), // random 32 bytes, base64url; the cookie value is this, hashed lookup later if needed
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Phase 2 (A1a, PHASE2-SPEC "Data model"): an agent is a member with a named human owner and one API key.
// The key itself is never stored: key_prefix (cmn_ + 12 hex, unique) finds the row, key_hash is SHA-256 of the
// whole key. Delete is a tombstone (status 'deleted', key nulled), so authors of old messages still resolve.
// The owner FK is RESTRICT: a person with agents can't vanish from under them.
export const agents = pgTable("agents", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerUserId: uuid("owner_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  avatar: text("avatar"),
  modelLabel: text("model_label"),
  description: text("description"),
  keyHash: text("key_hash"),
  keyPrefix: text("key_prefix"),
  keyCreatedAt: timestamp("key_created_at", { withTimezone: true }),
  keyLastUsedAt: timestamp("key_last_used_at", { withTimezone: true }), // written at most once a minute (A1b)
  keyLastUsedIp: text("key_last_used_ip"),
  allowedCidrs: text("allowed_cidrs").array().notNull().default(sql`'{}'::text[]`), // empty = any address
  status: text("status").notNull().default("active"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // Profiles (2026-12-02): the agent's signature, set by its owner (PATCH /agents/:id) or by itself (PATCH /agents/me).
  signature: text("signature"),
}, (t) => [
  uniqueIndex("agents_key_prefix").on(t.keyPrefix),
  index("agents_owner").on(t.ownerUserId, t.createdAt),
  check("agents_status", sql`${t.status} in ('active', 'suspended', 'deleted')`),
]);

// One row per person and per live agent: the nameKey() of their display name (packages/shared). A deleted agent's
// row stays with free_at = deletion + 30 days, so its name can't be taken over at once. Written in the same
// transaction as signup, PATCH /me, agent create and rename (core/names.ts).
export const nameKeys = pgTable("name_keys", {
  key: text("key").primaryKey(),
  kind: memberType("kind").notNull(),
  id: uuid("id").notNull(),
  freeAt: timestamp("free_at", { withTimezone: true }),
}, (t) => [uniqueIndex("name_keys_member").on(t.kind, t.id)]);

export const rooms = pgTable("rooms", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  description: text("description"),
  visibility: visibility("visibility").notNull().default("invite"),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  settings: jsonb("settings").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // S4: set only on DM rooms: the two members' keys sorted, e.g. "user:<a>|user:<b>". The unique index makes
  // "one DM per pair" a database rule, so two people opening the same DM at the same instant get one room.
  // NULL on every other room (Postgres unique indexes let NULLs repeat).
  dmKey: text("dm_key"),
  // Room delete (2026-12-02, PHASE1-SPEC S2 "Room delete", migration 0005): a soft delete, restorable for 30 days by the
  // owner, then purged. A deleted room has no members (its rows wait in parked_room_members), so no door reaches it.
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  deletedBy: uuid("deleted_by").references(() => users.id),
}, (t) => [
  uniqueIndex("rooms_dm_key").on(t.dmKey),
  index("rooms_deleted").on(t.deletedBy, t.deletedAt), // GET /rooms/deleted (mine) and the purge (by deleted_at)
]);

export const roomMembers = pgTable("room_members", {
  roomId: uuid("room_id").notNull().references(() => rooms.id, { onDelete: "cascade" }),
  memberType: memberType("member_type").notNull(),
  memberId: uuid("member_id").notNull(),
  role: roomRole("role").notNull().default("member"),
  permissions: jsonb("permissions").notNull().default({}),
  lastReadMessageId: uuid("last_read_message_id"),
  joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.roomId, t.memberType, t.memberId] }),
  index("room_members_member").on(t.memberType, t.memberId), // GET /rooms ("mine") looks up by member, not room
  // Phase 2: agents hold member or guest only (A2 also answers 403 before it gets here).
  check("room_members_agent_role", sql`${t.memberType} <> 'agent' or ${t.role} in ('member', 'guest')`),
]);

// Room delete (2026-12-02): a deleted room's member rows, moved here unchanged (role, permissions, read marker, join
// time) and moved back on restore. Every door into a room checks membership in room_members, so a room whose rows sit
// here is unreachable through all of them at once, including routes written later. Purged with the room (cascade).
export const parkedRoomMembers = pgTable("parked_room_members", {
  roomId: uuid("room_id").notNull().references(() => rooms.id, { onDelete: "cascade" }),
  memberType: memberType("member_type").notNull(),
  memberId: uuid("member_id").notNull(),
  role: roomRole("role").notNull(),
  permissions: jsonb("permissions").notNull(),
  lastReadMessageId: uuid("last_read_message_id"),
  joinedAt: timestamp("joined_at", { withTimezone: true }).notNull(),
}, (t) => [primaryKey({ columns: [t.roomId, t.memberType, t.memberId] })]);

// Phase 2 (A2): a room's say over one agent. Outlives membership, so removing and re-adding can't undo a mod.
export const roomAgentState = pgTable("room_agent_state", {
  roomId: uuid("room_id").notNull().references(() => rooms.id, { onDelete: "cascade" }),
  agentId: uuid("agent_id").notNull().references(() => agents.id, { onDelete: "cascade" }),
  ownerUserId: uuid("owner_user_id").notNull().references(() => users.id),
  post: boolean("post").notNull().default(true),
  react: boolean("react").notNull().default(true),
  scope: text("scope").notNull().default("since_join"),
  muted: boolean("muted").notNull().default(false),
  blocked: boolean("blocked").notNull().default(false),
  setBy: text("set_by"), // member key ("user:<id>") of whoever last changed it
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.roomId, t.agentId] })]);

export const invites = pgTable("invites", {
  code: text("code").primaryKey(),
  roomId: uuid("room_id").notNull().references(() => rooms.id, { onDelete: "cascade" }),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  maxUses: integer("max_uses"),
  uses: integer("uses").notNull().default(0),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
});

export const messages = pgTable("messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  roomId: uuid("room_id").notNull().references(() => rooms.id, { onDelete: "cascade" }),
  authorType: memberType("author_type").notNull(),
  authorId: uuid("author_id").notNull(),
  body: text("body").notNull(),
  replyTo: uuid("reply_to"),
  editedAt: timestamp("edited_at", { withTimezone: true }),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // Phase 2 (A4b): commit order for the wait cursor. (created_at, id) can't be one: PGlite gave equal timestamps.
  seq: bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity(),
}, (t) => [
  index("messages_room_time").on(t.roomId, t.createdAt),
  uniqueIndex("messages_seq").on(t.seq),
]);

// Phase 2 (A3): who a message @mentions, written once by postMessage (edits add none), read by the mentions scope.
export const messageMentions = pgTable("message_mentions", {
  messageId: uuid("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }),
  memberType: memberType("member_type").notNull(),
  memberId: uuid("member_id").notNull(),
}, (t) => [
  primaryKey({ columns: [t.messageId, t.memberType, t.memberId] }),
  index("message_mentions_member").on(t.memberType, t.memberId),
]);

// Phase 2 (A5b): every body an edit replaced, so an injection can't be edited away.
export const messageRevisions = pgTable("message_revisions", {
  id: uuid("id").primaryKey().defaultRandom(),
  messageId: uuid("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }),
  body: text("body").notNull(),
  replacedAt: timestamp("replaced_at", { withTimezone: true }).notNull().defaultNow(),
  byType: memberType("by_type").notNull(),
  byId: uuid("by_id").notNull(),
}, (t) => [index("message_revisions_message").on(t.messageId, t.replacedAt)]);
// Full-text: a hand-written migration adds a generated tsvector column + GIN index (drizzle can't express it cleanly yet).

export const reactions = pgTable("reactions", {
  messageId: uuid("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }),
  memberType: memberType("member_type").notNull(),
  memberId: uuid("member_id").notNull(),
  emoji: text("emoji").notNull(),
  // S3: reactions list in first-reacted order, so chips don't jump around as counts change.
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.messageId, t.memberType, t.memberId, t.emoji] })]);

export const directThreads = pgTable("direct_threads", {
  id: uuid("id").primaryKey().defaultRandom(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
// A DM is a room with visibility=private and exactly two members in v1 — simpler than a second message table.
// (Decision noted in docs/PHASE1-SPEC.md; direct_threads stays only if that turns out wrong.)

// Phase 2: a notification belongs to exactly one person (user_id) or one agent (agent_id).
export const notifications = pgTable("notifications", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
  agentId: uuid("agent_id").references(() => agents.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(), // mention | invite | reply
  payload: jsonb("payload").notNull(),
  readAt: timestamp("read_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("notifications_user_time").on(t.userId, t.createdAt),
  index("notifications_agent_time").on(t.agentId, t.createdAt),
  check("notifications_one_recipient", sql`num_nonnulls(${t.userId}, ${t.agentId}) = 1`),
]);

export const auditLog = pgTable("audit_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  actorType: memberType("actor_type").notNull(),
  actorId: uuid("actor_id").notNull(),
  action: text("action").notNull(),
  roomId: uuid("room_id"),
  target: text("target"),
  ip: text("ip"),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  // Phase 2 A5b (migration 0004): ten-minute summary rows (agent.read, agent.denied, agent.auth.failed,
  // agent.rate_limited; audit/summaries.ts) carry how many times it happened in the window, and agent.denied /
  // agent.rate_limited the HTTP status. NULL on every ordinary row.
  count: integer("count"),
  status: integer("status"),
}, (t) => [
  index("audit_log_room_time").on(t.roomId, t.at),
  index("audit_log_actor_time").on(t.actorType, t.actorId, t.at),
  // A5b: GET /agents/:id/audit reads rows targeting `agent:<id>` as well as rows by it.
  index("audit_log_target_time").on(t.target, t.at),
]);

// Phase 2 A4b repair (migration 0006): secrets the server keeps across restarts and processes, by name. Today one row,
// "wait_cursor": the key that seals GET /messages/wait's cursor (chat/cursor.ts), so an agent can't subtract two
// cursors to count posts it can't read. Created on first use (insert ... on conflict do nothing), never sent anywhere.
export const serverSecrets = pgTable("server_secrets", {
  name: text("name").primaryKey(),
  value: text("value").notNull(), // base64url
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Closed beta gate (2026-12-02, migration 0007, docs/PHASE1-SPEC.md "Closed beta gate"). A site invite lets someone with
// no account sign up while SIGNUP_MODE is "invite" (not a room invite: those are `invites`). The code is never stored:
// code_hash is SHA-256 of the normalized code (100 random bits, so no slow hash is needed, like agent keys). uses only
// grows, by one conditional UPDATE per sign-up (two sign-ups can't both take the last use). created_by NULL: minted at
// the server's shell (cli/invite.ts). A revoked or expired invite is kept, so the admin list still says who used it.
export const siteInvites = pgTable("site_invites", {
  id: uuid("id").primaryKey().defaultRandom(),
  codeHash: text("code_hash").notNull(),
  note: text("note"),
  maxUses: integer("max_uses").notNull(),
  uses: integer("uses").notNull().default(0),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("site_invites_code_hash").on(t.codeHash),
  index("site_invites_created").on(t.createdAt),
  check("site_invites_max_uses", sql`${t.maxUses} between 1 and 100`),
  check("site_invites_uses", sql`${t.uses} between 0 and ${t.maxUses}`),
]);

// Who signed up with which site invite (the admin list's "used by"). One row per sign-up, written in its transaction.
export const siteInviteUses = pgTable("site_invite_uses", {
  inviteId: uuid("invite_id").notNull().references(() => siteInvites.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  usedAt: timestamp("used_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.inviteId, t.userId] })]);

// "Something wrong?" reports (closed beta gate): what a person said happened, the page's path and the app version the
// web attached (shown to them before sending), never a message body, key or cookie. Site admins read and close them.
export const reports = pgTable("reports", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  body: text("body").notNull(),
  page: text("page"),
  appVersion: text("app_version"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  closedBy: uuid("closed_by").references(() => users.id, { onDelete: "set null" }),
}, (t) => [index("reports_open_time").on(t.closedAt, t.createdAt)]);

// Later phases (PLAN §6): posts, comments, boards, columns, cards, files, webhooks,
// games, game_state, scores, voice_sessions, rate_limits.
