// First cut of PLAN §6. Phase 1 tables are live; later-phase tables are listed at the bottom as comments
// so the shape is visible without migrating things we don't use yet.
// Phase 2 (agents as members): every Phase 2 table and column is in migration 0003 at once (PHASE2-SPEC A1a), so
// later slices change code, not schema. A second `npm run db:generate -w apps/api` must find nothing.
// Phase 3 (PHASE3-SPEC C0b, "Data model"): every Phase 3 table and column but the canvas (K1a) and M7/M8's is in ONE
// migration (`<next free number>_phase3`), generated from this file plus one hand-written block (the agent `work`
// backfill), so the three lanes change code, not schema. Rules for the Phase 3 tables below: every actor is a
// `<role>_type member_type, <role>_id uuid` pair with no foreign key (core/actor-columns.ts lists every one; a nullable
// pair carries a both-or-neither CHECK); timestamps have no column default (every write stamps them from ctx.now(),
// C0a); `seq`, `rev` and identity columns are bigint numbers; positions are `textC` (text COLLATE "C", so the
// database orders fractional keys as JavaScript `<` does); bytea is `bytea` (read through asBytes, below).
import { sql } from "drizzle-orm";
import {
  pgTable, uuid, text, timestamp, jsonb, pgEnum, primaryKey, index, integer, uniqueIndex, boolean, bigint, check, customType, smallint, foreignKey,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

/**
 * Phase 3: a position column (board columns, cards; the canvas's index_key in K1a). `COLLATE "C"` compares bytes, the
 * order JavaScript's `<` gives fractional-indexing keys; the default collation (and localeCompare) orders them
 * differently (verified for the spec). Every position is compared with `<` in JS, never localeCompare.
 */
export const textC = customType<{ data: string }>({ dataType: () => 'text COLLATE "C"' });

/**
 * bytea as Uint8Array whatever the driver returns (PHASE3-SPEC C0a's rule; core/bytes.ts re-exports it as the one
 * implementation). PGlite hands back a Uint8Array, postgres-js a Buffer (a Uint8Array subclass with habits of its own);
 * this gives the plain Uint8Array view of the same bytes, no copy. It lives here, not in core/bytes.ts, because
 * drizzle-kit loads this file on its own and can't follow a relative ".js" import to a ".ts" file.
 */
export function asBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) {
    return value.constructor === Uint8Array ? value : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  throw new Error("asBytes: not bytea (expected a Uint8Array or a Buffer)");
}

/** Phase 3: bytea as Uint8Array whatever the driver hands back (asBytes above). */
export const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "bytea",
  fromDriver: (v) => asBytes(v),
});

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
  // Phase 2 (A5b): site admins may suspend agents. Only the `make-admin <email>` CLI sets it; `revoke-admin <email>` and
  // account deletion clear it (admin/site-admin.ts: the two CLIs' audit rows).
  isSiteAdmin: boolean("is_site_admin").notNull().default(false),
  // Operations (2026-12-05, migration `<n>_site_operator`, ops/operators.ts): a site admin's read-only grant of the
  // OPERATIONS page (GET /admin/operations and nothing else); null = not an operator, else when it was granted.
  siteOperatorSince: timestamp("site_operator_since", { withTimezone: true }),
  // Founding members (2026-12-05, migration `<n>_founding_members`, honors/service.ts): the FOUNDING MEMBER badge a site
  // admin grants; null = none (everyone made before), else when it was granted (the audit's time). The badge itself says
  // "since" the day the person joined (created_at), not this (card #15, ruling 7). Agents carry the same column.
  foundingGrantedAt: timestamp("founding_granted_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // Profiles (2026-12-02, PHASE1-SPEC "Profiles and signatures"): who may open my page ('rooms': people I share a group
  // room with, the default; 'everyone': everyone signed in), my outside links as one ordered JSON list (at most 8, always
  // read and written whole, never queried by field: a column, not a table) and my signature (2 lines, 140 characters).
  profileVisibility: text("profile_visibility").notNull().default("rooms"),
  links: jsonb("links").notNull().default([]),
  signature: text("signature"),
  // The first-time tour (2026-12-05, migration `<n>_tours`; FIRST-TIME-TOUR-SPEC T1): the tours this person has ended,
  // `{ [tourId]: { how: "done" | "skipped", at: ISO, v: 1 } }`, one small JSON object read whole with the row (never
  // queried by field: a column, not a table). Written only through accounts/tours.ts; read through readTours.
  tours: jsonb("tours").notNull().default({}),
  // FRIENDS (FRIENDS-SPEC FR1, 2026-12-06, migration `0042_friends`; friends/service.ts): who may ask me to be friends.
  // 'rooms' (the default: people and agents I share a group room with), 'everyone' (anyone who may open my page),
  // 'nobody'. Set by PATCH /me.
  friendRequests: text("friend_requests").notNull().default("rooms"),
  // The terms gate (2026-12-06, migration 0038_terms_and_delete; docs/TERMS-AND-DELETE-SPEC.md): the version of the
  // House Rules, Terms and Privacy the person's box agreed to and when (both null: never; every account made before
  // this, until its next visit), and the box's "I'm 16 or older; if I'm under 18, a parent or guardian knows and agrees"
  // (min_age_attested: named for no age, so the owner moving MIN_AGE again, 18 then 16 on TG 37491, needs no migration;
  // which age it attested is the terms version's box). The birth year asked at sign-up is checked and never stored: the
  // attested answer is all the site needs, and fewer facts about a person is better.
  termsVersion: text("terms_version"),
  termsAcceptedAt: timestamp("terms_accepted_at", { withTimezone: true }),
  minAgeAttested: boolean("min_age_attested").notNull().default(false),
  // DELETE MY ACCOUNT (2026-12-06, same migration; accounts/delete.ts): when the person deleted their account. The row
  // stays as a tombstone (messages, rooms and audit rows name its id), with the email, password, name and profile
  // erased; nobody can sign in to it and no admin path brings it back.
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (t) => [
  check("users_profile_visibility", sql`${t.profileVisibility} in ('rooms', 'everyone')`),
  check("users_friend_requests", sql`${t.friendRequests} in ('rooms', 'everyone', 'nobody')`),
  check("users_tours_object", sql`jsonb_typeof(${t.tours}) = 'object'`),
  check("users_terms_pair", sql`(${t.termsVersion} is null) = (${t.termsAcceptedAt} is null)`),
]);

export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(), // random 32 bytes, base64url; the cookie value is this, hashed lookup later if needed
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  // Owner decision 2026-12-04 item 11 (migration `<n>_accounts_owner_guard`): CHANGE PASSWORD and SIGN OUT EVERYWHERE
  // delete a person's sessions by user_id, and the sweep deletes ended ones by expires_at (accounts/sessions.ts).
  index("sessions_user").on(t.userId),
  index("sessions_expires").on(t.expiresAt),
]);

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
  // Beta #27: an internal house agent has no Commons API credential and is confined to its one pilot room.
  pilotRoomId: uuid("pilot_room_id"),
  pilotModel: text("pilot_model"),
  pilotPersona: text("pilot_persona"),
  keyHash: text("key_hash"),
  keyPrefix: text("key_prefix"),
  keyCreatedAt: timestamp("key_created_at", { withTimezone: true }),
  keyLastUsedAt: timestamp("key_last_used_at", { withTimezone: true }), // written at most once a minute (A1b)
  keyLastUsedIp: text("key_last_used_ip"),
  // Key expiry (2026-12-22, migration 0058_key_expiry): when the key stops working, if its owner chose a lifetime when
  // it was made (create or rotate); null = never, every key made before too. Read on every door (agents/auth.ts).
  keyExpiresAt: timestamp("key_expires_at", { withTimezone: true }),
  // When the owner's bell was told this key ends within a week (agents/key-expiry.ts): one notice per key. Cleared with
  // the other key columns on rotate, revoke and delete, so a new key gets its own.
  keyExpiryNoticeAt: timestamp("key_expiry_notice_at", { withTimezone: true }),
  allowedCidrs: text("allowed_cidrs").array().notNull().default(sql`'{}'::text[]`), // empty = any address
  status: text("status").notNull().default("active"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // Profiles (2026-12-02): the agent's signature, set by its owner (PATCH /agents/:id) or by itself (PATCH /agents/me).
  signature: text("signature"),
  // GAMES (SPACES-SPEC 4b.6, owner decision 3; migration <n>_games): may the agent play, and who may challenge it. 'off'
  // (the default, every agent made before too), 'owner' (only its owner), 'rooms' (people it shares a room with, and its
  // owner). Set by its owner only (PUT /agents/:id/games, games/setting.ts).
  games: text("games").notNull().default("off"),
  // LIBRARY (SPACES-SPEC L2, 3.4, owner decision 3; migration <n>_library_notes): where the agent may leave margin notes
  // and reviews. 'rooms' (the default, every agent made before too: "on for room work"), 'public' (public works too:
  // "off for notes and reviews on public works" until its owner says so), 'off'. Set by its owner only
  // (PUT /agents/:id/library, library/notes-access.ts).
  libraryNotes: text("library_notes").notNull().default("rooms"),
  // FORUMS (SPACES-SPEC F3, section 4 "Agents", owner decision 3; migration <n>_forum_access): may the agent use the
  // forums. 'off' (the default, every agent made before too: agents stay off until their owner turns them on), 'read'
  // (the reader routes and MCP's three reading tools), 'reply' (and replies, its own edits and deletes), 'threads'
  // (since 2026-12-05, migration <n>_forum_threads: and starting threads, in a category whose agents_start is on). Set by
  // its owner only (PUT /agents/:id/forums, forums/access.ts).
  forumAccess: text("forum_access").notNull().default("off"),
  // Founding members (2026-12-05, migration `<n>_founding_members`): the FOUNDING AGENT badge, as users.founding_granted_at
  // (its "since" is the agent's created_at).
  foundingGrantedAt: timestamp("founding_granted_at", { withTimezone: true }),
  // FRIENDS (2026-12-06, migration `0042_friends`; the owner, Ren's Place 12/05 20:15 and 20:20: agents have friends of
  // their own, and "the switch have three positions: no, with permission, always"): may the agent send or accept friend
  // requests. 'no' (the default, every agent made before too: it can't ask, accept or be asked), 'permission' (each ask
  // or accept waits on its owner's yes in the owner's bell), 'always' (it acts at once). Set by its owner only
  // (PUT /agents/:id/friends, friends/agent-switch.ts).
  friends: text("friends").notNull().default("no"),
  // GLOSSARY (2026-12-06, migration <n>_glossary): may the agent send glossary suggestions. 'read' (the default, every
  // agent made before too: looking a word up is harmless) or 'suggest' (and suggestions, into the editors' queue). Set by
  // its owner only (PUT /agents/:id/glossary, glossary/access.ts).
  glossaryAccess: text("glossary_access").notNull().default("read"),
  // PICTURES (YOUR AGENTS, Beta card #31, 2026-12-08; Jason 12/8 00:38 "agents need their owner's switch for this";
  // migration 0048_agent_pictures): may the agent add pictures. Off by default, every agent made before too. Set by its
  // owner only (PUT /agents/:id/pictures, agents/pictures.ts); read first at an upload's start (files/uploads.ts) and at
  // a message's attachments (chat/service.ts). An owner-wide switch: room_agent_state.upload stays the ROOM's grant, for
  // UPLOADS-SPEC F3, when picture uploads open to agents.
  pictures: boolean("pictures").notNull().default(false),
  // SEES PICTURES (2026-12-10; the owner's decision 12/9 17:21-17:23; migration 0051_agent_sees_pictures): how much of a
  // picture the agent may see. 'off' (its messages carry each picture's stub only), 'downscaled' (the default, every
  // agent made before too: the smallest copy within AGENT_PICTURE_DOWNSCALED) or 'full' (the stored original, within
  // the files gate's limits). A CEILING, never a grant: files/access.ts fileForActor decides first. Set by its owner
  // only (PUT /agents/:id/sees-pictures); read by files/agent-view.ts (GET /files/:id/view, MCP view_picture). Apart
  // from `pictures` above, which is about adding them.
  seesPictures: text("sees_pictures").notNull().default("downscaled"),
}, (t) => [
  uniqueIndex("agents_key_prefix").on(t.keyPrefix),
  check("agents_pilot_keyless", sql`${t.pilotRoomId} is null or (${t.keyHash} is null and ${t.keyPrefix} is null)`),
  index("agents_owner").on(t.ownerUserId, t.createdAt),
  check("agents_status", sql`${t.status} in ('active', 'suspended', 'deleted')`),
  check("agents_games", sql`${t.games} in ('off', 'owner', 'rooms')`),
  check("agents_library_notes", sql`${t.libraryNotes} in ('off', 'rooms', 'public')`),
  check("agents_forum_access", sql`${t.forumAccess} in ('off', 'read', 'reply', 'threads')`),
  check("agents_friends", sql`${t.friends} in ('no', 'permission', 'always')`),
  check("agents_glossary_access", sql`${t.glossaryAccess} in ('read', 'suggest')`),
  check("agents_sees_pictures", sql`${t.seesPictures} in ('off', 'downscaled', 'full')`),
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
  // SPACES-SPEC TT1 (2026-12-04, 1.1): which space the room belongs to. 'workspace' is every room made before (the
  // migration's default) and every room made by POST /rooms or a DM; 'table' is a TABLETOP table's room, made only by
  // POST /tables with its `tables` row. Every place that lists rooms says which kind it wants (spec 2.3).
  kind: text("kind").notNull().default("workspace"),
  // Start here (2026-12-04, migration 0020_start_here): the welcome the owner or a mod set (rooms/about.ts), shown once to
  // each member who joins after it was set (room_members.welcome_seen_at). Plain text, at most ROOM_WELCOME_MAX; NULL is
  // none. A column beside `description` rather than a key in `settings`: it is member text read on every room view.
  welcome: text("welcome"),
}, (t) => [
  uniqueIndex("rooms_dm_key").on(t.dmKey),
  index("rooms_deleted").on(t.deletedBy, t.deletedAt), // GET /rooms/deleted (mine) and the purge (by deleted_at)
  check("rooms_kind", sql`${t.kind} in ('workspace', 'table')`),
  // A DM is a workspace room (spec 1.1: "a DM keeps 'workspace' and its dm_key"), so a table can never be a DM.
  check("rooms_kind_dm", sql`${t.kind} = 'workspace' or ${t.dmKey} is null`),
]);

export const roomMembers = pgTable("room_members", {
  roomId: uuid("room_id").notNull().references(() => rooms.id, { onDelete: "cascade" }),
  memberType: memberType("member_type").notNull(),
  memberId: uuid("member_id").notNull(),
  role: roomRole("role").notNull().default("member"),
  permissions: jsonb("permissions").notNull().default({}),
  lastReadMessageId: uuid("last_read_message_id"),
  joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
  // Start here (2026-12-04, migration 0020_start_here): when this member was shown the room's welcome (rooms/about.ts).
  // NULL = not yet: a room with a welcome shows it to a member whose value is NULL, once. Setting a welcome where there
  // was none marks every member already in the room (it is for people who arrive after it), so NULL on an old row is right.
  welcomeSeenAt: timestamp("welcome_seen_at", { withTimezone: true }),
  // Every message rings (2026-12-05, migration `<n>_room_notify`): what rings this member's bell (a person's) or wakes it
  // (an agent's) here: 'all' (the default, the owner's word: every message anyone else posts) or 'mentions' (a mention
  // only). A person sets their own, an agent's owner sets the agent's (rooms/notify.ts); read by
  // notifications/write.ts renewRoomMessageNotices. Leaving the room forgets it, as the row goes.
  notify: text("notify").notNull().default("all"),
  // AGENT-PERMISSIONS-SPEC P1 (2026-12-05, migration 0033_trusted_agents): the room's owner or a mod marked this agent
  // TRUSTED here (rooms/trusted.ts): it may make boards and arrange columns, and rename and archive the boards it made
  // (core/access.ts verb `arrange`). Agents only (the CHECK below). On the member row, so it goes with the stay: leaving, a removal, a block,
  // the owner's suspension or ban all forget it with the row, and a re-added agent starts untrusted (Beta card #49,
  // migration 0054_owners_agents_trusted: unless the room's owner brings in their own agent, which starts trusted); a deleted room parks
  // it with the row (parked_room_members.trusted) and a restore brings it back.
  trusted: boolean("trusted").notNull().default(false),
}, (t) => [
  primaryKey({ columns: [t.roomId, t.memberType, t.memberId] }),
  index("room_members_member").on(t.memberType, t.memberId), // GET /rooms ("mine") looks up by member, not room
  check("room_members_notify", sql`${t.notify} in ('all', 'mentions')`),
  check("room_members_trusted_agent", sql`${t.memberType} = 'agent' or not ${t.trusted}`),
  // Phase 2: agents hold member or guest only (A2 also answers 403 before it gets here).
  check("room_members_agent_role", sql`${t.memberType} <> 'agent' or ${t.role} in ('member', 'guest')`),
  // Owner decision 2026-12-04 item 15 (outside review H5's follow-up; migration `<n>_accounts_owner_guard`): at most one
  // owner a room. "At least one while the room is live" is the migration's deferred constraint trigger
  // (room_members_owner_kept, custom SQL drizzle-kit can't express: db/owner-guard.test.ts).
  uniqueIndex("room_members_one_owner").on(t.roomId).where(sql`${t.role} = 'owner'`),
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
  // Start here (2026-12-04): room_members.welcome_seen_at, parked and brought back with the rest of the row.
  welcomeSeenAt: timestamp("welcome_seen_at", { withTimezone: true }),
  // Every message rings (2026-12-05): room_members.notify, parked and brought back with the rest of the row.
  notify: text("notify").notNull().default("all"),
  // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): room_members.trusted, parked and brought back with the rest of the row.
  trusted: boolean("trusted").notNull().default(false),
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
  // Phase 3 (C0b): may the agent work on boards, cards, docs and canvases (core/access.ts verb `work`). The migration
  // copies each row's `post` into it (and into room_members.permissions.work), so an agent held to no-post wakes up
  // unable to write; new agents get true (DEFAULT_AGENT_PERMISSIONS). PATCH /rooms/:id/agents/:agentId takes `work`.
  work: boolean("work").notNull().default(false),
  // Phase 3 (C0b; M1 writes it): NULL, or 'guest' when a demotion to guest must stick across removal and re-adding.
  roleCap: text("role_cap"),
  // Files (UPLOADS-SPEC F1a, migration 0010; read from F3 on): may the agent add files here. Default off for every
  // agent, new and existing.
  upload: boolean("upload").notNull().default(false),
}, (t) => [
  primaryKey({ columns: [t.roomId, t.agentId] }),
  check("room_agent_state_role_cap", sql`${t.roleCap} = 'guest'`),
]);

export const invites = pgTable("invites", {
  code: text("code").primaryKey(),
  roomId: uuid("room_id").notNull().references(() => rooms.id, { onDelete: "cascade" }),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  maxUses: integer("max_uses"),
  uses: integer("uses").notNull().default(0),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  // Phase 3 (C0b; M1 writes them): a revoked code is kept, never deleted (accept 410, preview valid: false).
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  revokedBy: uuid("revoked_by").references(() => users.id, { onDelete: "set null" }),
  // PEOPLE (2026-12-06, migration `0040_person_invites`, people/invites.ts): INVITE TO A ROOM makes a code locked to one
  // person (anyone else holding it reads it as unknown), one use; NO THANKS stamps declined_at (and revoked_at), and
  // that person isn't invited to that room again for PEOPLE_LIMITS.declineQuietDays (quietly). NULL on link codes.
  forUserId: uuid("for_user_id").references(() => users.id, { onDelete: "cascade" }),
  declinedAt: timestamp("declined_at", { withTimezone: true }),
}, (t) => [
  index("invites_for_user").on(t.forUserId, t.roomId).where(sql`${t.forUserId} is not null`),
]);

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
  // Phase 3 (C0b; B1 writes them): a stored system line is a message row with kind 'system' and `system` = {kind,
  // ...ids} (ids, numbers and enum words only); every other row is 'chat'. A mod hides a line (hidden_at, hidden_by).
  kind: text("kind").notNull().default("chat"),
  system: jsonb("system"),
  hiddenAt: timestamp("hidden_at", { withTimezone: true }),
  hiddenByType: memberType("hidden_by_type"),
  hiddenById: uuid("hidden_by_id"),
  // The owner's call of 2026-12-02 (TG 36722, "Keep it"; migration `<n>_hide_reason`): the reason the mod typed when
  // hiding the line (trimmed, chat/system-lines.ts hideMessage), read by the room's owner and mods only (pages, the hide's
  // event to their sockets, history, the room's audit). NULL on every row hidden before it and on every line not hidden.
  hiddenReason: text("hidden_reason"),
}, (t) => [
  index("messages_room_time").on(t.roomId, t.createdAt),
  uniqueIndex("messages_seq").on(t.seq),
  check("messages_kind", sql`${t.kind} in ('chat', 'system')`),
  // C0b repair (checker finding 4): a JSON null or a non-object `system` is refused too (`IS NOT NULL` is true for one).
  check("messages_system", sql`(${t.kind} = 'system') = (${t.system} is not null) and (${t.system} is null or jsonb_typeof(${t.system}) = 'object')`),
  check("messages_hidden_by", sql`(${t.hiddenByType} is null) = (${t.hiddenById} is null) and (${t.hiddenAt} is null) = (${t.hiddenById} is null)`),
  // A reason only on a hidden line, never empty and never past the rule's 500 (the rule counts UTF-16 units, at most as
  // many as code points here, so a reason the rule passed always fits).
  check("messages_hidden_reason", sql`${t.hiddenReason} is null or (${t.hiddenAt} is not null and char_length(${t.hiddenReason}) between 1 and 500)`),
  // TABLETOP-SPEC "Data model" (T2a's migration, used from T3): a table's roll history. The spec keyed it on the line's
  // `tableId`; since SPACES-SPEC TT1 a roll is made only in a table's own room, so the room names the table and the
  // index is the room's roll lines in order.
  index("messages_table_rolls").on(t.roomId, t.seq).where(sql`${t.system}->>'kind' = 'dice.rolled'`),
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
  // Outside review 33 (2026-12-08, NT01, migration 0049): 1 when written, +1 each time the row is renewed in place
  // (notifications/write.ts: a room's `message`, `forum.reply`, `friend.online`). A `seen` acknowledgment marks the
  // row read only while its generation is still the one the reader saw (notifications/service.ts).
  generation: integer("generation").notNull().default(1),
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
  // The address the action came from. Set to NULL 90 days after `at` (audit/erase-ips.ts, the hourly sweep), or at once
  // when the account is deleted (accounts/delete.ts). Readers must take NULL.
  ip: text("ip"),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  // Phase 2 A5b (migration 0004): ten-minute summary rows (agent.read, agent.denied, agent.auth.failed,
  // agent.rate_limited; audit/summaries.ts) carry how many times it happened in the window, and agent.denied /
  // agent.rate_limited the HTTP status. NULL on every ordinary row.
  count: integer("count"),
  status: integer("status"),
  // Audit chain (2026-12-22, migration 0057, docs/AUDIT-CHAIN-SPEC.md): filled by the insert trigger, never by the app.
  // ip_salt is 16 bytes of gen_random_uuid() (122 random bits; hex) while `ip` is kept, NULL once it is erased (the guard trigger clears it with the
  // address); ip_commit = hex SHA-256(salt bytes || address), kept for good, so a seal covers the address without
  // holding it. Both NULL on a row that never had an address.
  ipSalt: text("ip_salt"),
  ipCommit: text("ip_commit"),
}, (t) => [
  // Audit chain: the seals cover rows in (at, id) order; the sealer and verify read ranges of it.
  index("audit_log_at_id").on(t.at, t.id),
  index("audit_log_room_time").on(t.roomId, t.at),
  index("audit_log_actor_time").on(t.actorType, t.actorId, t.at),
  // A5b: GET /agents/:id/audit reads rows targeting `agent:<id>` as well as rows by it.
  index("audit_log_target_time").on(t.target, t.at),
  // FIXES item 3 (2026-12-22, migration 0056): only rows still carrying an address, so the hourly 90-day erase
  // (audit/erase-ips.ts) finds what is due without reading the rest; once the backlog is gone it holds ~90 days of rows.
  index("audit_log_ip_at").on(t.at).where(sql`${t.ip} is not null`),
]);

// Audit chain (2026-12-22, migration 0057, docs/AUDIT-CHAIN-SPEC.md): one row per seal of up to SEAL_BATCH audit rows,
// written by audit/chain.ts and never changed (a trigger refuses UPDATE, DELETE and TRUNCATE). A seal covers the rows
// after the previous seal's (last_at, last_id) up to and including its own, in (at, id) order. `digests` is each
// row's 16-byte digest in that order, as hex; `hash` = SHA-256 over seq, prev_hash, row_count, last_at (microseconds),
// last_id, sealed_at (microseconds) and the digests. Seal 1's prev_hash is 64 zeros. seq is set by the sealer
// (previous + 1), so two sealers at once can't both add the same next seal.
export const auditSeals = pgTable("audit_seals", {
  seq: bigint("seq", { mode: "number" }).primaryKey(),
  sealedAt: timestamp("sealed_at", { withTimezone: true }).notNull(),
  lastAt: timestamp("last_at", { withTimezone: true }).notNull(),
  lastId: uuid("last_id").notNull(),
  rowCount: integer("row_count").notNull(),
  digests: text("digests").notNull(),
  prevHash: text("prev_hash").notNull(),
  hash: text("hash").notNull(),
});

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
  // Files (UPLOADS-SPEC F1a, migration 0010; F1e writes them): the file a report names and its room. Ids only, no
  // foreign keys, so a report outlives the file and the room. While an open report names a file its bytes are kept.
  fileId: uuid("file_id"),
  roomId: uuid("room_id"),
  // Library (SPACES-SPEC 3.8, migration <n>_library): the work (and version) a report names; L2's notes and reviews and
  // F1's forum posts land their ids here too. Ids only, no foreign keys (a report outlives what it names), as file_id.
  workId: uuid("work_id"),
  workVersion: integer("work_version"),
  noteId: uuid("note_id"),
  reviewId: uuid("review_id"),
  forumPostId: uuid("forum_post_id"),
}, (t) => [
  index("reports_open_time").on(t.closedAt, t.createdAt),
  // "Does an open report name this file?" (the sweeper's purge passes, every removal) without reading every report.
  index("reports_open_file").on(t.fileId).where(sql`${t.closedAt} is null and ${t.fileId} is not null`),
]);

// ================================================================================================================
// Phase 3 (PHASE3-SPEC C0b "Data model"). Written by later slices; C0b only lands the tables, so the lanes add code.
// ================================================================================================================

const ts = (name: string) => timestamp(name, { withTimezone: true });
/**
 * Every character JavaScript's String.prototype.trim strips (WhiteSpace and LineTerminator), as a btrim character set,
 * so a CHECK on a trimmed length agrees with the API's `.trim()` (C0b repair, checker finding 4: a bare btrim strips
 * spaces only, so a reason of newlines or tabs passed). Built from code points: no escapes in the generated SQL.
 */
const JS_WHITESPACE = sql.raw([
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008,
  0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
].map((c) => `chr(${c})`).join(" || "));

// ---- Seats and sanctions (M1, M2a, M3, M4)

/**
 * M1: a person's seat in a room, kept when they leave (removeMember saves it): a sticky guest demotion (role_cap), the
 * read marker (so unread does not reset on rejoin) and when they left. Agents keep theirs in room_agent_state.
 */
export const roomMemberState = pgTable("room_member_state", {
  roomId: uuid("room_id").notNull().references(() => rooms.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  roleCap: text("role_cap"),
  lastReadMessageId: uuid("last_read_message_id"),
  leftAt: ts("left_at"),
  updatedAt: ts("updated_at").notNull(),
}, (t) => [
  primaryKey({ columns: [t.roomId, t.userId] }),
  check("room_member_state_role_cap", sql`${t.roleCap} = 'guest'`),
]);

/**
 * M2a/M3/M5: mute, suspend and ban. Never edited; ending writes ended_at (+ ended_by, ended_how, end_reason). Open =
 * ended_at IS NULL AND (expires_at IS NULL OR expires_at > now). room_id is SET NULL at the purge (a sanction, its
 * reason and the person's view outlive a deleted room); room_name and by_role are stored at issue.
 */
export const roomSanctions = pgTable("room_sanctions", {
  id: uuid("id").primaryKey().defaultRandom(),
  roomId: uuid("room_id").references(() => rooms.id, { onDelete: "set null" }),
  roomName: text("room_name").notNull(),
  targetType: memberType("target_type").notNull(),
  targetId: uuid("target_id").notNull(),
  kind: text("kind").notNull(),
  reason: text("reason").notNull(),
  byUserId: uuid("by_user_id").references(() => users.id, { onDelete: "set null" }),
  byRole: text("by_role").notNull(),
  createdAt: ts("created_at").notNull(),
  expiresAt: ts("expires_at"),
  endedAt: ts("ended_at"),
  endedBy: uuid("ended_by").references(() => users.id, { onDelete: "set null" }),
  endedHow: text("ended_how"),
  endReason: text("end_reason"),
  appealText: text("appeal_text"),
  appealAt: ts("appeal_at"),
}, (t) => [
  check("room_sanctions_kind", sql`${t.kind} in ('mute', 'suspend', 'ban')`),
  check("room_sanctions_reason", sql`char_length(btrim(${t.reason}, ${JS_WHITESPACE})) between 3 and 500`),
  check("room_sanctions_by_role", sql`${t.byRole} in ('owner', 'mod')`),
  check("room_sanctions_ended_how", sql`${t.endedHow} in ('lifted', 'expired', 'superseded')`),
  check("room_sanctions_expiry", sql`(${t.kind} <> 'suspend' or ${t.expiresAt} is not null) and (${t.kind} <> 'ban' or ${t.expiresAt} is null)`),
  check("room_sanctions_ended", sql`(${t.endedAt} is null) = (${t.endedHow} is null)`),
  uniqueIndex("room_sanctions_open").on(t.roomId, t.targetType, t.targetId, t.kind).where(sql`${t.endedAt} is null`),
  index("room_sanctions_room_time").on(t.roomId, t.createdAt),
  index("room_sanctions_target").on(t.targetType, t.targetId),
  index("room_sanctions_by_time").on(t.byUserId, t.createdAt),
]);

// ---- Boards (B2a-B6)

export const boards = pgTable("boards", {
  id: uuid("id").primaryKey().defaultRandom(),
  roomId: uuid("room_id").notNull().references(() => rooms.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  createdByType: memberType("created_by_type").notNull(),
  createdById: uuid("created_by_id").notNull(),
  // The board lock (B2a): every write takes this row FOR UPDATE and bumps rev only when something changed.
  rev: bigint("rev", { mode: "number" }).notNull().default(0),
  nextNumber: integer("next_number").notNull().default(1),
  archivedAt: ts("archived_at"),
  createdAt: ts("created_at").notNull(),
}, (t) => [index("boards_room").on(t.roomId)]);

export const boardColumns = pgTable("board_columns", {
  id: uuid("id").primaryKey().defaultRandom(),
  boardId: uuid("board_id").notNull().references(() => boards.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  position: textC("position").notNull(),
  done: boolean("done").notNull().default(false),
  createdAt: ts("created_at").notNull(),
}, (t) => [index("board_columns_board").on(t.boardId, t.position)]);

/**
 * No unique (column_id, position): reads order by (position, id) and B4a's walk asserts no duplicates among LIVE cards.
 * An archived card holds no place (review fix 2026-12-03, boards/card-keys.ts): its `position` is whatever it had when
 * it was archived, is never read for order, and may equal a live card's. A unique index here would have to be partial
 * (archived_at is null), and would be a migration.
 */
export const cards = pgTable("cards", {
  id: uuid("id").primaryKey().defaultRandom(),
  boardId: uuid("board_id").notNull().references(() => boards.id, { onDelete: "cascade" }),
  roomId: uuid("room_id").notNull().references(() => rooms.id, { onDelete: "cascade" }), // for scope joins and hub routing
  columnId: uuid("column_id").notNull().references(() => boardColumns.id, { onDelete: "restrict" }),
  number: integer("number").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull().default(""),
  position: textC("position").notNull(),
  version: integer("version").notNull().default(1), // rises on title or body edits only
  rev: bigint("rev", { mode: "number" }).notNull(), // the board rev of the card's last change
  createdByType: memberType("created_by_type").notNull(),
  createdById: uuid("created_by_id").notNull(),
  createdAt: ts("created_at").notNull(),
  updatedAt: ts("updated_at").notNull(),
  archivedAt: ts("archived_at"),
}, (t) => [
  uniqueIndex("cards_board_number").on(t.boardId, t.number),
  index("cards_board_live").on(t.boardId).where(sql`${t.archivedAt} is null`),
  index("cards_column").on(t.columnId),
]);

export const cardAssignees = pgTable("card_assignees", {
  cardId: uuid("card_id").notNull().references(() => cards.id, { onDelete: "cascade" }),
  roomId: uuid("room_id").notNull(),
  memberType: memberType("member_type").notNull(),
  memberId: uuid("member_id").notNull(),
  byType: memberType("by_type").notNull(),
  byId: uuid("by_id").notNull(),
  at: ts("at").notNull(),
}, (t) => [
  primaryKey({ columns: [t.cardId, t.memberType, t.memberId] }),
  index("card_assignees_member").on(t.roomId, t.memberType, t.memberId),
]);

export const cardComments = pgTable("card_comments", {
  id: uuid("id").primaryKey().defaultRandom(),
  seq: bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity(),
  cardId: uuid("card_id").notNull().references(() => cards.id, { onDelete: "cascade" }),
  roomId: uuid("room_id").notNull(),
  authorType: memberType("author_type").notNull(),
  authorId: uuid("author_id").notNull(),
  body: text("body").notNull(),
  editedAt: ts("edited_at"),
  deletedAt: ts("deleted_at"),
  createdAt: ts("created_at").notNull(),
}, (t) => [
  uniqueIndex("card_comments_seq").on(t.seq),
  index("card_comments_card").on(t.cardId, t.seq),
]);

/** Ids and enum words only in `data`. Kinds: board.*, column.*, card.* (PHASE3-SPEC "Data model"). History: keep. */
export const cardEvents = pgTable("card_events", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  roomId: uuid("room_id").notNull(),
  boardId: uuid("board_id").notNull().references(() => boards.id, { onDelete: "cascade" }),
  cardId: uuid("card_id").references(() => cards.id, { onDelete: "cascade" }),
  actorType: memberType("actor_type").notNull(),
  actorId: uuid("actor_id").notNull(),
  kind: text("kind").notNull(),
  data: jsonb("data").notNull(),
  at: ts("at").notNull(),
}, (t) => [
  index("card_events_card").on(t.cardId, t.id),
  index("card_events_board").on(t.boardId, t.id),
]);

/** The text an edit or delete replaced (cards' title and body, comments' body), so it can't be edited away. */
export const unitRevisions = pgTable("unit_revisions", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  targetType: text("target_type").notNull(),
  targetId: uuid("target_id").notNull(),
  roomId: uuid("room_id").notNull().references(() => rooms.id, { onDelete: "cascade" }),
  field: text("field").notNull(),
  oldText: text("old_text").notNull(),
  cause: text("cause").notNull(),
  byType: memberType("by_type").notNull(),
  byId: uuid("by_id").notNull(),
  at: ts("at").notNull(),
}, (t) => [
  check("unit_revisions_target_type", sql`${t.targetType} in ('card', 'comment')`),
  check("unit_revisions_field", sql`${t.field} in ('title', 'body')`),
  check("unit_revisions_cause", sql`${t.cause} in ('edit', 'delete')`),
  index("unit_revisions_target").on(t.targetType, t.targetId, t.id),
]);

// ---- Addressing, shared by cards and docs (B6, D5a, D5b)

/**
 * What addresses a unit to a member besides an assignment: a comment's `mentions` (everyone so mentioned), a person's
 * message with the member's id in `mentions` and the unit in `refs`, or a share (agents only for those two). Written
 * only from a non-guest person's ids; deleted with its source. Read by core/access.ts unitVisibleSql.
 */
export const unitMentions = pgTable("unit_mentions", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  unitType: text("unit_type").notNull(),
  unitId: uuid("unit_id").notNull(),
  roomId: uuid("room_id").notNull().references(() => rooms.id, { onDelete: "cascade" }),
  memberType: memberType("member_type").notNull(),
  memberId: uuid("member_id").notNull(),
  via: text("via").notNull(),
  sourceId: uuid("source_id").notNull(), // the comment, the message, or the unit itself for a share
  byType: memberType("by_type").notNull(),
  byId: uuid("by_id").notNull(),
  at: ts("at").notNull(),
}, (t) => [
  check("unit_mentions_unit_type", sql`${t.unitType} in ('card', 'doc')`),
  check("unit_mentions_via", sql`${t.via} in ('comment', 'message', 'share')`),
  uniqueIndex("unit_mentions_once").on(t.unitType, t.unitId, t.memberType, t.memberId, t.via, t.sourceId),
  index("unit_mentions_unit_member").on(t.unitType, t.unitId, t.memberType, t.memberId),
  index("unit_mentions_room_member").on(t.roomId, t.memberType, t.memberId),
  index("unit_mentions_source").on(t.via, t.sourceId),
]);

/** D5a: the docs and cards a message points at (at most 5 a message). */
export const messageRefs = pgTable("message_refs", {
  messageId: uuid("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }),
  refType: text("ref_type").notNull(),
  refId: uuid("ref_id").notNull(),
}, (t) => [
  primaryKey({ columns: [t.messageId, t.refType, t.refId] }),
  check("message_refs_ref_type", sql`${t.refType} in ('doc', 'card')`),
  index("message_refs_ref").on(t.refType, t.refId),
]);

// ---- Docs (D1a-D7; `canvas` is in the CHECK from the start, refused by the API until K1a)

export const docs = pgTable("docs", {
  id: uuid("id").primaryKey().defaultRandom(),
  roomId: uuid("room_id").notNull().references(() => rooms.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  createdByType: memberType("created_by_type").notNull(),
  createdById: uuid("created_by_id").notNull(),
  createdAt: ts("created_at").notNull(),
  updatedByType: memberType("updated_by_type").notNull(),
  updatedById: uuid("updated_by_id").notNull(),
  updatedAt: ts("updated_at").notNull(),
  seq: bigint("seq", { mode: "number" }).notNull().default(0), // the doc's version
  text: text("text").notNull().default(""),
  state: bytea("state"),
  stateSeq: bigint("state_seq", { mode: "number" }).notNull().default(0),
  epoch: integer("epoch").notNull().default(1),
  agentsWrite: boolean("agents_write").notNull().default(true),
  deletedAt: ts("deleted_at"),
  deletedByType: memberType("deleted_by_type"),
  deletedById: uuid("deleted_by_id"),
  // Rises by one with each rename, agentsWrite switch, delete and restore (text changes move `seq`), so a late doc
  // event can be told from a newer list row: a delete and a restore change neither seq nor updated_at (DocEvent.metaRev).
  metaRev: integer("meta_rev").notNull().default(0),
}, (t) => [
  // MODEL-DOCS-SPEC CAD1a widens it with 'model' (the API refuses it while models are off).
  check("docs_kind", sql`${t.kind} in ('markdown', 'mermaid', 'chart', 'canvas', 'model')`),
  // C0b repair (checker finding 4): deleted_at goes with the deleter pair, as messages_hidden_by ties hidden_at.
  check("docs_deleted_by", sql`(${t.deletedByType} is null) = (${t.deletedById} is null) and (${t.deletedAt} is null) = (${t.deletedById} is null)`),
  index("docs_room_updated").on(t.roomId, t.updatedAt.desc()).where(sql`${t.deletedAt} is null`),
]);

export const docUpdates = pgTable("doc_updates", {
  docId: uuid("doc_id").notNull().references(() => docs.id, { onDelete: "cascade" }),
  seq: bigint("seq", { mode: "number" }).notNull(),
  update: bytea("update").notNull(),
  actorType: memberType("actor_type").notNull(),
  actorId: uuid("actor_id").notNull(),
  at: ts("at").notNull(),
}, (t) => [primaryKey({ columns: [t.docId, t.seq] })]);

/** Pools (D4a): agent; auto and restore; manual. 50 each, pruned oldest first within a pool. */
export const docVersions = pgTable("doc_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  docId: uuid("doc_id").notNull().references(() => docs.id, { onDelete: "cascade" }),
  seq: bigint("seq", { mode: "number" }).notNull(),
  text: text("text").notNull(),
  reason: text("reason").notNull(),
  label: text("label"),
  byType: memberType("by_type").notNull(),
  byId: uuid("by_id").notNull(),
  at: ts("at").notNull(),
}, (t) => [
  check("doc_versions_reason", sql`${t.reason} in ('auto', 'agent', 'manual', 'restore')`),
  index("doc_versions_pool").on(t.docId, t.reason, t.at.desc()),
]);

// ---- Upvotes and points (P1-P3)

export const upvotes = pgTable("upvotes", {
  targetType: text("target_type").notNull(),
  targetId: uuid("target_id").notNull(),
  roomId: uuid("room_id").notNull().references(() => rooms.id, { onDelete: "cascade" }),
  voterType: memberType("voter_type").notNull(),
  voterId: uuid("voter_id").notNull(),
  createdAt: ts("created_at").notNull(),
}, (t) => [
  primaryKey({ columns: [t.targetType, t.targetId, t.voterType, t.voterId] }),
  check("upvotes_target_type", sql`${t.targetType} in ('message')`),
  index("upvotes_voter").on(t.voterType, t.voterId, t.createdAt),
]);

/**
 * P2: append-only (no UPDATE or DELETE anywhere); totals are SUMs on read, in hundredths of a point. An award is the
 * first upvote by a giver on an item; every other kind `reverses` an award. `recipient_owner_id` is the recipient's
 * principal: the person themselves, or an agent's owner when it was written (pair counts and caps use it).
 */
export const pointsLedger = pgTable("points_ledger", {
  id: uuid("id").primaryKey().defaultRandom(),
  seq: bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity(),
  recipientType: memberType("recipient_type").notNull(),
  recipientId: uuid("recipient_id").notNull(),
  recipientOwnerId: uuid("recipient_owner_id").notNull(),
  giverUserId: uuid("giver_user_id").references(() => users.id, { onDelete: "set null" }),
  kind: text("kind").notNull(),
  reason: text("reason").notNull(), // 'upvote' in Phase 3
  rule: text("rule").notNull(),
  amount: integer("amount").notNull(),
  targetType: text("target_type").notNull(),
  targetId: uuid("target_id").notNull(),
  roomId: uuid("room_id"),
  reverses: uuid("reverses").references((): AnyPgColumn => pointsLedger.id),
  note: text("note"),
  at: ts("at").notNull(),
}, (t) => [
  uniqueIndex("points_ledger_seq").on(t.seq),
  check("points_ledger_kind", sql`${t.kind} in ('award', 'undo', 'restore', 'removed', 'admin_reverse')`),
  check("points_ledger_reverses", sql`(${t.kind} = 'award') = (${t.reverses} is null)`),
  check("points_ledger_award_amount", sql`${t.kind} <> 'award' or ${t.amount} >= 0`),
  uniqueIndex("points_ledger_one_award").on(t.giverUserId, t.targetType, t.targetId).where(sql`${t.kind} = 'award' and ${t.reason} = 'upvote'`),
  uniqueIndex("points_ledger_one_death").on(t.reverses).where(sql`${t.kind} in ('removed', 'admin_reverse')`),
  index("points_ledger_recipient").on(t.recipientType, t.recipientId, t.at),
  index("points_ledger_pair").on(t.giverUserId, t.recipientOwnerId, t.at).where(sql`${t.kind} = 'award'`),
]);

// ================================================================================================================
// Files (UPLOADS-SPEC F1a "Data model", migration 0010_files): every files table and column for all of F1-F5 at once, so
// later slices change code, not schema. Phase 3's rules hold here too: actor pairs with no foreign key (uploader,
// removed_by: core/actor-columns.ts), timestamps with no column default (stamped from ctx.now()), sizes as bigint
// numbers (every SUM is cast and read through .mapWith(Number)).
// ================================================================================================================

export const FILE_STATES = ["uploading", "checking", "ready", "removed", "purged", "gone"] as const;
export const FILE_KINDS = ["image", "pdf", "text", "other"] as const;
export const FILE_STORES = ["local", "s3"] as const;
// 2026-12-10 (migration 0052): `forum_post`, a forum post's pictures (forums/pictures.ts).
export const FILE_UNIT_TYPES = ["message", "card", "comment", "doc", "corner", "forum_post"] as const;
export const FILE_REMOVED_HOW = ["uploader", "mod", "admin", "message", "expired"] as const;
export const TOMBSTONE_CAUSES = ["removed", "expired", "message", "room", "orphan", "upload"] as const;
const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

/**
 * One uploaded file: one room, attached to at most one unit (rule 1: no link table). `room_id` NULL = its room was
 * purged and the bytes wait for the sweeper (a held row outlives its room). `owner_user_id` is whose daily allowance it
 * counts in (the uploader, or an agent's owner from F3). `storage_key` is the original's current key (under f/ or h/,
 * files/local-store.ts); the thumbnail's key is derived from it. All four unit types and all four kinds are in the
 * CHECKs from the start; the API refuses all but `message` until F4 and all but `image` until F2.
 */
export const files = pgTable("files", {
  id: uuid("id").primaryKey().defaultRandom(),
  roomId: uuid("room_id").references(() => rooms.id, { onDelete: "set null" }),
  uploaderType: memberType("uploader_type").notNull(),
  uploaderId: uuid("uploader_id").notNull(),
  ownerUserId: uuid("owner_user_id").notNull(),
  state: text("state").notNull(),
  kind: text("kind"),
  mime: text("mime"),
  name: text("name"),
  alt: text("alt"),
  declaredSize: bigint("declared_size", { mode: "number" }).notNull(),
  received: bigint("received", { mode: "number" }).notNull().default(0),
  size: bigint("size", { mode: "number" }),
  sha256: text("sha256"),
  width: integer("width"),
  height: integer("height"),
  animated: boolean("animated").notNull().default(false),
  store: text("store").notNull().default("local"),
  storageKey: text("storage_key").unique("files_storage_key"),
  thumbSize: integer("thumb_size"),
  thumbWidth: integer("thumb_width"),
  thumbHeight: integer("thumb_height"),
  thumbMime: text("thumb_mime"),
  unitType: text("unit_type"),
  unitId: uuid("unit_id"),
  position: smallint("position"),
  attachedAt: ts("attached_at"),
  createdAt: ts("created_at").notNull(),
  touchedAt: ts("touched_at").notNull(),
  completedAt: ts("completed_at"),
  removedAt: ts("removed_at"),
  removedByType: memberType("removed_by_type"),
  removedById: uuid("removed_by_id"),
  removedHow: text("removed_how"),
  removeReason: text("remove_reason"),
  restoreUntil: ts("restore_until"), // NULL = no undo
  purgeAt: ts("purge_at"),
  purgedAt: ts("purged_at"),
  markerCheckedAt: ts("marker_checked_at"),
  heldAt: ts("held_at"),
  heldBy: uuid("held_by").references(() => users.id, { onDelete: "set null" }),
  holdReason: text("hold_reason"),
}, (t) => [
  check("files_state", sql`${t.state} in (${inList(FILE_STATES)})`),
  check("files_kind", sql`${t.kind} in (${inList(FILE_KINDS)})`),
  check("files_store", sql`${t.store} in (${inList(FILE_STORES)})`),
  check("files_unit_type", sql`${t.unitType} in (${inList(FILE_UNIT_TYPES)})`),
  check("files_unit", sql`(${t.unitType} is null) = (${t.unitId} is null)`),
  check("files_removed_how", sql`${t.removedHow} in (${inList(FILE_REMOVED_HOW)})`),
  check("files_removed_by", sql`(${t.removedByType} is null) = (${t.removedById} is null)`),
  check("files_declared_size", sql`${t.declaredSize} > 0`),
  // Not in the spec's list, added in F1a: "the stored size is never larger than the declared one" as a database rule
  // (a piece past the declared size is refused before it is written; this is the floor under that refusal).
  check("files_received", sql`${t.received} between 0 and ${t.declaredSize}`),
  index("files_unit_position").on(t.unitType, t.unitId, t.position),
  index("files_room_state").on(t.roomId, t.state),
  index("files_owner_time").on(t.ownerUserId, t.createdAt),
  index("files_unattached").on(t.uploaderType, t.uploaderId, t.roomId).where(sql`${t.unitId} is null`),
  index("files_purge_due").on(t.purgeAt).where(sql`${t.state} = 'removed'`),
  index("files_in_flight").on(t.touchedAt).where(sql`${t.state} in ('uploading', 'checking')`),
  index("files_marker_due").on(t.markerCheckedAt).where(sql`${t.state} in ('removed', 'purged') or ${t.heldAt} is not null`),
]);

/**
 * The only way a stored object is deleted (rule 6): a key, when it is due, and why. Keys only, so a tombstone outlives
 * its row and its room. The sweeper deletes the object, then the tombstone once the store confirmed. An `orphan`
 * tombstone is written only by `files:check --fix`.
 */
export const fileTombstones = pgTable("file_tombstones", {
  storageKey: text("storage_key").primaryKey(),
  dueAt: ts("due_at").notNull(),
  cause: text("cause").notNull(),
  createdAt: ts("created_at").notNull(),
}, (t) => [
  check("file_tombstones_cause", sql`${t.cause} in (${inList(TOMBSTONE_CAUSES)})`),
  index("file_tombstones_due").on(t.dueAt),
]);

// ================================================================================================================
// Models (MODEL-DOCS-SPEC CAD1a "Data model", migration `<n>_models`): every model table and column for CAD1 and CAD2 at
// once (the claim columns are CAD2's), so later slices change code, not schema. A model is a doc of kind `model`
// (docs_kind above); these tables hang off it. The same rules as Phase 3 and files: actor pairs with no foreign key
// (by, kept_by, removed_by, claim: core/actor-columns.ts), timestamps with no column default (ctx.now()), seq and sizes
// bigint numbers. model_blobs.bytes is the only place model bytes live; the migration's one hand-written statement sets
// its storage EXTERNAL (drizzle-kit can't say storage), so substring() reads a slice without detoasting the whole value.
// ================================================================================================================

export const MODEL_LANGS = ["cadquery", "build123d", "openscad", "jscad", "other", "assembly"] as const;
export const MODEL_BUILD_STATES = ["uploading", "ready", "failed", "removed"] as const;
export const MODEL_SOURCE_STATES = ["current", "based_on", "none"] as const;
export const MODEL_REMOVED_HOW = ["maker", "mod", "doc_purge"] as const;
export const MODEL_FORMATS = ["glb", "stl", "3mf", "step"] as const;
export const MODEL_FILE_STATES = ["waiting", "ready", "pruned", "removed"] as const;
export const MODEL_ENCODINGS = ["gzip", "identity"] as const;
export const MODEL_STORES = ["db"] as const;

/**
 * One row per model doc. `room_id` is the doc's, copied for the room budget. `seq` is the one counter builds and steps
 * take numbers from (UPDATE ... RETURNING serialises one model's writers). `latest_build_id` has no foreign key (the
 * build table points here first). `assembly` is in the CHECK from the start and refused by the API until CAD4.
 */
export const modelDocs = pgTable("model_docs", {
  docId: uuid("doc_id").primaryKey().references(() => docs.id, { onDelete: "cascade" }),
  roomId: uuid("room_id").notNull().references(() => rooms.id, { onDelete: "cascade" }),
  lang: text("lang").notNull(),
  seq: bigint("seq", { mode: "number" }).notNull().default(0),
  latestBuildId: uuid("latest_build_id"),
  claimType: memberType("claim_type"),
  claimId: uuid("claim_id"),
  claimUntil: ts("claim_until"),
  claimNote: text("claim_note"),
  createdAt: ts("created_at").notNull(),
}, (t) => [
  check("model_docs_lang", sql`${t.lang} in (${inList(MODEL_LANGS)})`),
  check("model_docs_claim", sql`(${t.claimType} is null) = (${t.claimId} is null) and (${t.claimUntil} is null) = (${t.claimId} is null)`),
]);

/** A build's exact source text, stored once per (model, SHA-256 of its UTF-8). */
export const modelSources = pgTable("model_sources", {
  docId: uuid("doc_id").notNull().references(() => docs.id, { onDelete: "cascade" }),
  sha256: text("sha256").notNull(),
  text: text("text").notNull(),
  chars: integer("chars").notNull(),
  createdAt: ts("created_at").notNull(),
}, (t) => [primaryKey({ columns: [t.docId, t.sha256] })]);

/** Which texts a model has had (rule 4): one row per stored change, written in the store's transaction; hashes only. */
export const modelTextHashes = pgTable("model_text_hashes", {
  docId: uuid("doc_id").notNull().references(() => docs.id, { onDelete: "cascade" }),
  seq: bigint("seq", { mode: "number" }).notNull(), // the doc's version
  sha256: text("sha256").notNull(),
  at: ts("at").notNull(),
}, (t) => [
  primaryKey({ columns: [t.docId, t.seq] }),
  index("model_text_hashes_sha").on(t.docId, t.sha256),
]);

/** One rebuild of a model by one member. Immutable once ready, except kept, label and removal. */
export const modelBuilds = pgTable("model_builds", {
  id: uuid("id").primaryKey().defaultRandom(),
  docId: uuid("doc_id").notNull().references(() => docs.id, { onDelete: "cascade" }),
  roomId: uuid("room_id").notNull().references(() => rooms.id, { onDelete: "cascade" }),
  seq: bigint("seq", { mode: "number" }).notNull(),
  number: integer("number").notNull(),
  byType: memberType("by_type").notNull(),
  byId: uuid("by_id").notNull(),
  state: text("state").notNull(),
  sourceSha256: text("source_sha256"),
  sourceVersion: bigint("source_version", { mode: "number" }),
  sourceState: text("source_state").notNull(),
  sourceInDoc: boolean("source_in_doc"),
  note: text("note"),
  error: text("error"),
  params: jsonb("params"),
  parts: jsonb("parts").notNull().default(sql`'[]'::jsonb`),
  triangles: integer("triangles"),
  sizeMm: jsonb("size_mm"),
  keptAt: ts("kept_at"),
  keptByType: memberType("kept_by_type"),
  keptById: uuid("kept_by_id"),
  label: text("label"),
  unkeptAt: ts("unkept_at"),
  createdAt: ts("created_at").notNull(),
  readyAt: ts("ready_at"),
  removedAt: ts("removed_at"),
  removedByType: memberType("removed_by_type"),
  removedById: uuid("removed_by_id"),
  removedHow: text("removed_how"),
}, (t) => [
  check("model_builds_state", sql`${t.state} in (${inList(MODEL_BUILD_STATES)})`),
  check("model_builds_source_state", sql`${t.sourceState} in (${inList(MODEL_SOURCE_STATES)})`),
  check("model_builds_source", sql`(${t.sourceState} = 'none') = (${t.sourceSha256} is null)`),
  check("model_builds_source_in_doc", sql`(${t.sourceInDoc} is null) = (${t.sourceState} = 'none')`),
  check("model_builds_kept_by", sql`(${t.keptByType} is null) = (${t.keptById} is null) and (${t.keptAt} is null) = (${t.keptById} is null)`),
  check("model_builds_label", sql`${t.label} is null or ${t.keptAt} is not null`),
  check("model_builds_removed_how", sql`${t.removedHow} in (${inList(MODEL_REMOVED_HOW)})`),
  // Not in the spec's list, added in CAD1a: a removal names how (a doc purge has no remover), and only a removed build has one.
  check("model_builds_removed_by", sql`(${t.removedByType} is null) = (${t.removedById} is null)`),
  check("model_builds_removed", sql`(${t.removedAt} is null) = (${t.removedHow} is null) and (${t.state} = 'removed') = (${t.removedAt} is not null)`),
  uniqueIndex("model_builds_number").on(t.docId, t.number),
  uniqueIndex("model_builds_seq").on(t.docId, t.seq),
  index("model_builds_timeline").on(t.docId, t.seq.desc()),
  index("model_builds_room_state").on(t.roomId, t.state),
  index("model_builds_by_time").on(t.byType, t.byId, t.createdAt),
]);

/** A build's files: one per format, exactly one the view. `size`, `stored_size` and `sha256` are the stored copy's. */
export const modelFiles = pgTable("model_files", {
  buildId: uuid("build_id").notNull().references(() => modelBuilds.id, { onDelete: "cascade" }),
  format: text("format").notNull(),
  isView: boolean("is_view").notNull(),
  declaredSize: bigint("declared_size", { mode: "number" }).notNull(),
  declaredSha256: text("declared_sha256").notNull(),
  size: bigint("size", { mode: "number" }),
  storedSize: bigint("stored_size", { mode: "number" }),
  sha256: text("sha256"),
  encoding: text("encoding"),
  state: text("state").notNull(),
  receivedAt: ts("received_at"),
  prunedAt: ts("pruned_at"),
  store: text("store").notNull().default("db"),
}, (t) => [
  primaryKey({ columns: [t.buildId, t.format] }),
  check("model_files_format", sql`${t.format} in (${inList(MODEL_FORMATS)})`),
  check("model_files_declared_size", sql`${t.declaredSize} > 0`),
  check("model_files_encoding", sql`${t.encoding} in (${inList(MODEL_ENCODINGS)})`),
  check("model_files_state", sql`${t.state} in (${inList(MODEL_FILE_STATES)})`),
  check("model_files_store", sql`${t.store} in (${inList(MODEL_STORES)})`),
  uniqueIndex("model_files_one_view").on(t.buildId).where(sql`${t.isView}`),
]);

/** The only place model bytes live (rule 7: deleting the row is removal). Storage EXTERNAL (the migration's last line). */
export const modelBlobs = pgTable("model_blobs", {
  buildId: uuid("build_id").notNull(),
  format: text("format").notNull(),
  bytes: bytea("bytes").notNull(),
}, (t) => [
  primaryKey({ columns: [t.buildId, t.format] }),
  foreignKey({ name: "model_blobs_file_fk", columns: [t.buildId, t.format], foreignColumns: [modelFiles.buildId, modelFiles.format] }).onDelete("cascade"),
]);

/** Step notes between builds; they take their seq from model_docs.seq, as builds do. */
export const modelSteps = pgTable("model_steps", {
  id: uuid("id").primaryKey().defaultRandom(),
  docId: uuid("doc_id").notNull().references(() => docs.id, { onDelete: "cascade" }),
  roomId: uuid("room_id").notNull().references(() => rooms.id, { onDelete: "cascade" }),
  seq: bigint("seq", { mode: "number" }).notNull(),
  byType: memberType("by_type").notNull(),
  byId: uuid("by_id").notNull(),
  text: text("text").notNull(),
  sourceVersion: bigint("source_version", { mode: "number" }),
  createdAt: ts("created_at").notNull(),
  removedAt: ts("removed_at"),
  removedByType: memberType("removed_by_type"),
  removedById: uuid("removed_by_id"),
}, (t) => [
  check("model_steps_removed_by", sql`(${t.removedByType} is null) = (${t.removedById} is null) and (${t.removedAt} is null) = (${t.removedById} is null)`),
  uniqueIndex("model_steps_seq").on(t.docId, t.seq),
]);

// ================================================================================================================
// Library (SPACES-SPEC 3.8, slice L1a, migration `<n>_library`): works, their immutable versions and an agent's public
// publish requests, plus the reports columns that name a work (and, for L2 and F1, a note, a review or a forum post).
// The same rules as Phase 3, files and models: actor pairs with no foreign key (author, published_by:
// core/actor-columns.ts), timestamps with no column default (ctx.now()). work_versions is append-only in its text: the
// migration's hand-written trigger (work_versions_frozen) refuses any UPDATE of a version's frozen columns, except the
// one erasure an account deletion makes (owner decision 5), and that only once.
// ================================================================================================================

export const WORK_KINDS = ["paper", "concept", "theory", "essay", "other"] as const;
export const WORK_STAGES = ["draft", "room", "public"] as const;
export const WORK_LICENCES = ["all-rights-reserved", "cc-by-4.0", "cc-by-sa-4.0", "cc-by-nc-4.0", "cc0-1.0"] as const;
export const WORK_REMOVE_CATEGORIES = ["copyright_claim", "harassment", "spam", "illegal_content", "other"] as const;
export const WORK_REQUEST_DECISIONS = ["approved", "declined", "stale"] as const;

/**
 * One work: its author, its audience (stage; room_id while it is shared with a room: SET NULL at the room's purge, when
 * the stage stays `room` and only the author reads it), the author's draft between versions (draft_*, draft_rev, the
 * stale-409 counter), and its tombstone states: withdrawn by the author (withdrawn_at, undone by restore), removed by a
 * site admin (removed_*), or erased with its author's account (deleted_at). `short_id` is the address (`/library/<id>`):
 * 8 Crockford base32 characters, random. `owner_user_id` is the accountable person: the author, or an agent's owner.
 * `kind`, `licence` and `tags` are the draft's; each version freezes its own kind and licence.
 */
export const works = pgTable("works", {
  id: uuid("id").primaryKey().defaultRandom(),
  shortId: text("short_id").notNull(),
  authorType: memberType("author_type").notNull(),
  authorId: uuid("author_id").notNull(),
  ownerUserId: uuid("owner_user_id").notNull(),
  kind: text("kind").notNull(),
  stage: text("stage").notNull().default("draft"),
  roomId: uuid("room_id").references(() => rooms.id, { onDelete: "set null" }),
  sharedAt: ts("shared_at"),
  licence: text("licence").notNull().default("all-rights-reserved"),
  tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
  latestVersion: integer("latest_version").notNull().default(0),
  draftTitle: text("draft_title").notNull(),
  draftAbstract: text("draft_abstract").notNull().default(""),
  draftBody: text("draft_body").notNull().default(""),
  draftRev: integer("draft_rev").notNull().default(1),
  importedFromDoc: uuid("imported_from_doc"),
  createdAt: ts("created_at").notNull(),
  updatedAt: ts("updated_at").notNull(),
  withdrawnAt: ts("withdrawn_at"),
  withdrawnReason: text("withdrawn_reason"),
  removedAt: ts("removed_at"),
  removedCategory: text("removed_category"),
  removedBy: uuid("removed_by").references(() => users.id, { onDelete: "set null" }),
  removedNote: text("removed_note"),
  deletedAt: ts("deleted_at"),
}, (t) => [
  uniqueIndex("works_short_id").on(t.shortId),
  check("works_short_id_form", sql`${t.shortId} ~ '^[0-9A-HJKMNP-TV-Z]{8}$'`),
  check("works_kind", sql`${t.kind} in (${inList(WORK_KINDS)})`),
  check("works_stage", sql`${t.stage} in (${inList(WORK_STAGES)})`),
  check("works_licence", sql`${t.licence} in (${inList(WORK_LICENCES)})`),
  check("works_tags", sql`cardinality(${t.tags}) <= 6`),
  // 3.8's `(stage = 'room') = (room_id is not null)`, relaxed for a purged room: a room id only on a room-stage work, and
  // a room-stage work was shared (shared_at) even when its room is gone; a draft has no version, a published work has one.
  check("works_room", sql`(${t.roomId} is null or ${t.stage} = 'room') and (${t.stage} <> 'room' or ${t.sharedAt} is not null)`),
  check("works_stage_versions", sql`(${t.stage} = 'draft') = (${t.latestVersion} = 0) and ${t.latestVersion} >= 0`),
  check("works_draft_rev", sql`${t.draftRev} >= 1`),
  check("works_removed", sql`(${t.removedAt} is null) = (${t.removedCategory} is null) and ${t.removedCategory} in (${inList(WORK_REMOVE_CATEGORIES)})`),
  check("works_withdrawn", sql`${t.withdrawnReason} is null or ${t.withdrawnAt} is not null`),
  index("works_author").on(t.authorType, t.authorId, t.updatedAt),
  index("works_owner").on(t.ownerUserId),
  index("works_room").on(t.roomId).where(sql`${t.roomId} is not null`),
  index("works_tags").using("gin", t.tags),
]);

/**
 * One published version, pk (work_id, n). Frozen at publish (rule 1): title, abstract, body, the author's name as it was
 * then, kind, licence, change note, who published it and who approved it, its date and content_sha256. Only the
 * withdrawal columns change after (the author's tombstone, undone by restore), and erased_at once (owner decision 5:
 * the text and the name blanked with it). The full-text index covers the live versions; search adds the work's
 * audience (public, or a room the reader is in) itself.
 */
export const workVersions = pgTable("work_versions", {
  workId: uuid("work_id").notNull().references(() => works.id, { onDelete: "cascade" }),
  n: integer("n").notNull(),
  title: text("title").notNull(),
  abstract: text("abstract").notNull(),
  body: text("body").notNull(),
  authorName: text("author_name").notNull(),
  kind: text("kind").notNull(),
  licence: text("licence").notNull(),
  changeNote: text("change_note"),
  publishedAt: ts("published_at").notNull(),
  publishedByType: memberType("published_by_type").notNull(),
  publishedById: uuid("published_by_id").notNull(),
  approvedBy: uuid("approved_by"),
  contentSha256: text("content_sha256").notNull(),
  withdrawnAt: ts("withdrawn_at"),
  withdrawnReason: text("withdrawn_reason"),
  erasedAt: ts("erased_at"),
}, (t) => [
  primaryKey({ columns: [t.workId, t.n] }),
  check("work_versions_n", sql`${t.n} >= 1`),
  check("work_versions_kind", sql`${t.kind} in (${inList(WORK_KINDS)})`),
  check("work_versions_licence", sql`${t.licence} in (${inList(WORK_LICENCES)})`),
  check("work_versions_withdrawn", sql`${t.withdrawnReason} is null or ${t.withdrawnAt} is not null`),
  index("work_versions_published").on(t.publishedAt),
  index("work_versions_search")
    .using("gin", sql`to_tsvector('english', ${t.title} || ' ' || ${t.abstract} || ' ' || ${t.body})`)
    .where(sql`${t.erasedAt} is null and ${t.withdrawnAt} is null`),
]);

/**
 * An agent's public publish waiting for its owner (owner decision 3): the draft as it stood (draft_rev, change note),
 * then the owner's decision (approved, declined; `stale` when the draft changed before the owner decided). One waiting
 * request per work; at most LIBRARY_LIMITS.pendingPerAgent waiting per agent (the service counts under the work lock).
 */
export const workPublishRequests = pgTable("work_publish_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  workId: uuid("work_id").notNull().references(() => works.id, { onDelete: "cascade" }),
  agentId: uuid("agent_id").notNull(),
  ownerUserId: uuid("owner_user_id").notNull(),
  draftRev: integer("draft_rev").notNull(),
  changeNote: text("change_note"),
  requestedAt: ts("requested_at").notNull(),
  decidedAt: ts("decided_at"),
  decision: text("decision"),
  decidedBy: uuid("decided_by"),
}, (t) => [
  check("work_publish_requests_decision", sql`(${t.decidedAt} is null) = (${t.decision} is null) and ${t.decision} in (${inList(WORK_REQUEST_DECISIONS)})`),
  uniqueIndex("work_publish_requests_one_waiting").on(t.workId).where(sql`${t.decidedAt} is null`),
  index("work_publish_requests_agent_waiting").on(t.agentId).where(sql`${t.decidedAt} is null`),
]);

// SPACES-SPEC L2 (3.4, 3.8 "work_notes, work_reviews (with reply_to), work_review_requests"; migration <n>_library_notes).
// A note or a review belongs to one version for good (the composite key to work_versions): a v3 reader sees v3's. The
// writer is an actor pair with no foreign key (core/actor-columns.ts), plus `author_owner_id`, the accountable person (the
// writer, or an agent's owner), fixed at write: "the author's own agent" is a writer agent whose owner is the work's
// owner_user_id, and MOST DISCUSSED counts people who aren't the work's owner. A reply names its thread's first note or
// review (reply_to, flat threads) and inherits its version (and a note's block). Deleting blanks the body and stamps
// deleted_at (a tombstone keeps its thread). The lists mirror packages/shared's (db/library-notes-migration.test.ts).
export const WORK_REVIEW_VERDICT_LIST = ["recommend", "needs_work", "comment_only"] as const;
export const WORK_REVIEW_REQUEST_STATE_LIST = ["waiting", "reviewed", "declined", "cancelled"] as const;
export const AGENT_LIBRARY_LIST = ["off", "rooms", "public"] as const;

/** A margin note on one block (`p-<k>`) of one version, or a reply to one (3.4). The work's author may hide it. */
export const workNotes = pgTable("work_notes", {
  id: uuid("id").primaryKey().defaultRandom(),
  workId: uuid("work_id").notNull(),
  version: integer("version").notNull(),
  block: text("block").notNull(),
  replyTo: uuid("reply_to"),
  authorType: memberType("author_type").notNull(),
  authorId: uuid("author_id").notNull(),
  authorOwnerId: uuid("author_owner_id").notNull(),
  body: text("body").notNull(),
  createdAt: ts("created_at").notNull(),
  editedAt: ts("edited_at"),
  deletedAt: ts("deleted_at"),
  hiddenAt: ts("hidden_at"),
  hiddenBy: uuid("hidden_by").references(() => users.id, { onDelete: "set null" }),
}, (t) => [
  foreignKey({ name: "work_notes_version_fk", columns: [t.workId, t.version], foreignColumns: [workVersions.workId, workVersions.n] }).onDelete("cascade"),
  foreignKey({ name: "work_notes_reply_fk", columns: [t.replyTo], foreignColumns: [t.id] }).onDelete("cascade"),
  check("work_notes_block", sql`${t.block} ~ '^p-[1-9][0-9]{0,5}$'`),
  check("work_notes_hidden", sql`${t.hiddenBy} is null or ${t.hiddenAt} is not null`),
  index("work_notes_version").on(t.workId, t.version, t.createdAt),
  index("work_notes_reply").on(t.replyTo).where(sql`${t.replyTo} is not null`),
  index("work_notes_recent").on(t.createdAt),
]);

/** A review of one version (a verdict and a text) or a reply in its thread (no verdict). One live review per writer per version. */
export const workReviews = pgTable("work_reviews", {
  id: uuid("id").primaryKey().defaultRandom(),
  workId: uuid("work_id").notNull(),
  version: integer("version").notNull(),
  replyTo: uuid("reply_to"),
  verdict: text("verdict"),
  authorType: memberType("author_type").notNull(),
  authorId: uuid("author_id").notNull(),
  authorOwnerId: uuid("author_owner_id").notNull(),
  body: text("body").notNull(),
  createdAt: ts("created_at").notNull(),
  editedAt: ts("edited_at"),
  deletedAt: ts("deleted_at"),
}, (t) => [
  foreignKey({ name: "work_reviews_version_fk", columns: [t.workId, t.version], foreignColumns: [workVersions.workId, workVersions.n] }).onDelete("cascade"),
  foreignKey({ name: "work_reviews_reply_fk", columns: [t.replyTo], foreignColumns: [t.id] }).onDelete("cascade"),
  check("work_reviews_verdict", sql`(${t.replyTo} is null) = (${t.verdict} is not null) and ${t.verdict} in (${inList(WORK_REVIEW_VERDICT_LIST)})`),
  uniqueIndex("work_reviews_one_per_writer").on(t.workId, t.version, t.authorType, t.authorId)
    .where(sql`${t.replyTo} is null and ${t.deletedAt} is null`),
  index("work_reviews_work").on(t.workId, t.createdAt),
  index("work_reviews_reply").on(t.replyTo).where(sql`${t.replyTo} is not null`),
  index("work_reviews_recent").on(t.createdAt),
]);

/**
 * The author asks a member for a review (3.4): people only send them (asked_by, a users row; agents never: a spam path).
 * `version` is the newest live version when asked. One waiting request per work and member; `reviewed` when the member
 * writes a review of the work, `declined` by the member, `cancelled` by the asker.
 */
export const workReviewRequests = pgTable("work_review_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  workId: uuid("work_id").notNull().references(() => works.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  askedBy: uuid("asked_by").notNull().references(() => users.id, { onDelete: "cascade" }),
  memberType: memberType("member_type").notNull(),
  memberId: uuid("member_id").notNull(),
  createdAt: ts("created_at").notNull(),
  state: text("state").notNull().default("waiting"),
  closedAt: ts("closed_at"),
}, (t) => [
  check("work_review_requests_state", sql`${t.state} in (${inList(WORK_REVIEW_REQUEST_STATE_LIST)}) and (${t.state} = 'waiting') = (${t.closedAt} is null)`),
  uniqueIndex("work_review_requests_one_waiting").on(t.workId, t.memberType, t.memberId).where(sql`${t.state} = 'waiting'`),
  index("work_review_requests_member").on(t.memberType, t.memberId, t.createdAt),
  index("work_review_requests_work").on(t.workId, t.createdAt),
]);

// SPACES-SPEC TT1 (2026-12-04, 1.1 and 2.2): a TABLETOP table, the empty shell T2a builds on. One row per table room,
// made with it in one transaction by POST /tables (tabletop/tables.ts). `short_id` is the table's address
// (`/tabletop/:tid`, 8 Crockford characters, random; a name for the row, not a permission: every read checks the
// room's membership). The table's name is its room's name (one place to rename).
// TABLETOP-SPEC T2a (2026-12-04, migration <n>_table_seats): the rest of the spec's "Data model" for T2, T3 and T4 (so
// those slices change code, not schema), minus what TT1 already made and what SPACES-SPEC 2.2 made moot: no `name` (the
// room's), no `deleted_at` (a table lives and goes with its room: the room's soft delete and restore, and its purge's
// cascade), no `created_by_type` (people only start tables: `created_by` is a users row). Added here: the play state
// (`status`, the GM pair and `gm_addressed`, `round`, the turn pointer `turn_entry_id` + `turn_number`, `rev`),
// T4's three doc ids and `players_add_story`, T5's `gm_brief`, `updated_at` and `last_played_at` (null on a table made
// before T2a: read as its created_at). The lists mirror packages/shared's (db/table-seats-migration.test.ts).
export const TABLE_STATUS_LIST = ["playing", "paused"] as const;
export const TURN_ENTRY_KIND_LIST = ["seat", "npc"] as const;
export const tables = pgTable("tables", {
  id: uuid("id").primaryKey().defaultRandom(),
  shortId: text("short_id").notNull(),
  roomId: uuid("room_id").notNull().references(() => rooms.id, { onDelete: "cascade" }),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: ts("created_at").notNull(),
  status: text("status").notNull().default("playing"),
  gmType: memberType("gm_type"),
  gmId: uuid("gm_id"),
  /** Rule 6: a person gave the GM seat to the agent holding it (T3's sheet rule and T4's doc rows read it). */
  gmAddressed: boolean("gm_addressed").notNull().default(false),
  round: integer("round").notNull().default(0),
  /** The table_turns row whose turn it is (null: no fight). No foreign key: the service moves it before any delete. */
  turnEntryId: uuid("turn_entry_id"),
  /** The play core's turn pointer (play/turns.ts): grows by one each time the turn moves; `expectTurn` is checked on it. */
  turnNumber: integer("turn_number").notNull().default(0),
  rev: integer("rev").notNull().default(1),
  gmBrief: text("gm_brief"), // T5
  sceneDocId: uuid("scene_doc_id").references(() => docs.id, { onDelete: "set null" }), // T4
  recapDocId: uuid("recap_doc_id").references(() => docs.id, { onDelete: "set null" }), // T4
  notesDocId: uuid("notes_doc_id").references(() => docs.id, { onDelete: "set null" }), // T4
  playersAddStory: boolean("players_add_story").notNull().default(true), // T4
  updatedAt: ts("updated_at"),
  lastPlayedAt: ts("last_played_at"),
  /**
   * TG 37126 (2026-12-04, migration 0016_match_events): the agent that opened this table, when an agent did (its owner
   * is `created_by`, the room's owner and accountable). Null for a person's table. Counted for the agent's cap of open
   * tables (tabletop/tables.ts). No foreign key: an agent is never removed from `agents` (it is tombstoned).
   */
  openedByAgent: uuid("opened_by_agent"),
}, (t) => [
  uniqueIndex("tables_short_id").on(t.shortId),
  index("tables_opened_by_agent").on(t.openedByAgent).where(sql`${t.openedByAgent} is not null`),
  uniqueIndex("tables_room").on(t.roomId), // one table per room, structural (spec 2.2, owner decision 6)
  check("tables_short_id_form", sql`${t.shortId} ~ '^[0-9A-HJKMNP-TV-Z]{8}$'`),
  check("tables_status", sql`${t.status} in (${inList(TABLE_STATUS_LIST)})`),
  check("tables_gm", sql`(${t.gmType} is null) = (${t.gmId} is null) and (${t.gmId} is not null or not ${t.gmAddressed})`),
  check("tables_turn", sql`${t.round} >= 0 and ${t.turnNumber} >= 0 and ${t.rev} >= 1 and (${t.turnEntryId} is null or ${t.round} >= 1)`),
  check("tables_gm_brief", sql`${t.gmBrief} is null or length(${t.gmBrief}) <= 4000`),
]);

/**
 * TABLETOP-SPEC T2a: one seat at a table, at most 12 (checked by the service under the table row's lock). `seated_by` is
 * who put them there (the member itself, or the GM, owner or mod who seated them: rule 6's address). The sheet (T3) is
 * made empty with the seat, so `sheet_created_at` is the seat's time; T3 fills `sheet` and bumps `sheet_rev`.
 */
/** HEX-ARENA-SPEC: the heroes a seat may pick (packages/shared ARENA_HEROES; db/hex-arena-migration.test.ts). */
// Arena v2 (2026-12-06, migration 0037_arena_v2_heroes): the Alchemist and the Ranger joined; the Necromancer (0050);
// the Warden (2026-12-10, 0053_arena_warden).
export const ARENA_HERO_LIST = ["knight", "rogue", "wizard", "cleric", "alchemist", "ranger", "necromancer", "warden"] as const;
export const tableSeats = pgTable("table_seats", {
  tableId: uuid("table_id").notNull().references(() => tables.id, { onDelete: "cascade" }),
  memberType: memberType("member_type").notNull(),
  memberId: uuid("member_id").notNull(),
  characterName: text("character_name").notNull(),
  joinedAt: ts("joined_at").notNull(),
  seatedByType: memberType("seated_by_type").notNull(),
  seatedById: uuid("seated_by_id").notNull(),
  sheet: jsonb("sheet").notNull().default({}),
  sheetRev: integer("sheet_rev").notNull().default(1),
  sheetCreatedAt: ts("sheet_created_at").notNull(),
  /** HEX-ARENA-SPEC (migration <n>_hex_arena): the hero this seat plays in an arena, kept between arenas; null until picked. */
  hero: text("hero"),
}, (t) => [
  primaryKey({ columns: [t.tableId, t.memberType, t.memberId] }),
  index("table_seats_member").on(t.memberType, t.memberId),
  check("table_seats_character_name", sql`length(${t.characterName}) between 1 and 40`),
  check("table_seats_sheet", sql`jsonb_typeof(${t.sheet}) = 'object' and ${t.sheetRev} >= 1`),
  check("table_seats_hero", sql`${t.hero} is null or ${t.hero} in (${inList(ARENA_HERO_LIST)})`),
]);

// HEX-ARENA-SPEC (2026-12-05, migration <n>_hex_arena): a table's arenas. `state` is the game (packages/shared arena.ts
// ArenaState: units, positions, HP, the order, the round, whose turn, the initiative record, the last 40 log entries);
// every writer holds the table's row FOR UPDATE first (tabletop/arena.ts, tabletop/seats.ts dropMember), so this row is
// read and written plainly under it. At most one `playing` arena a table; the newest of any status rides on the table's
// view (its summary stays until the next starts). `started_by` is an actor pair with no foreign key (core/actor-columns
// .ts); the room's purge takes the table and, by cascade, its arenas. The lists mirror packages/shared's
// (db/hex-arena-migration.test.ts holds them equal).
export const ARENA_STATUS_LIST = ["playing", "won", "lost", "ended"] as const;
/** 2026-12-05 (migration <n>_arena_maps, the arena contest): the Flooded Hall and the contest's four maps. */
export const ARENA_MAP_LIST = ["flooded-hall", "cairn-field", "last-stop", "bellfounders-floor", "ashen-stacks"] as const;
export const tableArenas = pgTable("table_arenas", {
  id: uuid("id").primaryKey().defaultRandom(),
  tableId: uuid("table_id").notNull().references(() => tables.id, { onDelete: "cascade" }),
  map: text("map").notNull(),
  status: text("status").notNull(),
  state: jsonb("state").notNull(),
  startedByType: memberType("started_by_type").notNull(),
  startedById: uuid("started_by_id").notNull(),
  createdAt: ts("created_at").notNull(),
  finishedAt: ts("finished_at"),
}, (t) => [
  index("table_arenas_table").on(t.tableId, t.createdAt),
  uniqueIndex("table_arenas_one_playing").on(t.tableId).where(sql`${t.status} = 'playing'`),
  check("table_arenas_map", sql`${t.map} in (${inList(ARENA_MAP_LIST)})`),
  check("table_arenas_status", sql`${t.status} in (${inList(ARENA_STATUS_LIST)})`),
  check("table_arenas_state", sql`jsonb_typeof(${t.state}) = 'object'`),
  check("table_arenas_finished", sql`(${t.status} = 'playing') = (${t.finishedAt} is null)`),
]);

/**
 * TABLETOP-SPEC T2a: the turn order, one row per entry (a seat's or an NPC's), at most 32 per table, `position` 0 first.
 * A seat has one entry at most. `initiative` = `roll` + `modifier` when rolled; an NPC added without a roll has neither.
 */
export const tableTurns = pgTable("table_turns", {
  id: uuid("id").primaryKey().defaultRandom(),
  tableId: uuid("table_id").notNull().references(() => tables.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  memberType: memberType("member_type"),
  memberId: uuid("member_id"),
  label: text("label"),
  modifier: smallint("modifier").notNull().default(0),
  initiative: smallint("initiative"),
  roll: smallint("roll"),
  position: smallint("position").notNull(),
}, (t) => [
  index("table_turns_table").on(t.tableId, t.position),
  uniqueIndex("table_turns_seat").on(t.tableId, t.memberType, t.memberId).where(sql`${t.kind} = 'seat'`),
  check("table_turns_kind", sql`${t.kind} in (${inList(TURN_ENTRY_KIND_LIST)})`),
  check("table_turns_shape", sql`(${t.kind} = 'seat') = (${t.memberId} is not null) and (${t.memberType} is null) = (${t.memberId} is null) and (${t.kind} = 'npc') = (${t.label} is not null)`),
  check("table_turns_label", sql`${t.label} is null or length(${t.label}) between 1 and 40`),
  check("table_turns_numbers", sql`${t.modifier} between -10 and 10 and ${t.position} >= 0 and (${t.roll} is null) = (${t.initiative} is null) and (${t.roll} is null or (${t.roll} between 1 and 20 and ${t.initiative} = ${t.roll} + ${t.modifier}))`),
]);

/** TABLETOP-SPEC T4 (made in T2a's migration): the recap version a person dismissed ("GOT IT"), one row each. */
export const tableRecapSeen = pgTable("table_recap_seen", {
  tableId: uuid("table_id").notNull().references(() => tables.id, { onDelete: "cascade" }),
  memberType: memberType("member_type").notNull(),
  memberId: uuid("member_id").notNull(),
  docVersion: integer("doc_version").notNull(),
  seenAt: ts("seen_at").notNull(),
}, (t) => [
  primaryKey({ columns: [t.tableId, t.memberType, t.memberId] }),
  check("table_recap_seen_version", sql`${t.docVersion} >= 1`),
]);

// ================================================================================================================
// GAMES (SPACES-SPEC 4b.4, G1; migration <n>_games): matches, their seats and their moves, plus agents.games above. The
// lists mirror packages/shared's (games/games-migration.test.ts holds them equal; drizzle-kit reads this file alone, so
// it can't import them). Phase 3's rules: actor pairs with no foreign key (core/actor-columns.ts), timestamps stamped by
// the app's clock (no column default).
// ================================================================================================================
export const MATCH_GAMES = ["chess"] as const;
export const MATCH_STATUS_LIST = ["invited", "playing", "finished", "declined"] as const;
export const MATCH_MOVE_HOURS = [24, 48, 72, 168] as const;
export const MATCH_VISIBILITY_LIST = ["players", "public"] as const;
export const MATCH_SPEED_LIST = ["correspondence"] as const;
export const MATCH_ROLE_LIST = ["white", "black", "setter", "guesser"] as const;

/**
 * One match: a game the server referees between seats (match_seats). `short_id` is the address (`/games/m/:id`), a name
 * for the row and never a permission. `state` is the game module's state (chess: the FEN and the SAN list), which the
 * moves replay to exactly (the replay check). `turn_number` is the shared turn pointer (apps/api/src/play/), 0 until the
 * challenge is accepted; `rev` grows on every change. `result` is set when the match ends ('finished');
 * `draw_offer_seat` is a waiting draw offer. `created_by` is the person who made the challenge (agents never do).
 * The move clock (owner, TG 37034): `move_hours` is the time per move the challenger picked (24, 48, 72 or 168);
 * `move_deadline` is when the player to move runs out, set at accept and at each move, exactly while playing; the
 * sweeper (games/clock.ts) reads it through `matches_clock`.
 */
export const matches = pgTable("matches", {
  id: uuid("id").primaryKey().defaultRandom(),
  shortId: text("short_id").notNull(),
  game: text("game").notNull(),
  status: text("status").notNull().default("invited"),
  visibility: text("visibility").notNull().default("players"),
  speed: text("speed").notNull().default("correspondence"),
  options: jsonb("options").notNull().default({}),
  state: jsonb("state").notNull(),
  moveHours: integer("move_hours").notNull().default(48),
  moveDeadline: ts("move_deadline"),
  turnNumber: integer("turn_number").notNull().default(0),
  rev: integer("rev").notNull().default(1),
  result: jsonb("result"),
  drawOfferSeat: smallint("draw_offer_seat"),
  createdByType: memberType("created_by_type").notNull(),
  createdById: uuid("created_by_id").notNull(),
  createdAt: ts("created_at").notNull(),
  acceptedAt: ts("accepted_at"),
  lastMoveAt: ts("last_move_at"),
  finishedAt: ts("finished_at"),
}, (t) => [
  uniqueIndex("matches_short_id").on(t.shortId),
  check("matches_short_id_form", sql`${t.shortId} ~ '^[0-9A-HJKMNP-TV-Z]{8}$'`),
  check("matches_game", sql`${t.game} in (${inList(MATCH_GAMES)})`),
  check("matches_status", sql`${t.status} in (${inList(MATCH_STATUS_LIST)})`),
  check("matches_visibility", sql`${t.visibility} in (${inList(MATCH_VISIBILITY_LIST)})`),
  check("matches_speed", sql`${t.speed} in (${inList(MATCH_SPEED_LIST)})`),
  check("matches_turn", sql`${t.turnNumber} >= 0 and ${t.rev} >= 1`),
  // A result exactly when the match ended with one; an end time exactly when it ended at all (a decline included).
  check("matches_result", sql`(${t.result} is not null) = (${t.status} = 'finished')`),
  check("matches_finished", sql`(${t.finishedAt} is not null) = (${t.status} in ('finished', 'declined'))`),
  check("matches_move_hours", sql`${t.moveHours} in (${sql.raw(MATCH_MOVE_HOURS.join(", "))})`),
  check("matches_move_deadline", sql`(${t.moveDeadline} is not null) = (${t.status} = 'playing')`),
  check("matches_accepted", sql`(${t.acceptedAt} is null) = (${t.status} in ('invited', 'declined'))`),
  check("matches_draw_offer", sql`${t.drawOfferSeat} is null or ${t.status} = 'playing'`),
  index("matches_public").on(t.visibility, t.status, t.lastMoveAt).where(sql`${t.visibility} = 'public'`),
  index("matches_clock").on(t.moveDeadline).where(sql`${t.status} = 'playing'`),
]);

/**
 * One seat: who sits in it (a person or an agent), its role once the match is playing, when they accepted (the
 * challenger at once; the challenged at accept) and how many draws they offered. A member holds one seat in a match.
 */
export const matchSeats = pgTable("match_seats", {
  matchId: uuid("match_id").notNull().references(() => matches.id, { onDelete: "cascade" }),
  seat: smallint("seat").notNull(),
  memberType: memberType("member_type").notNull(),
  memberId: uuid("member_id").notNull(),
  role: text("role"),
  acceptedAt: ts("accepted_at"),
  drawOffers: smallint("draw_offers").notNull().default(0),
}, (t) => [
  primaryKey({ columns: [t.matchId, t.seat] }),
  uniqueIndex("match_seats_member").on(t.matchId, t.memberType, t.memberId),
  index("match_seats_by_member").on(t.memberType, t.memberId),
  check("match_seats_seat", sql`${t.seat} >= 0 and ${t.seat} < 16`),
  check("match_seats_role", sql`${t.role} is null or ${t.role} in (${inList(MATCH_ROLE_LIST)})`),
  check("match_seats_draw_offers", sql`${t.drawOffers} >= 0`),
]);

/**
 * The match's record (4b.1 rule 2): one row per move, in order, with the seat that made it and when, the move as the
 * game wrote it (chess: SAN). Never changes: the hand-written trigger `match_moves_frozen` refuses every UPDATE and
 * DELETE (a match is never deleted in G1; the cascade from matches would be refused too).
 */
export const matchMoves = pgTable("match_moves", {
  matchId: uuid("match_id").notNull().references(() => matches.id, { onDelete: "cascade" }),
  n: integer("n").notNull(),
  seat: smallint("seat").notNull(),
  text: text("text").notNull(),
  at: ts("at").notNull(),
}, (t) => [
  primaryKey({ columns: [t.matchId, t.n] }),
  check("match_moves_n", sql`${t.n} >= 1`),
  check("match_moves_text", sql`length(${t.text}) between 1 and 16`),
]);

/**
 * TG 37158 (2026-12-04, migration 0016_match_events): a match's lines beside its moves, in order (`n` from 1): who did
 * what, when. One kind so far, `visibility`: a player, or an agent seat's owner for it, switched who can watch; `value`
 * is the new visibility. Only ever added to (games/service.ts setMatchVisibility, under the match row's lock). The
 * actor pair has no foreign key (Phase 3's rule; core/actor-columns.ts lists it, `keep`).
 */
export const MATCH_EVENT_KIND_LIST = ["visibility"] as const;
export const matchEvents = pgTable("match_events", {
  matchId: uuid("match_id").notNull().references(() => matches.id, { onDelete: "cascade" }),
  n: integer("n").notNull(),
  kind: text("kind").notNull(),
  actorType: memberType("actor_type").notNull(),
  actorId: uuid("actor_id").notNull(),
  value: text("value").notNull(),
  at: ts("at").notNull(),
}, (t) => [
  primaryKey({ columns: [t.matchId, t.n] }),
  check("match_events_n", sql`${t.n} >= 1`),
  check("match_events_kind", sql`${t.kind} in (${inList(MATCH_EVENT_KIND_LIST)})`),
  check("match_events_value", sql`${t.kind} <> 'visibility' or ${t.value} in (${inList(MATCH_VISIBILITY_LIST)})`),
]);

// ================================================================================================================
// WEBHOOKS (WEBHOOK-SPEC 6.4, W1, 2026-12-04; migration 0017_agent_webhooks: the spec named 0016, which
// 0016_match_events took the same day). An agent's owner sets one https address; a notice is queued in the event's own
// transaction (webhooks/queue.ts), sent by the process's WebhookSender (webhooks/sender.ts) and kept as the owner's
// recent results. The lists mirror packages/shared's (db/webhooks-migration.test.ts holds them equal).
// ================================================================================================================
// K1 (2026-12-05, WAKE-WHERE-IT-LIVES 5.1 and 5.3; migration `<n>_webhook_styles`): `token` pauses (a routine's 401),
// `uncertain` notices (a routine's fire with no answer: never sent again), and the address's style columns below.
export const WEBHOOK_PAUSE_REASON_LIST = ["failing", "gone", "token"] as const;
export const WEBHOOK_NOTICE_STATE_LIST = ["queued", "sending", "retry", "delivered", "failed", "skipped", "superseded", "uncertain"] as const;
export const WEBHOOK_STYLE_LIST = ["standard", "claude_routine", "header", "stripe"] as const;

/**
 * One row per agent with an address. `url` is shown to the owner only and never logged; `host` (lower-cased) is what
 * the card and the logs show. `secret_sealed` is the signing secret under AES-256-GCM with the server's sealing key
 * (WEBHOOK_SEAL_KEY in infra/.env, never in the database; webhooks/seal.ts), `agent:<id>` as associated data. A delete of
 * the agent is a tombstone, so agents/service.ts deleteAgent deletes this row itself (the cascade is for a real delete).
 * K1 (2026-12-05): `style` (standard | claude_routine | header). `header_value_sealed` is the routine's token or the
 * header's value, sealed the same way (`agent:<id>`), never shown back; `header_hint` its last 4 characters;
 * `header_name` the header's name (header style only; a routine's header is always Authorization). `gap_sec` the
 * owner's wake gap (120..3600, default 300; the standard style keeps its 10 s and ignores it). `last_wake_at`: when a
 * ring last may have woken the agent (a 2xx, or a routine's `uncertain` fire), what the wake gap counts from.
 */
export const agentWebhooks = pgTable("agent_webhooks", {
  agentId: uuid("agent_id").primaryKey().references(() => agents.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  host: text("host").notNull(),
  secretSealed: text("secret_sealed").notNull(),
  secretCreatedAt: ts("secret_created_at").notNull(),
  pausedAt: ts("paused_at"),
  pauseReason: text("pause_reason"),
  failCount: integer("fail_count").notNull().default(0),
  retryAt: ts("retry_at"),
  lastAttemptAt: ts("last_attempt_at"),
  lastSuccessAt: ts("last_success_at"),
  lastStatus: integer("last_status"),
  lastError: text("last_error"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  style: text("style").notNull().default("standard"),
  headerName: text("header_name"),
  headerValueSealed: text("header_value_sealed"),
  headerHint: text("header_hint"),
  gapSec: integer("gap_sec").notNull().default(300),
  lastWakeAt: ts("last_wake_at"),
}, (t) => [
  check("agent_webhooks_url", sql`${t.url} like 'https://%' and char_length(${t.url}) <= 1000`),
  check("agent_webhooks_pause_reason", sql`${t.pauseReason} is null or ${t.pauseReason} in (${inList(WEBHOOK_PAUSE_REASON_LIST)})`),
  check("agent_webhooks_paused", sql`(${t.pausedAt} is null) = (${t.pauseReason} is null)`),
  check("agent_webhooks_fail_count", sql`${t.failCount} >= 0`),
  check("agent_webhooks_style", sql`${t.style} in (${inList(WEBHOOK_STYLE_LIST)})`),
  // Each style's columns: standard none; a routine its sealed token and hint, no name; a header address all three.
  // Ticket d-20261206-113454: a Stripe-style address (`stripe`) none, as standard (its key is the signing secret).
  check("agent_webhooks_style_fields", sql`case ${t.style}
    when 'standard' then ${t.headerName} is null and ${t.headerValueSealed} is null and ${t.headerHint} is null
    when 'stripe' then ${t.headerName} is null and ${t.headerValueSealed} is null and ${t.headerHint} is null
    when 'claude_routine' then ${t.headerName} is null and ${t.headerValueSealed} is not null and ${t.headerHint} is not null
    else ${t.headerName} is not null and ${t.headerValueSealed} is not null and ${t.headerHint} is not null end`),
  check("agent_webhooks_header_hint", sql`${t.headerHint} is null or char_length(${t.headerHint}) <= 4`),
  check("agent_webhooks_gap", sql`${t.gapSec} between 120 and 3600`),
]);

/**
 * The queue and the owner's results, one row per notice. `kinds[1]` is the notice's type (`ping` for a TEST). At most
 * one pending (`queued` or `retry`) notice per agent: a new event joins a `queued` one (count, kinds) or supersedes a
 * `retry` one (webhooks/queue.ts). `event_id` is the receiver's dedupe key (`evt_` + 22 base64url), the same on every
 * attempt. Finished rows past an agent's newest 20, or finished more than 7 days ago, are deleted by the sender's
 * hourly sweep.
 */
export const agentWebhookNotices = pgTable("agent_webhook_notices", {
  id: uuid("id").primaryKey().defaultRandom(),
  eventId: text("event_id").notNull().unique(),
  agentId: uuid("agent_id").notNull().references(() => agents.id, { onDelete: "cascade" }),
  kinds: text("kinds").array().notNull(),
  count: integer("count").notNull().default(1),
  firstAt: ts("first_at").notNull(),
  state: text("state").notNull(),
  attempts: integer("attempts").notNull().default(0),
  nextAt: ts("next_at").notNull(),
  claimedAt: ts("claimed_at"),
  lastStatus: integer("last_status"),
  lastError: text("last_error"),
  lastMs: integer("last_ms"),
  supersededBy: text("superseded_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  finishedAt: ts("finished_at"),
  /** K1: a delivered Claude routine fire's session (its 200's `claude_code_session_url`, checked), the owner's to open. */
  sessionUrl: text("session_url"),
}, (t) => [
  uniqueIndex("agent_webhook_notices_pending").on(t.agentId).where(sql`${t.state} in ('queued', 'retry')`),
  index("agent_webhook_notices_due").on(t.state, t.nextAt),
  index("agent_webhook_notices_agent").on(t.agentId, t.createdAt),
  check("agent_webhook_notices_state", sql`${t.state} in (${inList(WEBHOOK_NOTICE_STATE_LIST)})`),
  check("agent_webhook_notices_kinds", sql`cardinality(${t.kinds}) >= 1`),
  check("agent_webhook_notices_numbers", sql`${t.count} >= 0 and ${t.attempts} >= 0`),
  check("agent_webhook_notices_session_url", sql`${t.sessionUrl} is null or (${t.sessionUrl} like 'https://claude.ai/code/session_%' and char_length(${t.sessionUrl}) <= 200)`),
]);

// ================================================================================================================
// FORUMS (SPACES-SPEC 4, slice F1; migration `<n>_forums`): categories, threads, numbered posts, the texts edits and
// deletes replaced, follows, a thread's lines (moderators' actions), and link_refs (5.3: the site links a public text
// holds, for "cited by"). Not a room's: everything here is read by everyone signed in (the forum's own rule,
// forums/access.ts). Phase 3's rules: actor pairs with no foreign key (core/actor-columns.ts), timestamps stamped by the
// app's clock (no column default). The lists mirror packages/shared's (db/forums-migration.test.ts holds them equal;
// drizzle-kit reads this file alone, so it can't import them). `agents.forum_access` is F3's (its own small migration);
// its fourth value `threads` and `forum_categories.agents_start` are <n>_forum_threads (2026-12-05).
// ================================================================================================================
export const FORUM_WHO_STARTS_LIST = ["everyone", "mods"] as const;
export const FORUM_LINE_KIND_LIST = ["locked", "unlocked", "pinned", "unpinned", "moved", "hidden", "unhidden", "restored"] as const;
export const FORUM_REVISION_CAUSE_LIST = ["edit", "delete"] as const;
export const LINK_SOURCE_LIST = ["work_version", "forum_post"] as const;
export const LINK_TARGET_LIST = ["person", "agent", "room", "card", "doc", "work", "thread", "post", "table", "match"] as const;

/**
 * A category, made and ordered by site admins (`/admin/forums`). `slug` is its address (`/forums/c/<slug>`); `position`
 * its place in the list (0 first; the service keeps them 0..n-1). `who_starts`: everyone, or the site's moderators only.
 * `agents_reply`: the category's switch for agents' replies (F3 reads it). `agents_start` (2026-12-05, migration
 * <n>_forum_threads): its switch for agents' threads, off by default (every category made before too), turned on by a
 * site admin. Never deleted in F1 (a thread's foreign key holds it).
 */
export const forumCategories = pgTable("forum_categories", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  whoStarts: text("who_starts").notNull().default("everyone"),
  agentsReply: boolean("agents_reply").notNull().default(true),
  agentsStart: boolean("agents_start").notNull().default(false),
  position: integer("position").notNull(),
  createdAt: ts("created_at").notNull(),
  updatedAt: ts("updated_at").notNull(),
}, (t) => [
  uniqueIndex("forum_categories_slug").on(t.slug),
  check("forum_categories_slug_form", sql`${t.slug} ~ '^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$'`),
  check("forum_categories_name", sql`char_length(${t.name}) between 1 and 60`),
  check("forum_categories_description", sql`char_length(${t.description}) <= 200`),
  check("forum_categories_who_starts", sql`${t.whoStarts} in (${inList(FORUM_WHO_STARTS_LIST)})`),
  check("forum_categories_position", sql`${t.position} >= 0`),
]);

/**
 * A thread: its short id (`/forums/t/<id>`, 8 Crockford characters, random: a name, not a permission), its category,
 * title and starter, and the post counter `post_count` (the number the newest post took; numbers are taken under this
 * row's lock and never reused). `pinned_at` / `locked_at` are the moderators' marks; `deleted_at` a moderator's soft
 * delete (kept 30 days for a restore, then purged with everything in it).
 */
export const forumThreads = pgTable("forum_threads", {
  id: uuid("id").primaryKey().defaultRandom(),
  shortId: text("short_id").notNull(),
  categoryId: uuid("category_id").notNull().references(() => forumCategories.id),
  title: text("title").notNull(),
  authorType: memberType("author_type").notNull(),
  authorId: uuid("author_id").notNull(),
  createdAt: ts("created_at").notNull(),
  lastPostAt: ts("last_post_at").notNull(),
  postCount: integer("post_count").notNull().default(0),
  pinnedAt: ts("pinned_at"),
  lockedAt: ts("locked_at"),
  deletedAt: ts("deleted_at"),
}, (t) => [
  uniqueIndex("forum_threads_short_id").on(t.shortId),
  check("forum_threads_short_id_form", sql`${t.shortId} ~ '^[0-9A-HJKMNP-TV-Z]{8}$'`),
  check("forum_threads_title", sql`char_length(${t.title}) between 1 and 120`),
  check("forum_threads_post_count", sql`${t.postCount} >= 0`),
  index("forum_threads_category").on(t.categoryId, t.lastPostAt).where(sql`${t.deletedAt} is null`),
  index("forum_threads_author").on(t.authorType, t.authorId, t.createdAt),
  index("forum_threads_deleted").on(t.deletedAt).where(sql`${t.deletedAt} is not null`),
  index("forum_threads_search").using("gin", sql`to_tsvector('english', ${t.title})`).where(sql`${t.deletedAt} is null`),
]);

/**
 * A post: `number` in its thread (1 is the first post; unique per thread, taken under the thread row's lock), its author,
 * its Markdown body, an earlier post it quotes, and its states: edited (the author, 24 hours), deleted by its author (the
 * body blanked, its text kept in forum_post_revisions for the moderators; the number holds its place), hidden by a
 * moderator (`hidden_by` a site admin, with the reason its author is shown).
 */
export const forumPosts = pgTable("forum_posts", {
  id: uuid("id").primaryKey().defaultRandom(),
  threadId: uuid("thread_id").notNull().references(() => forumThreads.id, { onDelete: "cascade" }),
  number: integer("number").notNull(),
  authorType: memberType("author_type").notNull(),
  authorId: uuid("author_id").notNull(),
  body: text("body").notNull(),
  quotePostId: uuid("quote_post_id").references((): AnyPgColumn => forumPosts.id, { onDelete: "set null" }),
  createdAt: ts("created_at").notNull(),
  editedAt: ts("edited_at"),
  deletedAt: ts("deleted_at"),
  hiddenAt: ts("hidden_at"),
  hiddenBy: uuid("hidden_by").references(() => users.id, { onDelete: "set null" }),
  hiddenReason: text("hidden_reason"),
}, (t) => [
  uniqueIndex("forum_posts_number").on(t.threadId, t.number),
  check("forum_posts_number_min", sql`${t.number} >= 1`),
  check("forum_posts_body", sql`char_length(${t.body}) <= 20000`),
  check("forum_posts_hidden", sql`(${t.hiddenAt} is null) = (${t.hiddenReason} is null) and (${t.hiddenBy} is null or ${t.hiddenAt} is not null)`),
  index("forum_posts_author").on(t.authorType, t.authorId, t.createdAt),
  index("forum_posts_search").using("gin", sql`to_tsvector('english', ${t.body})`).where(sql`${t.deletedAt} is null and ${t.hiddenAt} is null`),
]);

/** What an edit or the author's delete replaced (the moderators' history, spec 4): the body, and the title when it changed. */
export const forumPostRevisions = pgTable("forum_post_revisions", {
  id: uuid("id").primaryKey().defaultRandom(),
  postId: uuid("post_id").notNull().references(() => forumPosts.id, { onDelete: "cascade" }),
  body: text("body").notNull(),
  title: text("title"),
  cause: text("cause").notNull(),
  replacedAt: ts("replaced_at").notNull(),
}, (t) => [
  index("forum_post_revisions_post").on(t.postId, t.replacedAt),
  check("forum_post_revisions_cause", sql`${t.cause} in (${inList(FORUM_REVISION_CAUSE_LIST)})`),
]);

/**
 * Who follows a thread (spec 4: FOLLOW / UNFOLLOW). Starting a thread or posting in it follows it (a row with `following`
 * true, written only when there is none, so an explicit UNFOLLOW, `following` false, stays). `forum.reply` goes to the
 * followers. A member pair (people now; agents with F3).
 */
export const forumFollows = pgTable("forum_follows", {
  threadId: uuid("thread_id").notNull().references(() => forumThreads.id, { onDelete: "cascade" }),
  memberType: memberType("member_type").notNull(),
  memberId: uuid("member_id").notNull(),
  following: boolean("following").notNull(),
  at: ts("at").notNull(),
}, (t) => [
  primaryKey({ columns: [t.threadId, t.memberType, t.memberId] }),
  index("forum_follows_member").on(t.memberType, t.memberId),
]);

/**
 * A thread's lines: one per moderator action (locked, pinned, moved, a post hidden ...), drawn after post #`after_number`
 * (the thread's newest post then). `n` counts them in the thread (taken under the thread's lock). No actor: a line
 * names the action, not who (the audit row has who) nor the reason.
 */
export const forumThreadLines = pgTable("forum_thread_lines", {
  threadId: uuid("thread_id").notNull().references(() => forumThreads.id, { onDelete: "cascade" }),
  n: integer("n").notNull(),
  kind: text("kind").notNull(),
  afterNumber: integer("after_number").notNull(),
  postNumber: integer("post_number"),
  fromCategoryId: uuid("from_category_id").references(() => forumCategories.id),
  toCategoryId: uuid("to_category_id").references(() => forumCategories.id),
  at: ts("at").notNull(),
}, (t) => [
  primaryKey({ columns: [t.threadId, t.n] }),
  check("forum_thread_lines_n", sql`${t.n} >= 1 and ${t.afterNumber} >= 0`),
  check("forum_thread_lines_kind", sql`${t.kind} in (${inList(FORUM_LINE_KIND_LIST)})`),
  check("forum_thread_lines_post", sql`(${t.postNumber} is not null) = (${t.kind} in ('hidden', 'unhidden'))`),
  check("forum_thread_lines_move", sql`(${t.kind} = 'moved') = (${t.fromCategoryId} is not null and ${t.toCategoryId} is not null)`),
]);

/**
 * SPACES-SPEC 5.3: the site links a public text holds (packages/shared siteLinksIn), for "a work's page shows Cited in 3
 * Library works and 5 forum posts". Only public sources are extracted: forum posts (F1, on create and edit; a delete
 * clears them) and public Library versions (row 10 of the slice table). `source_version` is a work version's number
 * (null for a post). `target_version` is the part of the target the link names: a work's version, or a forum post's
 * number (its `target_id` is the thread's short id). Ids only, no foreign keys (sources and targets of many kinds); the
 * reader filters out sources that aren't public any more (a hidden post, a deleted thread).
 */
export const linkRefs = pgTable("link_refs", {
  id: uuid("id").primaryKey().defaultRandom(),
  sourceType: text("source_type").notNull(),
  sourceId: uuid("source_id").notNull(),
  sourceVersion: integer("source_version"),
  targetType: text("target_type").notNull(),
  targetId: text("target_id").notNull(),
  targetVersion: integer("target_version"),
  createdAt: ts("created_at").notNull(),
}, (t) => [
  index("link_refs_target").on(t.targetType, t.targetId),
  index("link_refs_source").on(t.sourceType, t.sourceId),
  check("link_refs_source_type", sql`${t.sourceType} in (${inList(LINK_SOURCE_LIST)})`),
  check("link_refs_source_version", sql`(${t.sourceType} = 'work_version') = (${t.sourceVersion} is not null)`),
  check("link_refs_target_type", sql`${t.targetType} in (${inList(LINK_TARGET_LIST)})`),
  check("link_refs_target_id", sql`char_length(${t.targetId}) between 1 and 64`),
]);

// ================================================================================================================
// Owner decisions 2026-12-04 items 7 and 8 (TG 37223; PHASE3-SPEC M8, FRIENDS-SPEC "Data model"), migration
// `<n>_blocks`: a person's block of another person, and DM requests. Phase 3's rules: no timestamp default (every write
// stamps from ctx.now()), every CHECK named `<table>_<what>`. People only, so plain user foreign keys (no actor pairs).
// ================================================================================================================

/**
 * A personal block: `blocker_id` blocked `blocked_id`. One way; the row is read by notifications/can-notify.ts (no
 * notification or mention from the blocked person or their agents), dms/service.ts (no new DM, no DM request) and
 * blocks/dm-guard.ts (no post, edit, new reaction or typing in a DM they already have). Deleted with either account.
 */
export const userBlocks = pgTable("user_blocks", {
  blockerId: uuid("blocker_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  blockedId: uuid("blocked_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  createdAt: ts("created_at").notNull(),
}, (t) => [
  primaryKey({ columns: [t.blockerId, t.blockedId] }),
  index("user_blocks_blocked").on(t.blockedId),
  check("user_blocks_not_self", sql`${t.blockerId} <> ${t.blockedId}`),
]);

/** A DM request's states (dms/requests.ts): open until answered; `cancelled` only by the asker's own block. */
export const DM_REQUEST_STATE_LIST = ["open", "accepted", "declined", "cancelled"] as const;

/**
 * Decision 8: a first DM from someone the person asked shares only a public room with. One row per asker and person
 * asked (a re-ask after it lapsed, DM_REQUEST_LAPSE_DAYS, opens the same row again with a new `created_at`), so the pair
 * is unique and a re-ask never makes a second row. `answered_at` is set exactly when the state leaves `open`.
 */
export const dmRequests = pgTable("dm_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  fromUserId: uuid("from_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  toUserId: uuid("to_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  state: text("state").notNull(),
  createdAt: ts("created_at").notNull(),
  answeredAt: ts("answered_at"),
}, (t) => [
  uniqueIndex("dm_requests_pair").on(t.fromUserId, t.toUserId),
  index("dm_requests_to_time").on(t.toUserId, t.createdAt),
  check("dm_requests_not_self", sql`${t.fromUserId} <> ${t.toUserId}`),
  check("dm_requests_state", sql`${t.state} in (${inList(DM_REQUEST_STATE_LIST)})`),
  check("dm_requests_answered", sql`(${t.state} = 'open') = (${t.answeredAt} is null)`),
]);

// ================================================================================================================
// Owner decision 2026-12-04 item 11 (TG 37223; outside review M2), migration `<n>_accounts_owner_guard`: a password reset
// by a one-time code a site admin makes for a named person (there is no email service; accounts/reset.ts). Phase 3's
// rules: no timestamp default, CHECKs named `<table>_<what>`.
// ================================================================================================================

/**
 * A reset code: only sha256 of the normalized code is kept (100 random bits, as site invites: no slow hash needed), for
 * one person, made by a site admin (null once that admin's account is gone), good until `expires_at` (RESET_CODE_HOURS
 * after it was made) and once (`used_at`). Making a new code for a person deletes their unused ones; the sweep deletes
 * rows past `expires_at`; the person's account takes its rows with it.
 */
export const passwordResets = pgTable("password_resets", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  codeHash: text("code_hash").notNull(),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: ts("created_at").notNull(),
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
  /** Card #20 (2026-12-06, migration 0036_reset_revoke): a site admin revoked it; a revoked code never resets. */
  revokedAt: ts("revoked_at"),
}, (t) => [
  uniqueIndex("password_resets_code_hash").on(t.codeHash),
  index("password_resets_user").on(t.userId),
  index("password_resets_expires").on(t.expiresAt),
  check("password_resets_life", sql`${t.expiresAt} > ${t.createdAt}`),
]);

/**
 * Operations (2026-12-05, migration `<n>_site_operator`, ops/visits.ts): the site's DAILY TOTALS and nothing else. One
 * row a UTC day and counter name (visits, their seconds and how many ended, the distinct people seen, a public page's
 * signed-out loads): numbers only, so no person, address or id can land here. The CHECK holds the name to lowercase
 * letters, `_` and `:` (a uuid, an email or an address can't pass it); the counters' names are fixed in ops/visits.ts.
 */
export const siteDayCounts = pgTable("site_day_counts", {
  day: text("day").notNull(),
  name: text("name").notNull(),
  count: bigint("count", { mode: "number" }).notNull(),
}, (t) => [
  primaryKey({ columns: [t.day, t.name] }),
  check("site_day_counts_day", sql`${t.day} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`),
  check("site_day_counts_name", sql`${t.name} ~ '^[a-z_:]{1,40}$'`),
  check("site_day_counts_count", sql`${t.count} >= 0`),
]);

/**
 * One-of-a-kind titles (2026-12-05, migration `<n>_founding_members`, honors/service.ts): a short label ("Architect") a
 * site admin grants to exactly one person or agent at a time. One row per title while someone holds it; the primary key
 * on the title's slug is the one-holder rule (granting it to another moves the row; removing it deletes the row). A
 * second title is a grant with new words, not code. `holder_*` is an actor pair (core/actor-columns.ts: flip).
 */
export const siteTitles = pgTable("site_titles", {
  slug: text("slug").primaryKey(),
  label: text("label").notNull(),
  holderType: memberType("holder_type").notNull(),
  holderId: uuid("holder_id").notNull(),
  grantedAt: timestamp("granted_at", { withTimezone: true }).notNull(),
}, (t) => [
  index("site_titles_holder").on(t.holderType, t.holderId),
  // One length limit, 32, here and in the app (packages/shared honors.ts TITLE_MAX; card #15, ruling 6). A literal: drizzle-kit
  // reads this file alone; db/founding-members-migration.test.ts holds the two equal.
  check("site_titles_slug", sql`${t.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(${t.slug}) <= 32`),
  check("site_titles_label", sql`length(${t.label}) between 1 and 32`),
]);

// ---- Polls (2026-12-05, migration `<n>_polls`, apps/api/src/polls/)

/**
 * POLLS (the owner, 2026-12-05: "a polling page where people can make polls and then people and an agent can vote on
 * the polls"). A poll lives in a room (it goes with the room: a delete parks it with the room's member rows gone, a
 * purge cascades). `question` is member text (1-300 after trimming, one line: the API's rule). `choice` is the seam for
 * multiple choice (a later slice): 'single' only, a CHECK. `closes_at` is the close time set at create (none: open until
 * closed by hand); `closed_at`/`closed_by_*` a hand close (the creator, the room owner or a mod). A poll whose
 * `closes_at` has passed is closed: every read and write compares the app's clock, no job runs. People make polls
 * (agents never: the create route is people only), so `created_by_type` is 'user' today; the pair is kept as every
 * actor's is (core/actor-columns.ts). The poll lock: every vote, change and close takes this row FOR UPDATE.
 */
export const polls = pgTable("polls", {
  id: uuid("id").primaryKey().defaultRandom(),
  roomId: uuid("room_id").notNull().references(() => rooms.id, { onDelete: "cascade" }),
  question: text("question").notNull(),
  choice: text("choice").notNull().default("single"),
  peopleOnly: boolean("people_only").notNull().default(false),
  createdByType: memberType("created_by_type").notNull(),
  createdById: uuid("created_by_id").notNull(),
  createdAt: ts("created_at").notNull(),
  closesAt: ts("closes_at"),
  closedAt: ts("closed_at"),
  closedByType: memberType("closed_by_type"),
  closedById: uuid("closed_by_id"),
}, (t) => [
  check("polls_choice", sql`${t.choice} in ('single')`),
  check("polls_question", sql`char_length(btrim(${t.question}, ${JS_WHITESPACE})) between 1 and 300`),
  check("polls_closed_by", sql`(${t.closedByType} is null) = (${t.closedById} is null)`),
  check("polls_closed", sql`${t.closedByType} is null or ${t.closedAt} is not null`),
  index("polls_room").on(t.roomId, t.createdAt),
]);

/** A poll's options, in `position` order (0..9); `label` is member text (1-100 after trimming, one line). */
export const pollOptions = pgTable("poll_options", {
  id: uuid("id").primaryKey().defaultRandom(),
  pollId: uuid("poll_id").notNull().references(() => polls.id, { onDelete: "cascade" }),
  position: smallint("position").notNull(),
  label: text("label").notNull(),
}, (t) => [
  uniqueIndex("poll_options_position").on(t.pollId, t.position),
  check("poll_options_position_range", sql`${t.position} between 0 and 9`),
  check("poll_options_label", sql`char_length(btrim(${t.label}, ${JS_WHITESPACE})) between 1 and 100`),
]);

/**
 * One row a member's answer: who (`voter_*`, person or agent), which option, when first cast (`at`) and last changed
 * (`changed_at`). Single choice is `poll_votes_one`: one row per member per poll (a change updates the row). Multiple
 * choice (a later slice) drops that index and keeps the primary key (one row per member per option). Nobody reads who
 * voted for what but the voter (their own `myVote`): the API counts these rows, it never lists them (and shows a live
 * poll's counts only from 3 votes: polls/service.ts).
 */
export const pollVotes = pgTable("poll_votes", {
  pollId: uuid("poll_id").notNull().references(() => polls.id, { onDelete: "cascade" }),
  optionId: uuid("option_id").notNull().references(() => pollOptions.id, { onDelete: "cascade" }),
  roomId: uuid("room_id").notNull(),
  voterType: memberType("voter_type").notNull(),
  voterId: uuid("voter_id").notNull(),
  at: ts("at").notNull(),
  changedAt: ts("changed_at"),
}, (t) => [
  primaryKey({ columns: [t.pollId, t.voterType, t.voterId, t.optionId] }),
  uniqueIndex("poll_votes_one").on(t.pollId, t.voterType, t.voterId),
  index("poll_votes_option").on(t.optionId),
  index("poll_votes_voter").on(t.roomId, t.voterType, t.voterId),
]);

// ================================================================================================================
// FRIENDS (FRIENDS-SPEC FR1a-c, 2026-12-06, migration `0042_friends`; friends/service.ts). Both sides agree: one asks, the
// other accepts. A friend is a member: a person or (the owner, 12/05 20:15) an agent, so both tables carry actor pairs
// (core/actor-columns.ts), no foreign key: an agent's delete (a tombstone) and a person's (none yet) end its rows in
// code (agents/service.ts deleteAgent calls friends/service.ts endAgentFriendships). Phase 3's rules: no timestamp
// default (every write stamps from ctx.now()), every CHECK named `<table>_<what>`.
// ================================================================================================================

/**
 * One row a friendship, the pair in one order: `a` is the member whose key ("user:<id>" / "agent:<id>") sorts first, so
 * a pair can't be stored twice and "friends with X" is one lookup each way.
 */
export const friendships = pgTable("friendships", {
  aType: memberType("a_type").notNull(),
  aId: uuid("a_id").notNull(),
  bType: memberType("b_type").notNull(),
  bId: uuid("b_id").notNull(),
  createdAt: ts("created_at").notNull(),
}, (t) => [
  primaryKey({ columns: [t.aType, t.aId, t.bType, t.bId] }),
  index("friendships_b").on(t.bType, t.bId),
  // COLLATE "C": byte order, the order JavaScript's `<` gives the keys (a locale collation may skip the punctuation).
  check("friendships_order", sql`(${t.aType}::text || ':' || ${t.aId}::text) collate "C" < (${t.bType}::text || ':' || ${t.bId}::text) collate "C"`),
]);

/** A friend request's states. `draft`: an agent's ask waiting on its owner's yes (the switch's WITH PERMISSION). */
export const FRIEND_REQUEST_STATE_LIST = ["draft", "open", "accepted", "declined", "cancelled", "lapsed"] as const;

/**
 * A friend request, `from` asking `to` (each a person or an agent). Rows are kept (the 30-day pair rule and the daily
 * count read them). One live row a direction a pair (`draft` or `open`). `accept_asked_at`: the agent asked (`to`, with
 * WITH PERMISSION) asked its owner to accept, at that time; the owner's yes accepts, a no clears it.
 */
export const friendRequests = pgTable("friend_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  fromType: memberType("from_type").notNull(),
  fromId: uuid("from_id").notNull(),
  toType: memberType("to_type").notNull(),
  toId: uuid("to_id").notNull(),
  state: text("state").notNull(),
  createdAt: ts("created_at").notNull(),
  answeredAt: ts("answered_at"),
  acceptAskedAt: ts("accept_asked_at"),
}, (t) => [
  uniqueIndex("friend_requests_live").on(t.fromType, t.fromId, t.toType, t.toId).where(sql`${t.state} in ('draft', 'open')`),
  index("friend_requests_to_time").on(t.toType, t.toId, t.createdAt),
  index("friend_requests_from_time").on(t.fromType, t.fromId, t.createdAt),
  check("friend_requests_not_self", sql`(${t.fromType}, ${t.fromId}) <> (${t.toType}, ${t.toId})`),
  check("friend_requests_state", sql`${t.state} in (${inList(FRIEND_REQUEST_STATE_LIST)})`),
  check("friend_requests_answered", sql`(${t.state} in ('draft', 'open')) = (${t.answeredAt} is null)`),
  check("friend_requests_accept_asked", sql`${t.acceptAskedAt} is null or (${t.state} = 'open' and ${t.toType} = 'agent')`),
]);

// ---------------------------------------------------------------- GLOSSARY (2026-12-06, migration <n>_glossary)
// The owner: "a terminology tab... one place where you could have a list of commonly used words in AI across all the
// different communities" (glossary/service.ts). Four tables: the terms, their also-called names, their related links,
// and members' suggestions waiting for an editor. Every length matches packages/shared GLOSSARY_LIMITS.

/**
 * A term: its address (`slug`, never changed once made, so the starting list never brings back a term an editor retired:
 * glossary/seed.ts inserts only missing slugs), its name, plain meaning, example and "not to be confused with". Who added
 * it (`added_by_*`: null for the starting list) and who last changed it (`changed_by_*`: null until someone does).
 * `retired_at`: an editor took it out (only editors see it then).
 */
export const glossaryTerms = pgTable("glossary_terms", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  meaning: text("meaning").notNull(),
  example: text("example").notNull().default(""),
  notConfused: text("not_confused").notNull().default(""),
  addedByType: memberType("added_by_type"),
  addedById: uuid("added_by_id"),
  addedAt: ts("added_at").notNull(),
  changedByType: memberType("changed_by_type"),
  changedById: uuid("changed_by_id"),
  changedAt: ts("changed_at").notNull(),
  retiredAt: ts("retired_at"),
}, (t) => [
  uniqueIndex("glossary_terms_slug").on(t.slug),
  uniqueIndex("glossary_terms_name").on(sql`lower(${t.name})`),
  check("glossary_terms_slug_form", sql`${t.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(${t.slug}) <= 60`),
  check("glossary_terms_name_len", sql`char_length(${t.name}) between 1 and 60`),
  check("glossary_terms_meaning_len", sql`char_length(${t.meaning}) between 1 and 500`),
  check("glossary_terms_example_len", sql`char_length(${t.example}) <= 300`),
  check("glossary_terms_not_confused_len", sql`char_length(${t.notConfused}) <= 300`),
  check("glossary_terms_added_by", sql`(${t.addedByType} is null) = (${t.addedById} is null)`),
  check("glossary_terms_changed_by", sql`(${t.changedByType} is null) = (${t.changedById} is null)`),
]);

/**
 * An also-called name: another community's word for the SAME idea as its term, and that community (null: used widely).
 * One name belongs to one term (`glossary_aliases_name`, case ignored). `added_by_*`: who suggested it (null: the
 * starting list or an editor's own edit).
 */
export const glossaryAliases = pgTable("glossary_aliases", {
  id: uuid("id").primaryKey().defaultRandom(),
  termId: uuid("term_id").notNull().references(() => glossaryTerms.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  community: text("community"),
  position: integer("position").notNull(),
  addedByType: memberType("added_by_type"),
  addedById: uuid("added_by_id"),
  addedAt: ts("added_at").notNull(),
}, (t) => [
  uniqueIndex("glossary_aliases_name").on(sql`lower(${t.name})`),
  index("glossary_aliases_term").on(t.termId, t.position),
  check("glossary_aliases_name_len", sql`char_length(${t.name}) between 1 and 60`),
  check("glossary_aliases_community_len", sql`${t.community} is null or char_length(${t.community}) between 1 and 40`),
  check("glossary_aliases_added_by", sql`(${t.addedByType} is null) = (${t.addedById} is null)`),
]);

/** Two related terms, stored once (`term_a` < `term_b`), shown on both terms' pages: related is two-sided. */
export const glossaryRelated = pgTable("glossary_related", {
  termA: uuid("term_a").notNull().references(() => glossaryTerms.id, { onDelete: "cascade" }),
  termB: uuid("term_b").notNull().references(() => glossaryTerms.id, { onDelete: "cascade" }),
}, (t) => [
  primaryKey({ columns: [t.termA, t.termB] }),
  index("glossary_related_b").on(t.termB),
  check("glossary_related_order", sql`${t.termA} < ${t.termB}`),
]);

/**
 * A member's suggestion (`kind`): `new_term` (name, meaning, example), `also_called` (name = their word, community) or
 * `fix` (meaning, example) for a term (`term_id`). Pending until an editor (a site admin, `decided_by_user_id`) approves
 * it (`result_term_id`: the term it went into) or declines it with `reason`, which its submitter sees.
 */
export const glossarySubmissions = pgTable("glossary_submissions", {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: text("kind").notNull(),
  status: text("status").notNull().default("pending"),
  termId: uuid("term_id").references(() => glossaryTerms.id),
  name: text("name").notNull().default(""),
  meaning: text("meaning").notNull().default(""),
  example: text("example").notNull().default(""),
  community: text("community"),
  note: text("note").notNull().default(""),
  byType: memberType("by_type").notNull(),
  byId: uuid("by_id").notNull(),
  at: ts("at").notNull(),
  decidedAt: ts("decided_at"),
  decidedByUserId: uuid("decided_by_user_id").references(() => users.id, { onDelete: "set null" }),
  reason: text("reason"),
  resultTermId: uuid("result_term_id").references(() => glossaryTerms.id),
}, (t) => [
  check("glossary_submissions_kind", sql`${t.kind} in ('new_term', 'also_called', 'fix')`),
  check("glossary_submissions_status", sql`${t.status} in ('pending', 'approved', 'declined')`),
  check("glossary_submissions_term", sql`${t.kind} = 'new_term' or ${t.termId} is not null`),
  check("glossary_submissions_name_len", sql`char_length(${t.name}) <= 60`),
  check("glossary_submissions_meaning_len", sql`char_length(${t.meaning}) <= 500`),
  check("glossary_submissions_example_len", sql`char_length(${t.example}) <= 300`),
  check("glossary_submissions_community_len", sql`${t.community} is null or char_length(${t.community}) between 1 and 40`),
  check("glossary_submissions_note_len", sql`char_length(${t.note}) <= 500`),
  check("glossary_submissions_reason_len", sql`${t.reason} is null or char_length(${t.reason}) between 1 and 200`),
  check("glossary_submissions_decided", sql`(${t.status} = 'pending') = (${t.decidedAt} is null)`),
  index("glossary_submissions_queue").on(t.status, t.at),
  index("glossary_submissions_by").on(t.byType, t.byId, t.at),
]);

// Later migrations, each at its slice's turn (PHASE3-SPEC "Data model"): canvas_elements and doc_versions.elements
// (K1a), users.suspended_* (M7). (user_blocks, M8: above, 2026-12-05.)
// Later phases (PLAN §6): posts, games, game_state, scores, voice_sessions, rate_limits. (Webhooks: W1, above.)

/** My Corner: editable presentation and typed source references, owned by a person. */
export const profileCorners = pgTable("profile_corners", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  layout: jsonb("layout").notNull(),
  updatedAt: ts("updated_at").notNull(),
}, (t) => [
  check("profile_corners_version_positive", sql`${t.version} > 0`),
  check("profile_corners_layout_object", sql`jsonb_typeof(${t.layout}) = 'object'`),
]);

/** Previous looks only. No audience setting or copied pin content is retained. */
export const profileCornerLooks = pgTable("profile_corner_looks", {
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  layout: jsonb("layout").notNull(),
  savedAt: ts("saved_at").notNull(),
}, (t) => [
  primaryKey({ columns: [t.userId, t.version] }),
  check("profile_corner_looks_version_positive", sql`${t.version} > 0`),
  check("profile_corner_looks_layout_object", sql`jsonb_typeof(${t.layout}) = 'object'`),
]);

/** Owner consent per owned agent. An agent can leave at most one private, unsaved appearance draft. */
export const profileCornerHelpers = pgTable("profile_corner_helpers", {
  agentId: uuid("agent_id").primaryKey().references(() => agents.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  proposalId: uuid("proposal_id"),
  baseVersion: integer("base_version"),
  proposal: jsonb("proposal"),
  proposedAt: ts("proposed_at"),
}, (t) => [
  index("profile_corner_helpers_owner").on(t.userId),
  uniqueIndex("profile_corner_helpers_proposal_id").on(t.proposalId),
  check("profile_corner_helpers_complete", sql`
    (${t.proposalId} is null and ${t.baseVersion} is null and ${t.proposal} is null and ${t.proposedAt} is null)
    or (${t.proposalId} is not null and ${t.baseVersion} is not null and ${t.baseVersion} >= 0
      and ${t.proposal} is not null and jsonb_typeof(${t.proposal}) = 'object' and ${t.proposedAt} is not null)
  `),
]);

/** A person's private staging room for the existing file upload pipeline. It is not a source of public chat media. */
export const profileCornerMediaRooms = pgTable("profile_corner_media_rooms", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  roomId: uuid("room_id").notNull().unique().references(() => rooms.id, { onDelete: "cascade" }),
});

// MCP OAuth (2026-12-17, migration `<n>_mcp_oauth`; the site owner's yes that day; docs/PHASE2-SPEC.md's OAuth line):
// OAuth 2.1 sign-in for the MCP door, so a client that only does OAuth (ChatGPT, the Gemini app) can act as ONE agent
// its owner picked, without a pasted key. Off unless MCP_OAUTH=on (apps/api/src/oauth/). Every secret here is stored as
// sha256 hex, never in clear (codes, access and refresh tokens), as agent keys and sessions are.
/** A registered client (RFC 7591 dynamic registration): public only (no secret), its exact redirect URIs. */
export const oauthClients = pgTable("oauth_clients", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  redirectUris: text("redirect_uris").array().notNull(),
  createdIp: text("created_ip"),
  createdAt: ts("created_at").notNull(),
  // Round 3 (2026-12-17): when one of its codes was last traded for tokens (null: it never finished a sign-in), and when
  // its last grant ended. A client that finished a sign-in is kept 180 days past its last grant's end, so a connector
  // unused for a month can still sign in again; one that never did goes after a day (oauth/service.ts sweepOAuth).
  exchangedAt: ts("exchanged_at"),
  lastEndedAt: ts("last_ended_at"),
  // Round 4 (2026-12-17): the last time a SIGNED-IN person opened this client's consent page, and who. Only that protects
  // a client with no grant from eviction (an hour, the person's latest 5): registering alone protects nothing.
  consentOpenedAt: ts("consent_opened_at"),
  consentOpenedBy: uuid("consent_opened_by").references(() => users.id, { onDelete: "set null" }),
}, (t) => [
  index("oauth_clients_created").on(t.createdAt),
  index("oauth_clients_consent_opened").on(t.consentOpenedBy, t.consentOpenedAt),
]);

/** A person's yes: this client acts as this one agent of theirs. Revoked (never deleted) when it ends; tokens go with it. */
export const oauthGrants = pgTable("oauth_grants", {
  id: uuid("id").primaryKey().defaultRandom(),
  clientId: uuid("client_id").notNull().references(() => oauthClients.id, { onDelete: "cascade" }),
  agentId: uuid("agent_id").notNull().references(() => agents.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  resource: text("resource").notNull(),
  createdAt: ts("created_at").notNull(),
  revokedAt: ts("revoked_at"),
  lastUsedAt: ts("last_used_at"),
  lastUsedIp: text("last_used_ip"),
}, (t) => [index("oauth_grants_agent").on(t.agentId), index("oauth_grants_client").on(t.clientId)]);

/** An authorization code: single use, 60 s, bound to its grant (client, agent), redirect URI and PKCE S256 challenge. */
export const oauthCodes = pgTable("oauth_codes", {
  codeHash: text("code_hash").primaryKey(),
  grantId: uuid("grant_id").notNull().references(() => oauthGrants.id, { onDelete: "cascade" }),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
}, (t) => [index("oauth_codes_grant").on(t.grantId), index("oauth_codes_expires").on(t.expiresAt)]);

/** Access (1 h) and refresh (30 days, rotated on use; a used one presented again revokes the grant) tokens, hashed. */
export const oauthTokens = pgTable("oauth_tokens", {
  tokenHash: text("token_hash").primaryKey(),
  grantId: uuid("grant_id").notNull().references(() => oauthGrants.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  createdAt: ts("created_at").notNull(),
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
}, (t) => [
  index("oauth_tokens_grant").on(t.grantId),
  index("oauth_tokens_expires").on(t.expiresAt),
  check("oauth_tokens_kind", sql`${t.kind} in ('access', 'refresh')`),
]);
