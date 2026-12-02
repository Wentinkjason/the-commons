// First cut of PLAN §6. Phase 1 tables are live; later-phase tables are listed at the bottom as comments
// so the shape is visible without migrating things we don't use yet.
import {
  pgTable, uuid, text, timestamp, jsonb, pgEnum, primaryKey, index, integer, uniqueIndex,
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
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(), // random 32 bytes, base64url; the cookie value is this, hashed lookup later if needed
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Phase 2 fills these in, but the table exists now so room_members can point at agents from day one.
export const agents = pgTable("agents", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerUserId: uuid("owner_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  avatar: text("avatar"),
  modelLabel: text("model_label"),
  description: text("description"),
  keyHash: text("key_hash"),
  keyPrefix: text("key_prefix"),
  status: text("status").notNull().default("active"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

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
}, (t) => [uniqueIndex("rooms_dm_key").on(t.dmKey)]);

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
]);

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
}, (t) => [index("messages_room_time").on(t.roomId, t.createdAt)]);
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

export const notifications = pgTable("notifications", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(), // mention | invite | reply
  payload: jsonb("payload").notNull(),
  readAt: timestamp("read_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const auditLog = pgTable("audit_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  actorType: memberType("actor_type").notNull(),
  actorId: uuid("actor_id").notNull(),
  action: text("action").notNull(),
  roomId: uuid("room_id"),
  target: text("target"),
  ip: text("ip"),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
});

// Later phases (PLAN §6): posts, comments, boards, columns, cards, files, webhooks,
// games, game_state, scores, voice_sessions, rate_limits.
