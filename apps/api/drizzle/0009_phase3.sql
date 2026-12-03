CREATE TABLE IF NOT EXISTS "board_columns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"board_id" uuid NOT NULL,
	"name" text NOT NULL,
	"position" text COLLATE "C" NOT NULL,
	"done" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "boards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"created_by_type" "member_type" NOT NULL,
	"created_by_id" uuid NOT NULL,
	"rev" bigint DEFAULT 0 NOT NULL,
	"next_number" integer DEFAULT 1 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "card_assignees" (
	"card_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"member_type" "member_type" NOT NULL,
	"member_id" uuid NOT NULL,
	"by_type" "member_type" NOT NULL,
	"by_id" uuid NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "card_assignees_card_id_member_type_member_id_pk" PRIMARY KEY("card_id","member_type","member_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "card_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "card_comments_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"card_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"author_type" "member_type" NOT NULL,
	"author_id" uuid NOT NULL,
	"body" text NOT NULL,
	"edited_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "card_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "card_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"room_id" uuid NOT NULL,
	"board_id" uuid NOT NULL,
	"card_id" uuid,
	"actor_type" "member_type" NOT NULL,
	"actor_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"data" jsonb NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"board_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"column_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"position" text COLLATE "C" NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"rev" bigint NOT NULL,
	"created_by_type" "member_type" NOT NULL,
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"archived_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "doc_updates" (
	"doc_id" uuid NOT NULL,
	"seq" bigint NOT NULL,
	"update" "bytea" NOT NULL,
	"actor_type" "member_type" NOT NULL,
	"actor_id" uuid NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "doc_updates_doc_id_seq_pk" PRIMARY KEY("doc_id","seq")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "doc_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doc_id" uuid NOT NULL,
	"seq" bigint NOT NULL,
	"text" text NOT NULL,
	"reason" text NOT NULL,
	"label" text,
	"by_type" "member_type" NOT NULL,
	"by_id" uuid NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "doc_versions_reason" CHECK ("doc_versions"."reason" in ('auto', 'agent', 'manual', 'restore'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "docs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"created_by_type" "member_type" NOT NULL,
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_by_type" "member_type" NOT NULL,
	"updated_by_id" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"seq" bigint DEFAULT 0 NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"state" "bytea",
	"state_seq" bigint DEFAULT 0 NOT NULL,
	"epoch" integer DEFAULT 1 NOT NULL,
	"agents_write" boolean DEFAULT true NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by_type" "member_type",
	"deleted_by_id" uuid,
	CONSTRAINT "docs_kind" CHECK ("docs"."kind" in ('markdown', 'mermaid', 'chart', 'canvas')),
	CONSTRAINT "docs_deleted_by" CHECK (("docs"."deleted_by_type" is null) = ("docs"."deleted_by_id" is null) and ("docs"."deleted_at" is null) = ("docs"."deleted_by_id" is null))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "message_refs" (
	"message_id" uuid NOT NULL,
	"ref_type" text NOT NULL,
	"ref_id" uuid NOT NULL,
	CONSTRAINT "message_refs_message_id_ref_type_ref_id_pk" PRIMARY KEY("message_id","ref_type","ref_id"),
	CONSTRAINT "message_refs_ref_type" CHECK ("message_refs"."ref_type" in ('doc', 'card'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "points_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "points_ledger_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"recipient_type" "member_type" NOT NULL,
	"recipient_id" uuid NOT NULL,
	"recipient_owner_id" uuid NOT NULL,
	"giver_user_id" uuid,
	"kind" text NOT NULL,
	"reason" text NOT NULL,
	"rule" text NOT NULL,
	"amount" integer NOT NULL,
	"target_type" text NOT NULL,
	"target_id" uuid NOT NULL,
	"room_id" uuid,
	"reverses" uuid,
	"note" text,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "points_ledger_kind" CHECK ("points_ledger"."kind" in ('award', 'undo', 'restore', 'removed', 'admin_reverse')),
	CONSTRAINT "points_ledger_reverses" CHECK (("points_ledger"."kind" = 'award') = ("points_ledger"."reverses" is null)),
	CONSTRAINT "points_ledger_award_amount" CHECK ("points_ledger"."kind" <> 'award' or "points_ledger"."amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "room_member_state" (
	"room_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role_cap" text,
	"last_read_message_id" uuid,
	"left_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "room_member_state_room_id_user_id_pk" PRIMARY KEY("room_id","user_id"),
	CONSTRAINT "room_member_state_role_cap" CHECK ("room_member_state"."role_cap" = 'guest')
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "room_sanctions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid,
	"room_name" text NOT NULL,
	"target_type" "member_type" NOT NULL,
	"target_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"reason" text NOT NULL,
	"by_user_id" uuid,
	"by_role" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"ended_by" uuid,
	"ended_how" text,
	"end_reason" text,
	"appeal_text" text,
	"appeal_at" timestamp with time zone,
	CONSTRAINT "room_sanctions_kind" CHECK ("room_sanctions"."kind" in ('mute', 'suspend', 'ban')),
	CONSTRAINT "room_sanctions_reason" CHECK (char_length(btrim("room_sanctions"."reason", chr(9) || chr(10) || chr(11) || chr(12) || chr(13) || chr(32) || chr(160) || chr(5760) || chr(8192) || chr(8193) || chr(8194) || chr(8195) || chr(8196) || chr(8197) || chr(8198) || chr(8199) || chr(8200) || chr(8201) || chr(8202) || chr(8232) || chr(8233) || chr(8239) || chr(8287) || chr(12288) || chr(65279))) between 3 and 500),
	CONSTRAINT "room_sanctions_by_role" CHECK ("room_sanctions"."by_role" in ('owner', 'mod')),
	CONSTRAINT "room_sanctions_ended_how" CHECK ("room_sanctions"."ended_how" in ('lifted', 'expired', 'superseded')),
	CONSTRAINT "room_sanctions_expiry" CHECK (("room_sanctions"."kind" <> 'suspend' or "room_sanctions"."expires_at" is not null) and ("room_sanctions"."kind" <> 'ban' or "room_sanctions"."expires_at" is null)),
	CONSTRAINT "room_sanctions_ended" CHECK (("room_sanctions"."ended_at" is null) = ("room_sanctions"."ended_how" is null))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "unit_mentions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "unit_mentions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"unit_type" text NOT NULL,
	"unit_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"member_type" "member_type" NOT NULL,
	"member_id" uuid NOT NULL,
	"via" text NOT NULL,
	"source_id" uuid NOT NULL,
	"by_type" "member_type" NOT NULL,
	"by_id" uuid NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "unit_mentions_unit_type" CHECK ("unit_mentions"."unit_type" in ('card', 'doc')),
	CONSTRAINT "unit_mentions_via" CHECK ("unit_mentions"."via" in ('comment', 'message', 'share'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "unit_revisions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "unit_revisions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"target_type" text NOT NULL,
	"target_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"field" text NOT NULL,
	"old_text" text NOT NULL,
	"cause" text NOT NULL,
	"by_type" "member_type" NOT NULL,
	"by_id" uuid NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "unit_revisions_target_type" CHECK ("unit_revisions"."target_type" in ('card', 'comment')),
	CONSTRAINT "unit_revisions_field" CHECK ("unit_revisions"."field" in ('title', 'body')),
	CONSTRAINT "unit_revisions_cause" CHECK ("unit_revisions"."cause" in ('edit', 'delete'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "upvotes" (
	"target_type" text NOT NULL,
	"target_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"voter_type" "member_type" NOT NULL,
	"voter_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "upvotes_target_type_target_id_voter_type_voter_id_pk" PRIMARY KEY("target_type","target_id","voter_type","voter_id"),
	CONSTRAINT "upvotes_target_type" CHECK ("upvotes"."target_type" in ('message'))
);
--> statement-breakpoint
ALTER TABLE "invites" ADD COLUMN "revoked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invites" ADD COLUMN "revoked_by" uuid;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "kind" text DEFAULT 'chat' NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "system" jsonb;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "hidden_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "hidden_by_type" "member_type";--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "hidden_by_id" uuid;--> statement-breakpoint
ALTER TABLE "room_agent_state" ADD COLUMN "work" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "room_agent_state" ADD COLUMN "role_cap" text;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "board_columns" ADD CONSTRAINT "board_columns_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."boards"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "boards" ADD CONSTRAINT "boards_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "card_assignees" ADD CONSTRAINT "card_assignees_card_id_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."cards"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "card_comments" ADD CONSTRAINT "card_comments_card_id_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."cards"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "card_events" ADD CONSTRAINT "card_events_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."boards"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "card_events" ADD CONSTRAINT "card_events_card_id_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."cards"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "cards" ADD CONSTRAINT "cards_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."boards"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "cards" ADD CONSTRAINT "cards_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "cards" ADD CONSTRAINT "cards_column_id_board_columns_id_fk" FOREIGN KEY ("column_id") REFERENCES "public"."board_columns"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "doc_updates" ADD CONSTRAINT "doc_updates_doc_id_docs_id_fk" FOREIGN KEY ("doc_id") REFERENCES "public"."docs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "doc_versions" ADD CONSTRAINT "doc_versions_doc_id_docs_id_fk" FOREIGN KEY ("doc_id") REFERENCES "public"."docs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "docs" ADD CONSTRAINT "docs_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "message_refs" ADD CONSTRAINT "message_refs_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "points_ledger" ADD CONSTRAINT "points_ledger_giver_user_id_users_id_fk" FOREIGN KEY ("giver_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "points_ledger" ADD CONSTRAINT "points_ledger_reverses_points_ledger_id_fk" FOREIGN KEY ("reverses") REFERENCES "public"."points_ledger"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "room_member_state" ADD CONSTRAINT "room_member_state_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "room_member_state" ADD CONSTRAINT "room_member_state_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "room_sanctions" ADD CONSTRAINT "room_sanctions_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "room_sanctions" ADD CONSTRAINT "room_sanctions_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "room_sanctions" ADD CONSTRAINT "room_sanctions_ended_by_users_id_fk" FOREIGN KEY ("ended_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "unit_mentions" ADD CONSTRAINT "unit_mentions_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "unit_revisions" ADD CONSTRAINT "unit_revisions_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "upvotes" ADD CONSTRAINT "upvotes_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "board_columns_board" ON "board_columns" USING btree ("board_id","position");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "boards_room" ON "boards" USING btree ("room_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "card_assignees_member" ON "card_assignees" USING btree ("room_id","member_type","member_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "card_comments_seq" ON "card_comments" USING btree ("seq");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "card_comments_card" ON "card_comments" USING btree ("card_id","seq");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "card_events_card" ON "card_events" USING btree ("card_id","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "card_events_board" ON "card_events" USING btree ("board_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "cards_board_number" ON "cards" USING btree ("board_id","number");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cards_board_live" ON "cards" USING btree ("board_id") WHERE "cards"."archived_at" is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cards_column" ON "cards" USING btree ("column_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "doc_versions_pool" ON "doc_versions" USING btree ("doc_id","reason","at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "docs_room_updated" ON "docs" USING btree ("room_id","updated_at" DESC NULLS LAST) WHERE "docs"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_refs_ref" ON "message_refs" USING btree ("ref_type","ref_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "points_ledger_seq" ON "points_ledger" USING btree ("seq");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "points_ledger_one_award" ON "points_ledger" USING btree ("giver_user_id","target_type","target_id") WHERE "points_ledger"."kind" = 'award' and "points_ledger"."reason" = 'upvote';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "points_ledger_one_death" ON "points_ledger" USING btree ("reverses") WHERE "points_ledger"."kind" in ('removed', 'admin_reverse');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "points_ledger_recipient" ON "points_ledger" USING btree ("recipient_type","recipient_id","at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "points_ledger_pair" ON "points_ledger" USING btree ("giver_user_id","recipient_owner_id","at") WHERE "points_ledger"."kind" = 'award';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "room_sanctions_open" ON "room_sanctions" USING btree ("room_id","target_type","target_id","kind") WHERE "room_sanctions"."ended_at" is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "room_sanctions_room_time" ON "room_sanctions" USING btree ("room_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "room_sanctions_target" ON "room_sanctions" USING btree ("target_type","target_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "room_sanctions_by_time" ON "room_sanctions" USING btree ("by_user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "unit_mentions_once" ON "unit_mentions" USING btree ("unit_type","unit_id","member_type","member_id","via","source_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "unit_mentions_unit_member" ON "unit_mentions" USING btree ("unit_type","unit_id","member_type","member_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "unit_mentions_room_member" ON "unit_mentions" USING btree ("room_id","member_type","member_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "unit_mentions_source" ON "unit_mentions" USING btree ("via","source_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "unit_revisions_target" ON "unit_revisions" USING btree ("target_type","target_id","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "upvotes_voter" ON "upvotes" USING btree ("voter_type","voter_id","created_at");--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "invites" ADD CONSTRAINT "invites_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_kind" CHECK ("messages"."kind" in ('chat', 'system'));--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_system" CHECK (("messages"."kind" = 'system') = ("messages"."system" is not null) and ("messages"."system" is null or jsonb_typeof("messages"."system") = 'object'));--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_hidden_by" CHECK (("messages"."hidden_by_type" is null) = ("messages"."hidden_by_id" is null) and ("messages"."hidden_at" is null) = ("messages"."hidden_by_id" is null));--> statement-breakpoint
ALTER TABLE "room_agent_state" ADD CONSTRAINT "room_agent_state_role_cap" CHECK ("room_agent_state"."role_cap" = 'guest');--> statement-breakpoint
-- Phase 3 (C0b): the agent `work` backfill, the one hand-written block of this migration (PHASE3-SPEC C0b). Each
-- agent's `work` starts equal to its `post`, so an agent a mod held to no-post wakes up unable to write: in
-- room_agent_state, and in the agent's member rows (room_members, and parked_room_members for rooms deleted and not yet
-- purged), where core/access.ts agentPerms reads it. Only a JSON boolean `true` post counts (what agentPerms reads); a
-- permissions value that isn't a JSON object is left alone (it reads as all-false, work included). People's rows untouched.
-- Regenerating at merge: paste this block back, unchanged, at the end of the regenerated file (PHASE3-SPEC C0b).
UPDATE "room_agent_state" SET "work" = "post";--> statement-breakpoint
UPDATE "room_members" SET "permissions" = "permissions" || jsonb_build_object('work', coalesce("permissions"->'post' = 'true'::jsonb, false))
  WHERE "member_type" = 'agent' AND jsonb_typeof("permissions") = 'object';--> statement-breakpoint
UPDATE "parked_room_members" SET "permissions" = "permissions" || jsonb_build_object('work', coalesce("permissions"->'post' = 'true'::jsonb, false))
  WHERE "member_type" = 'agent' AND jsonb_typeof("permissions") = 'object';
